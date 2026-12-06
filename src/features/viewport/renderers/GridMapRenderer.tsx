import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { OccupancyGridData } from '@/data/contracts';
import { updateGridTexture, type GridStyle } from './gridTexture';

interface GridMapRendererProps {
  grid: OccupancyGridData;
  kind: GridStyle;
  zOffset: number;
  opacity: number;
}

/**
 * Renders ROS OccupancyGrid or Costmap as an RGBA DataTexture.
 * Unknown cells (-1) remain transparent so unknown space never appears as low cost.
 */
export function GridMapRenderer({ grid, kind, zOffset, opacity }: GridMapRendererProps) {
  const texture = useMemo(() => updateGridTexture(grid, kind), [grid, kind]);

  useEffect(() => {
    return () => {
      texture.dispose();
    };
  }, [texture]);

  const widthMeters = grid.width * grid.resolution;
  const heightMeters = grid.height * grid.resolution;

  return (
    <group
      position={[grid.origin.x, grid.origin.y, (grid.originZ ?? 0) + zOffset]}
      rotation={[0, 0, grid.origin.yawRad]}
    >
      <mesh position={[widthMeters / 2, heightMeters / 2, 0]} renderOrder={Math.round(zOffset * 1000)}>
        <planeGeometry args={[widthMeters, heightMeters]} />
        <meshBasicMaterial
          map={texture}
          transparent
          opacity={opacity}
          depthWrite={false}
          side={THREE.DoubleSide}
        />
      </mesh>
    </group>
  );
}
