import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { PointCloudData } from '@/data/contracts';

interface PointCloudRendererProps {
  cloud: PointCloudData;
  pointSize: number;
  color: string;
  opacity: number;
}

/**
 * Renders 20,000+ LiDAR points in a single BufferGeometry draw call.
 */
export function PointCloudRenderer({ cloud, pointSize, color, opacity }: PointCloudRendererProps) {
  const geometry = useMemo(() => {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(cloud.positions, 3));
    geom.computeBoundingSphere();
    return geom;
  }, [cloud]);

  useEffect(() => {
    return () => {
      geometry.dispose();
    };
  }, [geometry]);

  return (
    <points geometry={geometry} frustumCulled={false}>
      <pointsMaterial
        color={color}
        size={pointSize * 0.045}
        sizeAttenuation
        transparent
        opacity={opacity}
        depthWrite={false}
      />
    </points>
  );
}
