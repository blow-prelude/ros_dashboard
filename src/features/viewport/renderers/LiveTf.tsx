import { useEffect, useMemo, useRef, type RefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import { Html } from '@react-three/drei';
import * as THREE from 'three';
import { SCENE_THEME } from '@/config/themeConfig';
import type { RobotDataSource, SceneSnapshot, TfLayerConfig } from '@/data/contracts';
import { getTfDisplayFrames, useDataSource, useSourceTopics } from '@/data/useDataSource';

type TransformLookup = NonNullable<RobotDataSource['getLiveTransform']>;

interface FrameAxesProps {
  name: string;
  fixedFrame: string;
  axisLength: number;
  showLabel: boolean;
  order: number;
  labelOffsets: readonly (readonly number[])[];
  resolve: TransformLookup;
}

function FrameAxes({ name, fixedFrame, axisLength, showLabel, order, labelOffsets, resolve }: FrameAxesProps) {
  const group = useRef<THREE.Group>(null);
  const label = useRef<HTMLSpanElement>(null);
  const [labelX, labelY] = labelOffsets[order % labelOffsets.length] ?? [8, 4];
  const axes = useMemo(() => {
    const helper = new THREE.AxesHelper(axisLength);
    return helper.setColors(SCENE_THEME.axisX, SCENE_THEME.axisY, SCENE_THEME.axisZ);
  }, [axisLength]);

  useEffect(() => () => axes.dispose(), [axes]);

  useFrame(() => {
    const element = group.current;
    if (!element) return;
    const transform = resolve(fixedFrame, name);
    element.visible = Boolean(transform);
    if (label.current) label.current.style.display = transform ? '' : 'none';
    if (!transform) return;
    element.position.set(...transform.translation);
    const { x, y, z, w } = transform.rotation;
    element.quaternion.set(x, y, z, w);
    element.updateMatrixWorld(true);
  }, -1);

  return (
    <group ref={group} visible={false}>
      <primitive object={axes} />
      {showLabel && (
        <Html position={[0, 0, axisLength * 0.55]} zIndexRange={[5, 1]}
          style={{ pointerEvents: 'none' }}>
          <span className="wb-badge wb-mono" ref={label}
            style={{ display: 'none', transform: `translate(${labelX}px, ${labelY}px)` }}>{name}</span>
        </Html>
      )}
    </group>
  );
}

interface LiveTfProps {
  layer: TfLayerConfig;
  fixedFrame: string;
  scene: RefObject<SceneSnapshot>;
  resolve: TransformLookup;
  labelOffsets: readonly (readonly number[])[];
}

export function LiveTf({ layer, fixedFrame, scene, resolve, labelOffsets }: LiveTfProps) {
  const source = useDataSource();
  const topics = useSourceTopics();
  const frames = useMemo(() => {
    const hasTf = topics.some(({ name, status }) => (name === '/tf' || name === '/tf_static') && status === 'active');
    return getTfDisplayFrames(layer, fixedFrame, hasTf ? source.getSceneSnapshot().tfEdges : []);
  }, [source, topics, layer, fixedFrame]);
  const frameSet = useMemo(() => new Set(frames), [frames]);
  const geometry = useMemo(() => {
    const buffer = new THREE.BufferGeometry();
    buffer.setAttribute('position', new THREE.BufferAttribute(new Float32Array(frames.length * 6), 3)
      .setUsage(THREE.DynamicDrawUsage));
    buffer.setDrawRange(0, 0);
    return buffer;
  }, [frames.length]);

  useEffect(() => () => geometry.dispose(), [geometry]);

  useFrame(() => {
    const attribute = geometry.getAttribute('position') as THREE.BufferAttribute;
    let vertices = 0;
    for (const edge of scene.current?.tfEdges ?? []) {
      if (vertices + 2 > attribute.count) break;
      if (!frameSet.has(edge.parentFrame) || !frameSet.has(edge.childFrame)) continue;
      const parent = resolve(fixedFrame, edge.parentFrame);
      const child = resolve(fixedFrame, edge.childFrame);
      if (!parent || !child) continue;
      attribute.setXYZ(vertices++, ...parent.translation);
      attribute.setXYZ(vertices++, ...child.translation);
    }
    geometry.setDrawRange(0, vertices);
    if (vertices) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, vertices * 3);
      attribute.needsUpdate = true;
    }
  });

  return (
    <>
      <lineSegments geometry={geometry} frustumCulled={false}>
        <lineBasicMaterial color={SCENE_THEME.gridMajor} />
      </lineSegments>
      {frames.map((name, index) => (
        <FrameAxes key={name} name={name} fixedFrame={fixedFrame} order={index}
          axisLength={layer.axisLength} showLabel={layer.showLabels} labelOffsets={labelOffsets} resolve={resolve} />
      ))}
    </>
  );
}
