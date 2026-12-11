const textDecoder = new TextDecoder('utf-8', { fatal: true });
const textEncoder = new TextEncoder();
const NS_PER_SECOND = 1_000_000_000n;
export const MAX_ROS_STAMP_NS = 0x8000_0000n * NS_PER_SECOND - 1n;

/** ROS 2 plain CDR, aligned relative to the end of the four-byte encapsulation. */
export class CdrReader {
  private readonly view: DataView;
  private readonly littleEndian: boolean;
  private offset = 4;

  constructor(private readonly payload: Uint8Array) {
    this.view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    if (payload.length < 4 || payload[0] !== 0 || (payload[1] !== 0 && payload[1] !== 1)) {
      throw new Error('不支持的 ROS 2 CDR 封装');
    }
    this.littleEndian = payload[1] === 1;
  }

  get remaining() { return this.payload.length - this.offset; }

  private take(length: number, alignment = 1): number {
    const padding = (alignment - (this.offset - 4) % alignment) % alignment;
    const start = this.offset + padding;
    if (length > this.payload.length - start) throw new Error('ROS 2 消息不完整');
    this.offset = start + length;
    return start;
  }

  u8() { return this.view.getUint8(this.take(1)); }
  i8() { return this.view.getInt8(this.take(1)); }
  bool() {
    const value = this.u8();
    if (value > 1) throw new Error('ROS 2 布尔字段无效');
    return value === 1;
  }
  i16() { return this.view.getInt16(this.take(2, 2), this.littleEndian); }
  u16() { return this.view.getUint16(this.take(2, 2), this.littleEndian); }
  u32() { return this.view.getUint32(this.take(4, 4), this.littleEndian); }
  i32() { return this.view.getInt32(this.take(4, 4), this.littleEndian); }
  u64() { return this.view.getBigUint64(this.take(8, 8), this.littleEndian); }
  i64() { return this.view.getBigInt64(this.take(8, 8), this.littleEndian); }
  f32() { return this.view.getFloat32(this.take(4, 4), this.littleEndian); }
  f64() { return this.view.getFloat64(this.take(8, 8), this.littleEndian); }
  skip(length: number, alignment = 1) { this.take(length, alignment); }

  count(limit: number, minimumSize: number, overflowMessage = 'ROS 2 数组尺寸无效') {
    const size = this.u32();
    if (size > limit) throw new Error(overflowMessage);
    if (size * minimumSize > this.payload.length - this.offset) {
      throw new Error('ROS 2 数组尺寸无效');
    }
    return size;
  }

  bytes(length: number): Uint8Array {
    const start = this.take(length);
    return this.payload.subarray(start, start + length);
  }

  string(maxBytes = 16_384) {
    const length = this.count(maxBytes, 1, 'ROS 2 字符串长度超过上限');
    if (length === 0) throw new Error('ROS 2 字符串缺少终止符');
    const chars = this.bytes(length);
    if (chars[length - 1] !== 0) throw new Error('ROS 2 字符串缺少终止符');
    return textDecoder.decode(chars.subarray(0, -1));
  }

  stamp() {
    const sec = this.i32();
    const nanosec = this.u32();
    if (nanosec >= 1_000_000_000) throw new Error('ROS 2 时间戳无效');
    return { sec, nanosec };
  }

  header(maxFrameBytes?: number) {
    const stamp = this.stamp();
    return { stamp, frame_id: this.string(maxFrameBytes) };
  }
}

export function encodePointStamped({ frameId, stampNs, x, y, z }: {
  frameId: string; stampNs: bigint; x: number; y: number; z: number;
}): Uint8Array {
  if (!frameId || /[\p{Cc}\p{Cs}]/u.test(frameId)) {
    throw new Error('目标点坐标系须为非空且无控制字符的有效 UTF-8 字符串');
  }
  const utf8Bytes = textEncoder.encode(frameId);
  if (utf8Bytes.length > 128) throw new Error('目标点坐标系长度不能超过 128 字节');
  if (stampNs < 0n || stampNs > MAX_ROS_STAMP_NS) throw new Error('目标点 ROS 时间戳超出有效范围');
  if (![x, y, z].every(Number.isFinite)) throw new Error('目标点坐标必须为有限数值');

  return encodeStampedDoubles(utf8Bytes, stampNs, [x, y, z]);
}

export function encodeTwistStamped(
  frameId: string, stampNs: bigint, { vx, vy, wz }: { vx: number; vy: number; wz: number },
): Uint8Array {
  if (stampNs < 0n || stampNs > MAX_ROS_STAMP_NS) throw new Error('速度指令 ROS 时间戳超出有效范围');
  if (![vx, vy, wz].every(Number.isFinite)) throw new Error('速度指令必须为有限数值');
  return encodeStampedDoubles(textEncoder.encode(frameId), stampNs, [vx, vy, 0, 0, 0, wz]);
}

export function encodeString(value: string): Uint8Array {
  const utf8 = textEncoder.encode(value);
  const payload = new Uint8Array(9 + utf8.length);
  payload[1] = 1;
  new DataView(payload.buffer).setUint32(4, utf8.length + 1, true);
  payload.set(utf8, 8);
  return payload;
}

export function encodeBool(value: boolean): Uint8Array {
  return Uint8Array.of(0, 1, 0, 0, Number(value));
}

function encodeStampedDoubles(utf8Bytes: Uint8Array, stampNs: bigint, values: readonly number[]) {
  const end = 16 + utf8Bytes.length + 1;
  const pad = (8 - ((end - 4) % 8)) % 8;
  const payload = new Uint8Array(end + pad + values.length * 8);
  const view = new DataView(payload.buffer);
  payload[1] = 1;
  view.setInt32(4, Number(stampNs / NS_PER_SECOND), true);
  view.setUint32(8, Number(stampNs % NS_PER_SECOND), true);
  view.setUint32(12, utf8Bytes.length + 1, true);
  payload.set(utf8Bytes, 16);
  values.forEach((value, index) => view.setFloat64(end + pad + index * 8, value, true));
  return payload;
}
