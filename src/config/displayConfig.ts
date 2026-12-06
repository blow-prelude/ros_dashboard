import type { LayerKind } from '@/data/contracts';

export const DISPLAY_CONFIG_FILE = {
  format: 'ros2-workbench/display-config',
  version: 1,
  maxBytes: 256 * 1024,
} as const;

export const DISPLAY_CONFIG_LIMITS = {
  layerCount: 64,
  labelLength: 64,
  idLength: 96,
  nameLength: 255,
  frameWhitelistCount: 256,
  decaySeconds: 600,
  zBias: 1,
} as const;

export const ROS_TOPIC_NAME_PATTERN = /^(?:\/[A-Za-z_]\w*)+$/;
export const TF_FRAME_NAME_PATTERN = /^[\w.-]+(?:\/[\w.-]+)*$/;
export const TF_TREE_DISPLAY_LIMIT = 48;
export const TF_FRAME_SCOPES = [
  { id: 'auto', label: '自动' },
  { id: 'tree', label: '当前 TF 树' },
  { id: 'preset', label: '仅预设帧' },
] as const;

export const LAYER_ADD_OPTIONS = {
  tf: 'TF 坐标系',
  pointcloud: '点云 / 激光扫描',
  path: '三维路径',
  markers: '可视化标记',
  occupancy_map: '占据地图',
} satisfies Partial<Record<LayerKind, string>>;

export type AddableLayerKind = keyof typeof LAYER_ADD_OPTIONS;

export const LAYER_MESSAGE_TYPES: Readonly<Record<LayerKind, readonly string[]>> = {
  robot_model: [],
  tf: ['tf2_msgs/msg/TFMessage'],
  pointcloud: ['sensor_msgs/msg/PointCloud2', 'sensor_msgs/msg/LaserScan'],
  occupancy_map: ['nav_msgs/msg/OccupancyGrid'],
  costmap: ['nav_msgs/msg/OccupancyGrid'],
  path: ['nav_msgs/msg/Path'],
  markers: ['visualization_msgs/msg/Marker', 'visualization_msgs/msg/MarkerArray'],
  image_projection: ['sensor_msgs/msg/CompressedImage'],
};

export const LAYER_PROPERTY_BOUNDS = {
  pointSize: { min: 1, max: 6, step: 0.5 },
  opacity: { min: 0.1, max: 1, step: 0.05 },
  lineWidth: { min: 1, max: 6, step: 0.5 },
  axisLength: { min: 0.3, max: 2, step: 0.1 },
} as const;
