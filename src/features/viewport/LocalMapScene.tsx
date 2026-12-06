import { useMemo } from 'react';
import { useUiStore, type LocalMapLayer } from '@/app/uiStore';
import { LOCAL_MAP_LAYERS } from '@/config/localMapViewConfig';
import { LOCAL_MAP_FRAME } from '@/config/mapImportConfig';
import type { PointCloudData } from '@/data/contracts';
import type { LocalMap } from '@/data/useDataSource';
import { LivePointCloud } from './renderers/LivePointCloud';

export function LocalMapScene({ map }: { map: LocalMap }) {
  const layers = useUiStore((state) => state.localMapLayers);
  const scene = useMemo(() => {
    const pointClouds: Record<string, PointCloudData> = {};
    if (map.pcd) pointClouds.pcd = map.pcd;
    if (map.tomogram) pointClouds.tomogram = map.tomogram;
    return { current: { pointClouds } };
  }, [map]);

  return (Object.keys(LOCAL_MAP_LAYERS) as LocalMapLayer[]).map((id) =>
    layers[id] && map[id] && (
      <LivePointCloud key={id} layer={LOCAL_MAP_LAYERS[id]} scene={scene}
        fixedFrame={LOCAL_MAP_FRAME} resolve={noRosTransform} />
    ));
}

function noRosTransform() {
  return undefined;
}
