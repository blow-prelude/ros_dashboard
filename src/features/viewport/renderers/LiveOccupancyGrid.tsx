import { useEffect, useRef, type RefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type {
  CostmapLayerConfig, OccupancyGridData, OccupancyMapLayerConfig, SceneSnapshot,
} from '@/data/contracts';
import { getPersistentSceneTransform, useDataSource } from '@/data/useDataSource';
import { gridLayerStyle, updateGridTexture, type GridStyle } from './gridTexture';

interface GridProps {
  layer: OccupancyMapLayerConfig | CostmapLayerConfig;
  fixedFrame: string;
  scene: RefObject<SceneSnapshot>;
}

export function LiveOccupancyGrid({ layer, fixedFrame, scene }: GridProps) {
  const source = useDataSource();
  const root = useRef<THREE.Group>(null);
  const origin = useRef<THREE.Group>(null);
  const mesh = useRef<THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>>(null);
  const texture = useRef<THREE.DataTexture>();
  const rendered = useRef<{ grid: OccupancyGridData; style: GridStyle }>();
  const [style, zOffset] = gridLayerStyle(layer);

  useEffect(() => () => texture.current?.dispose(), []);

  useFrame(({ gl }) => {
    const group = root.current;
    const originGroup = origin.current;
    const plane = mesh.current;
    if (!group || !originGroup || !plane) return;
    const grid = scene.current?.occupancyGrids[layer.topic];
    if (!grid || Math.max(grid.width, grid.height) > gl.capabilities.maxTextureSize) {
      group.visible = false;
      if (texture.current) {
        plane.material.map = null;
        plane.material.needsUpdate = true;
        texture.current.dispose();
        texture.current = undefined;
        rendered.current = undefined;
      }
      return;
    }
    const transform = getPersistentSceneTransform(source, fixedFrame, grid);
    group.visible = Boolean(transform);
    if (!transform) return;
    group.position.set(...transform.translation);
    const { x, y, z, w } = transform.rotation;
    group.quaternion.set(x, y, z, w);

    if (rendered.current?.grid !== grid || rendered.current.style !== style) {
      const nextTexture = updateGridTexture(grid, style, texture.current);
      if (nextTexture !== texture.current) {
        plane.material.map = nextTexture;
        plane.material.needsUpdate = true;
        texture.current = nextTexture;
      }
      const width = grid.width * grid.resolution;
      const height = grid.height * grid.resolution;
      originGroup.position.set(grid.origin.x, grid.origin.y, (grid.originZ ?? 0) + zOffset);
      originGroup.rotation.z = grid.origin.yawRad;
      plane.position.set(width / 2, height / 2, 0);
      plane.scale.set(width, height, 1);
      rendered.current = { grid, style };
    }
  });

  return <group ref={root} visible={false}>
    <group ref={origin}>
      <mesh ref={mesh} renderOrder={Math.round(zOffset * 1000)}>
        <planeGeometry />
        <meshBasicMaterial transparent opacity={layer.opacity} depthWrite={false} side={THREE.DoubleSide} />
      </mesh>
    </group>
  </group>;
}
