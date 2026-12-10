import { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Html, Line } from '@react-three/drei';
import * as THREE from 'three';
import { SCENE_THEME } from '@/config/themeConfig';
import type { GoalPoint3D, RobotDataSource } from '@/data/contracts';

type TransformLookup = NonNullable<RobotDataSource['getLiveTransform']>;

interface LiveGoalMarkerProps {
  draft: GoalPoint3D | null;
  lastSent: GoalPoint3D | null;
  fixedFrame: string;
  resolve: TransformLookup;
  picking?: boolean;
}

const SAME_POINT_EPS_M = 0.005;

function isSamePoint(a: GoalPoint3D | null, b: GoalPoint3D | null): boolean {
  if (!a || !b || a.frameId !== b.frameId) return false;
  return (
    Math.abs(a.x - b.x) < SAME_POINT_EPS_M &&
    Math.abs(a.y - b.y) < SAME_POINT_EPS_M &&
    Math.abs(a.z - b.z) < SAME_POINT_EPS_M
  );
}

interface SingleGoalPinProps {
  point: GoalPoint3D;
  kind: 'draft' | 'sent';
  fixedFrame: string;
  resolve: TransformLookup;
  highlighted?: boolean;
}

function SingleGoalPin({ point, kind, fixedFrame, resolve, highlighted = false }: SingleGoalPinProps) {
  const groupRef = useRef<THREE.Group>(null);
  const scratchPoint = useRef(new THREE.Vector3());
  const scratchQuat = useRef(new THREE.Quaternion());

  useFrame(() => {
    const group = groupRef.current;
    if (!group) return;
    if (fixedFrame === point.frameId) {
      group.visible = true;
      group.position.set(point.x, point.y, point.z);
      group.quaternion.identity();
      return;
    }
    const transform = resolve(fixedFrame, point.frameId);
    if (!transform) {
      group.visible = false;
      return;
    }
    group.visible = true;
    const { translation, rotation } = transform;
    scratchQuat.current.set(rotation.x, rotation.y, rotation.z, rotation.w);
    scratchPoint.current.set(point.x, point.y, point.z).applyQuaternion(scratchQuat.current);
    group.position.set(
      scratchPoint.current.x + translation[0],
      scratchPoint.current.y + translation[1],
      scratchPoint.current.z + translation[2],
    );
    group.quaternion.copy(scratchQuat.current);
  });

  const isDraft = kind === 'draft';
  const color = isDraft ? SCENE_THEME.goalPoseMarker : '#64d2c7';
  const stemHeight = isDraft ? 0.56 : 0.42;
  const ringInner = isDraft ? 0.18 : 0.24;
  const ringOuter = isDraft ? (highlighted ? 0.28 : 0.25) : 0.30;
  const label = isDraft ? '导航目标 · 待发送' : '已下发目标';

  return (
    <group ref={groupRef} visible={false}>
      <mesh position={[0, 0, 0.015]}>
        <ringGeometry args={[ringInner, ringOuter, 32]} />
        <meshBasicMaterial color={color} transparent opacity={0.92} side={THREE.DoubleSide} />
      </mesh>
      <mesh position={[0, 0, 0.02]}>
        <circleGeometry args={[0.06, 16]} />
        <meshBasicMaterial color={color} side={THREE.DoubleSide} />
      </mesh>
      <Line points={[[-0.36, 0, 0.02], [-0.12, 0, 0.02]]} color={color} lineWidth={2} />
      <Line points={[[0.12, 0, 0.02], [0.36, 0, 0.02]]} color={color} lineWidth={2} />
      <Line points={[[0, -0.36, 0.02], [0, -0.12, 0.02]]} color={color} lineWidth={2} />
      <Line points={[[0, 0.12, 0.02], [0, 0.36, 0.02]]} color={color} lineWidth={2} />
      <Line points={[[0, 0, 0.02], [0, 0, stemHeight]]} color={color} lineWidth={2.5} />
      <mesh position={[0, 0, stemHeight]}>
        <sphereGeometry args={[isDraft ? 0.065 : 0.05, 16, 12]} />
        <meshBasicMaterial color={color} />
      </mesh>
      <Html
        position={[0.28, 0.28, stemHeight + 0.08]}
        zIndexRange={[5, 1]}
        style={{ pointerEvents: 'none' }}
      >
        <div
          style={{
            background: isDraft ? 'rgba(37, 30, 28, 0.92)' : 'rgba(16, 36, 40, 0.92)',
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
            X {point.x.toFixed(2)} Y {point.y.toFixed(2)} Z {point.z.toFixed(2)}
          </div>
        </div>
      </Html>
    </group>
  );
}

export function LiveGoalMarker({ draft, lastSent, fixedFrame, resolve, picking = false }: LiveGoalMarkerProps) {
  const showSent = lastSent !== null && !isSamePoint(draft, lastSent);
  return (
    <>
      {showSent && (
        <SingleGoalPin point={lastSent} kind="sent" fixedFrame={fixedFrame} resolve={resolve} />
      )}
      {draft && (
        <SingleGoalPin
          point={draft}
          kind="draft"
          fixedFrame={fixedFrame}
          resolve={resolve}
          highlighted={picking}
        />
      )}
    </>
  );
}
