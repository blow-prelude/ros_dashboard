import { useEffect, useRef, type RefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { LineMaterial, LineSegments2, LineSegmentsGeometry } from 'three-stdlib';
import type { MarkerLayerConfig, SceneMarker, SceneSnapshot } from '@/data/contracts';
import { getPersistentSceneTransform, useDataSource } from '@/data/useDataSource';
import { markerLinePositions } from '../markerGeometry';

interface Drawable {
  object: THREE.Object3D;
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  marker: SceneMarker;
}

const EMPTY_MARKERS: readonly SceneMarker[] = [];

function makeDrawable(marker: SceneMarker): Drawable {
  const { shape, points, scale, color: [red, green, blue] } = marker;
  const color = new THREE.Color(red, green, blue);

  if (shape === 'line_list' || shape === 'line_strip') {
    const geometry = new LineSegmentsGeometry().setPositions(markerLinePositions(shape, points));
    const material = new LineMaterial({ color: color.getHex(), linewidth: scale[0], worldUnits: true });
    return { object: new LineSegments2(geometry, material), geometry, material, marker };
  }

  if (shape === 'sphere_list') {
    const geometry = new THREE.SphereGeometry(0.5, 8, 6);
    const material = new THREE.MeshBasicMaterial({ color });
    const object = new THREE.InstancedMesh(geometry, material, points.length);
    const pose = new THREE.Object3D();
    pose.scale.set(...scale);
    points.forEach((point, index) => {
      pose.position.set(...point);
      pose.updateMatrix();
      object.setMatrixAt(index, pose.matrix);
    });
    object.instanceMatrix.needsUpdate = true;
    return { object, geometry, material, marker };
  }

  const geometry = new THREE.BufferGeometry();
  const positions = new Float32Array(points.length * 3);
  points.forEach((point, index) => positions.set(point, index * 3));
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const material = new THREE.PointsMaterial({ color, size: scale[0] });
  return { object: new THREE.Points(geometry, material), geometry, material, marker };
}

function removeDrawable(container: THREE.Group, { object, geometry, material }: Drawable) {
  container.remove(object);
  if (object instanceof THREE.InstancedMesh) object.dispose();
  geometry.dispose();
  material.dispose();
}

interface LiveMarkersProps {
  layer: MarkerLayerConfig;
  fixedFrame: string;
  scene: RefObject<SceneSnapshot>;
}

export function LiveMarkers({ layer, fixedFrame, scene }: LiveMarkersProps) {
  const source = useDataSource();
  const root = useRef<THREE.Group>(null);
  const drawables = useRef(new Map<string, Drawable>());
  const last = useRef<readonly SceneMarker[]>();

  useEffect(() => {
    const container = root.current;
    const rendered = drawables.current;
    return () => {
      if (container) for (const item of rendered.values()) removeDrawable(container, item);
      rendered.clear();
      last.current = undefined;
    };
  }, []);

  useFrame(({ size }) => {
    const container = root.current;
    if (!container) return;
    const markers = scene.current?.markers?.[layer.topic] ?? EMPTY_MARKERS;
    const rendered = drawables.current;
    if (markers !== last.current) {
      const incoming = new Map(markers.map((marker) => [marker.id, marker]));
      for (const [id, item] of rendered) {
        if (incoming.get(id) === item.marker) continue;
        removeDrawable(container, item);
        rendered.delete(id);
      }
      for (const marker of markers) {
        const minPoints = marker.shape === 'line_list' || marker.shape === 'line_strip' ? 2 : 1;
        if (marker.points.length < minPoints || rendered.has(marker.id)) continue;
        const item = makeDrawable(marker);
        item.object.frustumCulled = false;
        item.material.transparent = true;
        item.material.depthWrite = false;
        container.add(item.object);
        rendered.set(marker.id, item);
      }
      last.current = markers;
    }

    for (const { object, material, marker } of rendered.values()) {
      const transform = getPersistentSceneTransform(source, fixedFrame, marker);
      material.opacity = marker.color[3] * layer.opacity;
      object.visible = material.opacity > 0 && Boolean(transform);
      if (material instanceof LineMaterial) material.resolution.set(size.width, size.height);
      if (transform) {
        object.position.set(...transform.translation);
        const { x, y, z, w } = transform.rotation;
        object.quaternion.set(x, y, z, w);
      }
    }
  });

  return <group ref={root} />;
}
