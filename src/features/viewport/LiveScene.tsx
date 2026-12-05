import { useCallback, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { useUiStore } from '@/app/uiStore';
import { useDataSource } from '@/data/useDataSource';
import { A2W_SCENE } from '@/config/a2wViewportConfig';
import { SCENE_THEME } from '@/config/themeConfig';
import type { SceneSnapshot } from '@/data/contracts';
import { LivePointCloud } from './renderers/LivePointCloud';
import { LivePath } from './renderers/LivePath';
import { LiveTf } from './renderers/LiveTf';

export function LiveScene() {
  const source = useDataSource();
  const layers = useUiStore((state) => state.layers);
  const fixedFrame = useUiStore((state) => state.fixedFrame);
  const scene = useRef<SceneSnapshot | null>(null);
  const resolve = useCallback((target: string, from: string, stamp?: bigint) =>
    source.getLiveTransform?.(target, from, stamp), [source]);

  useFrame(() => {
    scene.current = source.mode === 'live' ? source.getSceneSnapshot() : null;
  }, -2);

  return (
    <>
      <color attach="background" args={[SCENE_THEME.background]} />
      <gridHelper args={[A2W_SCENE.gridSize, A2W_SCENE.gridDivisions, SCENE_THEME.gridMajor, SCENE_THEME.gridMinor]}
        position={[0, 0, A2W_SCENE.gridOffset]} rotation={[Math.PI / 2, 0, 0]} />
      {layers.filter((layer) => layer.visible).map((layer) => {
        const props = { scene, fixedFrame, resolve };
        switch (layer.kind) {
          case 'pointcloud':
            return <LivePointCloud key={layer.id} layer={layer} {...props} />;
          case 'path':
            return <LivePath key={layer.id} layer={layer} {...props} />;
          case 'tf':
            return <LiveTf key={layer.id} layer={layer} {...props} />;
          default:
            return null;
        }
      })}
    </>
  );
}
