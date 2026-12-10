import { useEffect, useMemo, useRef, type RefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { LIVE_PROFILES } from '@/config/presetRegistry';
import { SCENE_THEME } from '@/config/themeConfig';
import type { PointCloudData, PointCloudLayerConfig, RobotDataSource, SceneSnapshot, Transform3D } from '@/data/contracts';
import { getCloudDrawRange, getCloudTransforms, PointCloudHistory } from '../liveSceneMath';

const vertexShader = `
  attribute float pointScalar;
  uniform float pointSize;
  uniform int colorMode;
  uniform vec4 heightPlane;
  varying float scalar;

  void main() {
    scalar = colorMode == 1 ? dot(vec4(position, 1.0), heightPlane) : pointScalar;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = pointSize;
  }
`;

const fragmentShader = `
  uniform int colorMode;
  uniform vec2 valueRange;
  uniform vec3 flatColor;
  uniform vec3 lowColor;
  uniform vec3 midColor;
  uniform vec3 highColor;
  uniform float opacity;
  varying float scalar;

  void main() {
    if (length(gl_PointCoord - 0.5) > 0.5) discard;
    float value = clamp((scalar - valueRange.x) / max(valueRange.y - valueRange.x, 0.0001), 0.0, 1.0);
    vec3 gradient = value < 0.5 ? mix(lowColor, midColor, value * 2.0)
                               : mix(midColor, highColor, (value - 0.5) * 2.0);
    gl_FragColor = vec4(colorMode == 0 ? flatColor : gradient, opacity);
    #include <colorspace_fragment>
  }
`;

function createMaterial() {
  return new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms: {
      pointSize: { value: 2 },
      colorMode: { value: 0 },
      valueRange: { value: new THREE.Vector2(0, 1) },
      flatColor: { value: new THREE.Color() },
      lowColor: { value: new THREE.Color() },
      midColor: { value: new THREE.Color() },
      highColor: { value: new THREE.Color() },
      heightPlane: { value: new THREE.Vector4(0, 0, 1, 0) },
      opacity: { value: 1 },
    },
    transparent: true,
    depthWrite: false,
  });
}

function resizeGeometry(points: THREE.Points, count: number): void {
  const old = points.geometry;
  const capacity = old.getAttribute('position')?.count ?? 0;
  if (capacity >= count) return;
  const size = Math.max(count, Math.ceil(capacity * 1.5), 512);
  points.geometry = new THREE.BufferGeometry();
  points.geometry.setAttribute('position',
    new THREE.BufferAttribute(new Float32Array(size * 3), 3).setUsage(THREE.DynamicDrawUsage));
  points.geometry.setAttribute('pointScalar',
    new THREE.BufferAttribute(new Float32Array(size), 1).setUsage(THREE.DynamicDrawUsage));
  old.dispose();
}

function updateAttribute(attribute: THREE.BufferAttribute, count: number): void {
  attribute.clearUpdateRanges();
  attribute.addUpdateRange(0, count);
  attribute.needsUpdate = true;
}

function setHeightPlane(plane: THREE.Vector4, { rotation, translation }: Transform3D): void {
  const { x, y, z, w } = rotation;
  // Coefficients of the height (Z) row in the source-to-world transform.
  plane.set(2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y), translation[2]);
}

