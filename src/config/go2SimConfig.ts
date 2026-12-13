import type { LayerConfig } from '@/data/contracts';
import { SCENE_THEME } from './themeConfig';
import { CAMERA_PRESETS, LAYER_Z_OFFSETS, NETWORK_VALIDATION } from './workbenchConfig';

export const GO2_SIM_DEVICE_ID = 'go2-sim';

export const GO2_SIM_LIVE_CONFIG = {
  gatewayName: 'Go2 / Go2w 仿真',
  deviceDescription: '通过当前站点的 Go2 / Go2w 仿真网关接入 ROS 2 数据、目标点与规划器参数',
  chassisLabel: '四足 / 轮腿仿真',
  robotDomainId: NETWORK_VALIDATION.domainId.defaultValue,
  websocketPath: '/api/go2-sim/ws',
  websocketHandshakeMs: 7000,
  retryStartMs: 1000,
  retryMaxMs: 15_000,
  streamTimeoutMs: 2500,
  localPathTimeoutMs: 3500,
  healthIntervalMs: 1000,
  inspectorIntervalMs: 200,
  telemetryIntervalMs: 100,
  parameterTimeoutMs: 4000,
  robotTfTimeoutMs: 1000,
  mapAlignmentTfTimeoutMs: 2500,
  tfInterpolationSpanNs: 300_000_000n,
  maxClockLeadNs: 500_000_000n,
  goalTopic: '/clicked_point',
  goalSchemaName: 'geometry_msgs/msg/PointStamped',
  goalFrameId: 'map',
  goalCooldownMs: 500,
  goalMaxHorizontalM: 500,
  goalMaxVerticalM: 100,
} as const;

export const GO2_SIM_TOPICS = {
  worldCloud: '/fastlio2/world_cloud',
  bodyCloud: '/fastlio2/body_cloud',
  trajectory: '/fastlio2/lio_path',
  loopMarkers: '/pgo/loop_markers',
  pctPath: '/pct_path',
  scanPath: '/plan',
  pctMarker: '/pct_marker',
  clickedPoint: '/clicked_point',
  navLocalPcd: 'local://pcd',
  navLocalTomogram: 'local://tomogram',
  tf: '/tf',
  tfStatic: '/tf_static',
  clock: '/clock',
  odometry: '/fastlio2/lio_odom',
} as const;

export const GO2_SIM_TOPIC_TYPES: Readonly<Record<string, string>> = {
  [GO2_SIM_TOPICS.worldCloud]: 'sensor_msgs/msg/PointCloud2',
  [GO2_SIM_TOPICS.bodyCloud]: 'sensor_msgs/msg/PointCloud2',
  [GO2_SIM_TOPICS.trajectory]: 'nav_msgs/msg/Path',
  [GO2_SIM_TOPICS.loopMarkers]: 'visualization_msgs/msg/MarkerArray',
  [GO2_SIM_TOPICS.pctPath]: 'nav_msgs/msg/Path',
  [GO2_SIM_TOPICS.scanPath]: 'nav_msgs/msg/Path',
  [GO2_SIM_TOPICS.pctMarker]: 'visualization_msgs/msg/Marker',
  [GO2_SIM_TOPICS.clickedPoint]: 'geometry_msgs/msg/PointStamped',
  [GO2_SIM_TOPICS.tf]: 'tf2_msgs/msg/TFMessage',
  [GO2_SIM_TOPICS.tfStatic]: 'tf2_msgs/msg/TFMessage',
  [GO2_SIM_TOPICS.clock]: 'rosgraph_msgs/msg/Clock',
  [GO2_SIM_TOPICS.odometry]: 'nav_msgs/msg/Odometry',
};

const origin = [0, 0, 0] as const;

