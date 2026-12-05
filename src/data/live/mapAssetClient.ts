import type { PointCloudData, TomogramSliceMeta, TopicMeta } from '@/data/contracts';

const MAP_PATH = '/api/a2w/map';
const MAX_POINTS = 1_000_000;
const MAX_MANIFEST_BYTES = 1_048_576;
const STRIDE = 16;
const MAP_KINDS = ['pcd', 'tomogram'] as const;
type MapKind = (typeof MAP_KINDS)[number];

interface MapDescriptor {
  name: string;
  pointCount: number;
  scalarKind: 'intensity' | 'height' | 'cost';
  scalarRange: readonly [number, number];
  slices?: readonly TomogramSliceMeta[];
}

interface MapAssets {
  version: string;
  clouds: Readonly<Record<string, PointCloudData>>;
  topics: readonly TopicMeta[];
}

class SnapshotChanged extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function count(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

function isRange(value: unknown): value is [number, number] {
  return Array.isArray(value) && value.length === 2 && value.every(Number.isFinite) && value[0] <= value[1];
}

function isVector(value: unknown): value is [number, number, number] {
  return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
}

function isBounds(value: unknown): boolean {
  if (!Array.isArray(value) || value.length !== 2) return false;
  const [lower, upper]: unknown[] = value;
  return isVector(lower) && isVector(upper) && lower.every((axis, index) => axis <= upper[index]);
}

function parseSlices(value: unknown, pointCount: number): TomogramSliceMeta[] {
  if (!Array.isArray(value) || value.length > 4096) throw new Error('层析地图切片数无效');
  let end = 0;
  let previousIndex = -1;
  const slices = value.map((slice: unknown) => {
    if (!isRecord(slice) || !count(slice.index, previousIndex + 1, 4095) ||
        slice.start !== end || !count(slice.count, 1, pointCount - end) ||
        !isRange(slice.heightRange)) {
      throw new Error('层析地图切片范围无效');
    }
    end += slice.count;
    previousIndex = slice.index;
    return { index: slice.index, start: slice.start, count: slice.count, heightRange: slice.heightRange };
  });
  if (end !== pointCount) throw new Error('层析地图切片未覆盖全部点');
  return slices;
}

function parseDescriptor(value: unknown, kind: MapKind): MapDescriptor | null {
  if (value === null) return null;
  if (!isRecord(value) || typeof value.name !== 'string' || !/^[a-zA-Z0-9_.-]{1,136}$/.test(value.name) ||
      value.frameId !== 'map' || !count(value.pointCount, 1, MAX_POINTS) ||
      !count(value.originalCount, value.pointCount, Number.MAX_SAFE_INTEGER) || !isRange(value.scalarRange) ||
      !isBounds(value.bounds)) {
    throw new Error('A2W 地图元数据无效');
  }
  const { name, pointCount, scalarKind, scalarRange } = value;
  if (kind === 'tomogram') {
    if (scalarKind !== 'cost' || typeof value.resolution !== 'number' || !Number.isFinite(value.resolution) ||
        value.resolution <= 0) throw new Error('层析地图代价或分辨率元数据无效');
    return { name, pointCount, scalarKind, scalarRange, slices: parseSlices(value.slices, pointCount) };
  }
  if (scalarKind !== 'intensity' && scalarKind !== 'height') throw new Error('PCD 地图标量类型无效');
  return { name, pointCount, scalarKind, scalarRange };
}

async function fetchMap(path: string, mime: string, signal: AbortSignal, fetcher: typeof fetch) {
  const response = await fetcher(path, { signal, cache: 'no-store', credentials: 'same-origin', redirect: 'error' });
  if (response.status === 401 || response.status === 403) throw new Error('地图服务认证失败');
  if (!response.ok) throw new Error(`地图服务 HTTP ${response.status}`);
  if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== mime) {
    throw new Error('地图服务响应格式无效');
  }
  return response;
}

