import { useCallback, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { useUiStore } from '@/app/uiStore';
import { useDataSource } from '@/data/useDataSource';
import { LIVE_PROFILES } from '@/config/presetRegistry';
import { SCENE_THEME } from '@/config/themeConfig';
import type { LiveProfileId, SceneSnapshot } from '@/data/contracts';
import { LivePointCloud } from './renderers/LivePointCloud';
import { LivePath } from './renderers/LivePath';
import { LiveTf } from './renderers/LiveTf';
import { LiveMarkers } from './renderers/LiveMarkers';
import { LiveOccupancyGrid } from './renderers/LiveOccupancyGrid';
import { LivePlannerOverlays } from './renderers/LivePlannerOverlays';

interface LiveSceneProps {
  profileId: LiveProfileId;
  active: boolean;
  connectedProfile: boolean;
}

export function LiveScene({ profileId, active, connectedProfile }: LiveSceneProps) {
  const source = useDataSource();
  const layers = useUiStore((state) => state.layers);
  const fixedFrame = useUiStore((state) => state.fixedFrame);
  const scene = useRef<SceneSnapshot | null>(null);
  const epoch = useRef(0);
  const profile = LIVE_PROFILES[profileId];
  const config = profile.scene;
  const resolve = useCallback((target: string, from: string, stamp?: bigint) =>
    connectedProfile ? source.getLiveTransform?.(target, from, stamp) : undefined, [source, connectedProfile]);

  useFrame(() => {
    scene.current = connectedProfile ? source.getSceneSnapshot() : null;
    epoch.current = source.getLiveSceneEpoch?.() ?? 0;
  }, -2);

  return (
    <group visible={active}>
      <gridHelper args={[config.gridSize, config.gridDivisions, SCENE_THEME.gridMajor, SCENE_THEME.gridMinor]}
        position={[0, 0, config.gridOffset]} rotation={[Math.PI / 2, 0, 0]} />
      {profileId === 'a2w' && active && connectedProfile && source.liveProfile === 'a2w'
        && <LivePlannerOverlays scene={scene} fixedFrame={fixedFrame} resolve={resolve} />}
      {layers.filter((layer) => layer.visible).map((layer) => {
        const props = { scene, fixedFrame, resolve };
        switch (layer.kind) {
          case 'pointcloud':
            return <LivePointCloud key={layer.id} layer={layer} profile={profile} active={active} epoch={epoch} {...props} />;
          case 'path':
            return active && <LivePath key={layer.id} layer={layer} {...props} />;
          case 'tf':
            return active && <LiveTf key={layer.id} layer={layer} labelOffsets={config.labelOffsets} {...props} />;
          case 'markers':
            return active && <LiveMarkers key={layer.id} layer={layer} {...props} />;
          case 'occupancy_map':
          case 'costmap':
            return active && <LiveOccupancyGrid key={layer.id} layer={layer} {...props} />;
          default:
            return null;
        }
      })}
    </group>
  );
}
