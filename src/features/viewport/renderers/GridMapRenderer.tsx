import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { SCENE_THEME } from '@/config/themeConfig';
import type { OccupancyGridData } from '@/data/contracts';

interface GridMapRendererProps {
  grid: OccupancyGridData;
  kind: 'occupancy' | 'global_costmap' | 'local_costmap';
  zOffset: number;
  opacity: number;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

/**
 * Renders ROS OccupancyGrid or Costmap as an RGBA DataTexture.
 * Unknown cells (-1) remain transparent so unknown space never appears as low cost.
 */
export function GridMapRenderer({ grid, kind, zOffset, opacity }: GridMapRendererProps) {
  const texture = useMemo(() => {
    const { width, height, data } = grid;
    const rgba = new Uint8Array(width * height * 4);
    const freeRgb = hexToRgb(SCENE_THEME.mapFloor);
    const occRgb = hexToRgb(SCENE_THEME.mapOccupied);
    const lowRgb = kind === 'local_costmap' ? SCENE_THEME.costmapLocalLow : SCENE_THEME.costmapGlobalLow;
    const highRgb = kind === 'local_costmap' ? SCENE_THEME.costmapLocalHigh : SCENE_THEME.costmapGlobalHigh;

    for (let i = 0; i < data.length; i += 1) {
      const val = data[i];
      const px = i * 4;
      if (val < 0) {
        rgba[px + 3] = 0;
        continue;
      }

      if (kind === 'occupancy') {
        const rgb = val >= 65 ? occRgb : freeRgb;
        rgba[px] = rgb[0];
        rgba[px + 1] = rgb[1];
        rgba[px + 2] = rgb[2];
        rgba[px + 3] = val >= 65 ? 240 : 225;
      } else if (val > 2) {
        const t = Math.min(1, val / 100);
        rgba[px] = Math.round(lowRgb[0] + (highRgb[0] - lowRgb[0]) * t);
        rgba[px + 1] = Math.round(lowRgb[1] + (highRgb[1] - lowRgb[1]) * t);
        rgba[px + 2] = Math.round(lowRgb[2] + (highRgb[2] - lowRgb[2]) * t);
        rgba[px + 3] = Math.round(75 + t * 145);
      }
    }

    const tex = new THREE.DataTexture(rgba, width, height, THREE.RGBAFormat);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.flipY = false; // ROS row 0 lies along origin +X, rows increase along +Y
    tex.needsUpdate = true;
    return tex;
  }, [grid, kind]);

  useEffect(() => {
    return () => {
      texture.dispose();
    };
  }, [texture]);

  const widthMeters = grid.width * grid.resolution;
  const heightMeters = grid.height * grid.resolution;

  return (
    <group
      position={[grid.origin.x, grid.origin.y, zOffset]}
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
