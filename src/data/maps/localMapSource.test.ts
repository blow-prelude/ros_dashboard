import { describe, expect, it, vi } from 'vitest';
import { formatMapByteLimit, MAP_IMPORT_LIMITS } from '@/config/mapImportConfig';
import { LocalMapSource } from './localMapSource';
import type { ImportedMapFile, LocalMapFiles, MapWorkerRequest, MapWorkerResponse } from './mapImportTypes';

function workerHarness() {
  const workers: Array<{
    postMessage: ReturnType<typeof vi.fn<(request: MapWorkerRequest) => void>>;
    terminate: ReturnType<typeof vi.fn<() => void>>;
    onmessage: ((event: MessageEvent<MapWorkerResponse>) => void) | null;
    onerror: ((event: ErrorEvent) => void) | null;
  }> = [];
  const source = new LocalMapSource(() => {
    const worker = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null, onerror: null };
    workers.push(worker);
    return worker as unknown as Worker;
  });
  return { source, workers };
}

const file = (name: string, size = 1) => new File([new Uint8Array(size)], name);
const sizedFile = (name: string, size: number) => {
  const entry = file(name);
  Object.defineProperty(entry, 'size', { value: size });
  return entry;
};
const pcdFile: ImportedMapFile = {
  fileName: 'office.pcd',
  bounds: { min: [0, 0, 0], max: [0, 0, 0] },
  cloud: { frameId: 'local_map', pointCount: 1, positions: new Float32Array(3) },
};
const tomogramFile: ImportedMapFile = {
  fileName: 'floor.pickle',
  bounds: { min: [-1, 3, 2], max: [1, 3, 2] },
  cloud: { frameId: 'local_map', pointCount: 2, positions: Float32Array.of(-1, 3, 2, 1, 3, 2) },
};
const emit = (files: LocalMapFiles) => new MessageEvent('message', { data: { files } });

