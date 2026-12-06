// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readTomogram } from './tomogram';

// PCT-shaped NumPy 1.x protocol-5 export with big-endian f2 data,
// little-endian f4 center, and a NumPy f8 slice_h0.
const fixture = 'gAWVrgEAAAAAAAB9lCiMBGRhdGGUjBJudW1weS5jb3JlLm51bWVyaWOUjAtfZnJvbWJ1ZmZlcpSTlCiWUAAAAAAAAABEAEUARgBHAEoASoBLAEuAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADWQDwAQABCAEmAfgBKgEsAAAAAAAAAAAAAAAAAAAAAAJSMBW51bXB5lIwFZHR5cGWUk5SMAmYylImIh5RSlChLA4wBPpROTk5K/////0r/////SwB0lGIoSwVLAksCSwJ0lIwBQ5R0lFKUjApyZXNvbHV0aW9ulEc/4AAAAAAAAIwGY2VudGVylGgEKJYIAAAAAAAAAAAAgD8AAABAlGgIjAJmNJSJiIeUUpQoSwOMATyUTk5OSv////9K/////0sAdJRiSwKFlGgPdJRSlIwIc2xpY2VfaDCUjBVudW1weS5jb3JlLm11bHRpYXJyYXmUjAZzY2FsYXKUk5RoCIwCZjiUiYiHlFKUKEsDaBhOTk5K/////0r/////SwB0lGJDCAAAAAAAAOA/lIaUUpSMCHNsaWNlX2RolEc/4AAAAAAAAHUu';
// NumPy 2.3.1 export of the same data, with Fortran-order f4 data,
// a big-endian f8 center, and a NumPy f4 resolution.
const numpy2Fixture = 'gAWVEAIAAAAAAAB9lCiMBGRhdGGUjBNudW1weS5fY29yZS5udW1lcmljlIwLX2Zyb21idWZmZXKUk5QolqAAAAAAAAAAAACAQAAAAAAAAAAAAADIwgAAAAAAAEBBAAAAAAAAAAAAADBBAAAAAAAAwEAAAAAAAAAAAAAAAEAAAAAAAABgQQAAAAAAAAAAAABQQQAAAAAAAKBAAAAAAAAAAAAAAIA/AAAAAAAAUEEAAAAAAAAAAAAAwH8AAAAAAADgQAAAAAAAAAAAAABAQAAAAAAAAHBBAAAAAAAAAAAAAGBBAAAAAJSMBW51bXB5lIwFZHR5cGWUk5SMAmY0lImIh5RSlChLA4wBPJROTk5K/////0r/////SwB0lGIoSwVLAksCSwJ0lIwBRpR0lFKUjApyZXNvbHV0aW9ulIwWbnVtcHkuX2NvcmUubXVsdGlhcnJheZSMBnNjYWxhcpSTlGgLQwQAAAA/lIaUUpSMBmNlbnRlcpRoBCiWEAAAAAAAAAA/8AAAAAAAAEAAAAAAAAAAlGgIjAJmOJSJiIeUUpQoSwOMAT6UTk5OSv////9K/////0sAdJRiSwKFlIwBQ5R0lFKUjAhzbGljZV9oMJRoFWgIjAJmOJSJiIeUUpQoSwNoDE5OTkr/////Sv////9LAHSUYkMIAAAAAAAA4D+UhpRSlIwIc2xpY2VfZGiURz/gAAAAAAAAdS4=';
const bytes = () => Uint8Array.from(Buffer.from(fixture, 'base64'));

describe('PCT protocol 5', () => {
  it('decodes file coordinates, finite points, cost, and contiguous slice metadata', () => {
    const { cloud, bounds } = readTomogram(bytes());
    expect(cloud).toMatchObject({
      frameId: 'local_map',
      pointCount: 6,
      scalarKind: 'cost',
      scalarRange: [5, 15],
      slices: [
        { index: 0, start: 0, count: 3, heightRange: [1, 3] },
        { index: 1, start: 3, count: 3, heightRange: [11, 14] },
      ],
    });
    expect([...cloud.positions]).toEqual([0.5, 2, 1, 1, 1.5, 2, 1, 2, 3, 0.5, 1.5, 11, 1, 1.5, 13, 1, 2, 14]);
    expect([...cloud.scalars!]).toEqual([5, 6, 7, 12, 14, 15]);
    expect(bounds).toEqual({ min: [0.5, 1.5, 1], max: [1, 2, 14] });
  });

  it('reads NumPy 2 Fortran-order data with the same geometry and costs', () => {
    expect(readTomogram(Uint8Array.from(Buffer.from(numpy2Fixture, 'base64')))).toEqual(readTomogram(bytes()));
  });

  it.each([
    ['non-NumPy globals', (data: Buffer) => data.write('other', data.indexOf('numpy'))],
    ['out-of-band buffers', (data: Buffer) => { data[data.indexOf(0x96)] = 0x97; }],
    ['duplicate schema keys', (data: Buffer) => data.write('slice_h0', data.indexOf('slice_dh'))],
    ['invalid shape', (data: Buffer) => { data[data.indexOf(Buffer.from([0x4b, 5, 0x4b, 2])) + 1] = 3; }],
    ['unsupported dtype', (data: Buffer) => data.write('O2', data.indexOf('f2'))],
    ['non-positive resolution', (data: Buffer) => data.writeDoubleBE(0, data.indexOf('resolution') + 12)],
    ['oversized frame', (data: Buffer) => data.writeBigUInt64LE(2n ** 54n, 3)],
  ])('rejects %s as data', (_label, mutate) => {
    const data = Buffer.from(bytes());
    mutate(data);
    expect(() => readTomogram(Uint8Array.from(data))).toThrow('PCT');
  });

  it('rejects a truncated export and trailing content', () => {
    expect(() => readTomogram(bytes().subarray(0, -1))).toThrow('PCT');
    expect(() => readTomogram(Uint8Array.of(...bytes(), 0))).toThrow('PCT');
  });
});

const fixturePaths = process.env.PCT_IMPORT_FIXTURES?.split(':') ?? [];
describe.skipIf(fixturePaths.length === 0)('local production PCT exports', () => {
  it.each(fixturePaths.length ? fixturePaths : ['PCT_IMPORT_FIXTURES'])('decodes %s within rendering limits', path => {
    const { cloud } = readTomogram(readFileSync(path));
    expect(cloud.pointCount).toBeGreaterThan(1000);
    expect(cloud.pointCount).toBeLessThanOrEqual(300_000);
    expect(cloud.slices!.length).toBeGreaterThan(1);
    expect(cloud.slices!.reduce((total, slice) => total + slice.count, 0)).toBe(cloud.pointCount);
  });
});
