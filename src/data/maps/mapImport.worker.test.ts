// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatMapByteLimit, MAP_IMPORT_LIMITS } from '@/config/mapImportConfig';
import type { MapWorkerRequest, MapWorkerResponse } from './mapImportTypes';

async function loadWorkerHandler() {
  vi.resetModules();
  const postMessage = vi.fn<(value: MapWorkerResponse, buffers?: Transferable[]) => void>();
  const scope = globalThis as unknown as {
    onmessage: ((event: MessageEvent<MapWorkerRequest>) => Promise<void>) | null;
    postMessage: typeof postMessage;
  };
  scope.onmessage = null;
  scope.postMessage = postMessage;
  await import('./mapImport.worker');
  return { onmessage: scope.onmessage!, postMessage };
}

describe('mapImport.worker', () => {
  afterEach(() => {
    const scope = globalThis as unknown as { onmessage?: unknown; postMessage?: unknown };
    delete scope.onmessage;
    delete scope.postMessage;
  });

  it('rejects oversized pickle files before calling arrayBuffer()', async () => {
    const { onmessage, postMessage } = await loadWorkerHandler();
    const arrayBuffer = vi.fn();
    const oversized = {
      name: 'huge.pickle',
      size: MAP_IMPORT_LIMITS.pickleBytes + 1,
      arrayBuffer,
    } as unknown as File;

    await onmessage({ data: { tomogram: oversized } } as MessageEvent<MapWorkerRequest>);
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledWith({
      error: `「huge.pickle」：PCT pickle 文件超过 ${formatMapByteLimit(MAP_IMPORT_LIMITS.pickleBytes)} 上限。`,
    });
  });

  it('maps RangeError and NotReadableError to clear Chinese worker errors', async () => {
    const { onmessage, postMessage } = await loadWorkerHandler();

    const oomFile = {
      name: 'oom.pickle',
      size: 1024,
      arrayBuffer: vi.fn().mockRejectedValue(new RangeError('Array buffer allocation failed')),
    } as unknown as File;
    await onmessage({ data: { tomogram: oomFile } } as MessageEvent<MapWorkerRequest>);
    expect(postMessage).toHaveBeenLastCalledWith({
      error: '「oom.pickle」：浏览器内存不足，无法分配该地图所需的解析缓冲。',
    });

    const unreadableFile = {
      name: 'locked.pickle',
      size: 1024,
      arrayBuffer: vi.fn().mockRejectedValue(new DOMException('cannot read', 'NotReadableError')),
    } as unknown as File;
    await onmessage({ data: { tomogram: unreadableFile } } as MessageEvent<MapWorkerRequest>);
    expect(postMessage).toHaveBeenLastCalledWith({
      error: '「locked.pickle」：无法读取本地地图文件，请确认文件存在且未被占用。',
    });
  });
});
