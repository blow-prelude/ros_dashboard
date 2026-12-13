import { A2W_LIVE_CONFIG } from '@/config/unitreeA2wConfig';
import type { OccupancyGridData, PathData, PointCloudData, Quaternion, Ros2OdometryMessage, SceneMarker, TfEdge } from '@/data/contracts';
import { CdrReader } from './cdr';

const MAX_PATH_POINTS = 10_000;
const MAX_TF_FRAME_ID_BYTES = 256;
const MAX_RAW_PATH_POSES = 300_000;
const MAX_MARKER_POINTS = 100_000;
const MAX_MARKERS_PER_MESSAGE = 512;
const MAX_GRID_CELLS = 4_194_304;
const MAX_GRID_DIMENSION = 4096;
const MARKER_SHAPES: Readonly<Partial<Record<number, SceneMarker['shape']>>> = {
  2: 'sphere_list', 4: 'line_strip', 5: 'line_list', 7: 'sphere_list', 8: 'points',
};

export function stampNs(stamp: { sec: number; nanosec: number }): bigint {
  return BigInt(stamp.sec) * 1_000_000_000n + BigInt(stamp.nanosec);
}

export function decodeClock(payload: Uint8Array) {
  return { clock: new CdrReader(payload).stamp() };
}

function vector(reader: CdrReader): [number, number, number] {
  return [reader.f64(), reader.f64(), reader.f64()];
}

function xyz([x, y, z]: [number, number, number]) { return { x, y, z }; }

function quaternion(reader: CdrReader): Quaternion {
  return { x: reader.f64(), y: reader.f64(), z: reader.f64(), w: reader.f64() };
}

function normalize(q: Quaternion): Quaternion | undefined {
  const length = Math.hypot(q.x, q.y, q.z, q.w);
  if (!Number.isFinite(length) || length < 1e-9) return undefined;
  return { x: q.x / length, y: q.y / length, z: q.z / length, w: q.w / length };
}

export function yawFromQuaternion({ x, y, z, w }: Quaternion): number {
  return Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
}

function transform(reader: CdrReader, isStatic: boolean): TfEdge | undefined {
  const header = reader.header(MAX_TF_FRAME_ID_BYTES + 1);
  const childFrame = reader.string(MAX_TF_FRAME_ID_BYTES + 1);
  const translation = vector(reader);
  const rotation = normalize(quaternion(reader));
  const parentFrame = header.frame_id;
  if (!rotation || !translation.every(Number.isFinite) || !parentFrame || !childFrame || parentFrame === childFrame) {
    return undefined;
  }
  const [x, y, z] = translation;
  return { parentFrame, childFrame, x, y, z, rotation, yawRad: yawFromQuaternion(rotation), isStatic, stampNs: stampNs(header.stamp) };
}

export function decodeTf(payload: Uint8Array, isStatic: boolean): TfEdge[] {
  const reader = new CdrReader(payload);
  const count = reader.count(1024, 72);
  const edges: TfEdge[] = [];
  for (let i = 0; i < count; i++) {
    const edge = transform(reader, isStatic);
    if (edge) edges.push(edge);
  }
  return edges;
}

export function decodeOdometry(payload: Uint8Array): Ros2OdometryMessage {
  const reader = new CdrReader(payload);
  const header = reader.header();
  const child_frame_id = reader.string();
  const position = xyz(vector(reader));
  const orientation = quaternion(reader);
  reader.skip(36 * 8, 8);
  const linear = xyz(vector(reader));
  const angular = xyz(vector(reader));
  reader.skip(36 * 8, 8);
  if (![...Object.values(position), ...Object.values(linear), ...Object.values(angular)].every(Number.isFinite) ||
      !normalize(orientation) || !header.frame_id || !child_frame_id) {
    throw new Error('里程计姿态或速度无效');
  }
  const covariance = '[float64[36] · 已折叠摘要]';
  return { header, child_frame_id, pose: { pose: { position, orientation }, covariance }, twist: { twist: { linear, angular }, covariance } };
}

export function decodeTwistStamped(payload: Uint8Array) {
  const reader = new CdrReader(payload);
  const header = reader.header(MAX_TF_FRAME_ID_BYTES + 1);
  const linear = vector(reader);
  const angular = vector(reader);
  if (!header.frame_id || !linear.every(Number.isFinite) || !angular.every(Number.isFinite) || reader.remaining > 7) {
    throw new Error('速度反馈消息无效');
  }
  return { header, twist: { linear: xyz(linear), angular: xyz(angular) } };
}

interface CloudField { name: string; offset: number; datatype: number; count: number }

