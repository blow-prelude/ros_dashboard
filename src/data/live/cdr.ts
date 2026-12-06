const textDecoder = new TextDecoder('utf-8', { fatal: true });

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
