/**
 * Centralized application configuration.
 * Avoids magic numbers, duplicate option lists, and hardcoded phase labels across components.
 */
export const WORKBENCH_BREAKPOINTS = {
  wideMinPx: 1680,
  laptopMinPx: 1280,
} as const;

/**
 * Explicit Z-axis stacking offsets (meters, ROS Z-up) to prevent WebGL Z-fighting
 * when rendering coplanar occupancy maps, costmaps, paths, and interactive markers.
 */
export const LAYER_Z_OFFSETS = {
  worldGrid: -0.004,
  occupancyMap: 0.0,
  globalCostmap: 0.008,
  localCostmap: 0.016,
  globalPath: 0.035,
  localPath: 0.042,
  poseMarker: 0.055,
} as const;

export const SIMULATION_CONFIG = {
  poseStepHz: 20,
  hardwareUpdateHz: 1,
  cameraFps: 15,
  topicMessageThrottleMs: 200,
  summarySampleCount: 3,
} as const;

export const PERSISTENCE_CONFIG = {
  storageKey: 'ros_workbench_prefs_v1',
  schemaVersion: 2,
} as const;

export const NETWORK_VALIDATION = {
  domainId: {
    min: 0,
    max: 232,
    defaultValue: 0,
    linuxRecommendedMax: 101,
  },
  port: {
    min: 1,
    max: 65535,
    defaultValue: 8765,
  },
  defaultSubnetLabel: 'eth0 · 192.0.2.0/24（示例受控网段）',
  defaultManualIp: '192.0.2.10',
} as const;

export const CAMERA_PRESETS = {
  sceneCenter: [11, 8, 0] as readonly [number, number, number],
  perspective3d: {
    position: [24, -6, 17] as readonly [number, number, number],
    target: [11, 8, 0.3] as readonly [number, number, number],
    fov: 45,
    near: 0.1,
    far: 300,
  },
  orthographic2d: {
    position: [11, 8, 30] as readonly [number, number, number],
    target: [11, 8, 0] as readonly [number, number, number],
    defaultZoom: 32,
    minZoom: 10,
    maxZoom: 120,
  },
  zoomStepFactor: 1.2,
  followLerpFactor: 0.14,
} as const;

export const TELEOP_LIMIT_BOUNDS = {
  vx: { min: 0.05, max: 1.0, step: 0.05, defaultMax: 0.3, unit: 'm/s' },
  vy: { min: 0.05, max: 0.8, step: 0.05, defaultMax: 0.25, unit: 'm/s' },
  wz: { min: 0.1, max: 1.5, step: 0.05, defaultMax: 0.6, unit: 'rad/s' },
} as const;

export interface SelectOption<T extends string = string> {
  id: T;
  label: string;
  badge?: string;
  description: string;
}

export const FIXED_FRAME_OPTIONS: readonly SelectOption<'map' | 'odom' | 'base_link'>[] = [
  { id: 'map', label: 'map', description: '全局地图固定坐标系（默认）' },
  { id: 'odom', label: 'odom', description: '里程计连续坐标系' },
  { id: 'base_link', label: 'base_link', description: '以机器人本体中心为原点' },
];

export const DISCOVERY_MODE_OPTIONS: readonly SelectOption<'subnet' | 'mdns'>[] = [
  {
    id: 'subnet',
    label: '受控子网探测（主选）',
    badge: '主选',
    description: '由网关在管理员允许的局域网子网内限速探测已装 Agent 的设备，支持超时与取消。',
  },
  {
    id: 'mdns',
    label: 'mDNS 广播发现（备选）',
    badge: '备选',
    description: '机器人侧 Agent 主动广播服务名与 IP，无需扫网段、秒级发现、不触发企业内网告警。',
  },
];

export const ROS_BRIDGE_OPTIONS: readonly SelectOption<'rosbridge' | 'foxglove_bridge' | 'agent_binary'>[] = [
  {
    id: 'rosbridge',
    label: 'rosbridge_suite + roslibjs',
    badge: '主选',
    description: '上手快、资料成熟，适合中小数据量调试。',
  },
  {
    id: 'foxglove_bridge',
    label: 'foxglove_bridge (C++ 二进制)',
    badge: '备选 A',
    description: '原生 CDR 二进制协议，适合高密度 3D 点云与高频地图。',
  },
  {
    id: 'agent_binary',
    label: 'Agent 体素降采样二进制流',
    badge: '备选 B',
    description: '机器人侧先行降采样/限频后推送紧凑二进制帧，节省 Wi-Fi 带宽。',
  },
];