async function readBounded(response: Response, maxBytes: number, expected?: number) {
  const body = response.body;
  const declared = response.headers.get('content-length');
  if (!body || (declared !== null && Number(declared) > maxBytes)) {
    await body?.cancel();
    throw new Error('地图响应体超过尺寸限制或为空');
  }
  const reader = body.getReader();
  const data = new Uint8Array(maxBytes);
  let written = 0;
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      if (result.value.byteLength > maxBytes - written) {
        await reader.cancel();
        throw new Error('地图响应体超过尺寸限制');
      }
      data.set(result.value, written);
      written += result.value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  if (expected !== undefined && written !== expected) throw new Error('地图二进制尺寸不匹配');
  return data.subarray(0, written);
}

function parseCloud(bytes: Uint8Array, descriptor: MapDescriptor): PointCloudData {
  const { pointCount, scalarKind, scalarRange, slices } = descriptor;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const positions = new Float32Array(pointCount * 3);
  const scalars = new Float32Array(pointCount);
  for (let i = 0; i < pointCount; i += 1) {
    const offset = i * STRIDE;
    const x = view.getFloat32(offset, true);
    const y = view.getFloat32(offset + 4, true);
    const z = view.getFloat32(offset + 8, true);
    const scalar = view.getFloat32(offset + 12, true);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(scalar)) {
      throw new Error('地图二进制包含非有限值');
    }
    positions[3 * i] = x;
    positions[3 * i + 1] = y;
    positions[3 * i + 2] = z;
    scalars[i] = scalar;
  }
  return { frameId: 'map', pointCount, positions, scalars, scalarKind, scalarRange, slices };
}

async function loadSnapshot(signal: AbortSignal, fetcher: typeof fetch): Promise<MapAssets> {
  const response = await fetchMap(MAP_PATH, 'application/json', signal, fetcher);
  const manifest: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true })
    .decode(await readBounded(response, MAX_MANIFEST_BYTES)));
  if (!isRecord(manifest) || typeof manifest.version !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(manifest.version)) {
    throw new Error('A2W 地图版本无效');
  }

  const { version, navigationTomogram } = manifest;
  const results = await Promise.all(MAP_KINDS.map(async (kind) => {
    const topic: TopicMeta = {
      name: `asset://${kind}`, messageType: 'sensor_msgs/msg/PointCloud2', hz: 0, frameId: 'map',
      status: 'no_data', note: kind === 'pcd' ? '侧车未指定 PCD 地图' : '侧车未指定层析地图',
    };
    try {
      const descriptor = parseDescriptor(manifest[kind], kind);
      if (!descriptor) return { topic };
      const asset = await fetchMap(`${MAP_PATH}/${kind}`, 'application/octet-stream', signal, fetcher);
      if (asset.headers.get('X-A2W-Map-Version') !== version) {
        await asset.body?.cancel();
        throw new SnapshotChanged('地图清单与二进制版本不一致');
      }
      const size = descriptor.pointCount * STRIDE;
      const cloud = parseCloud(await readBounded(asset, size, size), descriptor);
      let provenance = '地图来源未验证';
      if (kind === 'tomogram' && typeof navigationTomogram === 'string' &&
          /^[a-zA-Z0-9_.-]{1,136}$/.test(navigationTomogram)) {
        if (navigationTomogram === descriptor.name) {
          provenance = '导航地图名一致，坐标配对需核实';
        } else {
          topic.warning = `与导航地图 ${navigationTomogram} 不一致`;
          provenance = topic.warning;
        }
      }
      topic.status = 'active';
      topic.note = `${descriptor.name} · ${provenance}`;
      return { topic, cloud };
    } catch (error) {
      if (signal.aborted || error instanceof SnapshotChanged) throw error;
      topic.note = error instanceof Error ? error.message : '地图加载失败';
      return { topic };
    }
  }));
  const clouds: Record<string, PointCloudData> = {};
  for (const { topic, cloud } of results) if (cloud) clouds[topic.name] = cloud;
  return { version, clouds, topics: results.map(({ topic }) => topic) };
}

export async function loadMapAssets(signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<MapAssets> {
  try {
    return await loadSnapshot(signal, fetcher);
  } catch (error) {
    if (!(error instanceof SnapshotChanged) || signal.aborted) throw error;
    return loadSnapshot(signal, fetcher);
  }
}
