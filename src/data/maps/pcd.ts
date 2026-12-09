import { formatMapByteLimit, LOCAL_MAP_FRAME, LOCAL_MAP_POINTS_PER_LAYER, MAP_IMPORT_LIMITS } from '@/config/mapImportConfig';
import { MapBounds } from './mapGeometry';
import type { ImportedMapLayer } from './mapImportTypes';
import { readLzf } from './lzf';

type Encoding = 'ascii' | 'binary' | 'binary_compressed';
type NumberReader = (view: DataView, offset: number) => number;

const READ_NUMBERS: Readonly<Record<string, NumberReader>> = {
  F4: (view, offset) => view.getFloat32(offset, true),
  F8: (view, offset) => view.getFloat64(offset, true),
  I1: (view, offset) => view.getInt8(offset),
  I2: (view, offset) => view.getInt16(offset, true),
  I4: (view, offset) => view.getInt32(offset, true),
  I8: (view, offset) => Number(view.getBigInt64(offset, true)),
  U1: (view, offset) => view.getUint8(offset),
  U2: (view, offset) => view.getUint16(offset, true),
  U4: (view, offset) => view.getUint32(offset, true),
  U8: (view, offset) => Number(view.getBigUint64(offset, true)),
};
const HEADER_KEYS = new Set(['VERSION', 'FIELDS', 'SIZE', 'TYPE', 'COUNT', 'WIDTH', 'HEIGHT', 'VIEWPOINT', 'POINTS', 'DATA']);
const INTEGER = /^[+-]?\d+$/;
const FLOAT = /^[+-]?(?:(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|nan|inf(?:inity)?)$/i;

interface Field {
  count: number;
  size: number;
  byteOffset: number;
  column: number;
  read: NumberReader;
}

interface Header {
  encoding: Encoding;
  offset: number;
  points: number;
  stride: number;
  columns: readonly RegExp[];
  x: Field;
  y: Field;
  z: Field;
  intensity?: Field;
}

function parseHeader(bytes: Uint8Array): Header {
  const decoder = new TextDecoder('ascii');
  const entries = new Map<string, string[]>();
  let offset = 0;
  while (!entries.has('DATA')) {
    const end = bytes.indexOf(10, offset);
    if (end < 0) throw new Error('PCD 文件头不完整或超过 64 KiB。');
    const line = bytes.subarray(offset, end);
    if (line.some(byte => byte > 127)) throw new Error('PCD 文件头必须使用 ASCII。');
    offset = end + 1;
    const [key, ...values] = decoder.decode(line).trim().split(/\s+/);
    if (!key || key.startsWith('#')) continue;
    if (!HEADER_KEYS.has(key) || entries.has(key)) throw new Error(`PCD 文件头字段无效或重复：${key}。`);
    entries.set(key, values);
  }
  const single = (key: string): string | undefined => {
    const values = entries.get(key);
    if (values && values.length !== 1) throw new Error(`PCD 文件头 ${key} 格式无效。`);
    return values?.[0];
  };

  const encoding = single('DATA');
  if (encoding !== 'ascii' && encoding !== 'binary' && encoding !== 'binary_compressed') {
    throw new Error('PCD DATA 必须为 ascii、binary 或 binary_compressed。');
  }
  const version = single('VERSION');
  if (version !== '0.7' && version !== '.7') throw new Error('只支持 PCD 0.7 版本。');

  const names = entries.get('FIELDS');
  const types = entries.get('TYPE');
  const sizes = entries.get('SIZE');
  const counts = entries.get('COUNT');
  if (!names?.length || types?.length !== names.length || sizes?.length !== names.length ||
    (counts && counts.length !== names.length)) {
    throw new Error('PCD FIELDS、SIZE、TYPE 和 COUNT 的字段数量不一致。');
  }
  const viewpoints = entries.get('VIEWPOINT');
  if (viewpoints && (viewpoints.length !== 7 || viewpoints.some(value => !FLOAT.test(value) || !Number.isFinite(Number(value))))) {
    throw new Error('PCD VIEWPOINT 必须包含七个有限数值。');
  }

  const width = positiveInteger(single('WIDTH'));
  const height = positiveInteger(single('HEIGHT'));
  const points = width * height;
  const declaredPoints = single('POINTS');
  if (!Number.isSafeInteger(points) || (declaredPoints !== undefined && positiveInteger(declaredPoints) !== points)) {
    throw new Error('PCD WIDTH、HEIGHT 和 POINTS 的点数不一致。');
  }

  const fields = new Map<string, Field>();
  const columns: RegExp[] = [];
  let stride = 0;
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    const type = types[i];
    const size = positiveInteger(sizes[i]);
    const count = positiveInteger(counts ? counts[i] : '1');
    const read = READ_NUMBERS[type + size];
    if (!read || fields.has(name) || columns.length + count > MAP_IMPORT_LIMITS.pcdColumns) {
      throw new Error(`PCD 字段 ${name} 的类型、数量或步长无效。`);
    }
    // PCL omits anonymous binary padding from each compressed field plane.
    if (name === '_' && encoding === 'binary_compressed') continue;
    if (name !== '_') fields.set(name, { count, size, byteOffset: stride, column: columns.length, read });
    for (let component = 0; component < count; component++) columns.push(type === 'F' ? FLOAT : INTEGER);
    stride += size * count;
  }
  const x = fields.get('x');
  const y = fields.get('y');
  const z = fields.get('z');
  const intensity = fields.get('intensity');
  if (x?.count !== 1 || y?.count !== 1 || z?.count !== 1) throw new Error('PCD 需要标量 x、y、z 字段。');
  return { encoding, offset, points, stride, columns, x, y, z, intensity: intensity?.count === 1 ? intensity : undefined };
}