export const GO2_SIM_CAMERA_PRESETS = {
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

export const GO2_SIM_SCENE = {
  worldFrame: 'lidar',
  followFrame: 'body',
  keyFrames: ['lidar', 'body', 'map'],
  labelOffsets: [[8, -27], [8, 4], [-48, -14]],
  gridSize: 48,
  gridDivisions: 48,
  gridOffset: LAYER_Z_OFFSETS.worldGrid,
  colorSampleBudget: 2048,
  accumulationTopic: GO2_SIM_TOPICS.worldCloud,
  preserveHistoryDuringStall: true,
  accumulation: {
    maxPoints: 100_000,
    samplesPerScan: 8_000,
    voxelSize: 0.08,
  },
  pathMaxPoints: 10_000,
  pathArrow: { spacingM: 1, maxCount: 256, radius: 0.1, length: 0.28 },
} as const;

const defaultDecaySec = 60;
const cloudLayerId = 'go2_sim_lio_cloud';
const navLiveCloudLayerId = 'go2_sim_nav_live_cloud';
const fixedFrames = (['lidar', 'map'] as const).map((id) => ({ id, label: id }));
const navFixedFrames = (['map', 'lidar', 'body'] as const).map((id) => ({ id, label: id }));
const navFrames = ['map', 'lidar', 'body'] as const;

export const GO2_SIM_TOPIC_CHOICES: Readonly<Record<string, readonly string[]>> = {
  [cloudLayerId]: [GO2_SIM_TOPICS.worldCloud, GO2_SIM_TOPICS.bodyCloud],
  [navLiveCloudLayerId]: [GO2_SIM_TOPICS.worldCloud, GO2_SIM_TOPICS.bodyCloud],
};

export const GO2_SIM_DECAY_OPTIONS = [0, defaultDecaySec, 180, 600] as const;

export const GO2_SIM_PRESETS = {
  go2_sim_mapping: {
    label: 'Go2 / Go2w 仿真 · 建图',
    viewMode: '3d',
    fixedFrame: GO2_SIM_SCENE.worldFrame,
    fixedFrames,
    createLayers: (): LayerConfig[] => [
      {
        id: 'tf', kind: 'tf', label: '关键 TF 坐标系', visible: true,
        axisLength: 0.8, showLabels: true, frameWhitelist: GO2_SIM_SCENE.keyFrames,
      },
      {
        id: cloudLayerId, kind: 'pointcloud', label: 'FAST-LIO2 去畸变点云', visible: true,
        topic: GO2_SIM_TOPICS.worldCloud, decaySec: defaultDecaySec, color: SCENE_THEME.pointCloudDefault,
        colorMode: 'axis_z', pointSize: 2, opacity: 0.9,
      },
      {
        id: 'go2_sim_lio_trajectory', kind: 'path', label: 'LIO 移动轨迹', visible: true,
        topic: GO2_SIM_TOPICS.trajectory, lineWidth: 3, showLocalPath: false,
        preserveZ: true, color: SCENE_THEME.localPath,
      },
      {
        id: 'go2_sim_pgo_loops', kind: 'markers', label: 'PGO 回环', visible: true,
        topic: GO2_SIM_TOPICS.loopMarkers, opacity: 1,
      },
    ],
  },
  go2_sim_navigation: {
    label: 'Go2 仿真 · 导航',
    viewMode: '3d',
    fixedFrame: 'map',
    fixedFrames: navFixedFrames,
    createLayers: (): LayerConfig[] => [
      {
        id: 'tf', kind: 'tf', label: '关键 TF 坐标系', visible: true,
        axisLength: 0.7, showLabels: true, frameWhitelist: navFrames,
      },
      {
        id: 'go2_sim_nav_pcd', kind: 'pointcloud', label: '本地 PCD 底图', visible: true,
        topic: GO2_SIM_TOPICS.navLocalPcd, colorMode: 'axis_z', pointSize: 2,
        opacity: 0.45, color: SCENE_THEME.pointCloudDefault,
      },
      {
        id: 'go2_sim_nav_tomogram', kind: 'pointcloud', label: '本地 PCT 层析地图', visible: true,
        topic: GO2_SIM_TOPICS.navLocalTomogram, colorMode: 'traversability', pointSize: 3,
        opacity: 0.75, color: SCENE_THEME.pointCloudAlt,
      },
      {
        id: 'go2_sim_pct_path', kind: 'path', label: 'PCT 全局规划路径', visible: true,
        topic: GO2_SIM_TOPICS.pctPath, lineWidth: 3.5, showLocalPath: false,
        preserveZ: true, zBias: 0.03, showArrows: true, color: '#eb5fe6',
      },
      {
        id: 'go2_sim_scan_path', kind: 'path', label: 'SCAN 局部轨迹', visible: true,
        topic: GO2_SIM_TOPICS.scanPath, lineWidth: 3, showLocalPath: false,
        preserveZ: true, zBias: 0.05, color: '#22b58b',
      },
      {
        id: 'go2_sim_pct_marker', kind: 'markers', label: 'PCT 起终点标记', visible: true,
        topic: GO2_SIM_TOPICS.pctMarker, opacity: 1,
      },
      {
        id: navLiveCloudLayerId, kind: 'pointcloud', label: 'FAST-LIO2 实时点云', visible: true,
        topic: GO2_SIM_TOPICS.worldCloud, decaySec: 0, colorMode: 'axis_z',
        pointSize: 2, opacity: 0.85, color: SCENE_THEME.pointCloudDefault,
      },
    ],
  },
} as const;