export const VIDEO_CHANNEL_OPTIONS: readonly SelectOption<'go2rtc_webrtc' | 'ros_compressed'>[] = [
  {
    id: 'go2rtc_webrtc',
    label: 'go2rtc · RTSP → WebRTC',
    badge: '主选',
    description: '网络摄像头低延迟 WebRTC 播放，支持 MSE/HLS 降级。',
  },
  {
    id: 'ros_compressed',
    label: 'ROS 图像话题 / CompressedImage',
    badge: '备选',
    description: '适配无 RTSP 的 USB / 深度相机，由后端转码或限频下发压缩帧。',
  },
];

export interface MappingModeSpec {
  id: '2d' | '3d';
  label: string;
  slamAlgorithms: readonly SelectOption[];
  navPlanners: readonly SelectOption[];
  saveArtifactsHint: string;
}

export const MAPPING_MODE_CATALOG: Record<'2d' | '3d', MappingModeSpec> = {
  '2d': {
    id: '2d',
    label: '2D 建图',
    slamAlgorithms: [
      { id: 'slam_toolbox', label: 'slam_toolbox', description: 'ROS 2 官方推荐 2D 激光建图（示例配置）' },
      { id: 'cartographer_2d', label: 'Cartographer 2D', description: '2D 子图激光建图（示例配置）' },
    ],
    navPlanners: [
      { id: 'nav2_smac2d', label: 'Nav2 · SmacPlanner2D', description: 'Nav2 2D 混合规划器（示例配置）' },
      { id: 'nav2_navfn', label: 'Nav2 · NavFnPlanner', description: 'Nav2 经典栅格规划器（示例配置）' },
    ],
    saveArtifactsHint: '三期接入后端后可保存 2D 栅格（.pgm/.yaml）或位姿图',
  },
  '3d': {
    id: '3d',
    label: '3D 建图',
    slamAlgorithms: [
      { id: 'rtabmap', label: 'RTAB-Map', description: 'RGB-D / 激光 3D 建图（示例配置）' },
      { id: 'fast_lio2', label: 'FAST-LIO2', description: '紧耦合激光惯性 3D 里程计建图（示例配置）' },
    ],
    navPlanners: [
      { id: 'nav2_smac_hybrid', label: 'Nav2 · SmacHybrid', description: '地面机器人 2.5D 导航规划（非三维飞行导航）' },
    ],
    saveArtifactsHint: '三期接入后端后可保存 3D 点云（.pcd）或建图数据库（.db）',
  },
};

export interface DemoCameraSource {
  id: string;
  code: string;
  label: string;
  topic: string;
  resolution: string;
  fps: number;
  yawOffsetRad: number;
}

export const DEMO_CAMERA_SOURCES: readonly DemoCameraSource[] = [
  {
    id: 'front',
    code: 'CAM 01',
    label: '前视相机',
    topic: '/camera/front/compressed',
    resolution: '1280×720',
    fps: SIMULATION_CONFIG.cameraFps,
    yawOffsetRad: 0,
  },
  {
    id: 'rear',
    code: 'CAM 02',
    label: '后视相机',
    topic: '/camera/rear/compressed',
    resolution: '1280×720',
    fps: SIMULATION_CONFIG.cameraFps,
    yawOffsetRad: Math.PI,
  },
];

export const PHASE_NOTICES = {
  demoBadge: 'DEMO · 未连接真机',
  demoFooter: '演示模式 · 未连接真实机器人',
  noNetworkScan: '一期仅展示内置虚拟设备，不会向真实局域网发包。',
  navDisabledReason: '需接入第三阶段 Nav2 NavigateToPose Action 接口',
  mappingDisabledReason: '需接入第三阶段机器人建图服务与能力声明',
  saveMapDisabledReason: '保存地图已统一收口至此，需接入后端建图服务后启用',
  imageLayerNotice: '图像图层仅用于带相机内参与外参 TF 的 3D 空间投影；常规实时画面请在场景右下角“视频画中画”查看。',
  safetyDisclaimer: '网页停止不等同于硬件物理急停',
} as const;