function readField(view: DataView, datatype: number, offset: number, little: boolean): number {
  switch (datatype) {
    case 1: return view.getInt8(offset);
    case 2: return view.getUint8(offset);
    case 3: return view.getInt16(offset, little);
    case 4: return view.getUint16(offset, little);
    case 5: return view.getInt32(offset, little);
    case 6: return view.getUint32(offset, little);
    case 7: return view.getFloat32(offset, little);
    case 8: return view.getFloat64(offset, little);
    default: throw new Error('PointCloud2 标量类型无效');
  }
}

export interface CloudDecodeBuffers {
  positions: Float32Array;
  scalars: Float32Array;
}

export function decodePointCloud(
  payload: Uint8Array,
  scalarKind: 'intensity' | 'cost' = 'intensity',
  buffers?: CloudDecodeBuffers,
) {
  const reader = new CdrReader(payload);
  const header = reader.header();
  const height = reader.u32();
  const width = reader.u32();
  const fields: CloudField[] = [];
  const fieldCount = reader.count(128, 14);
  for (let i = 0; i < fieldCount; i++) {
    fields.push({ name: reader.string(), offset: reader.u32(), datatype: reader.u8(), count: reader.u32() });
  }
  const is_bigendian = reader.bool();
  const point_step = reader.u32();
  const row_step = reader.u32();
  const data = reader.bytes(reader.count(A2W_LIVE_CONFIG.maxCloudBytes, 1));
  const is_dense = reader.bool();
  if (!header.frame_id || point_step === 0 || point_step * width > row_step || row_step * height !== data.length ||
    !Number.isSafeInteger(width * height) || width * height > A2W_LIVE_CONFIG.maxCloudBytes) {
    throw new Error('PointCloud2 行跨度或尺寸无效');
  }

  const scalar = fields.find(({ name }) => name === 'intensity');
  const coordinateFields = ['x', 'y', 'z'].map((name) => {
    const field = fields.find((item) => item.name === name);
    if (!field || (field.datatype !== 7 && field.datatype !== 8)) throw new Error(`PointCloud2 缺少浮点字段 ${name}`);
    return field;
  });
  const [x, y, z] = coordinateFields;
  for (const field of scalar ? [...coordinateFields, scalar] : coordinateFields) {
    const bytes = [0, 1, 1, 2, 2, 4, 4, 4, 8][field.datatype];
    if (!bytes || field.count !== 1 || field.offset + bytes > point_step ||
        fields.filter(({ name }) => name === field.name).length !== 1) {
      throw new Error('PointCloud2 字段范围无效');
    }
  }

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const total = width * height;
  const slots = Math.min(A2W_LIVE_CONFIG.maxCloudPoints, total);
  const capacity = Math.min(A2W_LIVE_CONFIG.maxCloudPoints, Math.max(slots, Math.ceil((buffers?.positions.length ?? 0) / 2)));
  const positions = buffers && buffers.positions.length >= slots * 3
    ? buffers.positions : new Float32Array(capacity * 3);
  const scalars = scalar ? (buffers && buffers.scalars.length >= slots
    ? buffers.scalars : new Float32Array(capacity)) : undefined;
  if (buffers) {
    buffers.positions = positions;
    if (scalars) buffers.scalars = scalars;
  }
  let pointCount = 0;
  let low = Infinity;
  let high = -Infinity;
  for (let i = 0; i < slots; i++) {
    const rawIndex = Math.floor(i * total / slots);
    const base = Math.floor(rawIndex / width) * row_step + (rawIndex % width) * point_step;
    const px = Math.fround(readField(view, x.datatype, base + x.offset, !is_bigendian));
    const py = Math.fround(readField(view, y.datatype, base + y.offset, !is_bigendian));
    const pz = Math.fround(readField(view, z.datatype, base + z.offset, !is_bigendian));
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) continue;
    if (scalar && scalars) {
      const value = Math.fround(readField(view, scalar.datatype, base + scalar.offset, !is_bigendian));
      if (!Number.isFinite(value)) continue;
      scalars[pointCount] = value;
      low = Math.min(low, value);
      high = Math.max(high, value);
    }
    const start = pointCount * 3;
    positions[start] = px;
    positions[start + 1] = py;
    positions[start + 2] = pz;
    pointCount++;
  }
  const cloud: PointCloudData = {
    frameId: header.frame_id, stampNs: stampNs(header.stamp), pointCount,
    positions: positions.subarray(0, pointCount * 3),
    ...(scalars && { scalars: scalars.subarray(0, pointCount), scalarKind }),
    ...(scalars && pointCount > 0 && { scalarRange: [low, high] as const }),
  };
  return {
    cloud, summary: { header, height, width, fields, is_bigendian, point_step, row_step, is_dense,
      data: `[uint8[${data.length}] · 已折叠摘要]`, displayed_point_count: pointCount },
  };
}

