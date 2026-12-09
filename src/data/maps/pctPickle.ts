import { formatMapByteLimit, MAP_IMPORT_LIMITS } from '@/config/mapImportConfig';

type FloatingSize = 2 | 4 | 8;

interface Dtype {
  kind: 'dtype';
  size: FloatingSize;
  byteOrder?: '<' | '>';
}

export interface NumericArray {
  kind: 'array';
  shape: number[];
  order: 'C' | 'F';
  read: (index: number) => number;
}

interface GlobalTag {
  kind: 'global';
  name: 'dtype' | 'frombuffer' | 'scalar';
}

type Value = number | string | boolean | null | Uint8Array | Value[] | Map<string, Value> | GlobalTag | Dtype | NumericArray;
const MARK = Symbol('pickle mark');
const KEYS = new Set(['data', 'center', 'resolution', 'slice_h0', 'slice_dh']);

function fail(message: string): never {
  throw new Error(`PCT pickle ${message}。`);
}

class Input {
  private readonly view: DataView;
  private cursor = 0;
  private frameEnd: number | undefined;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get done(): boolean {
    return this.cursor === this.view.byteLength;
  }

  opcode(): number {
    if (this.cursor === this.frameEnd) this.frameEnd = undefined;
    return this.byte();
  }

  startFrame(): void {
    if (this.frameEnd !== undefined) fail('包含嵌套数据帧');
    const size = this.unsigned(8);
    const end = this.cursor + size;
    if (end > this.view.byteLength) fail('数据帧长度无效');
    this.frameEnd = end;
  }

  byte(): number {
    return this.view.getUint8(this.advance(1));
  }

  unsigned(size: 2 | 4 | 8): number {
    const offset = this.advance(size);
    if (size === 2) return this.view.getUint16(offset, true);
    if (size === 4) return this.view.getUint32(offset, true);
    const value = Number(this.view.getBigUint64(offset, true));
    if (!Number.isSafeInteger(value)) fail('长度超出范围');
    return value;
  }

  int(): number {
    return this.view.getInt32(this.advance(4), true);
  }

  long(): number {
    const length = this.byte();
    if (length > 7) fail('整数超出范围');
    const first = this.advance(length);
    let value = 0;
    for (let i = length - 1; i >= 0; i--) {
      const byte = this.view.getUint8(first + i);
      value = value * 256 + (i === length - 1 && byte > 127 ? byte - 256 : byte);
    }
    if (!Number.isSafeInteger(value)) fail('整数超出范围');
    return value;
  }

  float(): number {
    return this.view.getFloat64(this.advance(8), false);
  }

  block(size: number): Uint8Array {
    const start = this.advance(size);
    return this.bytes.subarray(start, start + size);
  }

  private advance(size: number): number {
    const start = this.cursor;
    if (size > (this.frameEnd ?? this.view.byteLength) - start) fail('数据或帧边界不完整');
    this.cursor += size;
    return start;
  }
}

function globalTag(moduleName: Value, name: Value): GlobalTag {
  if (moduleName === 'numpy' && name === 'dtype') return { kind: 'global', name };
  if ((moduleName === 'numpy.core.numeric' || moduleName === 'numpy._core.numeric') && name === '_frombuffer') {
    return { kind: 'global', name: 'frombuffer' };
  }
  if ((moduleName === 'numpy.core.multiarray' || moduleName === 'numpy._core.multiarray') && name === 'scalar') {
    return { kind: 'global', name };
  }
  return fail('引用了不受支持的对象');
}

function isDtype(value: Value): value is Dtype {
  return value !== null && typeof value === 'object' && 'kind' in value && value.kind === 'dtype';
}

function scalarReader(bytes: Uint8Array, dtype: Dtype): (index: number) => number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const littleEndian = dtype.byteOrder === '<';
  if (dtype.size === 4) return index => view.getFloat32(index * 4, littleEndian);
  if (dtype.size === 8) return index => view.getFloat64(index * 8, littleEndian);
  return index => {
    const bits = view.getUint16(index * 2, littleEndian);
    const sign = bits & 0x8000 ? -1 : 1;
    const exponent = (bits >> 10) & 31;
    const fraction = bits & 1023;
    if (exponent === 31) return fraction ? NaN : sign * Infinity;
    if (exponent === 0) return sign * fraction * 2 ** -24;
    return sign * (1024 + fraction) * 2 ** (exponent - 25);
  };
}

