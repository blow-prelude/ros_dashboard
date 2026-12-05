import { SCENE_THEME } from '@/config/themeConfig';
import type { LayerConfig } from '@/data/contracts';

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