export function decodePath(payload: Uint8Array, simulationMaxPoints?: number) {
  const reader = new CdrReader(payload);
  const header = reader.header();
  const monotonicSuffix = simulationMaxPoints !== undefined;
  const count = reader.count(MAX_RAW_PATH_POSES, 66,
    monotonicSuffix ? `Path 位姿数量超过上限（${MAX_RAW_PATH_POSES}）` : undefined);
  const points: [number, number, number][] = [];
  const maxPoints = simulationMaxPoints ?? MAX_PATH_POINTS;
  let stride = monotonicSuffix ? 1 : Math.max(1, Math.ceil(count / maxPoints));
  let suffixStart = 0;
  let latestPoseStamp = 0n;
  for (let i = 0; i < count; i++) {
    const poseHeader = reader.header();
    const point = vector(reader);
    reader.skip(32, 8);
    if ((poseHeader.frame_id && poseHeader.frame_id !== header.frame_id) || !point.every(Number.isFinite)) {
      throw new Error('Path 位姿坐标系或位置无效');
    }
    if (monotonicSuffix) {
      const poseStamp = stampNs(poseHeader.stamp);
      if (poseStamp !== 0n) {
        if (poseStamp < latestPoseStamp) {
          points.length = 0;
          stride = 1;
          suffixStart = i;
        }
        latestPoseStamp = poseStamp;
      }
    }
    const offset = i - suffixStart;
    if (monotonicSuffix && offset % stride === 0 && points.length === maxPoints) {
      // Compact in place so the current suffix keeps its own display budget.
      const retained = Math.ceil(points.length / 2);
      for (let j = 1; j < retained; j++) points[j] = points[j * 2];
      points.length = retained;
      stride *= 2;
    }
    if (offset % stride === 0 || i === count - 1) {
      if (monotonicSuffix && points.length === maxPoints) points.pop();
      points.push(point);
    }
  }
  if (count > 0 && !header.frame_id) throw new Error('Path 缺少坐标系');
  const headerStamp = stampNs(header.stamp);
  const path: PathData = { frameId: header.frame_id, stampNs: headerStamp || latestPoseStamp, points };
  return { path, summary: { header, poses_count: count, poses: points.slice(0, 5).map(xyz) } };
}

function rotate([x, y, z]: readonly [number, number, number], q: Quaternion): [number, number, number] {
  const a = 2 * (q.y * z - q.z * y);
  const b = 2 * (q.z * x - q.x * z);
  const c = 2 * (q.x * y - q.y * x);
  return [x + q.w * a + q.y * c - q.z * b, y + q.w * b + q.z * a - q.x * c, z + q.w * c + q.x * b - q.y * a];
}
export { rotate };

export function decodeMarker(payload: Uint8Array) {
  const reader = new CdrReader(payload);
  const header = reader.header();
  const namespace = reader.string();
  const id = reader.i32();
  const type = reader.i32();
  const action = reader.i32();
  const summary = { header, namespace, id, type, action, points_count: 0 };
  if (action === 2 || action === 3) return { key: action === 3 ? undefined : `${namespace}/${id}`, clear: true, path: undefined, summary };
  if (type !== 4 || action !== 0) return { key: undefined, clear: false, path: undefined, summary };

  const origin = vector(reader);
  const rotation = normalize(quaternion(reader));
  reader.skip(24, 8); // scale
  reader.skip(16, 4); // base color
  const lifetime = reader.stamp();
  reader.bool(); // frame_locked
  const count = reader.count(MAX_MARKER_POINTS, 24);
  summary.points_count = count;
  const key = `${namespace}/${id}`;
  if (count === 0) return { key, clear: true, path: undefined, summary };
  if (!header.frame_id || !rotation || !origin.every(Number.isFinite)) throw new Error('Marker 位姿无效');

  const points: [number, number, number][] = [];
  for (let i = 0; i < count; i++) {
    const [x, y, z] = rotate(vector(reader), rotation);
    const point: [number, number, number] = [x + origin[0], y + origin[1], z + origin[2]];
    if (!point.every(Number.isFinite)) throw new Error('Marker 坐标无效');
    points.push(point);
  }
  const colorsCount = reader.count(MAX_MARKER_POINTS, 16);
  const colors = colorsCount === count ? new Float32Array(count * 3) : undefined;
  let validColors = true;
  for (let i = 0; i < colorsCount; i++) {
    for (let j = 0; j < 4; j++) {
      const value = reader.f32();
      if (!Number.isFinite(value)) validColors = false;
      if (colors && j !== 3) colors[i * 3 + j] = Math.max(0, Math.min(1, value));
    }
  }
  const path: PathData = {
    frameId: header.frame_id, stampNs: stampNs(header.stamp), points,
    ...(colors && validColors && { colors }),
  };
  return { key, clear: false, path, summary, lifetimeMs: Number(stampNs(lifetime)) / 1e6 };
}

