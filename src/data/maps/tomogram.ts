import { LOCAL_MAP_FRAME, LOCAL_MAP_POINTS_PER_LAYER, MAP_IMPORT_LIMITS } from '@/config/mapImportConfig';
import type { TomogramSliceMeta } from '../contracts';
import { MapBounds } from './mapGeometry';
import type { ImportedMapLayer } from './mapImportTypes';
import { isNumericArray, readPctRecord } from './pctPickle';

export function readTomogram(bytes: Uint8Array): ImportedMapLayer {
  const record = readPctRecord(bytes);
  const data = record.get('data');
  const center = record.get('center');
  const resolution = record.get('resolution');
  const firstHeight = record.get('slice_h0');
  const sliceStep = record.get('slice_dh');

  if (!isNumericArray(data) || data.shape.length !== 4 || data.shape[0] < 4) {
    throw new Error('PCT data 必须是包含通行代价和地面高程的四维数组。');
  }
  if (!isNumericArray(center) || center.shape.length !== 1 || center.shape[0] !== 2) {
    throw new Error('PCT center 必须包含两个浮点坐标。');
  }
  const cx = center.read(0);
  const cy = center.read(1);
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) throw new Error('PCT center 必须为有限坐标。');
  if (typeof resolution !== 'number' || !Number.isFinite(resolution) || resolution <= 0) {
    throw new Error('PCT resolution 必须为有限正数。');
  }
  if (typeof firstHeight !== 'number' || !Number.isFinite(firstHeight) ||
    typeof sliceStep !== 'number' || !Number.isFinite(sliceStep) || sliceStep <= 0) {
    throw new Error('PCT slice_h0 或 slice_dh 无效。');
  }

  const [channels, sliceCount, width, height] = data.shape;
  if (sliceCount > MAP_IMPORT_LIMITS.tomogramSlices) {
    throw new Error(`PCT 层析地图超过 ${MAP_IMPORT_LIMITS.tomogramSlices} 个切片的上限。`);
  }
  const halfWidth = Math.floor(width / 2);
  const halfHeight = Math.floor(height / 2);
  const xs = new Float32Array(width);
  const ys = new Float32Array(height);
  for (let i = 0; i < width; i++) xs[i] = (i - halfWidth) * resolution + cx;
  for (let j = 0; j < height; j++) ys[j] = (j - halfHeight) * resolution + cy;
  if (![xs[0], xs[width - 1], ys[0], ys[height - 1]].every(Number.isFinite)) {
    throw new Error('PCT 地图坐标超出浮点渲染范围。');
  }

  const plane = width * height;
  // Strides for data[channel, slice, x, y]. PCT normally exports C order.
  const [cStep, sStep, xStep, yStep] = data.order === 'C'
    ? [sliceCount * plane, plane, height, 1]
    : [1, channels, channels * sliceCount, channels * sliceCount * width];
  const scan = (slice: number, visit: (x: number, y: number, z: number, cost: number) => void) => {
    for (let i = 0; i < width; i++) {
      let offset = slice * sStep + i * xStep;
      for (let j = 0; j < height; j++, offset += yStep) {
        const elevation = data.read(3 * cStep + offset);
        if (!(elevation > -99)) continue;
        const z = Math.fround(elevation);
        const cost = Math.fround(data.read(offset));
        if (Number.isFinite(z) && Number.isFinite(cost)) visit(xs[i], ys[j], z, cost);
      }
    }
  };

  const bounds = new MapBounds();
  const counts = new Uint32Array(sliceCount);
  let total = 0;
  let nonempty = 0;
  for (let slice = 0; slice < sliceCount; slice++) {
    scan(slice, (x, y, z) => {
      bounds.add(x, y, z);
      counts[slice]++;
    });
    if (counts[slice] > 0) {
      nonempty++;
      total += counts[slice];
    }
  }
  if (total === 0) throw new Error('PCT 层析地图没有代价已知的地面网格。');

  const pointCount = Math.min(total, LOCAL_MAP_POINTS_PER_LAYER);
  const positions = new Float32Array(pointCount * 3);
  const scalars = new Float32Array(pointCount);
  const slices: TomogramSliceMeta[] = [];
  let written = 0;
  let prefix = 0;
  let assigned = 0;
  let low = Infinity;
  let high = -Infinity;
  for (let slice = 0; slice < sliceCount; slice++) {
    const count = counts[slice];
    if (count === 0) continue;
    // Preserve one point in each nonempty slice, then allocate remaining samples
    // proportionally using cumulative quotas, as in the A2W map sidecar.
    prefix += count - 1;
    const proportional = total === nonempty ? 0 : Math.floor(prefix * (pointCount - nonempty) / (total - nonempty));
    const quota = 1 + proportional - assigned;
    assigned = proportional;
    const start = written;
    let visited = 0;
    let min = Infinity;
    let max = -Infinity;
    scan(slice, (x, y, z, cost) => {
      if (visited++ !== Math.floor((written - start) * count / quota)) return;
      positions[written * 3] = x;
      positions[written * 3 + 1] = y;
      positions[written * 3 + 2] = z;
      scalars[written++] = cost;
      min = Math.min(min, z);
      max = Math.max(max, z);
      low = Math.min(low, cost);
      high = Math.max(high, cost);
    });
    slices.push({ index: slice, start, count: quota, heightRange: [min, max] });
  }

  return {
    cloud: { frameId: LOCAL_MAP_FRAME, pointCount, positions, scalars, scalarKind: 'cost', scalarRange: [low, high], slices },
    bounds: bounds.bounds,
  };
}