function positiveInteger(value: string | undefined): number {
  const number = Number(value);
  if (value === undefined || !/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < 1) {
    throw new Error('PCD 文件头要求正整数的字段包含无效值。');
  }
  return number;
}

type PointWriter = (x: number, y: number, z: number, intensity?: number) => void;

async function readAscii(file: Blob, header: Header, write: PointWriter) {
  const { pcdChunkBytes, pcdTokenBytes } = MAP_IMPORT_LIMITS;
  const maxLine = header.columns.length * (pcdTokenBytes + 2);
  const decoder = new TextDecoder('ascii');
  let carry = '';
  let point = 0;
  const readLine = (line: string) => {
    if (line.length > maxLine) throw new Error('PCD ASCII 点记录过长。');
    const trimmed = line.replace(/^[ \t\r]+|[ \t\r]+$/g, '');
    if (!trimmed) return;
    const values = trimmed.split(/[ \t]+/);
    if (++point > header.points || values.length !== header.columns.length ||
      values.some((value, column) => value.length > pcdTokenBytes || !header.columns[column].test(value))) {
      throw new Error('PCD ASCII 点数、字段数量或数值格式无效。');
    }
    write(Number(values[header.x.column]), Number(values[header.y.column]), Number(values[header.z.column]),
      header.intensity && Number(values[header.intensity.column]));
  };
  for (let start = header.offset; start < file.size; start += pcdChunkBytes) {
    const text = carry + decoder.decode(await file.slice(start, start + pcdChunkBytes).arrayBuffer());
    let cursor = 0;
    let end = text.indexOf('\n');
    while (end !== -1) {
      readLine(text.slice(cursor, end));
      cursor = end + 1;
      end = text.indexOf('\n', cursor);
    }
    carry = text.slice(cursor);
    if (carry.length > maxLine) throw new Error('PCD ASCII 点记录过长。');
  }
  readLine(carry);
  if (point !== header.points) throw new Error('PCD ASCII 点数与文件头不一致。');
}

