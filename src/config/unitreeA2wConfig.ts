import type { FixedFrameId, LayerConfig, PointCloudLayerConfig } from '@/data/contracts';

const CLICKED_POINT = '/clicked_point';

export const A2W_LIVE_CONFIG = {
  robotDomainId: 28,
  websocketPath: '/api/a2w/ws',
  websocketHandshakeMs: 7000,
  plannerParamsPath: '/api/a2w/planner-params',
  plannerParamsTimeoutMs: 4000,
  telemetryIntervalMs: 100,
  velocityTimeoutMs: 500,
  retryStartMs: 1000,
  retryMaxMs: 15_000,
  streamTimeoutMs: 2500,
  localPathTimeoutMs: 3500,
  healthIntervalMs: 1000,
  inspectorIntervalMs: 200,
  robotTfTimeoutMs: 1000,
  mapAlignmentTfTimeoutMs: 1200,
  goalTopic: CLICKED_POINT,
  goalSchemaName: 'geometry_msgs/msg/PointStamped',
  goalFrameId: 'map',
  goalCooldownMs: 500,
  goalMaxHorizontalM: 500,
  goalMaxVerticalM: 100,
  clockAnchorMaxAgeMs: 2500,
  clockRewindNs: 2_000_000_000n,
  tfInterpolationSpanNs: 300_000_000n,
  maxCloudPoints: 300_000,
  maxCloudBytes: 48 * 1024 * 1024,
} as const;

const frames = ['map', 'camera_init', 'body', 'base'] as const;
const fixedFrames = frames.map((id: FixedFrameId) => ({ id, label: id }));
const model: LayerConfig = {
  id: 'robot_model', kind: 'robot_model', label: '机器人模型', visible: false,
  modelName: '未接入 URDF', opacity: 1,
};
const tf: LayerConfig = {
  id: 'tf', kind: 'tf', label: '关键 TF 坐标系', visible: true,
  axisLength: 0.8, showLabels: true, frameWhitelist: frames,
};
const cloud: Omit<PointCloudLayerConfig, 'id' | 'label' | 'topic'> = {
  kind: 'pointcloud', visible: true, color: '#b4c2cc', colorMode: 'axis_z',
  pointSize: 2, opacity: 0.9,
};

export const A2W_TOPICS = {
  lioCloud: '/fast_lio/cloud_registered',
  lioBodyCloud: '/fast_lio/cloud_registered_body',
  trajectory: '/path',
  loopMarkers: '/pgo/loop_markers',
  pcd: 'asset://pcd',
  pcdRos: '/localizer/map_cloud',
  tomogram: 'asset://tomogram',
  tomogramRos: '/tomogram',
  pct: '/pct_path',
  pctRaw: '/pct_path_raw',
  scan: '/local_planner/optimal_path',
  velocity: '/a2/telemetry/velocity',
  clickedPoint: CLICKED_POINT,
} as const;

export const A2W_TOPIC_CHOICES: Readonly<Record<string, readonly string[]>> = {
  a2w_lio_cloud: [A2W_TOPICS.lioCloud, A2W_TOPICS.lioBodyCloud],
  a2w_offline_pcd: [A2W_TOPICS.pcd, A2W_TOPICS.pcdRos],
  a2w_tomogram: [A2W_TOPICS.tomogram, A2W_TOPICS.tomogramRos],
  a2w_pct_path: [A2W_TOPICS.pct, A2W_TOPICS.pctRaw],
};

export const A2W_DECAY_OPTIONS = [0, 60, 180, 600] as const;

export const A2W_PRESETS = {
  a2w_mapping: {
    label: 'Unitree A2W · 建图',
    fixedFrame: 'camera_init' as const,
    fixedFrames,
    createLayers: (): LayerConfig[] => [
      { ...model }, { ...tf },
      {
        ...cloud, id: 'a2w_lio_cloud', label: 'FAST-LIO 去畸变点云',
        topic: A2W_TOPICS.lioCloud, decaySec: 0,
      },
      {
        id: 'a2w_lio_traj', kind: 'path', label: '建图移动路径', visible: true,
        topic: A2W_TOPICS.trajectory, lineWidth: 3, showLocalPath: false, preserveZ: true, color: '#28dc5a',
      },
      {
        id: 'a2w_pgo_loops', kind: 'markers', label: 'PGO 回环', visible: true,
        topic: A2W_TOPICS.loopMarkers, opacity: 1,
      },
    ],
  },
  a2w_navigation: {
    label: 'Unitree A2W · 导航',
    fixedFrame: 'map' as const,
    fixedFrames,
    createLayers: (): LayerConfig[] => [
      { ...model }, { ...tf, axisLength: 0.7 },
      {
        ...cloud, id: 'a2w_offline_pcd', label: '离线 PCD 点云地图',
        topic: A2W_TOPICS.pcd, opacity: 0.35, pointSize: 1.8,
      },
      {
        ...cloud, id: 'a2w_tomogram', label: '层析地图', topic: A2W_TOPICS.tomogram,
        pointSize: 3, opacity: 0.75, colorMode: 'traversability',
      },
      {
        id: 'a2w_pct_path', kind: 'path', label: 'PCT 全局规划路径', visible: true,
        topic: A2W_TOPICS.pct, lineWidth: 3.5, showLocalPath: false, preserveZ: true,
        zBias: 0.03, showArrows: true, color: '#eb5fe6',
      },
      {
        id: 'a2w_scan_path', kind: 'path', label: 'SCAN 局部避障路径', visible: true,
        topic: A2W_TOPICS.scan, lineWidth: 3, showLocalPath: false, preserveZ: true,
        zBias: 0.05, useVertexColor: true, color: '#22b58b',
      },
      {
        ...cloud, id: 'a2w_live_scan', label: '实时配准点云', visible: false,
        topic: A2W_TOPICS.lioCloud, opacity: 0.45, colorMode: 'flat',
      },
    ],
  },
} as const;

