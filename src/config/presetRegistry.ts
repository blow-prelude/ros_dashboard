import { createDefaultLayers } from '@/config/defaultLayers';
import { A2W_CAMERA_PRESETS, A2W_SCENE } from '@/config/a2wViewportConfig';
import { LAYER_ADD_OPTIONS } from '@/config/displayConfig';
import {
  GO2_SIM_CAMERA_PRESETS, GO2_SIM_DECAY_OPTIONS, GO2_SIM_PRESETS, GO2_SIM_SCENE, GO2_SIM_TOPICS, GO2_SIM_TOPIC_CHOICES,
} from '@/config/go2SimConfig';
import { A2W_DECAY_OPTIONS, A2W_PRESETS, A2W_TOPICS, A2W_TOPIC_CHOICES } from '@/config/unitreeA2wConfig';
import { FIXED_FRAME_OPTIONS } from '@/config/workbenchConfig';
import type { LayerConfig, LiveProfileId } from '@/data/contracts';

export const LIVE_PROFILES = {
  a2w: {
    gateway: 'Unitree A2W 网关',
    badge: '真机 · 实时',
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
    globalPathTopic: A2W_TOPICS.pct,
    localPathTopic: A2W_TOPICS.scan,
    plannerServers: ['pct', 'scan'] as const,
  },
  go2_sim: {
    gateway: 'Go2 / Go2w 仿真网关',
    badge: '仿真 · 实时',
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
    globalPathTopic: GO2_SIM_TOPICS.pctPath,
    localPathTopic: GO2_SIM_TOPICS.scanPath,
    plannerServers: ['scan'] as const,
  },
  generic: {
    gateway: 'ROS 2 网关',
    badge: 'ROS 2 · 实时',
    topicLabel: 'ROS 2',
    waiting: '等待 ROS 2 数据',
    initialPreset: 'custom',
    camera: A2W_CAMERA_PRESETS,
    scene: { ...A2W_SCENE, keyFrames: [], labelOffsets: [] },
    worldFrame: 'map',
    movingFrames: [],
    followFrames: ['base_link', 'base_footprint'],
    accumulationTopic: null,
    preserveHistoryDuringStall: false,
    topicChoices: {} as Readonly<Record<string, readonly string[]>>,
    decayOptions: [],
    globalPathTopic: '/plan',
    localPathTopic: '/local_plan',
    plannerServers: [] as const,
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
  go2_sim_navigation: { ...GO2_SIM_PRESETS.go2_sim_navigation, liveProfile: 'go2_sim' as const },
  custom: {
    label: '自定义 ROS 2',
    fixedFrame: 'map',
    fixedFrames: FIXED_FRAME_OPTIONS,
    createLayers: (): LayerConfig[] => [
      { id: 'tf', kind: 'tf', label: LAYER_ADD_OPTIONS.tf, visible: true, axisLength: 0.8, showLabels: true },
    ],
    liveProfile: 'generic' as const,
  },
};

export type PresetId = keyof typeof WORKBENCH_PRESETS;
export const PRESET_IDS = Object.keys(WORKBENCH_PRESETS) as PresetId[];

export function isPresetId(value: unknown): value is PresetId {
  return typeof value === 'string' && Object.hasOwn(WORKBENCH_PRESETS, value);
}

export function matchesLivePreset(source: LiveProfileId | undefined, preset: LiveProfileId | null): boolean {
  return preset !== null && ((source ?? 'a2w') === preset || source === 'generic' || preset === 'generic');
}
