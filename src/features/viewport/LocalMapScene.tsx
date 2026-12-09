import { useMemo } from 'react';
import { useUiStore } from '@/app/uiStore';
import { LOCAL_MAP_LAYER_IDS } from '@/config/localMapViewConfig';
import { LOCAL_MAP_FRAME } from '@/config/mapImportConfig';
import type { PointCloudData } from '@/data/contracts';
import type { LocalMap } from '@/data/useDataSource';
import { LivePointCloud } from './renderers/LivePointCloud';

export function LocalMapScene({ map }: { map: LocalMap }) {
  const layers = useUiStore((state) => state.localMapLayers);
  const { scene, heightRange } = useMemo(() => {
    const pointClouds: Record<string, PointCloudData> = {};
    if (map.pcd) pointClouds.pcd = map.pcd.cloud;
    if (map.tomogram) pointClouds.tomogram = map.tomogram.cloud;
    return {
      scene: { current: { pointClouds } },
      heightRange: [map.bounds.min[2], map.bounds.max[2]] as const,
    };
  }, [map]);

  // Draw the transparent PCT layer over the PCD without shifting the file coordinates.
  return LOCAL_MAP_LAYER_IDS.map((id, index) =>
    layers[id].visible && map[id] && (
      <LivePointCloud key={id} layer={layers[id]} scene={scene} heightRange={heightRange}
        renderOrder={index + 1} fixedFrame={LOCAL_MAP_FRAME} resolve={noRosTransform} />
    ));
}

function noRosTransform() {
  return undefined;
}
