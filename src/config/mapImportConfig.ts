export const LOCAL_MAP_FRAME = 'local_map';
export const LOCAL_MAP_POINTS_PER_LAYER = 300_000;

const MEBIBYTE = 1024 * 1024;
export const MAP_IMPORT_LIMITS = {
  pcdBytes: 256 * MEBIBYTE,
  pickleBytes: 64 * MEBIBYTE,
  pcdDecodedBytes: 256 * MEBIBYTE,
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
