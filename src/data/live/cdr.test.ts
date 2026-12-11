import { expect, it } from 'vitest';
import { CdrReader, encodeBool, encodePointStamped, encodeString, encodeTwistStamped } from './cdr';

const point = { frameId: 'map', stampNs: 123_456_789_012n, x: 1.25, y: -2.5, z: 3.75 };

it.each([
  { frameId: 'map', end: 20, padding: 0 },
  { frameId: 'camera_init', end: 28, padding: 0 },
  { frameId: 'base', end: 21, padding: 7 },
])('encodes $frameId with $padding bytes of plain CDR padding', ({ frameId, end, padding }) => {
  const payload = encodePointStamped({ ...point, frameId });
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const reader = new CdrReader(payload);
  expect(payload.slice(0, 4)).toEqual(Uint8Array.of(0, 1, 0, 0));
  expect(payload).toHaveLength(end + padding + 24);
  expect(view.getUint32(12, true)).toBe(frameId.length + 1);
  expect(payload.slice(end - 1, end + padding)).toEqual(new Uint8Array(1 + padding));
  expect(reader.header()).toEqual({ frame_id: frameId, stamp: { sec: 123, nanosec: 456_789_012 } });
  expect([reader.f64(), reader.f64(), reader.f64()]).toEqual([point.x, point.y, point.z]);
  expect(reader.remaining).toBe(0);
});

it('accepts the last representable ROS time and a 128-byte UTF-8 frame ID', () => {
  const frameId = 'é'.repeat(64);
  const reader = new CdrReader(encodePointStamped({ ...point, frameId, stampNs: 2_147_483_647_999_999_999n }));
  expect(reader.header()).toEqual({ frame_id: frameId, stamp: { sec: 0x7fff_ffff, nanosec: 999_999_999 } });
});

it.each([
  { input: { stampNs: -1n }, message: /时间戳/ },
  { input: { stampNs: 2_147_483_648_000_000_000n }, message: /时间戳/ },
  { input: { x: NaN }, message: /坐标/ },
  { input: { y: Infinity }, message: /坐标/ },
  { input: { z: -Infinity }, message: /坐标/ },
  { input: { frameId: '' }, message: /坐标系/ },
  { input: { frameId: 'map\0old' }, message: /坐标系/ },
  { input: { frameId: 'map\n' }, message: /坐标系/ },
  { input: { frameId: 'map\uD800' }, message: /坐标系/ },
  { input: { frameId: 'é'.repeat(65) }, message: /坐标系/ },
])('rejects invalid PointStamped input %#', ({ input, message }) => {
  expect(() => encodePointStamped({ ...point, ...input })).toThrow(message);
});


it('encodes all TwistStamped fields with ROS alignment and zero unused axes', () => {
  const reader = new CdrReader(encodeTwistStamped('v1:2:0123abcd:5:6', 5_000_000_090n, { vx: 1, vy: -0.5, wz: 0.25 }));
  expect(reader.header()).toEqual({ frame_id: 'v1:2:0123abcd:5:6', stamp: { sec: 5, nanosec: 90 } });
  expect(Array.from({ length: 6 }, () => reader.f64())).toEqual([1, -0.5, 0, 0, 0, 0.25]);
  expect(reader.remaining).toBe(0);
});

it('encodes ROS String and Bool with CDR encapsulation', () => {
  const text = new CdrReader(encodeString('停车'));
  expect(text.string()).toBe('停车');
  expect(text.remaining).toBe(0);
  expect(encodeBool(true)).toEqual(Uint8Array.of(0, 1, 0, 0, 1));
  expect(encodeBool(false)).toEqual(Uint8Array.of(0, 1, 0, 0, 0));
});
