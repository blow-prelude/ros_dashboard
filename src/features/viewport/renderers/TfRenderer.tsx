import { useRef, type MutableRefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import { Html, Line } from '@react-three/drei';
import type * as THREE from 'three';
import { SCENE_THEME } from '@/config/themeConfig';
import type { Pose2D } from '@/data/contracts';

interface AxisTriadProps {
  axisLength: number;
  label?: string;
  labelOffset?: [number, number, number];
  showLabel: boolean;
}

function AxisTriad({ axisLength, label, labelOffset, showLabel }: AxisTriadProps) {
  const pos: [number, number, number] = labelOffset ?? [0.1, 0.1, axisLength * 0.45];
  return (
    <group>
      <Line points={[[0, 0, 0], [axisLength, 0, 0]]} color={SCENE_THEME.axisX} lineWidth={2} />
      <Line points={[[0, 0, 0], [0, axisLength, 0]]} color={SCENE_THEME.axisY} lineWidth={2} />
      <Line points={[[0, 0, 0], [0, 0, axisLength]]} color={SCENE_THEME.axisZ} lineWidth={2} />
      {showLabel && label && (
        <Html position={pos} zIndexRange={[5, 1]} style={{ pointerEvents: 'none' }}>
          <span
            style={{
              fontFamily: 'var(--font-mono)',
              fontSize: 10,
              padding: '1px 5px',
              borderRadius: 4,
              background: 'rgba(15, 23, 34, 0.88)',
              border: '1px solid #355269',
              color: '#e7eef5',
              whiteSpace: 'nowrap',
            }}
          >
            {label}
          </span>
        </Html>
      )}
    </group>
  );
}

interface TfRendererProps {
  poseRef: MutableRefObject<Pose2D>;
  visible: boolean;
  axisLength: number;
  showLabels: boolean;
}

/** Renders the ROS TF chain: map -> odom -> base_link -> laser_link */
export function TfRenderer({ poseRef, visible, axisLength, showLabels }: TfRendererProps) {
  const baseLinkRef = useRef<THREE.Group>(null);

  useFrame(() => {
    if (baseLinkRef.current) {
      const p = poseRef.current;
      baseLinkRef.current.position.set(p.x, p.y, 0.06);
      baseLinkRef.current.rotation.set(0, 0, p.yawRad);
    }
  });

  if (!visible) return null;

  return (
    <group>
      <group position={[0, 0, 0.05]}>
        <AxisTriad axisLength={axisLength} label="map / odom" showLabel={showLabels} />
      </group>
      <group ref={baseLinkRef}>
        <AxisTriad
          axisLength={axisLength}
          label="base_link"
          labelOffset={[-0.55, -0.75, 0.12]}
          showLabel={showLabels}
        />
        <group position={[0.18, 0, 0.55]}>
          <AxisTriad
            axisLength={axisLength * 0.55}
            label="laser_link"
            labelOffset={[0.25, 0.35, 0.42]}
            showLabel={showLabels}
          />
        </group>
      </group>
    </group>
  );
}