function readKnownValue(target: Value, args: Value): Value {
  if (target === null || typeof target !== 'object' || !('kind' in target) || target.kind !== 'global' || !Array.isArray(args)) {
    return fail('包含不受支持的构造方式');
  }
  if (target.name === 'dtype') {
    const [kind, align, copy] = args;
    if (args.length !== 3 || align !== false || copy !== true ||
      (kind !== 'f2' && kind !== 'f4' && kind !== 'f8')) {
      return fail('只支持 f2、f4 或 f8 浮点 dtype');
    }
    return { kind: 'dtype', size: Number(kind[1]) as FloatingSize };
  }

  if (target.name === 'scalar') {
    const [dtype, bytes] = args;
    if (args.length !== 2 || !isDtype(dtype) || !dtype.byteOrder ||
      !(bytes instanceof Uint8Array) || bytes.byteLength !== dtype.size) {
      return fail('NumPy 标量格式无效');
    }
    return scalarReader(bytes, dtype)(0);
  }

  const [bytes, dtype, shape, order] = args;
  if (args.length !== 4 || !(bytes instanceof Uint8Array) || !isDtype(dtype) || !dtype.byteOrder ||
    !Array.isArray(shape) || (shape.length !== 1 && shape.length !== 4) ||
    !shape.every((value): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0) ||
    (order !== 'C' && order !== 'F')) {
    return fail('NumPy 数组维度、dtype 或顺序无效');
  }
  const elements = shape.reduce((count, dimension) => count * dimension, 1);
  if (!Number.isSafeInteger(elements) || elements * dtype.size !== bytes.byteLength) {
    return fail('NumPy 数组维度和缓冲长度不一致');
  }
  return { kind: 'array', shape, order, read: scalarReader(bytes, dtype) };
}

function readDtypeState(target: Value, state: Value): void {
  if (!isDtype(target) || target.byteOrder || !Array.isArray(state) || state.length !== 8) {
    fail('包含不受支持的 NumPy 状态');
  }
  const [version, byteOrder, subarray, names, fields, elementSize, alignment, flags] = state;
  if (version !== 3 || (byteOrder !== '<' && byteOrder !== '>') || subarray !== null || names !== null ||
    fields !== null || elementSize !== -1 || alignment !== -1 || flags !== 0) {
    fail('dtype 字节序或布局无效');
  }
  target.byteOrder = byteOrder;
}