export function decodeAlignment(payload: Uint8Array) {
  const reader = new CdrReader(payload);
  const session = reader.string();
  const mapId = reader.string();
  const generation = reader.u64();
  const revision = reader.u64();
  const sequence = reader.u64();
  const state = reader.u8();
  const publishedAt = reader.stamp();
  reader.stamp(); // matched_scan_stamp
  const validityMs = Number(stampNs(reader.stamp())) / 1e6;
  const heartbeatMs = Number(stampNs(reader.stamp())) / 1e6;
  const edge = transform(reader, false);
  if (!session || state < 1 || state > 5 || heartbeatMs <= 0 || validityMs < 0) {
    throw new Error('重定位状态无效');
  }
  return { session, mapId, generation, revision, sequence, state, validityMs, heartbeatMs, publishedAt, edge };
}

function readSceneMarker(reader: CdrReader, remainingPoints: number, embeddedAssets: boolean) {
  const header = reader.header();
  const ns = reader.string();
  const id = reader.i32();
  const type = reader.i32();
  const action = reader.i32();
  const origin = vector(reader);
  const rotation = normalize(quaternion(reader));
  const scale = vector(reader);
  const color = [reader.f32(), reader.f32(), reader.f32(), reader.f32()] as const;
  const lifetime = reader.stamp();
  const frame_locked = reader.bool();
  const isSingleSphere = type === 2;
  const shape = MARKER_SHAPES[type];
  const pointsCount = reader.count(MAX_MARKER_POINTS, 24);
  const points: [number, number, number][] = [];
  const canDraw = action === 0 && shape !== undefined && (isSingleSphere || pointsCount > 0);
  if (canDraw) {
    if ((isSingleSphere ? 1 : pointsCount) > remainingPoints || !header.frame_id || !rotation ||
      !origin.every(Number.isFinite) || !scale.every((value) => Number.isFinite(value) && value >= 0) ||
      !color.every(Number.isFinite) || lifetime.sec < 0 || (shape === 'line_list' && pointsCount % 2 !== 0)) {
      throw new Error('Marker 位置、样式或点数量无效');
    }
    if (isSingleSphere) {
      points.push(origin);
      if (pointsCount > 0) reader.skip(pointsCount * 24, 8);
    } else {
      for (let i = 0; i < pointsCount; i++) {
        const [x, y, z] = rotate(vector(reader), rotation);
        const point: [number, number, number] = [x + origin[0], y + origin[1], z + origin[2]];
        if (!point.every(Number.isFinite)) throw new Error('Marker 坐标无效');
        points.push(point);
      }
    }
  } else if (pointsCount > 0) {
    reader.skip(pointsCount * 24, 8);
  }
  const colorsCount = reader.count(MAX_MARKER_POINTS, 16);
  if (colorsCount > 0) reader.skip(colorsCount * 16, 4);
  if (embeddedAssets) {
    reader.string(); // texture_resource
    reader.header(); // CompressedImage header
    reader.string(); // CompressedImage format
    reader.skip(reader.count(A2W_LIVE_CONFIG.maxCloudBytes, 1)); // CompressedImage data
    const uvCount = reader.count(MAX_MARKER_POINTS, 8);
    if (uvCount > 0) reader.skip(uvCount * 8, 4);
  }
  const text = reader.string();
  reader.string(); // mesh_resource
  if (embeddedAssets) {
    reader.string(); // MeshFile filename
    reader.skip(reader.count(A2W_LIVE_CONFIG.maxCloudBytes, 1)); // MeshFile data
  }
  reader.bool(); // mesh_use_embedded_materials
  const key = `${ns}/${id}`;
  const stamp = stampNs(header.stamp);
  const marker: SceneMarker | undefined = canDraw ? {
    id: key, frameId: header.frame_id, stampNs: stamp === 0n ? undefined : stamp,
    ...(frame_locked && { frameLocked: true }),
    shape, points, color, scale,
  } : undefined;
  return {
    key, ns, action, stamp, marker, lifetimeNs: stampNs(lifetime), unsupported: action === 0 && shape === undefined,
    summary: { header, ns, id, type, action, scale: xyz(scale), color, lifetime, frame_locked,
      points_count: pointsCount, colors_count: colorsCount, text: text.slice(0, 512) },
  };
}

