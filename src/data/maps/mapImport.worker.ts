import type { LocalMapBounds, MapWorkerRequest, MapWorkerResponse } from './mapImportTypes';
import { mergeBounds } from './mapGeometry';
import { readPcd } from './pcd';
import { readTomogram } from './tomogram';
import type { PointCloudData } from '../contracts';

const workerScope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<MapWorkerRequest>) => void) | null;
  postMessage: (value: MapWorkerResponse, buffers?: Transferable[]) => void;
};

workerScope.onmessage = async ({ data }) => {
  let currentFile: File | undefined;
  try {
    const { name, pcd, tomogram } = data;
    const buffers: Transferable[] = [];
    let bounds: LocalMapBounds | undefined;

    const addLayer = (layer: { cloud: PointCloudData; bounds: LocalMapBounds }) => {
      buffers.push(layer.cloud.positions.buffer as ArrayBuffer);
      if (layer.cloud.scalars) buffers.push(layer.cloud.scalars.buffer as ArrayBuffer);
      bounds = bounds ? mergeBounds(bounds, layer.bounds) : layer.bounds;
      return layer.cloud;
    };

    currentFile = pcd;
    const pcdCloud = pcd && addLayer(await readPcd(pcd));
    currentFile = tomogram;
    const tomogramCloud = tomogram && addLayer(readTomogram(new Uint8Array(await tomogram.arrayBuffer())));
    if (!bounds) throw new Error('没有可显示的地图图层。');
    workerScope.postMessage({
      map: { name, bounds, ...(pcdCloud && { pcd: pcdCloud }), ...(tomogramCloud && { tomogram: tomogramCloud }) },
    }, buffers);
  } catch (error) {
    const message = error instanceof Error ? error.message : '无法解析地图。';
    workerScope.postMessage({ error: currentFile ? `「${currentFile.name}」：${message}` : message });
  }
};
