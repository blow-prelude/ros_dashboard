import { Html, Line } from '@react-three/drei';
import { SCENE_THEME } from '@/config/themeConfig';
import { LAYER_Z_OFFSETS } from '@/config/workbenchConfig';
import type { Pose2D } from '@/data/contracts';
import { radToDeg } from '@/features/viewport/rosMath';

interface PoseDraftMarkerProps {
  pose: Pose2D;
  kind: 'initial' | 'goal';
  highlighted?: boolean;
  showLabel?: boolean;
}

export function PoseDraftMarker({
  pose,
  kind,
  highlighted = false,
  showLabel = true,
}: PoseDraftMarkerProps) {
  const color = kind === 'goal' ? SCENE_THEME.goalPoseMarker : SCENE_THEME.initialPoseMarker;
  const label = kind === 'goal' ? '导航目标 · 草稿' : '初始位姿 · 草稿';
  const arrowLen = 1.15;
  const deg = radToDeg(pose.yawRad).toFixed(0);
  const labelPos: [number, number, number] =
    kind === 'goal' ? [0.45, 0.55, 0.12] : [-1.2, 1.05, 0.18];

  return (
    <group position={[pose.x, pose.y, LAYER_Z_OFFSETS.poseMarker]} rotation={[0, 0, pose.yawRad]}>
      {/* Base ring */}
      <mesh>
        <ringGeometry args={[0.32, highlighted ? 0.46 : 0.41, 32]} />
        <meshBasicMaterial color={color} transparent opacity={0.9} />
      </mesh>
      {/* Center dot */}
      <mesh position={[0, 0, 0.01]}>
        <circleGeometry args={[0.12, 20]} />
        <meshBasicMaterial color={color} />
      </mesh>
      {/* Heading shaft along +X */}
      <Line
        points={[
          [0, 0, 0.015],
          [arrowLen, 0, 0.015],
        ]}
        color={color}
        lineWidth={3}
      />
      {/* Arrow head */}
      <mesh position={[arrowLen, 0, 0.02]} rotation={[0, 0, -Math.PI / 2]}>
        <coneGeometry args={[0.16, 0.36, 3]} />
        <meshBasicMaterial color={color} />
      </mesh>
      {showLabel && (
        <Html position={labelPos} zIndexRange={[5, 1]} style={{ pointerEvents: 'none' }}>
          <div
            style={{
              background: kind === 'goal' ? 'rgba(37, 30, 28, 0.92)' : 'rgba(18, 41, 46, 0.92)',
              border: `1px solid ${color}`,
              borderRadius: 5,
              padding: '3px 7px',
              whiteSpace: 'nowrap',
              fontSize: 10,
              color: '#e7eef5',
            }}
          >
            <div style={{ fontWeight: 600 }}>{label}</div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 9.5, color: '#a9b8c8' }}>
              X {pose.x.toFixed(2)} Y {pose.y.toFixed(2)} {deg}°
            </div>
          </div>
        </Html>
      )}
    </group>
  );
}
