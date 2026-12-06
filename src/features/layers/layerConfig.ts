import { LAYER_MESSAGE_TYPES } from '@/config/displayConfig';
import { SCENE_THEME } from '@/config/themeConfig';
import type {
  FixedFrameId,
  LayerConfig,
  LayerKind,
  TfEdge,
  TopicHealth,
  TopicMeta,
} from '@/data/contracts';
import { resolveTfTransform } from '@/features/viewport/rosMath';

export const DEMO_LAYER_TOPICS: Readonly<Record<LayerKind, readonly string[]>> = {
  robot_model: [],
  tf: ['/tf'],
  pointcloud: ['/points', '/points_sparse', '/points_unlinked', '/odom'],
  occupancy_map: ['/map', '/map_missing', '/plan'],
  costmap: ['/global_costmap', '/local_costmap', '/map_missing'],
  path: ['/plan', '/plan_alt', '/points'],
  markers: [],
  image_projection: ['/camera/front/compressed', '/camera/rear/compressed'],
};

export const POINT_CLOUD_COLOR_PRESETS: readonly { label: string; value: string }[] = [
  { label: '工业蓝', value: SCENE_THEME.pointCloudDefault },
  { label: '青绿', value: SCENE_THEME.pointCloudAlt },
  { label: '告警橙', value: SCENE_THEME.globalPath },
];

export { createDefaultLayers } from '@/config/defaultLayers';

export interface LayerBindingStatus {
  ok: boolean;
  health: TopicHealth;
  message: string;
}

function shortType(messageType: string): string {
  return messageType.split('/').at(-1) ?? messageType;
}

export function acceptsLayerTopic(kind: LayerKind, messageType: string): boolean {
  const normalized = messageType.replace('/msg/', '/');
  return LAYER_MESSAGE_TYPES[kind].some((expected) => expected.replace('/msg/', '/') === normalized);
}

export function describeTopicMismatch(kind: LayerKind, messageType: string): string {
  return `类型不匹配：期望 ${LAYER_MESSAGE_TYPES[kind].map(shortType).join(' / ')}，实际 ${shortType(messageType)}`;
}

export function evaluateLayerTopicBinding(
  layer: LayerConfig,
  topics: readonly TopicMeta[],
  tfEdges: readonly TfEdge[],
  fixedFrame: FixedFrameId,
): LayerBindingStatus {
  if (layer.kind === 'robot_model') {
    return { ok: true, health: 'active', message: '简化演示模型' };
  }
  if (layer.kind === 'tf') {
    return { ok: true, health: 'active', message: `参考系 ${fixedFrame}` };
  }
  if (layer.kind === 'image_projection') {
    if (!layer.calibrated) {
      return { ok: false, health: 'no_data', message: '未标定（缺相机内参/外参 TF）' };
    }
  }

  if (!layer.topic) return { ok: false, health: 'no_data', message: '请选择话题' };
  const meta = topics.find((t) => t.name === layer.topic);
  if (!meta || meta.status === 'no_data') {
    return { ok: false, health: 'no_data', message: `无数据：${layer.topic}` };
  }
  if (!acceptsLayerTopic(layer.kind, meta.messageType)) {
    return {
      ok: false,
      health: 'type_mismatch',
      message: describeTopicMismatch(layer.kind, meta.messageType),
    };
  }
  if (meta.frameId) {
    const tfResult = resolveTfTransform(tfEdges, fixedFrame, meta.frameId);
    if (!tfResult.ok) {
      return { ok: false, health: 'missing_tf', message: tfResult.reason };
    }
  }
  return { ok: true, health: 'active', message: `${meta.hz} Hz · 示例数据` };
}
