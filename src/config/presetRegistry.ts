import { createDefaultLayers } from '@/config/defaultLayers';
import { A2W_PRESETS } from '@/config/unitreeA2wConfig';
import { FIXED_FRAME_OPTIONS } from '@/config/workbenchConfig';

export const WORKBENCH_PRESETS = {
  default: {
    label: '通用默认预设 (Nav2)',
    fixedFrame: 'map' as const,
    fixedFrames: FIXED_FRAME_OPTIONS,
    createLayers: createDefaultLayers,
  },
  ...A2W_PRESETS,
};

export type PresetId = keyof typeof WORKBENCH_PRESETS;
export const PRESET_IDS = Object.keys(WORKBENCH_PRESETS) as PresetId[];

export function isPresetId(value: unknown): value is PresetId {
  return typeof value === 'string' && Object.hasOwn(WORKBENCH_PRESETS, value);
}
