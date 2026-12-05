import { CAMERA_PRESETS, LAYER_Z_OFFSETS } from './workbenchConfig';
import { A2W_PRESETS } from './unitreeA2wConfig';

const origin = [0, 0, 0] as const;

export const A2W_CAMERA_PRESETS = {
  ...CAMERA_PRESETS,
  sceneCenter: origin,
  perspective3d: {
    ...CAMERA_PRESETS.perspective3d,
    position: [10, -15, 12] as const,
    target: origin,
    far: 600,
  },
  orthographic2d: {
    ...CAMERA_PRESETS.orthographic2d,
    position: [0, 0, 80] as const,
    target: origin,
    far: 400,
  },
} as const;

export const A2W_SCENE = {
  keyFrames: A2W_PRESETS.a2w_mapping.fixedFrames.map(({ id }) => id),
  labelOffsets: [[8, -27], [8, 4], [-48, -14], [-48, 14]],
  gridSize: 48,
  gridDivisions: 48,
  gridOffset: LAYER_Z_OFFSETS.worldGrid,
  colorSampleBudget: 2048,
  accumulation: {
    maxPoints: 100_000,
    samplesPerScan: 8_000,
    voxelSize: 0.08,
  },
  pathArrow: { spacingM: 1, maxCount: 256, radius: 0.1, length: 0.28 },
} as const;
