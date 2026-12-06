import { describe, expect, it, vi } from 'vitest';
import { LocalMapSource } from './localMapSource';
import type { LocalMap, MapWorkerRequest, MapWorkerResponse } from './mapImportTypes';

function workerHarness() {
  const workers: Array<{
    postMessage: ReturnType<typeof vi.fn<(request: MapWorkerRequest) => void>>;
    terminate: ReturnType<typeof vi.fn<() => void>>;
    onmessage: ((event: MessageEvent<MapWorkerResponse>) => void) | null;
  }> = [];
  const source = new LocalMapSource(() => {
    const worker = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null };
    workers.push(worker);
    return worker as unknown as Worker;
  });
  return { source, workers };
}

const file = (name: string, size = 1) => new File([new Uint8Array(size)], name);
const map: LocalMap = {
  name: 'office',
  bounds: { min: [0, 0, 0], max: [0, 0, 0] },
  pcd: { frameId: 'local_map', pointCount: 1, positions: new Float32Array(3) },
};
const emit = (map: LocalMap) => new MessageEvent('message', { data: { map } });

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
    expect(workers[0].postMessage).toHaveBeenCalledWith({ name: 'café.v2', pcd, tomogram: pickle });
    workers[0].onmessage!(emit({ ...map, name: 'café.v2' }));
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

  it('rejects empty and oversized files before creating a worker', async () => {
    const { source, workers } = workerHarness();
    await expect(source.load([file('empty.pcd', 0)])).resolves.toBe(false);
    expect(source.getSnapshot().error).toContain('空文件');
    const oversized = file('too-big.pickle');
    Object.defineProperty(oversized, 'size', { value: 64 * 1024 * 1024 + 1 });
    await expect(source.load([oversized])).resolves.toBe(false);
    expect(source.getSnapshot().error).toContain('64 MiB');
    expect(workers).toHaveLength(0);
  });

  it('keeps the successful map on empty selection, malformed selection, or worker error', async () => {
    const { source, workers } = workerHarness();
    const initial = source.load([file('office.pcd')]);
    workers[0].onmessage!(emit(map));
    await expect(initial).resolves.toBe(true);
    const ready = source.getSnapshot();
    await expect(source.load([])).resolves.toBe(false);
    expect(source.getSnapshot()).toBe(ready);
    await expect(source.load([file('office.gif')])).resolves.toBe(false);
    expect(source.getSnapshot().map).toBe(map);
    const bad = source.load([file('office.pcd'), file('office.pickle')]);
    expect(source.getSnapshot().map).toBe(map);
    workers[1].onmessage!(new MessageEvent('message', { data: { error: '损坏的 PCT' } }));
    await expect(bad).resolves.toBe(false);
    expect(source.getSnapshot()).toEqual({ status: 'error', map, error: '损坏的 PCT' });
  });

  it('cancels superseded workers and ignores their late result', async () => {
    const { source, workers } = workerHarness();
    const first = source.load([file('old.pcd')]);
    const stale = workers[0].onmessage!;
    const second = source.load([file('office.pcd')]);
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    await expect(first).resolves.toBe(false);
    stale(emit({ ...map, name: 'old' }));
    expect(source.getSnapshot().status).toBe('loading');
    workers[1].onmessage!(emit(map));
    await expect(second).resolves.toBe(true);
    expect(source.getSnapshot().map).toBe(map);

    const third = source.load([file('office.pickle')]);
    source.cancel();
    expect(workers[2].terminate).toHaveBeenCalledOnce();
    await expect(third).resolves.toBe(false);
    expect(source.getSnapshot()).toEqual({ status: 'ready', map });
  });

  it('releases the current geometry and worker when disposed', async () => {
    const { source, workers } = workerHarness();
    const initial = source.load([file('office.pcd')]);
    workers[0].onmessage!(emit(map));
    await initial;
    const pending = source.load([file('office.pickle')]);
    source.dispose();
    await expect(pending).resolves.toBe(false);
    expect(workers[1].terminate).toHaveBeenCalledOnce();
    expect(source.getSnapshot()).toEqual({ status: 'idle' });
  });
});
