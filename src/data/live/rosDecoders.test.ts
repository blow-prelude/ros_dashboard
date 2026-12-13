import { describe, expect, it } from 'vitest';
import { decodeMarker, decodePath, decodePointCloud, decodeSceneMarkers, decodeTf, decodeTwistStamped } from './rosDecoders';

class Fixture {
  readonly buffer = new ArrayBuffer(4096);
  private readonly view = new DataView(this.buffer);
  private offset = 4;

  constructor() { this.view.setUint8(1, 1); }
  private aligned(size: number) {
    this.offset += (size - (this.offset - 4) % size) % size;
    const offset = this.offset;
    this.offset += size;
    return offset;
  }
  u8(v: number) { this.view.setUint8(this.aligned(1), v); }
  u32(v: number) { this.view.setUint32(this.aligned(4), v, true); }
  f32(v: number) { this.view.setFloat32(this.aligned(4), v, true); }
  f64(v: number) { this.view.setFloat64(this.aligned(8), v, true); }
  string(v: string) {
    this.u32(v.length + 1);
    for (const c of v) this.u8(c.charCodeAt(0));
    this.u8(0);
  }
  header(v: string) { this.u32(2); this.u32(3); this.string(v); }
  vec(x: number, y: number, z: number) { this.f64(x); this.f64(y); this.f64(z); }
  identity() { this.vec(0, 0, 0); this.f64(1); }
  done() { return new Uint8Array(this.buffer, 0, this.offset); }
}

describe('A2W ROS 2 CDR', () => {
  it('decodes the actual velocity frame and rejects incomplete or non-finite samples', () => {
    const msg = new Fixture();
    msg.header('base');
    msg.vec(0.42, -0.11, 0);
    msg.vec(0, 0, 0.6);
    expect(decodeTwistStamped(msg.done())).toEqual({
      header: { frame_id: 'base', stamp: { sec: 2, nanosec: 3 } },
      twist: { linear: { x: 0.42, y: -0.11, z: 0 }, angular: { x: 0, y: 0, z: 0.6 } },
    });
    expect(() => decodeTwistStamped(msg.done().subarray(0, -1))).toThrow();
    new DataView(msg.buffer).setFloat64(msg.done().byteLength - 8, Infinity, true);
    expect(() => decodeTwistStamped(msg.done())).toThrow();
  });

  it('reads row padding and field endianness, filtering invalid points', () => {
    const msg = new Fixture();
    msg.header('camera_init');
    msg.u32(2); msg.u32(1);
    msg.u32(4);
    for (const [index, name] of ['x', 'y', 'z', 'intensity'].entries()) {
      msg.string(name); msg.u32(index * 4); msg.u8(7); msg.u32(1);
    }
    msg.u8(1); msg.u32(16); msg.u32(20); msg.u32(40);
    const packed = new DataView(new ArrayBuffer(40));
    for (const [i, value] of [1, 2, 3, 4, 0, 5, Number.NaN, 7, 8].entries()) {
      packed.setFloat32(i * 4, value);
    }
    for (const byte of new Uint8Array(packed.buffer)) msg.u8(byte);
    msg.u8(0);
    const result = decodePointCloud(msg.done());
    expect(result.cloud.pointCount).toBe(1);
    expect(Array.from(result.cloud.positions)).toEqual([1, 2, 3]);
    expect(result.cloud.scalars?.[0]).toBe(4);
    expect(result.cloud.stampNs).toBe(2_000_000_003n);
    expect(() => decodePointCloud(msg.done().subarray(0, -6))).toThrow();
  });

  it('preserves empty path clear messages without frame IDs', () => {
    const msg = new Fixture();
    msg.header('');
    msg.u32(0);
    expect(decodePath(msg.done()).path.points).toEqual([]);
  });

  it('normalizes TF quaternion and preserves nanoseconds', () => {
    const msg = new Fixture();
    msg.u32(1); msg.header('camera_init'); msg.string('body');
    msg.vec(3, 4, 5);
    msg.vec(2, 0, 0); msg.f64(0);
    expect(decodeTf(msg.done(), false)).toMatchObject([{
      parentFrame: 'camera_init', childFrame: 'body', z: 5,
      rotation: { x: 1, y: 0, z: 0, w: 0 }, stampNs: 2_000_000_003n,
    }]);
  });

  it('rejects oversized TF frame IDs at the CDR boundary', () => {
    const msg = new Fixture();
    msg.u32(1); msg.header('camera_init'); msg.string('b'.repeat(257));
    msg.vec(3, 4, 5); msg.identity();
    expect(() => decodeTf(msg.done(), false)).toThrow();
  });

  it('uses the marker pose and preserves 3D LINE_STRIP vertex colors', () => {
    const msg = new Fixture();
    msg.header('camera_init'); msg.string(''); msg.u32(1000); msg.u32(4); msg.u32(0);
    msg.vec(10, 20, 30); msg.identity(); msg.vec(0.08, 0, 0);
    for (const value of [1, 1, 1, 1]) msg.f32(value);
    msg.u32(0); msg.u32(0); msg.u8(0);
    msg.u32(2); msg.vec(1, 2, 3); msg.vec(4, 5, 6);
    msg.u32(2);
    for (const value of [1, 1, 0, 1, 1, 0, 0, 1]) msg.f32(value);
    expect(decodeMarker(msg.done())).toMatchObject({
      path: { points: [[11, 22, 33], [14, 25, 36]], colors: new Float32Array([1, 1, 0, 1, 0, 0]) },
    });
  });

  it('decodes single Marker.SPHERE and Marker.LINE_STRIP via decodeSceneMarkers for /pct_marker', () => {
    const sphere = new Fixture();
    sphere.header('map'); sphere.string('pct'); sphere.u32(0); sphere.u32(2); sphere.u32(0);
    sphere.vec(1.5, 2.5, 0.25); sphere.identity(); sphere.vec(0.25, 0.25, 0.25);
    for (const value of [0, 1, 0, 1]) sphere.f32(value);
    sphere.u32(0); sphere.u32(0); sphere.u8(0);
    sphere.u32(0); // points_count = 0 for SPHERE
    sphere.u32(0); // colors_count = 0
    sphere.string(''); sphere.string(''); sphere.u8(0);
    const decodedSphere = decodeSceneMarkers(sphere.done(), false);
    expect(decodedSphere.updates[0].marker).toMatchObject({
      id: 'pct/0',
      frameId: 'map',
      shape: 'sphere_list',
      points: [[1.5, 2.5, 0.25]],
      scale: [0.25, 0.25, 0.25],
      color: [0, 1, 0, 1],
    });

    const line = new Fixture();
    line.header('map'); line.string('pct'); line.u32(2); line.u32(4); line.u32(0);
    line.vec(0, 0, 0); line.identity(); line.vec(0.05, 0, 0);
    for (const value of [0, 0, 1, 1]) line.f32(value);
    line.u32(0); line.u32(0); line.u8(0);
    line.u32(2); line.vec(0, 0, 0); line.vec(3, 4, 0.5);
    line.u32(0);
    line.string(''); line.string(''); line.u8(0);
    const decodedLine = decodeSceneMarkers(line.done(), false);
    expect(decodedLine.updates[0].marker).toMatchObject({
      id: 'pct/2',
      frameId: 'map',
      shape: 'line_strip',
      points: [[0, 0, 0], [3, 4, 0.5]],
    });
  });
});
