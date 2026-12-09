export const LOCAL_MAP_FRAME = 'local_map';
export const LOCAL_MAP_POINTS_PER_LAYER = 300_000;

const MEBIBYTE = 1024 * 1024;
const GIBIBYTE = 1024 * MEBIBYTE;

export const MAP_IMPORT_LIMITS = {
  pcdBytes: 2 * GIBIBYTE,
  pickleBytes: 1 * GIBIBYTE,
  pcdDecodedBytes: 512 * MEBIBYTE,
  pcdChunkBytes: MEBIBYTE,
  pcdHeaderBytes: 64 * 1024,
  pcdColumns: 4096,
  pcdTokenBytes: 128,
  pickleOpcodes: 4096,
  pickleStack: 128,
  pickleMemo: 256,
  pickleTextBytes: 128,
  tomogramSlices: 4096,
} as const;

export function formatMapByteLimit(bytes: number): string {
  if (bytes >= GIBIBYTE && bytes % GIBIBYTE === 0) return `${bytes / GIBIBYTE} GiB`;
  if (bytes % MEBIBYTE === 0) return `${bytes / MEBIBYTE} MiB`;
  return `${(bytes / MEBIBYTE).toFixed(1)} MiB`;
}
