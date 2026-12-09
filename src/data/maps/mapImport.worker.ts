import { formatMapByteLimit, MAP_IMPORT_LIMITS } from '@/config/mapImportConfig';
import type { ImportedMapFile, ImportedMapLayer, LocalMapFiles, MapWorkerRequest, MapWorkerResponse } from './mapImportTypes';
import { readPcd } from './pcd';
import { readTomogram } from './tomogram';

function describeWorkerError(error: unknown): string {
  if (error instanceof RangeError) return '浏览器内存不足，无法分配该地图所需的解析缓冲。';
  if (error instanceof DOMException && error.name === 'NotReadableError') return '无法读取本地地图文件，请确认文件存在且未被占用。';
  return error instanceof Error ? error.message : '无法解析地图。';
}

const workerScope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<MapWorkerRequest>) => void) | null;
  postMessage: (value: MapWorkerResponse, buffers?: Transferable[]) => void;
};

workerScope.onmessage = async ({ data }) => {
  let currentFile: File | undefined;
  try {
    const { pcd, tomogram } = data;
    const buffers: Transferable[] = [];

    const readLayer = async (file: File, read: (file: File) => Promise<ImportedMapLayer>): Promise<ImportedMapFile> => {
      currentFile = file;
      const layer = await read(file);
      buffers.push(layer.cloud.positions.buffer as ArrayBuffer);
      if (layer.cloud.scalars) buffers.push(layer.cloud.scalars.buffer as ArrayBuffer);
      return { ...layer, fileName: file.name };
    };
    const readPickle = (file: File) => readLayer(file, async (input) => {
      if (input.size > MAP_IMPORT_LIMITS.pickleBytes) {
        throw new Error(`PCT pickle 文件超过 ${formatMapByteLimit(MAP_IMPORT_LIMITS.pickleBytes)} 上限。`);
      }
      return readTomogram(new Uint8Array(await input.arrayBuffer()));
    });
    const files: LocalMapFiles = pcd
      ? { pcd: await readLayer(pcd, readPcd), tomogram: tomogram && await readPickle(tomogram) }
      : { tomogram: await readPickle(tomogram) };
    workerScope.postMessage({ files }, buffers);
  } catch (error) {
    const message = describeWorkerError(error);
    workerScope.postMessage({ error: currentFile ? `「${currentFile.name}」：${message}` : message });
  }
};
