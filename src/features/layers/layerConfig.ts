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

export interface LayerSpecMeta {
  expectedMessageType: string | null;
  candidateTopics: readonly string[];
}

/**
 * Declarative topic compatibility registry per layer kind.
 * Adding a new topic or layer requires updating config rather than branching inside UI components.
 */
export const LAYER_TOPIC_SPECS: Readonly<Record<LayerKind, LayerSpecMeta>> = {
  robot_model: {
    expectedMessageType: null,
    candidateTopics: [],
  },
  tf: {
    expectedMessageType: 'tf2_msgs/msg/TFMessage',
    candidateTopics: ['/tf'],
  },
  pointcloud: {
    expectedMessageType: 'sensor_msgs/msg/PointCloud2',
    candidateTopics: ['/points', '/points_sparse', '/points_unlinked', '/odom'],
  },
  occupancy_map: {
    expectedMessageType: 'nav_msgs/msg/OccupancyGrid',
    candidateTopics: ['/map', '/map_missing', '/plan'],
  },
  costmap: {
    expectedMessageType: 'nav_msgs/msg/OccupancyGrid',
    candidateTopics: ['/global_costmap', '/local_costmap', '/map_missing'],
  },
  path: {
    expectedMessageType: 'nav_msgs/msg/Path',
    candidateTopics: ['/plan', '/plan_alt', '/points'],
  },
  image_projection: {
    expectedMessageType: 'sensor_msgs/msg/CompressedImage',
    candidateTopics: ['/camera/front/compressed', '/camera/rear/compressed'],
  },
};

export const LAYER_PROPERTY_BOUNDS = {
  pointSize: { min: 1.0, max: 6.0, step: 0.5 },
  opacity: { min: 0.1, max: 1.0, step: 0.05 },
  lineWidth: { min: 1, max: 6, step: 0.5 },
  axisLength: { min: 0.3, max: 2.0, step: 0.1 },
} as const;

export const POINT_CLOUD_COLOR_PRESETS: readonly { label: string; value: string }[] = [
  { label: '工业蓝', value: SCENE_THEME.pointCloudDefault },
  { label: '青绿', value: SCENE_THEME.pointCloudAlt },
  { label: '告警橙', value: SCENE_THEME.globalPath },
];

export function createDefaultLayers(): LayerConfig[] {
  return [
    {
      id: 'robot_model',
      kind: 'robot_model',
      label: '机器人模型',
      visible: true,
      modelName: 'demo_rover (简化模型)',
      opacity: 1,
    },
    {
      id: 'tf',
      kind: 'tf',
      label: 'TF 坐标系',
      visible: true,
      axisLength: 1.1,
      showLabels: true,
    },
    {
      id: 'pointcloud',
      kind: 'pointcloud',
      label: '点云',
      visible: true,
      topic: '/points',
      pointSize: 2.2,
      color: SCENE_THEME.pointCloudDefault,
      opacity: 0.95,
    },
    {
      id: 'occupancy_map',
      kind: 'occupancy_map',
      label: '占据地图',
      visible: true,
      topic: '/map',
      opacity: 0.95,
    },
    {
      id: 'global_costmap',
      kind: 'costmap',
      variant: 'global',
      label: '全局代价地图',
      visible: true,
      topic: '/global_costmap',
      opacity: 0.55,
    },
    {
      id: 'local_costmap',
      kind: 'costmap',
      variant: 'local',
      label: '局部代价地图',
      visible: false,
      topic: '/local_costmap',
      opacity: 0.65,
    },
    {
      id: 'path',
      kind: 'path',
      label: '规划路径',
      visible: true,
      topic: '/plan',
      lineWidth: 3.0,
      showLocalPath: true,
    },
    {
      id: 'image_3d',
      kind: 'image_projection',
      label: '图像(3D投影)',
      visible: false,
      topic: '/camera/front/compressed',
      calibrated: false,
      opacity: 0.8,
    },
  ];
}

export interface LayerBindingStatus {
  ok: boolean;
  health: TopicHealth;
  message: string;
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

  const expectedType = LAYER_TOPIC_SPECS[layer.kind].expectedMessageType;
  const meta = topics.find((t) => t.name === layer.topic);
  if (!meta || meta.status === 'no_data') {
    return { ok: false, health: 'no_data', message: `无数据：${layer.topic}` };
  }
  if (expectedType && meta.messageType !== expectedType) {
    return {
      ok: false,
      health: 'type_mismatch',
      message: `类型不匹配：期望 ${expectedType.split('/').pop()}，实际 ${meta.messageType.split('/').pop()}`,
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