/** Interprets the PCT data schema with inert tags and fixed numeric readers. */
export function readPctRecord(bytes: Uint8Array): ReadonlyMap<string, Value> {
  if (bytes.byteLength > MAP_IMPORT_LIMITS.pickleBytes) {
    fail(`文件超过 ${formatMapByteLimit(MAP_IMPORT_LIMITS.pickleBytes)} 上限`);
  }
  const input = new Input(bytes);
  if (input.byte() !== 0x80 || input.byte() !== 5) fail('要求协议 5');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const root = new Map<string, Value>();
  const stack: Array<Value | typeof MARK> = [];
  const marks: number[] = [];
  const memo: Value[] = [];
  let started = false;

  const peek = (): Value => {
    const value = stack[stack.length - 1];
    if (value === undefined || value === MARK) return fail('栈格式无效');
    return value;
  };
  const pop = (): Value => {
    const value = peek();
    stack.pop();
    return value;
  };
  const markItems = (): Value[] => {
    const marker = marks.pop();
    if (marker === undefined) return fail('缺少容器边界');
    const items = stack.splice(marker);
    // The marker was the most recent MARK, so the remaining entries are values.
    return items.slice(1) as Value[];
  };
  const memoValue = (index: number): Value => {
    if (index >= memo.length) return fail('引用不存在');
    return memo[index];
  };
  const text = (size: number): string => {
    if (size > MAP_IMPORT_LIMITS.pickleTextBytes) return fail('字符串超过长度上限');
    const block = input.block(size);
    try {
      return decoder.decode(block);
    } catch {
      return fail('字符串不是有效的 UTF-8');
    }
  };
  const setItems = (items: Value[]) => {
    if (peek() !== root || items.length % 2 !== 0) fail('字典格式无效');
    for (let i = 0; i < items.length; i += 2) {
      const key = items[i];
      if (typeof key !== 'string' || !KEYS.has(key) || root.has(key)) fail('包含未知或重复的字典键');
      root.set(key, items[i + 1]);
    }
  };

  for (let step = 0; step < MAP_IMPORT_LIMITS.pickleOpcodes; step++) {
    if (stack.length > MAP_IMPORT_LIMITS.pickleStack) fail('嵌套结构超出上限');
    const opcode = input.opcode();
    // Only the fixed operations used by numeric, in-band PCT protocol-5 records.
    switch (opcode) {
      case 0x95: input.startFrame(); break; // FRAME
      case 0x7d: // EMPTY_DICT
        if (started || stack.length > 0) fail('只能包含一个顶层字典');
        started = true;
        stack.push(root);
        break;
      case 0x28: marks.push(stack.length); stack.push(MARK); break; // MARK
      case 0x94: // MEMOIZE
        if (memo.length >= MAP_IMPORT_LIMITS.pickleMemo) fail('引用数量超出上限');
        memo.push(peek());
        break;
      case 0x68: stack.push(memoValue(input.byte())); break; // BINGET
      case 0x6a: stack.push(memoValue(input.unsigned(4))); break; // LONG_BINGET
      case 0x8c: stack.push(text(input.byte())); break; // SHORT_BINUNICODE
      case 0x58: stack.push(text(input.unsigned(4))); break; // BINUNICODE
      case 0x8d: stack.push(text(input.unsigned(8))); break; // BINUNICODE8
      case 0x43: stack.push(input.block(input.byte())); break; // SHORT_BINBYTES
      case 0x42: stack.push(input.block(input.unsigned(4))); break; // BINBYTES
      case 0x8e: // BINBYTES8
      case 0x96: stack.push(input.block(input.unsigned(8))); break; // BYTEARRAY8
      case 0x47: stack.push(input.float()); break; // BINFLOAT
      case 0x4a: stack.push(input.int()); break; // BININT
      case 0x4b: stack.push(input.byte()); break; // BININT1
      case 0x4d: stack.push(input.unsigned(2)); break; // BININT2
      case 0x8a: stack.push(input.long()); break; // LONG1
      case 0x4e: stack.push(null); break; // NONE
      case 0x88: stack.push(true); break; // NEWTRUE
      case 0x89: stack.push(false); break; // NEWFALSE
      case 0x74: stack.push(markItems()); break; // TUPLE
      case 0x85: stack.push([pop()]); break; // TUPLE1
      case 0x86: {
        const end = pop();
        stack.push([pop(), end]);
        break;
      }
      case 0x87: {
        const end = pop();
        const middle = pop();
        stack.push([pop(), middle, end]);
        break;
      }
      case 0x93: { // STACK_GLOBAL: data tag only
        const name = pop();
        stack.push(globalTag(pop(), name));
        break;
      }
      case 0x52: { // REDUCE: select an explicit numeric layout
        const args = pop();
        stack.push(readKnownValue(pop(), args));
        break;
      }
      case 0x62: { // BUILD: validate a primitive dtype state
        const state = pop();
        readDtypeState(peek(), state);
        break;
      }
      case 0x75: setItems(markItems()); break; // SETITEMS
      case 0x73: {
        const value = pop();
        setItems([pop(), value]);
        break;
      }
      case 0x2e: // STOP
        if (!started || !input.done || stack.length !== 1 || stack[0] !== root) fail('文件结束位置或顶层字典无效');
        return root;
      default: return fail(`包含不受支持的操作码 0x${opcode.toString(16).padStart(2, '0')}`);
    }
  }
  return fail('操作数量超出上限');
}

export function isNumericArray(value: Value | undefined): value is NumericArray {
  return value !== undefined && value !== null && typeof value === 'object' && 'kind' in value && value.kind === 'array';
}