function setSampleRange(
  out: THREE.Vector2,
  data: Float32Array,
  offset: number,
  count: number,
  sampleBudget: number,
  plane?: THREE.Vector4,
): void {
  let min = Infinity;
  let max = -Infinity;
  const stride = Math.max(1, Math.ceil(count / sampleBudget));
  for (let index = offset; index < offset + count; index += stride) {
    const at = index * 3;
    const value = plane ? plane.x * data[at] + plane.y * data[at + 1] + plane.z * data[at + 2] + plane.w
      : data[index];
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  if (min < Infinity) out.set(min, max > min ? max : min + 1);
}

export interface PickablePointCloudHandle {
  layerId: string;
  priority: number;
  points: THREE.Points;
}

interface LivePointCloudProps {
  layer: PointCloudLayerConfig;
  fixedFrame: string;
  scene: RefObject<Pick<SceneSnapshot, 'pointClouds'>>;
  resolve: NonNullable<RobotDataSource['getLiveTransform']>;
  profile?: typeof LIVE_PROFILES[keyof typeof LIVE_PROFILES];
  active?: boolean;
  epoch?: RefObject<number>;
  heightRange?: readonly [number, number];
  renderOrder?: number;
  pickRegistry?: RefObject<Map<string, PickablePointCloudHandle>>;
  pickPriority?: number;
}

export function LivePointCloud({
  layer, fixedFrame, scene, resolve, profile = LIVE_PROFILES.a2w, active = true, epoch, heightRange,
  renderOrder = 0, pickRegistry, pickPriority = 10,
}: LivePointCloudProps) {
  const pointsRef = useRef<THREE.Points>(null);
  const renderedCloud = useRef<PointCloudData>();
  const lastCloud = useRef<PointCloudData>();
  const worldHeight = useRef(new THREE.Vector4());
  const renderMode = useRef('');
  const previousSlice = useRef<number>();
  const previousEpoch = useRef<number>();
  const material = useMemo(createMaterial, []);
  const history = useMemo(() => {
    const { maxPoints, voxelSize, samplesPerScan } = profile.scene.accumulation;
    return new PointCloudHistory(maxPoints, voxelSize, samplesPerScan);
  }, [profile]);
  const decaySeconds = layer.decaySec ?? 0;

  useEffect(() => {
    const points = pointsRef.current;
    return () => {
      points?.geometry.dispose();
      material.dispose();
    };
  }, [material]);

  useEffect(() => {
    const registry = pickRegistry?.current;
    const points = pointsRef.current;
    if (!registry || !points) return undefined;
    registry.set(layer.id, { layerId: layer.id, priority: pickPriority, points });
    return () => {
      if (registry.get(layer.id)?.points === points) registry.delete(layer.id);
    };
  }, [pickRegistry, layer.id, pickPriority]);

  useEffect(() => {
    history.clear();
    lastCloud.current = undefined;
    renderedCloud.current = undefined;
  }, [decaySeconds, history, layer.topic]);

  useFrame(({ gl, clock }) => {
    const points = pointsRef.current;
    if (!points) return;
    if (previousEpoch.current !== epoch?.current) {
      previousEpoch.current = epoch?.current ?? undefined;
      history.clear();
      lastCloud.current = undefined;
      renderedCloud.current = undefined;
    }
    const cloud = scene.current?.pointClouds[layer.topic];
    const now = clock.elapsedTime * 1000;
    const historyStart = now - decaySeconds * 1000;
    const preview = decaySeconds > 0 && layer.topic === profile.accumulationTopic;
    if (!cloud?.pointCount) {
      points.visible = false;
      if (preview && profile.preserveHistoryDuringStall) history.expire(historyStart);
      else history.clear();
      lastCloud.current = undefined;
      renderedCloud.current = undefined;
      return;
    }
    const accumulate = preview && cloud.frameId === profile.worldFrame && !cloud.slices;
    const newScan = cloud !== lastCloud.current;
    let historyChanged = false;
    if (accumulate) {
      if (newScan) {
        const previousStamp = lastCloud.current?.stampNs;
        if (previousStamp !== undefined && cloud.stampNs !== undefined && cloud.stampNs < previousStamp) {
          history.clear();
        }
        history.add(cloud.positions, cloud.pointCount, now);
        historyChanged = true;
      }
      historyChanged = history.expire(historyStart) || historyChanged;
    } else {
      history.clear();
    }
    lastCloud.current = cloud;
    if (!active) {
      points.visible = false;
      if (historyChanged) renderedCloud.current = undefined;
      return;
    }
    const transforms = getCloudTransforms(resolve, fixedFrame, cloud.frameId, cloud.stampNs, profile);
    if (!transforms) {
      points.visible = false;
      if (historyChanged) renderedCloud.current = undefined;
      return;
    }

    const [start, count] = accumulate ? [0, history.size] : getCloudDrawRange(cloud, layer.sliceIndex);
    points.visible = count > 0;
    if (!count) return;
    const { rotation, translation } = transforms.fixed;
    points.position.set(...translation);
    points.quaternion.set(rotation.x, rotation.y, rotation.z, rotation.w);

    resizeGeometry(points, accumulate ? count : cloud.pointCount);
    const geometry = points.geometry;
    const position = geometry.getAttribute('position') as THREE.BufferAttribute;
    const scalar = geometry.getAttribute('pointScalar') as THREE.BufferAttribute;
    const uploads = renderedCloud.current !== cloud || historyChanged;
    if (uploads) {
      if (accumulate) {
        history.writePositions(position.array as Float32Array);
      } else {
        (position.array as Float32Array).set(cloud.positions.subarray(0, cloud.pointCount * 3));
      }
      updateAttribute(position, (accumulate ? count : cloud.pointCount) * 3);
      renderedCloud.current = cloud;
    }
    geometry.setDrawRange(start, count);

    // Height uses a world gravity reference even when using a body frame as the viewport's fixed frame.
    const mode = layer.colorMode ?? 'flat';
    const intensity = mode === 'intensity' && !accumulate && cloud.scalarKind === 'intensity' && cloud.scalars;
    const cost = mode === 'traversability' && !accumulate && cloud.scalarKind === 'cost' && cloud.scalars;
    const hasScalar = Boolean(intensity || cost);
    const height = mode === 'axis_z' || (mode === 'intensity' && !intensity);
    const palette = cost ? SCENE_THEME.cloudTraversability
      : intensity ? SCENE_THEME.cloudIntensity : SCENE_THEME.cloudHeight;
    const { uniforms } = material;
    uniforms.pointSize.value = layer.pointSize * gl.getPixelRatio();
    uniforms.opacity.value = layer.opacity;
    uniforms.flatColor.value.set(layer.color);
    uniforms.colorMode.value = height ? 1 : hasScalar ? 2 : 0;
    uniforms.lowColor.value.set(palette[0]);
    uniforms.midColor.value.set(palette[1]);
    uniforms.highColor.value.set(palette[2]);
    const modeChanged = mode !== renderMode.current;
    const sliceChanged = layer.sliceIndex !== previousSlice.current;
    const plane = uniforms.heightPlane.value as THREE.Vector4;
    if (height) {
      setHeightPlane(plane, transforms.height);
      if (heightRange) {
        uniforms.valueRange.value.set(...heightRange);
      } else if (uploads || modeChanged || sliceChanged || !worldHeight.current.equals(plane)) {
        setSampleRange(uniforms.valueRange.value, position.array as Float32Array, start, count,
          profile.scene.colorSampleBudget, plane);
        worldHeight.current.copy(plane);
      }
    }
    if (hasScalar && cloud.scalars && (uploads || modeChanged || sliceChanged)) {
      if (uploads || modeChanged) {
        (scalar.array as Float32Array).set(cloud.scalars);
        updateAttribute(scalar, cloud.pointCount);
      }
      if (cloud.scalarRange) {
        uniforms.valueRange.value.set(...cloud.scalarRange);
      } else {
        setSampleRange(uniforms.valueRange.value, cloud.scalars, start, count, profile.scene.colorSampleBudget);
      }
    }
    renderMode.current = mode;
    previousSlice.current = layer.sliceIndex;
  });

  return <points ref={pointsRef} material={material} frustumCulled={false} visible={false} renderOrder={renderOrder} />;
}
