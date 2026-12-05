import { useEffect, useMemo, useRef, type RefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { LineMaterial, LineSegments2, LineSegmentsGeometry } from 'three-stdlib';
import { A2W_SCENE } from '@/config/a2wViewportConfig';
import { SCENE_THEME } from '@/config/themeConfig';
import { LAYER_Z_OFFSETS } from '@/config/workbenchConfig';
import type { PathData, PathLayerConfig, RobotDataSource, SceneSnapshot, Transform3D } from '@/data/contracts';
import { writeScenePath } from '../liveSceneMath';

const unitY = new THREE.Vector3(0, 1, 0);
const nativeTransform: Transform3D = {
  translation: [0, 0, 0], rotation: { x: 0, y: 0, z: 0, w: 1 },
};

function transformMatches(left: Transform3D, right?: Transform3D): boolean {
  if (!right) return false;
  const a = left.rotation;
  const b = right.rotation;
  return a.x === b.x && a.y === b.y && a.z === b.z && a.w === b.w
    && left.translation.every((value, i) => value === right.translation[i]);
}

function createLineBatch() {
  const line = new LineSegments2(new LineSegmentsGeometry(), new LineMaterial({ alphaToCoverage: true }));
  line.frustumCulled = false;
  line.visible = false;
  return { line, capacity: 0, xyz: new Float32Array(0) };
}

type LineBatch = ReturnType<typeof createLineBatch>;

function reserveSegments(batch: LineBatch, count: number): void {
  if (batch.capacity >= count) return;
  const capacity = Math.max(64, count, Math.ceil(batch.capacity * 1.5));
  batch.line.geometry.dispose();
  batch.line.geometry = new LineSegmentsGeometry()
    .setPositions(new Float32Array(capacity * 6))
    .setColors(new Float32Array(capacity * 6));
  for (const attributeName of ['instanceStart', 'instanceColorStart']) {
    const attribute = batch.line.geometry.getAttribute(attributeName) as THREE.InterleavedBufferAttribute;
    attribute.data.setUsage(THREE.DynamicDrawUsage);
  }
  batch.xyz = new Float32Array((capacity + 1) * 3);
  batch.capacity = capacity;
}

function uploadSegments(geometry: LineSegmentsGeometry, attributeName: string, xyz: Float32Array, count: number) {
  const attribute = geometry.getAttribute(attributeName) as THREE.InterleavedBufferAttribute;
  const output = attribute.data.array;
  for (let segment = 0; segment < count; segment += 1) {
    for (let i = 0; i < 6; i += 1) {
      output[segment * 6 + i] = xyz[segment * 3 + i];
    }
  }
  attribute.data.clearUpdateRanges();
  attribute.data.addUpdateRange(0, count * 6);
  attribute.data.needsUpdate = true;
}

function updateArrows(
  mesh: THREE.InstancedMesh,
  positions: Float32Array,
  pointCount: number,
  { arrow, start, end, direction }: ReturnType<typeof createArrowScratch>,
) {
  const { spacingM, maxCount } = A2W_SCENE.pathArrow;
  let count = 0;
  let remaining = spacingM;
  for (let index = 0; index < pointCount - 1 && count < maxCount; index += 1) {
    start.fromArray(positions, index * 3);
    end.fromArray(positions, (index + 1) * 3);
    direction.subVectors(end, start);
    const length = direction.length();
    if (length < 0.0001) continue;
    direction.divideScalar(length);
    while (remaining <= length && count < maxCount) {
      arrow.position.copy(start).addScaledVector(direction, remaining);
      arrow.quaternion.setFromUnitVectors(unitY, direction);
      arrow.updateMatrix();
      mesh.setMatrixAt(count++, arrow.matrix);
      remaining += spacingM;
    }
    remaining -= length;
  }
  mesh.instanceMatrix.needsUpdate = true;
  mesh.count = count;
}

function createArrowScratch() {
  return {
    arrow: new THREE.Object3D(), start: new THREE.Vector3(),
    end: new THREE.Vector3(), direction: new THREE.Vector3(),
  };
}

interface LivePathProps {
  layer: PathLayerConfig;
  fixedFrame: string;
  scene: RefObject<SceneSnapshot>;
  resolve: NonNullable<RobotDataSource['getLiveTransform']>;
}

export function LivePath({ layer, scene, fixedFrame, resolve }: LivePathProps) {
  const batch = useMemo(createLineBatch, []);
  const arrowScratch = useMemo(createArrowScratch, []);
  const arrows = useRef<THREE.InstancedMesh>(null);
  const last = useRef<{ frame: PathData; transform: Transform3D; layer: PathLayerConfig }>();
  const { width, height } = useThree((state) => state.size);
  const { line } = batch;
  const color = layer.color ?? SCENE_THEME.globalPath;

  useEffect(() => () => {
    line.geometry.dispose();
    line.material.dispose();
  }, [line]);

  useFrame(() => {
    const frame = scene.current?.paths[layer.topic];
    const lookup = frame && (frame.frameId === fixedFrame ? nativeTransform : resolve(fixedFrame, frame.frameId));
    if (!frame || frame.points.length < 2 || !lookup) {
      line.visible = false;
      line.geometry.instanceCount = 0;
      if (arrows.current) arrows.current.count = 0;
      last.current = undefined;
      return;
    }
    line.visible = true;
    line.material.resolution.set(width, height);
    const previous = last.current;
    if (previous?.frame === frame && previous.layer === layer && transformMatches(lookup, previous.transform)) {
      return;
    }
    last.current = { frame, transform: lookup, layer };

    const segments = frame.points.length - 1;
    reserveSegments(batch, segments);
    const { geometry, material } = line;
    geometry.instanceCount = segments;
    material.linewidth = layer.lineWidth;
    const hasColors = Boolean(layer.useVertexColor && frame.colors?.length === frame.points.length * 3);
    if (material.vertexColors !== hasColors) {
      material.vertexColors = hasColors;
      material.needsUpdate = true;
    }
    if (hasColors && frame.colors) {
      material.color.set(0xffffff);
      uploadSegments(geometry, 'instanceColorStart', frame.colors, segments);
    } else {
      material.color.set(color);
    }

    writeScenePath(batch.xyz, frame.points, lookup, layer.preserveZ ?? true,
      layer.zBias ?? LAYER_Z_OFFSETS.globalPath);
    uploadSegments(geometry, 'instanceStart', batch.xyz, segments);
    if (arrows.current) updateArrows(arrows.current, batch.xyz, frame.points.length, arrowScratch);
  });

  return (
    <>
      <primitive object={line} />
      {layer.showArrows && (
        <instancedMesh ref={arrows} args={[undefined, undefined, A2W_SCENE.pathArrow.maxCount]} frustumCulled={false} count={0}>
          <coneGeometry args={[A2W_SCENE.pathArrow.radius, A2W_SCENE.pathArrow.length, 6]} />
          <meshBasicMaterial color={color} />
        </instancedMesh>
      )}
    </>
  );
}
