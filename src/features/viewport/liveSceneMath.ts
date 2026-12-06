import { Quaternion, Vector3 } from 'three';
import { LIVE_PROFILES } from '@/config/presetRegistry';
import type { PointCloudData, RobotDataSource, Transform3D } from '@/data/contracts';

const identity: Transform3D = {
  translation: [0, 0, 0],
  rotation: { x: 0, y: 0, z: 0, w: 1 },
};

type TransformLookup = NonNullable<RobotDataSource['getLiveTransform']>;

export function sameTransform(left?: Transform3D, right?: Transform3D): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  const a = left.rotation;
  const b = right.rotation;
  return a.x === b.x && a.y === b.y && a.z === b.z && a.w === b.w
    && left.translation.every((value, i) => value === right.translation[i]);
}

interface CloudFrames {
  worldFrame: string;
  movingFrames: readonly string[];
}

function quaternion({ x, y, z, w }: Transform3D['rotation']): Quaternion {
  return new Quaternion(x, y, z, w);
}

function compose(parent: Transform3D, child: Transform3D): Transform3D {
  const rotation = quaternion(parent.rotation);
  const position = new Vector3(...child.translation).applyQuaternion(rotation);
  position.add(new Vector3(...parent.translation));
  rotation.multiply(quaternion(child.rotation));
  return {
    translation: position.toArray(),
    rotation: { x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w },
  };
}

export function getCloudTransforms(
  resolve: TransformLookup,
  fixedFrame: string,
  sourceFrame: string,
  stampNs?: bigint,
  frames: CloudFrames = LIVE_PROFILES.a2w,
): { fixed: Transform3D; height: Transform3D } | undefined {
  // FAST-LIO exposes the registered scan in either the stable odometry frame or the moving body.
  const fromBody = frames.movingFrames.includes(sourceFrame);
  if (fromBody && stampNs === undefined) return undefined;
  const referenceFrame = fromBody ? frames.worldFrame : sourceFrame;
  const reference = fromBody ? resolve(referenceFrame, sourceFrame, stampNs) : identity;
  const stamp = referenceFrame === frames.worldFrame || referenceFrame === 'map' ? undefined : stampNs || undefined;
  const fixed = fixedFrame === referenceFrame ? identity : resolve(fixedFrame, referenceFrame, stamp);
  if (!reference || !fixed) return undefined;

  const map = fixedFrame === 'map' ? fixed : referenceFrame === 'map' ? identity : resolve('map', referenceFrame);
  return {
    fixed: fromBody ? compose(fixed, reference) : fixed,
    height: map && fromBody ? compose(map, reference) : map ?? reference,
  };
}

export function getCloudDrawRange(cloud: PointCloudData, sliceIndex?: number): [number, number] {
  if (sliceIndex === undefined || !cloud.slices) return [0, cloud.pointCount];
  const slice = cloud.slices.find(({ index }) => index === sliceIndex);
  return slice ? [slice.start, slice.count] : [0, cloud.pointCount];
}

export function writeScenePath(
  output: Float32Array,
  points: readonly [number, number, number][],
  transform: Transform3D,
  preserveZ: boolean,
  zBias: number,
): void {
  const rotation = quaternion(transform.rotation);
  const offset = new Vector3(...transform.translation);
  const point = new Vector3();
  for (let index = 0; index < points.length; index += 1) {
    point.fromArray(points[index]).applyQuaternion(rotation).add(offset);
    output[index * 3] = point.x;
    output[index * 3 + 1] = point.y;
    output[index * 3 + 2] = preserveZ ? point.z + zBias : zBias;
  }
}

interface Voxel {
  x: number;
  y: number;
  z: number;
  sampledAt: number;
}

export class PointCloudHistory {
  // Insertion order is last sampled order, so expiration only examines the oldest entries.
  private readonly voxels = new Map<string, Voxel>();

  constructor(
    private readonly maxPoints: number,
    private readonly voxelSize: number,
    private readonly sampleBudget: number,
  ) {}

  get size(): number {
    return this.voxels.size;
  }

  add(positions: Float32Array, count: number, sampledAt: number): void {
    const samples = Math.min(count, this.sampleBudget);
    for (let sample = 0; sample < samples; sample += 1) {
      const offset = Math.floor((sample * count) / samples) * 3;
      const x = positions[offset];
      const y = positions[offset + 1];
      const z = positions[offset + 2];
      const cellX = Math.floor(x / this.voxelSize);
      const cellY = Math.floor(y / this.voxelSize);
      const cellZ = Math.floor(z / this.voxelSize);
      const key = `${cellX},${cellY},${cellZ}`;
      const voxel = this.voxels.get(key) ?? { x, y, z, sampledAt };
      voxel.x = x;
      voxel.y = y;
      voxel.z = z;
      voxel.sampledAt = sampledAt;
      this.voxels.delete(key);
      this.voxels.set(key, voxel);
    }
    for (const key of this.voxels.keys()) {
      if (this.voxels.size <= this.maxPoints) break;
      this.voxels.delete(key);
    }
  }

  expire(cutoff: number): boolean {
    let changed = false;
    for (const [key, voxel] of this.voxels) {
      if (voxel.sampledAt > cutoff) break;
      this.voxels.delete(key);
      changed = true;
    }
    return changed;
  }

  writePositions(output: Float32Array): void {
    let offset = 0;
    for (const { x, y, z } of this.voxels.values()) {
      output[offset] = x;
      output[offset + 1] = y;
      output[offset + 2] = z;
      offset += 3;
    }
  }

  clear(): void {
    this.voxels.clear();
  }
}