async function readBinary(file: Blob, header: Header, write: PointWriter) {
  const { encoding, points, stride, offset, x, y, z, intensity } = header;
  const size = points * stride;
  if (!Number.isSafeInteger(size) || size <= 0) {
    throw new Error('PCD 二进制数据长度超出有效范围。');
  }
  if (encoding === 'binary_compressed') {
    if (size > MAP_IMPORT_LIMITS.pcdDecodedBytes) {
      throw new Error(`PCD 压缩解压数据超过 ${formatMapByteLimit(MAP_IMPORT_LIMITS.pcdDecodedBytes)} 上限。`);
    }
    const view = await readLzf(file, offset, size);
    for (let point = 0; point < points; point++) {
      write(
        x.read(view, x.byteOffset * points + point * x.size),
        y.read(view, y.byteOffset * points + point * y.size),
        z.read(view, z.byteOffset * points + point * z.size),
        intensity && intensity.read(view, intensity.byteOffset * points + point * intensity.size),
      );
    }
    return;
  }

  if (size !== file.size - offset) throw new Error('PCD 二进制数据长度与文件头不一致。');
  const chunkBytes = Math.floor(MAP_IMPORT_LIMITS.pcdChunkBytes / stride) * stride;
  for (let start = offset; start < file.size; start += chunkBytes) {
    const view = new DataView(await file.slice(start, start + chunkBytes).arrayBuffer());
    for (let i = 0; i < view.byteLength; i += stride) {
      write(x.read(view, i + x.byteOffset), y.read(view, i + y.byteOffset), z.read(view, i + z.byteOffset),
        intensity && intensity.read(view, i + intensity.byteOffset));
    }
  }
}

export async function readPcd(file: Blob): Promise<ImportedMapLayer> {
  const { pcdBytes, pcdHeaderBytes } = MAP_IMPORT_LIMITS;
  if (file.size > pcdBytes) throw new Error(`PCD 文件超过 ${formatMapByteLimit(pcdBytes)} 上限。`);
  const header = parseHeader(new Uint8Array(await file.slice(0, pcdHeaderBytes).arrayBuffer()));
  const limit = Math.min(header.points, LOCAL_MAP_POINTS_PER_LAYER);
  const positions = new Float32Array(limit * 3);
  const scalars = header.intensity && new Float32Array(limit);
  const bounds = new MapBounds();
  let validPoints = 0;
  let low = Infinity;
  let high = -Infinity;
  let seed = 0x9e3779b9;

  const write: PointWriter = (rawX, rawY, rawZ, rawIntensity) => {
    const x = Math.fround(rawX);
    const y = Math.fround(rawY);
    const z = Math.fround(rawZ);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    bounds.add(x, y, z);
    let index = validPoints++;
    if (index >= limit) {
      // Deterministic reservoir sampling over valid points only.
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      index = Math.floor((seed >>> 0) / 2 ** 32 * validPoints);
      if (index >= limit) return;
    }
    const offset = index * 3;
    positions[offset] = x;
    positions[offset + 1] = y;
    positions[offset + 2] = z;
    if (scalars && rawIntensity !== undefined) {
      const intensity = Math.fround(rawIntensity);
      scalars[index] = Number.isFinite(intensity) ? intensity : 0;
    }
  };
  if (header.encoding === 'ascii') await readAscii(file, header, write);
  else await readBinary(file, header, write);
  if (validPoints === 0) throw new Error('PCD 没有可显示的有限点坐标。');

  const pointCount = Math.min(limit, validPoints);
  if (scalars) {
    for (let i = 0; i < pointCount; i++) {
      low = Math.min(low, scalars[i]);
      high = Math.max(high, scalars[i]);
    }
  }
  return {
    cloud: {
      frameId: LOCAL_MAP_FRAME,
      pointCount,
      positions: positions.subarray(0, pointCount * 3),
      ...(scalars
        ? { scalarKind: 'intensity', scalars: scalars.subarray(0, pointCount), scalarRange: [low, high] }
        : { scalarKind: 'height', scalarRange: [bounds.bounds.min[2], bounds.bounds.max[2]] }),
    },
    bounds: bounds.bounds,
  };
}