function readSceneMarkers(payload: Uint8Array, array: boolean, embeddedAssets: boolean) {
  const reader = new CdrReader(payload);
  const count = array ? reader.count(MAX_MARKERS_PER_MESSAGE, 100) : 1;
  const updates: ReturnType<typeof readSceneMarker>[] = [];
  let remainingPoints = MAX_MARKER_POINTS;
  for (let i = 0; i < count; i++) {
    const update = readSceneMarker(reader, remainingPoints, embeddedAssets);
    updates.push(update);
    remainingPoints -= update.marker?.points.length ?? 0;
  }
  if (reader.remaining > 3) throw new Error('Marker 消息包含与定义不符的字段');
  const summary = array ? { markers_count: count, markers: updates.slice(0, 8).map(({ summary }) => summary) } : updates[0].summary;
  return { updates, summary };
}

export function decodeSceneMarkers(payload: Uint8Array, array: boolean, schema?: string) {
  if (schema) return readSceneMarkers(payload, array, schema.includes('texture_resource'));
  try {
    return readSceneMarkers(payload, array, false);
  } catch {
    return readSceneMarkers(payload, array, true);
  }
}

export function decodeLaserScan(payload: Uint8Array) {
  const reader = new CdrReader(payload);
  const header = reader.header();
  const angle_min = reader.f32();
  const angle_max = reader.f32();
  const angle_increment = reader.f32();
  const time_increment = reader.f32();
  const scan_time = reader.f32();
  const range_min = reader.f32();
  const range_max = reader.f32();
  if (!header.frame_id || ![angle_min, angle_max, angle_increment, time_increment, scan_time, range_min, range_max].every(Number.isFinite) ||
    range_min < 0 || range_max < range_min) throw new Error('LaserScan 角度或距离范围无效');

  const count = reader.count(A2W_LIVE_CONFIG.maxCloudPoints, 4);
  const positions = new Float32Array(count * 3);
  let pointCount = 0;
  for (let i = 0; i < count; i++) {
    const range = reader.f32();
    if (!Number.isFinite(range) || range < range_min || range > range_max) continue;
    const angle = angle_min + angle_increment * i;
    positions[pointCount * 3] = range * Math.cos(angle);
    positions[pointCount * 3 + 1] = range * Math.sin(angle);
    pointCount++;
  }
  const intensities = reader.count(A2W_LIVE_CONFIG.maxCloudPoints, 4);
  if (intensities > 0) reader.skip(intensities * 4, 4);
  const cloud: PointCloudData = {
    frameId: header.frame_id, stampNs: stampNs(header.stamp), pointCount, positions: positions.subarray(0, pointCount * 3),
  };
  return {
    cloud, summary: { header, angle_min, angle_max, angle_increment, time_increment, scan_time, range_min, range_max,
      ranges: `[float32[${count}] · 已折叠摘要]`, intensities: `[float32[${intensities}] · 已折叠摘要]`, displayed_point_count: pointCount },
  };
}

export function decodeOccupancyGrid(payload: Uint8Array) {
  const reader = new CdrReader(payload);
  const header = reader.header();
  const map_load_time = reader.stamp();
  const resolution = reader.f32();
  const width = reader.u32();
  const height = reader.u32();
  const position = vector(reader);
  const orientation = normalize(quaternion(reader));
  const count = reader.count(MAX_GRID_CELLS, 1);
  if (!header.frame_id || !orientation || !position.every(Number.isFinite) || !Number.isFinite(resolution) || resolution <= 0 ||
      width === 0 || height === 0 || width > MAX_GRID_DIMENSION || height > MAX_GRID_DIMENSION || width * height !== count) {
    throw new Error('OccupancyGrid 尺寸、分辨率或原点无效');
  }
  const bytes = reader.bytes(count);
  const [x, y, originZ] = position;
  const grid: OccupancyGridData = {
    frameId: header.frame_id, stampNs: stampNs(header.stamp), width, height, resolution, originZ,
    origin: { x, y, yawRad: yawFromQuaternion(orientation), frameId: header.frame_id },
    data: new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length),
  };
  return {
    grid, summary: { header, info: { map_load_time, resolution, width, height, origin: { position: xyz(position), orientation } },
      data: `[int8[${count}] · 已折叠摘要]` },
  };
}
