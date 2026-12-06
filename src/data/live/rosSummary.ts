import { CdrReader } from './cdr';
import type { FoxgloveChannel } from './foxgloveClient';

const SHOWN_ARRAY_ITEMS = 8;
const SHOWN_FIELDS = 256;
const MAX_READ_FIELDS = 16_384;
const MAX_DEPTH = 16;
const MAX_SCHEMA_FIELDS = 1024;
const MAX_ARRAY_ITEMS = 48 * 1024 * 1024;
const MAX_SHOWN_STRING_LENGTH = 512;

const primitives = {
  bool: [1, (reader: CdrReader) => reader.bool()],
  byte: [1, (reader: CdrReader) => reader.u8()],
  char: [1, (reader: CdrReader) => reader.u8()],
  int8: [1, (reader: CdrReader) => reader.i8()],
  uint8: [1, (reader: CdrReader) => reader.u8()],
  int16: [2, (reader: CdrReader) => reader.i16()],
  uint16: [2, (reader: CdrReader) => reader.u16()],
  int32: [4, (reader: CdrReader) => reader.i32()],
  uint32: [4, (reader: CdrReader) => reader.u32()],
  int64: [8, (reader: CdrReader) => reader.i64().toString()],
  uint64: [8, (reader: CdrReader) => reader.u64().toString()],
  float32: [4, (reader: CdrReader) => finiteNumber(reader.f32())],
  float64: [8, (reader: CdrReader) => finiteNumber(reader.f64())],
  string: [0, (reader: CdrReader) => {
    const value = reader.string();
    return value.length > MAX_SHOWN_STRING_LENGTH ? `${value.slice(0, MAX_SHOWN_STRING_LENGTH)}…` : value;
  }],
} as const;

type Primitive = keyof typeof primitives;
interface Field {
  name: string;
  type: string;
  array?: { length?: number; limit?: number };
}
type Schema = Map<string, Field[]>;
const schemaCache = new WeakMap<FoxgloveChannel, Schema | string>();

function finiteNumber(value: number) {
  return Number.isFinite(value) ? value : String(value);
}

function typeName(name: string, parent: string) {
  if (name === 'Header') return 'std_msgs/Header';
  if (name.includes('/')) return name.replace(/\/(?:msg|srv|action)\//, '/');
  return `${parent.split('/')[0]}/${name}`;
}

function parseSchema(schemaName: string, definition: string): Schema {
  const schema: Schema = new Map();
  let name = typeName(schemaName, schemaName);
  let fields: Field[] = [];
  schema.set(name, fields);
  let totalFields = 0;
  for (const rawLine of definition.split('\n')) {
    const line = rawLine.split('#', 1)[0].trim();
    if (!line || /^=+$/.test(line)) continue;
    const section = /^MSG:\s+(\S+)$/.exec(line);
    if (section) {
      name = typeName(section[1], name);
      fields = schema.get(name) ?? [];
      schema.set(name, fields);
      continue;
    }
    const field = /^([\w/]+)(?:<=\d+)?(?:\[(<=)?(\d*)\])?\s+([A-Za-z_]\w*)(.*)$/.exec(line);
    if (!field) throw new Error('ros2msg 字段定义无法识别');
    const [, fieldType, bounded, arrayLength, fieldName, suffix] = field;
    if (suffix.trimStart().startsWith('=')) continue; // ROS constants are not serialized.
    if (++totalFields > MAX_SCHEMA_FIELDS) throw new Error('ros2msg 字段数量超过上限');
    const length = arrayLength ? Number(arrayLength) : undefined;
    if (length !== undefined && (!Number.isSafeInteger(length) || length > MAX_ARRAY_ITEMS)) {
      throw new Error('ros2msg 数组尺寸超过上限');
    }
    fields.push({
      name: fieldName,
      type: Object.hasOwn(primitives, fieldType) ? fieldType : typeName(fieldType, name),
      ...(arrayLength !== undefined && { array: bounded ? { limit: length } : { length } }),
    });
  }
  return schema;
}

function decodeSummary(reader: CdrReader, root: string, schema: Schema) {
  let displayedFields = 0;
  let readFields = 0;

  function value(type: string, depth: number, show: boolean): unknown {
    const primitive = primitives[type as Primitive];
    if (primitive) {
      if (show || primitive[0] === 0) return primitive[1](reader);
      reader.skip(primitive[0], primitive[0]);
      return;
    }
    return message(type, depth + 1, show);
  }

  function message(type: string, depth: number, show: boolean): Record<string, unknown> | undefined {
    const fields = schema.get(type);
    if (!fields) throw new Error(`缺少 ros2msg 类型定义 ${type}`);
    if (depth > MAX_DEPTH || (readFields += fields.length + 1) > MAX_READ_FIELDS) {
      throw new Error('ROS 2 消息结构超过检查器上限');
    }
    const output: Record<string, unknown> | undefined = show ? Object.create(null) : undefined;
    for (const field of fields) {
      const display = show && displayedFields++ < SHOWN_FIELDS;
      const fieldValue = field.array ? array(field, depth, display) : value(field.type, depth, display);
      if (output && display) output[field.name] = fieldValue;
    }
    return output;
  }

  function array(field: Field, depth: number, show: boolean): unknown {
    const length = field.array?.length ?? reader.count(field.array?.limit ?? MAX_ARRAY_ITEMS, 0);
    const sampleLength = show ? Math.min(length, SHOWN_ARRAY_ITEMS) : 0;
    const sample = Array.from({ length: sampleLength }, () => value(field.type, depth, true));
    const remaining = length - sampleLength;
    const size = primitives[field.type as Primitive]?.[0];
    if (remaining > 0 && size) {
      reader.skip(remaining * size, size);
    } else {
      if (remaining > MAX_READ_FIELDS) throw new Error('ROS 2 数组超过检查器上限');
      for (let i = 0; i < remaining; i++) value(field.type, depth, false);
    }
    return length > SHOWN_ARRAY_ITEMS ? { count: length, sample } : sample;
  }

  return message(root, 0, true);
}

export function summarizeRosMessage(channel: FoxgloveChannel, payload: Uint8Array) {
  const { encoding, schemaEncoding, schemaName } = channel;
  const summary = { message_type: schemaName, encoding, payload_bytes: payload.byteLength };
  if (encoding !== 'cdr') return { summary, note: `暂不支持解码 ${encoding} 消息，已接收原始样本` };
  if (schemaEncoding && schemaEncoding !== 'ros2msg') {
    return { summary, note: `暂不支持解码 ${schemaEncoding} 定义，已接收 CDR 样本` };
  }
  if (!channel.schema) return { summary, note: '网关未提供消息定义，已接收 CDR 样本' };

  let schema = schemaCache.get(channel);
  if (schema === undefined) {
    try {
      schema = parseSchema(schemaName, channel.schema);
    } catch (error) {
      schema = error instanceof Error ? error.message : '无法读取 ros2msg 定义';
    }
    schemaCache.set(channel, schema);
  }
  if (typeof schema === 'string') return { summary, note: schema };
  try {
    const decoded = decodeSummary(new CdrReader(payload), typeName(schemaName, schemaName), schema);
    const header = decoded?.header;
    const frameId = header && typeof header === 'object' && 'frame_id' in header && typeof header.frame_id === 'string'
      ? header.frame_id : undefined;
    return { summary: decoded, frameId };
  } catch (error) {
    return { summary, note: error instanceof Error ? error.message : 'ROS 2 消息无法解码' };
  }
}
