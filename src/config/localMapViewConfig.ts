import type { PointCloudLayerConfig } from '@/data/contracts';
import type { LocalMapLayer } from '@/data/useDataSource';
import { SCENE_THEME } from '@/config/themeConfig';

export const LOCAL_MAP_LAYER_IDS = ['pcd', 'tomogram'] as const satisfies readonly LocalMapLayer[];

export const LOCAL_MAP_LAYERS = {
  pcd: {
    id: 'local_pcd', kind: 'pointcloud', topic: 'pcd', label: 'PCD 点云地图',
    visible: true, colorMode: 'axis_z', color: SCENE_THEME.pointCloudDefault, pointSize: 2, opacity: 0.7,
  },
  tomogram: {
    id: 'local_tomogram', kind: 'pointcloud', topic: 'tomogram', label: 'PCT 层析地图',
    visible: true, colorMode: 'traversability', color: SCENE_THEME.pointCloudAlt, pointSize: 3, opacity: 0.85,
  },
} as const satisfies Record<LocalMapLayer, PointCloudLayerConfig>;

export const LOCAL_MAP_VIEW = {
  fitPadding: 1.2,
  minimumRadiusM: 0.5,
  minimumCameraDistanceM: 0.1,
  maximumDistanceRadii: 32,
} as const;
