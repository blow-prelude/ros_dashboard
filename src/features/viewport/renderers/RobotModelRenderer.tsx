import { useRef, type MutableRefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import type * as THREE from 'three';
import { SCENE_THEME } from '@/config/themeConfig';
import type { Pose2D, SceneBoxObstacle } from '@/data/contracts';

interface RobotModelRendererProps {
  poseRef: MutableRefObject<Pose2D>;
  visible: boolean;
  opacity: number;
  isOmnidirectional: boolean;
}

const WHEEL_OFFSETS: readonly [number, number, number][] = [
  [0.34, 0.38, 0.14],
  [0.34, -0.38, 0.14],
  [-0.34, 0.38, 0.14],
  [-0.34, -0.38, 0.14],
];

/**
 * Simplified demonstration robot model (explicitly not a loaded user URDF).
 * Syncs position/yaw inside useFrame from poseRef to avoid React re-renders at 20Hz.
 */
export function RobotModelRenderer({
  poseRef,
  visible,
  opacity,
  isOmnidirectional,
}: RobotModelRendererProps) {
  const groupRef = useRef<THREE.Group>(null);
  const lidarRingRef = useRef<THREE.Mesh>(null);

  useFrame((_, delta) => {
    if (groupRef.current) {
      const p = poseRef.current;
      groupRef.current.position.set(p.x, p.y, 0);
      groupRef.current.rotation.set(0, 0, p.yawRad);
    }
    if (lidarRingRef.current) {
      lidarRingRef.current.rotation.z += delta * 2.4;
    }
  });

  if (!visible) return null;

  return (
    <group ref={groupRef}>
      <mesh position={[0, 0, 0.03]}>
        <ringGeometry args={[0.62, 0.67, 36]} />
        <meshBasicMaterial color={SCENE_THEME.robotAccent} transparent opacity={0.55 * opacity} />
      </mesh>

      <mesh position={[0, 0, 0.28]}>
        <boxGeometry args={[0.96, 0.68, 0.32]} />
        <meshStandardMaterial
          color={SCENE_THEME.robotBody}
          roughness={0.45}
          metalness={0.25}
          transparent={opacity < 1}
          opacity={opacity}
        />
      </mesh>

      {/* Front heading indicator (+X face) */}
      <mesh position={[0.485, 0, 0.32]}>
        <boxGeometry args={[0.04, 0.44, 0.1]} />
        <meshBasicMaterial color={SCENE_THEME.robotAccent} transparent={opacity < 1} opacity={opacity} />
      </mesh>

      {WHEEL_OFFSETS.map(([wx, wy, wz], idx) => (
        <mesh key={idx} position={[wx, wy, wz]} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[0.14, 0.14, 0.12, 16]} />
          <meshStandardMaterial
            color={isOmnidirectional ? '#38566b' : SCENE_THEME.robotWheel}
            roughness={0.7}
            transparent={opacity < 1}
            opacity={opacity}
          />
        </mesh>
      ))}

      <mesh position={[0.16, 0, 0.52]} rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[0.14, 0.16, 0.16, 20]} />
        <meshStandardMaterial
          color={SCENE_THEME.robotLidarBase}
          roughness={0.35}
          metalness={0.4}
          transparent={opacity < 1}
          opacity={opacity}
        />
      </mesh>
      <mesh ref={lidarRingRef} position={[0.16, 0, 0.61]} rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[0.12, 0.12, 0.04, 16]} />
        <meshBasicMaterial color={SCENE_THEME.robotLidarTop} transparent={opacity < 1} opacity={opacity} />
      </mesh>
    </group>
  );
}

interface WarehouseGeometryProps {
  obstacles: readonly SceneBoxObstacle[];
  is2D: boolean;
}

/** Static warehouse racks and walls (flattened in 2D top-down view to prevent map occlusion) */
export function WarehouseGeometry({ obstacles, is2D }: WarehouseGeometryProps) {
  return (
    <group>
      {obstacles.map((obs) => {
        const h = is2D ? 0.04 : obs.zHeight;
        return (
          <mesh key={obs.id} position={[obs.x + obs.w / 2, obs.y + obs.h / 2, h / 2 + 0.005]}>
            <boxGeometry args={[obs.w, obs.h, h]} />
            <meshStandardMaterial
              color={obs.kind === 'wall' ? SCENE_THEME.wallSide : SCENE_THEME.rackTop}
              roughness={0.75}
              metalness={0.1}
              transparent={is2D}
              opacity={is2D ? 0.45 : 0.88}
            />
          </mesh>
        );
      })}
    </group>
  );
}
