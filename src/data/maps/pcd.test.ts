// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { formatMapByteLimit, MAP_IMPORT_LIMITS } from '@/config/mapImportConfig';
import { readPcd } from './pcd';

const encoder = new TextEncoder();

function file(
  mode: string, payload: string | Uint8Array, points = 2,
  fields = 'FIELDS intensity z x y\nSIZE 4 4 4 4\nTYPE F F F F\n',
): Blob {
  const header = `# PCD v0.7\nVERSION .7\n${fields}WIDTH ${points}\nHEIGHT 1\n` +
    `VIEWPOINT 20 30 40 1 0 0 0\nPOINTS ${points}\nDATA ${mode}\n`;
  return new Blob([encoder.encode(header), payload]);
}

describe('PCD 0.7', () => {
  it('reads ASCII XYZ by name and skips non-finite points in raw file coordinates', async () => {
    const { cloud, bounds } = await readPcd(file('ascii', '11 3 1 2\r\n22 NaN 7 8\n'));
    expect(cloud).toMatchObject({ frameId: 'local_map', pointCount: 1, scalarKind: 'intensity' });
    expect([...cloud.positions]).toEqual([1, 2, 3]);
    expect([...cloud.scalars!]).toEqual([11]);
    expect(bounds).toEqual({ min: [1, 2, 3], max: [1, 2, 3] });
  });

  it('reads an organized binary payload with a multi-value field and mixed numeric types', async () => {
    const header = 'FIELDS x y z descriptor\nSIZE 2 4 8 1\nTYPE I U F U\nCOUNT 1 1 1 2\n';
    const bytes = new Uint8Array(32);
    const view = new DataView(bytes.buffer);
    view.setInt16(0, -2, true);
    view.setUint32(2, 3, true);
    view.setFloat64(6, -4.5, true);
    view.setInt16(16, 5, true);
    view.setUint32(18, 6, true);
    view.setFloat64(22, 7.5, true);
    const { cloud } = await readPcd(file('binary', bytes, 2, header));
    expect([...cloud.positions]).toEqual([-2, 3, -4.5, 5, 6, 7.5]);
    expect(cloud.scalarKind).toBe('height');
    expect(cloud.scalarRange).toEqual([-4.5, 7.5]);
  });

  it('reconstructs compressed field-major data including LZF overlapping back-references', async () => {
    const input = Uint8Array.of(5, 0, 0, 0, 32, 0, 0, 0, 0, 0, 224, 22, 0);
    const { cloud } = await readPcd(file('binary_compressed', input));
    expect(cloud.pointCount).toBe(2);
    expect([...cloud.positions]).toEqual([0, 0, 0, 0, 0, 0]);

    const packed = new Uint8Array(41);
    const packedView = new DataView(packed.buffer);
    packedView.setUint32(0, 33, true);
    packedView.setUint32(4, 32, true);
    packed[8] = 31;
    [11, 22, 3, 6, 1, 4, 2, 5].forEach((number, index) => packedView.setFloat32(9 + index * 4, number, true));
    expect([...(await readPcd(file('binary_compressed', packed))).cloud.positions]).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('keeps the render buffer bounded across chunks and frames the whole binary map', async () => {
    const count = 300_001;
    const bytes = new Uint8Array(count * 16);
    const view = new DataView(bytes.buffer);
    view.setFloat32(8, -100, true);
    view.setFloat32(bytes.length - 8, 500, true);
    const { cloud, bounds } = await readPcd(file('binary', bytes, count));
    expect(cloud.pointCount).toBe(300_000);
    expect(cloud.positions).toHaveLength(900_000);
    expect(bounds).toEqual({ min: [-100, 0, 0], max: [500, 0, 0] });
  });

  it.each([
    ['ASCII malformed number', file('ascii', '1 2 0x4 5\n1 2 3 4\n')],
    ['ASCII point count mismatch', file('ascii', '1 2 3 4\n')],
    ['ASCII extra field', file('ascii', '1 2 3 4 5\n1 2 3 4\n')],
    ['no finite coordinates', file('ascii', '1 nan 3 4\n1 2 inf 4\n')],
    ['binary size mismatch', file('binary', new Uint8Array(33))],
    ['compressed invalid back-reference', file('binary_compressed', Uint8Array.of(2, 0, 0, 0, 32, 0, 0, 0, 32, 0))],
    ['compressed size mismatch', file('binary_compressed', Uint8Array.of(1, 0, 0, 0, 64, 0, 0, 0, 1))],
    ['non-scalar x field', file('ascii', '0 0 1 1\n', 1, 'FIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nCOUNT 2 1 1\n')],
  ])('rejects %s', async (_label, blob) => {
    await expect(readPcd(blob)).rejects.toThrow('PCD');
  });

  it('enforces file size, compressed decoded size, layout consistency, and LZF ratio limits while exempting streaming binary from decoded limit', async () => {
    await expect(readPcd(file('binary_compressed', Uint8Array.of(1, 0, 0, 0, 64, 0, 0, 0, 1))))
      .rejects.toThrow('压缩长度与文件或字段布局不一致');
    const oversizedFile = file('binary', new Uint8Array(32));
    Object.defineProperty(oversizedFile, 'size', { value: MAP_IMPORT_LIMITS.pcdBytes + 1 });
    await expect(readPcd(oversizedFile)).rejects.toThrow(formatMapByteLimit(MAP_IMPORT_LIMITS.pcdBytes));

    const overDecodedPoints = MAP_IMPORT_LIMITS.pcdDecodedBytes / 16 + 1;
    await expect(readPcd(file('binary_compressed', new Uint8Array(12), overDecodedPoints)))
      .rejects.toThrow(formatMapByteLimit(MAP_IMPORT_LIMITS.pcdDecodedBytes));

    // Streaming uncompressed binary is checked against payload length, not the compressed decode cap.
    await expect(readPcd(file('binary', new Uint8Array(32), overDecodedPoints)))
      .rejects.toThrow('长度与文件头不一致');

    // Layout-consistent 1024-byte uncompressed payload with 1-byte compressed body exceeds 88x LZF max ratio.
    const ratioBomb = new Uint8Array(9);
    const ratioView = new DataView(ratioBomb.buffer);
    ratioView.setUint32(0, 1, true);
    ratioView.setUint32(4, 1024, true);
    await expect(readPcd(file('binary_compressed', ratioBomb, 64))).rejects.toThrow('压缩比');
  });
});

const go2Pcd = process.env.GO2_PCD_IMPORT_FIXTURE;
it.skipIf(!go2Pcd)('opens a production Go2 simulation binary XYZI map', async () => {
  const bytes = readFileSync(go2Pcd!);
  const header = bytes.subarray(0, 1024).toString('ascii');
  const declaredPoints = Number(/^POINTS (\d+)$/m.exec(header)?.[1]);
  const { cloud } = await readPcd(new Blob([bytes]));
  expect(cloud.pointCount).toBe(Math.min(declaredPoints, 300_000));
  expect(cloud.scalarKind).toBe('intensity');
  expect(cloud.positions.every(Number.isFinite)).toBe(true);
});
