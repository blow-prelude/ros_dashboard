import { createDefaultLayers } from '@/config/defaultLayers';
import { A2W_CAMERA_PRESETS, A2W_SCENE } from '@/config/a2wViewportConfig';
import {
  GO2_SIM_CAMERA_PRESETS, GO2_SIM_DECAY_OPTIONS, GO2_SIM_PRESETS, GO2_SIM_SCENE, GO2_SIM_TOPIC_CHOICES,
} from '@/config/go2SimConfig';
import { A2W_DECAY_OPTIONS, A2W_PRESETS, A2W_TOPICS, A2W_TOPIC_CHOICES } from '@/config/unitreeA2wConfig';
import { FIXED_FRAME_OPTIONS } from '@/config/workbenchConfig';

export const LIVE_PROFILES = {
  a2w: {
    gateway: 'Unitree A2W 网关',
    badge: '真机 · 只读',
    topicLabel: '真机',
    waiting: '等待真机数据',
    initialPreset: 'a2w_mapping',
    camera: A2W_CAMERA_PRESETS,
    scene: A2W_SCENE,
    worldFrame: 'camera_init',
    movingFrames: ['body', 'base'],
    followFrames: ['base', 'body'],
    accumulationTopic: A2W_TOPICS.lioCloud,
    preserveHistoryDuringStall: false,
    topicChoices: A2W_TOPIC_CHOICES,
    decayOptions: A2W_DECAY_OPTIONS,
  },
  go2_sim: {
    gateway: 'Go2 / Go2w 仿真网关',
    badge: '仿真 · 只读',
    topicLabel: '仿真',
    waiting: '等待仿真数据',
    initialPreset: 'go2_sim_mapping',
    camera: GO2_SIM_CAMERA_PRESETS,
    scene: GO2_SIM_SCENE,
    worldFrame: GO2_SIM_SCENE.worldFrame,
    movingFrames: [GO2_SIM_SCENE.followFrame],
    followFrames: [GO2_SIM_SCENE.followFrame],
    accumulationTopic: GO2_SIM_SCENE.accumulationTopic,
    preserveHistoryDuringStall: GO2_SIM_SCENE.preserveHistoryDuringStall,
    topicChoices: GO2_SIM_TOPIC_CHOICES,
    decayOptions: GO2_SIM_DECAY_OPTIONS,
  },
} as const;

export const WORKBENCH_PRESETS = {
  default: {
    label: '通用默认预设 (Nav2)',
    fixedFrame: 'map' as const,
    fixedFrames: FIXED_FRAME_OPTIONS,
    createLayers: createDefaultLayers,
    liveProfile: null,
  },
  a2w_mapping: { ...A2W_PRESETS.a2w_mapping, liveProfile: 'a2w' as const },
  a2w_navigation: { ...A2W_PRESETS.a2w_navigation, liveProfile: 'a2w' as const },
  go2_sim_mapping: { ...GO2_SIM_PRESETS.go2_sim_mapping, liveProfile: 'go2_sim' as const },
};

export type PresetId = keyof typeof WORKBENCH_PRESETS;
export const PRESET_IDS = Object.keys(WORKBENCH_PRESETS) as PresetId[];

export function isPresetId(value: unknown): value is PresetId {
  return typeof value === 'string' && Object.hasOwn(WORKBENCH_PRESETS, value);
}