describe('local map source', () => {
  it('matches the exact NFC stem with case-insensitive final extensions in either order', async () => {
    const { source, workers } = workerHarness();
    const pickle = file('caf\u00e9.v2.PICKLE');
    const pcd = file('cafe\u0301.v2.PcD');
    const subscription = vi.fn();
    source.subscribe(subscription);
    expect(source.getSnapshot()).toBe(source.getSnapshot());
    const promise = source.load([pickle, pcd]);
    expect(source.getSnapshot()).toEqual({ status: 'loading' });
    expect(workers[0].postMessage).toHaveBeenCalledWith({ pcd, tomogram: pickle });
    workers[0].onmessage!(emit({
      pcd: { ...pcdFile, fileName: pcd.name }, tomogram: { ...tomogramFile, fileName: pickle.name },
    }));
    await expect(promise).resolves.toBe(true);
    expect(source.getSnapshot()).toMatchObject({ status: 'ready', map: { name: 'café.v2' } });
    expect(subscription).toHaveBeenCalledTimes(2);
    expect(workers[0].terminate).toHaveBeenCalledOnce();
  });

  it.each([
    [['office.pcd', 'Office.pickle'], /office\.pcd.*Office\.pickle/],
    [['x.pcd', 'y.pcd'], /各.*一份/],
    [[ '.pcd'], /文件名/],
    [['a.png'], /扩展名/],
    [['x.pcd', 'x.pickle', 'y.pcd'], /最多/],
  ])('rejects invalid selections %j before creating a worker', async (names, message) => {
    const { source, workers } = workerHarness();
    await expect(source.load(names.map(name => file(name)))).resolves.toBe(false);
    expect(source.getSnapshot()).toMatchObject({ status: 'error', error: expect.stringMatching(message) });
    expect(workers).toHaveLength(0);
  });

  it('rejects empty and oversized files before creating a worker, and accepts files up to the limits', async () => {
    const { source, workers } = workerHarness();
    await expect(source.load([file('empty.pcd', 0)])).resolves.toBe(false);
    expect(source.getSnapshot().error).toContain('空文件');

    const oversizedPickle = sizedFile('too-big.pickle', MAP_IMPORT_LIMITS.pickleBytes + 1);
    await expect(source.load([oversizedPickle])).resolves.toBe(false);
    expect(source.getSnapshot().error).toContain(formatMapByteLimit(MAP_IMPORT_LIMITS.pickleBytes));

    const oversizedPcd = sizedFile('too-big.pcd', MAP_IMPORT_LIMITS.pcdBytes + 1);
    await expect(source.load([oversizedPcd])).resolves.toBe(false);
    expect(source.getSnapshot().error).toContain(formatMapByteLimit(MAP_IMPORT_LIMITS.pcdBytes));
    expect(workers).toHaveLength(0);

    const largePickle = sizedFile('large-scene.pickle', 100 * 1024 * 1024);
    const largePcd = sizedFile('large-scene.pcd', 300 * 1024 * 1024);
    const loadingLarge = source.load([largePickle, largePcd]);
    expect(workers).toHaveLength(1);
    expect(workers[0].postMessage).toHaveBeenCalledWith({ pcd: largePcd, tomogram: largePickle });
    workers[0].onmessage!(emit({ pcd: pcdFile, tomogram: tomogramFile }));
    await expect(loadingLarge).resolves.toBe(true);

    const exactPickle = sizedFile('campus.pickle', MAP_IMPORT_LIMITS.pickleBytes);
    const exactPcd = sizedFile('campus.pcd', MAP_IMPORT_LIMITS.pcdBytes);
    const loading = source.load([exactPickle, exactPcd]);
    expect(workers).toHaveLength(2);
    expect(workers[1].postMessage).toHaveBeenCalledWith({ pcd: exactPcd, tomogram: exactPickle });
    workers[1].onmessage!(emit({ pcd: pcdFile, tomogram: tomogramFile }));
    await expect(loading).resolves.toBe(true);
  });

  it('keeps the successful map and reports filename and memory hint on worker crash', async () => {
    const { source, workers } = workerHarness();
    const initial = source.load([file('office.pcd')]);
    workers[0].onmessage!(emit({ pcd: pcdFile }));
    await expect(initial).resolves.toBe(true);
    const map = source.getSnapshot().map;

    const crashing = source.overlay(file('huge-scene.pickle'));
    workers[1].onerror!(new ErrorEvent('error'));
    await expect(crashing).resolves.toBeUndefined();
    expect(source.getSnapshot()).toMatchObject({ status: 'error', map });
    expect(source.getSnapshot().error).toContain('huge-scene.pickle');
    expect(source.getSnapshot().error).toContain('内存不足');
  });

  it('keeps the successful map on empty selection, malformed selection, or worker error', async () => {
    const { source, workers } = workerHarness();
    const initial = source.load([file('office.pcd')]);
    workers[0].onmessage!(emit({ pcd: pcdFile }));
    await expect(initial).resolves.toBe(true);
    const ready = source.getSnapshot();
    const map = ready.map;
    await expect(source.load([])).resolves.toBe(false);
    expect(source.getSnapshot()).toBe(ready);
    await expect(source.load([file('office.gif')])).resolves.toBe(false);
    expect(source.getSnapshot().map).toBe(map);
    const bad = source.overlay(file('broken.pickle'));
    expect(source.getSnapshot().map).toBe(map);
    workers[1].onmessage!(new MessageEvent('message', { data: { error: '损坏的 PCT' } }));
    await expect(bad).resolves.toBeUndefined();
    expect(source.getSnapshot()).toEqual({ status: 'error', map, error: '损坏的 PCT' });
  });

  it.each([
    ['pcd', 'tomogram', pcdFile, tomogramFile],
    ['tomogram', 'pcd', tomogramFile, pcdFile],
  ] as const)('overlays a differently named %s/%s pair without reparsing the retained file', async (first, second, base, other) => {
    const { source, workers } = workerHarness();
    const initial = source.load([file(base.fileName)]);
    workers[0].onmessage!(emit(first === 'pcd' ? { pcd: base } : { tomogram: base }));
    await initial;

    const overlay = file(other.fileName);
    const applied = source.overlay(overlay);
    expect(workers[1].postMessage.mock.calls[0][0]).toEqual({ [second]: overlay });
    workers[1].onmessage!(emit(second === 'pcd' ? { pcd: other } : { tomogram: other }));
    await expect(applied).resolves.toBe(second);
    expect(source.getSnapshot()).toMatchObject({
      status: 'ready',
      map: { name: 'office + floor', bounds: { min: [-1, 0, 0], max: [1, 3, 2] } },
    });
    expect(source.getSnapshot().map?.[first]).toBe(base);
    expect(source.getSnapshot().map?.[second]).toBe(other);

    const replacement: ImportedMapFile = { ...other, fileName: `new-${other.fileName}`, bounds: base.bounds };
    const updated = source.overlay(file(replacement.fileName));
    workers[2].onmessage!(emit(second === 'pcd' ? { pcd: replacement } : { tomogram: replacement }));
    await updated;
    expect(source.getSnapshot().map?.[first]).toBe(base);
    expect(source.getSnapshot().map?.[second]).toBe(replacement);
    expect(source.getSnapshot().map?.bounds).toEqual(base.bounds);
  });

  it('cancels superseded workers and ignores their late result', async () => {
    const { source, workers } = workerHarness();
    const first = source.load([file('old.pcd')]);
    const stale = workers[0].onmessage!;
    const second = source.load([file('office.pcd')]);
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    await expect(first).resolves.toBe(false);
    stale(emit({ pcd: { ...pcdFile, fileName: 'old.pcd' } }));
    expect(source.getSnapshot().status).toBe('loading');
    workers[1].onmessage!(emit({ pcd: pcdFile }));
    await expect(second).resolves.toBe(true);
    const map = source.getSnapshot().map;
    expect(map?.pcd).toBe(pcdFile);

    const third = source.overlay(file('office.pickle'));
    source.cancel();
    expect(workers[2].terminate).toHaveBeenCalledOnce();
    await expect(third).resolves.toBeUndefined();
    expect(source.getSnapshot()).toEqual({ status: 'ready', map });
  });

  it('releases the current geometry and worker when disposed', async () => {
    const { source, workers } = workerHarness();
    const initial = source.load([file('office.pcd')]);
    workers[0].onmessage!(emit({ pcd: pcdFile }));
    await initial;
    const pending = source.load([file('office.pickle')]);
    source.dispose();
    await expect(pending).resolves.toBe(false);
    expect(workers[1].terminate).toHaveBeenCalledOnce();
    expect(source.getSnapshot()).toEqual({ status: 'idle' });
  });

  it('loads and clears individual navigation base map layers without requiring matching filenames', async () => {
    const { source, workers } = workerHarness();
    const pcdLoad = source.loadSingleLayer('pcd', file('map.pcd'));
    workers[0].onmessage!(emit({ pcd: pcdFile }));
    await expect(pcdLoad).resolves.toBe(true);

    const tomoLoad = source.loadSingleLayer('tomogram', file('office_tomo.pickle'));
    workers[1].onmessage!(emit({ tomogram: tomogramFile }));
    await expect(tomoLoad).resolves.toBe(true);
    expect(source.getSnapshot().map).toMatchObject({ pcd: pcdFile, tomogram: tomogramFile });

    await expect(source.loadSingleLayer('pcd', file('wrong.pickle'))).resolves.toBe(false);
    expect(source.getSnapshot()).toMatchObject({
      status: 'error',
      error: expect.stringContaining('.pcd'),
      map: { pcd: pcdFile, tomogram: tomogramFile },
    });

    source.clearLayer('pcd');
    expect(source.getSnapshot()).toMatchObject({ status: 'ready', map: { tomogram: tomogramFile } });
    source.clearLayer('tomogram');
    expect(source.getSnapshot()).toEqual({ status: 'idle' });
  });
});
