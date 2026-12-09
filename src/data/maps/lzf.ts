import { formatMapByteLimit, MAP_IMPORT_LIMITS } from '@/config/mapImportConfig';

// A 3-byte LZF long back-reference produces at most 7 + 255 + 2 = 264 output bytes (88x).
const MAX_LZF_EXPANSION_RATIO = 88;

export async function readLzf(file: Blob, offset: number, expectedSize: number): Promise<DataView> {
  const { pcdChunkBytes, pcdDecodedBytes } = MAP_IMPORT_LIMITS;
  if (file.size - offset < 8) throw new Error('PCD 压缩数据头不完整。');
  const header = new DataView(await file.slice(offset, offset + 8).arrayBuffer());
  const compressed = header.getUint32(0, true);
  const size = header.getUint32(4, true);
  if (size > pcdDecodedBytes) throw new Error(`PCD 解压数据超过 ${formatMapByteLimit(pcdDecodedBytes)} 上限。`);
  if (size !== expectedSize || compressed === 0 || compressed !== file.size - offset - 8) {
    throw new Error('PCD 压缩长度与文件或字段布局不一致。');
  }
  if (size > compressed * MAX_LZF_EXPANSION_RATIO) {
    throw new Error('PCD LZF 压缩比超出有效范围。');
  }

  let output: Uint8Array;
  try {
    output = new Uint8Array(size);
  } catch {
    throw new Error('PCD 解压所需内存超出浏览器当前可用容量。');
  }
  let written = 0;
  let remainder = new Uint8Array(0);
  for (let start = offset + 8; start < file.size; start += pcdChunkBytes) {
    const chunk = new Uint8Array(await file.slice(start, start + pcdChunkBytes).arrayBuffer());
    const input = new Uint8Array(remainder.length + chunk.length);
    input.set(remainder);
    input.set(chunk, remainder.length);
    let cursor = 0;

    while (cursor < input.length) {
      const control = input[cursor];
      if (control < 32) {
        const literals = control + 1;
        if (cursor + 1 + literals > input.length) break;
        if (written + literals > size) throw new Error('PCD LZF 字面量超出声明长度。');
        output.set(input.subarray(cursor + 1, cursor + 1 + literals), written);
        written += literals;
        cursor += 1 + literals;
      } else {
        let length = control >> 5;
        const instructionBytes = length === 7 ? 3 : 2;
        if (cursor + instructionBytes > input.length) break;
        if (instructionBytes === 3) length += input[cursor + 1];
        length += 2;
        const distance = ((control & 31) << 8) + input[cursor + instructionBytes - 1] + 1;
        if (distance > written || written + length > size) throw new Error('PCD LZF 回溯偏移或长度无效。');
        for (let i = 0; i < length; i++, written++) output[written] = output[written - distance];
        cursor += instructionBytes;
      }
    }
    remainder = input.slice(cursor);
  }
  if (remainder.length > 0 || written !== size) throw new Error('PCD LZF 数据不完整。');
  return new DataView(output.buffer);
}
