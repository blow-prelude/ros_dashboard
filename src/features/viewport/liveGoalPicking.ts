/**
 * Screen-space goal picking for the live A2W 3D/2D viewport.
 *
 * A scene can hold several hundred thousand points per layer and picking runs on every click,
 * so the hit test is written with flat numbers: the quaternion rotation and the view-projection
 * matrix are expanded inline and no THREE.Vector3/THREE.Matrix4 instance is allocated inside the
 * per-point loop.
 */

import type * as THREE from 'three';
import type { GoalPoint3D, Transform3D } from '@/data/contracts';

export type PickedGoalPoint3D = GoalPoint3D;

export interface PickablePointCloud {
  layerId: string;
  /** Higher priority breaks near-equal depth ties (e.g. tomogram > offline_pcd > live_scan). */
  priority: number;
  /** Packed [x, y, z, ...] in the cloud's local frame (same buffer rendered by THREE.Points). */
  positions: Float32Array;
  /** First vertex index in draw range. */
  start: number;
  /** Number of vertices in draw range. */
  count: number;
  /** Transform from cloud local coordinates into the viewport's fixedFrame. */
  transform: Transform3D;
}

export interface GoalPickCamera {
  /** Camera view-projection matrix (projectionMatrix * matrixWorldInverse) in fixedFrame. */
  viewProjectionMatrix: THREE.Matrix4;
  /** Click ray origin in fixedFrame. */
  rayOrigin: readonly [number, number, number];
  /** Click ray unit direction in fixedFrame. */
  rayDirection: readonly [number, number, number];
  /** Click normalized device coordinates in [-1, 1]. */
  ndcX: number;
  ndcY: number;
  /** Viewport CSS pixel dimensions (> 0). */
  viewportWidthPx: number;
  viewportHeightPx: number;
  /** Screen-space hit tolerance in CSS pixels (default 12). */
  pixelRadius?: number;
}

export interface GoalPickOptions {
  clouds: readonly PickablePointCloud[];
  camera: GoalPickCamera;
  fixedFrame: string;
  /** Target goal frame (defaults to 'map'). */
  targetFrame?: string;
  /** Transform from fixedFrame into targetFrame (i.e. resolve(targetFrame, fixedFrame)). */
  targetFromFixed?: Transform3D;
  /** Fallback horizontal plane height Z in targetFrame (e.g. robot Z or draft Z or 0). */
  fallbackZInTarget: number;
  /** Sanity bounds in meters (defaults: maxHorizontalM = 500, maxVerticalM = 100). */
  maxHorizontalM?: number;
  maxVerticalM?: number;
}

export type GoalPickResult =
  | {
      ok: true;
      goal: PickedGoalPoint3D;
      fixedPoint: readonly [number, number, number];
      source: 'pointcloud' | 'plane';
      hitLayerId?: string;
    }
  | {
      ok: false;
      reason: string;
    };

const DEFAULT_TARGET_FRAME = 'map';
const DEFAULT_PIXEL_RADIUS_PX = 12;
const DEFAULT_MAX_HORIZONTAL_M = 500;
const DEFAULT_MAX_VERTICAL_M = 100;
/** Depth difference (NDC) still treated as the same surface so the layer priority can decide. */
const DEPTH_TIE_EPSILON = 1e-4;
const MIN_CLIP_W = 1e-6;
const MIN_PLANE_DIRECTION_Z = 1e-6;

const INVALID_VIEW_REASON = '视角参数无效，无法拾取目标点';
const PLANE_MISS_REASON = '点击射线未命中地图平面，请调整视角重试';
const OUT_OF_BOUNDS_REASON = '拾取目标超出允许坐标范围';

type Vec3 = readonly [number, number, number];
/** Row-major 3x3 rotation, expanded once per cloud instead of once per point. */
type Mat3 = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

function rotationMatrix({ x, y, z, w }: Transform3D['rotation']): Mat3 {
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;
  return [
    1 - (yy + zz), xy - wz, xz + wy,
    xy + wz, 1 - (xx + zz), yz - wx,
    xz - wy, yz + wx, 1 - (xx + yy),
  ];
}

function rotateVector(vector: Vec3, matrix: Mat3): [number, number, number] {
  const [x, y, z] = vector;
  const [r00, r01, r02, r10, r11, r12, r20, r21, r22] = matrix;
  return [
    r00 * x + r01 * y + r02 * z,
    r10 * x + r11 * y + r12 * z,
    r20 * x + r21 * y + r22 * z,
  ];
}

/** Applies a rigid transform, `p_target = R(rotation) * p_source + translation`, with plain numbers. */
export function applyTransform3D(point: Vec3, transform: Transform3D): [number, number, number] {
  const [x, y, z] = rotateVector(point, rotationMatrix(transform.rotation));
  const [tx, ty, tz] = transform.translation;
  return [x + tx, y + ty, z + tz];
}

function isWithinBounds(point: Vec3, maxHorizontalM: number, maxVerticalM: number): boolean {
  const [x, y, z] = point;
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)
    && Math.abs(x) <= maxHorizontalM && Math.abs(y) <= maxHorizontalM
    && Math.abs(z) <= maxVerticalM;
}

/** Millimetre precision; folds -0 into 0 so the emitted goal JSON stays canonical. */
function roundMillimeters(value: number): number {
  const rounded = Math.round(value * 1000) / 1000;
  return rounded === 0 ? 0 : rounded;
}

function toGoal(point: Vec3, frameId: string): PickedGoalPoint3D {
  return {
    x: roundMillimeters(point[0]),
    y: roundMillimeters(point[1]),
    z: roundMillimeters(point[2]),
    frameId,
  };
}

export function pickLiveGoalPoint(options: GoalPickOptions): GoalPickResult {
  const { camera, fixedFrame } = options;
  const targetFrame = options.targetFrame ?? DEFAULT_TARGET_FRAME;
  const targetFromFixed = fixedFrame === targetFrame ? undefined : options.targetFromFixed;
  if (fixedFrame !== targetFrame && !targetFromFixed) {
    return { ok: false, reason: `缺少 ${targetFrame} 坐标变换，无法转换目标点` };
  }

  const { ndcX, ndcY, viewportWidthPx, viewportHeightPx } = camera;
  const [originX, originY, originZ] = camera.rayOrigin;
  const [rayX, rayY, rayZ] = camera.rayDirection;
  const directionLengthSq = rayX * rayX + rayY * rayY + rayZ * rayZ;
  const viewIsValid = viewportWidthPx > 0 && viewportHeightPx > 0
    && Number.isFinite(ndcX) && Number.isFinite(ndcY)
    && Number.isFinite(originX) && Number.isFinite(originY) && Number.isFinite(originZ)
    && Number.isFinite(rayX) && Number.isFinite(rayY) && Number.isFinite(rayZ)
    && directionLengthSq > 0;
  if (!viewIsValid) return { ok: false, reason: INVALID_VIEW_REASON };

  const maxHorizontalM = options.maxHorizontalM ?? DEFAULT_MAX_HORIZONTAL_M;
  const maxVerticalM = options.maxVerticalM ?? DEFAULT_MAX_VERTICAL_M;
  const toTargetPoint = (point: Vec3): Vec3 =>
    targetFromFixed ? applyTransform3D(point, targetFromFixed) : point;

  // Column-major view-projection elements: clip.x = m0*x + m4*y + m8*z + m12, clip.w = m3*x + ...
  const elements = camera.viewProjectionMatrix.elements;
  const m0 = elements[0];
  const m1 = elements[1];
  const m2 = elements[2];
  const m3 = elements[3];
  const m4 = elements[4];
  const m5 = elements[5];
  const m6 = elements[6];
  const m7 = elements[7];
  const m8 = elements[8];
  const m9 = elements[9];
  const m10 = elements[10];
  const m11 = elements[11];
  const m12 = elements[12];
  const m13 = elements[13];
  const m14 = elements[14];
  const m15 = elements[15];
  const halfWidth = viewportWidthPx / 2;
  const halfHeight = viewportHeightPx / 2;
  const pixelRadius = camera.pixelRadius ?? DEFAULT_PIXEL_RADIUS_PX;
  if (!Number.isFinite(pixelRadius) || pixelRadius < 0) return { ok: false, reason: INVALID_VIEW_REASON };
  const radiusSq = pixelRadius * pixelRadius;

  let hasHit = false;
  let bestNdcZ = Number.POSITIVE_INFINITY;
  let bestDistSq = Number.POSITIVE_INFINITY;
  let bestPriority = Number.NEGATIVE_INFINITY;
  let bestLayerId = '';
  let bestFixedX = 0;
  let bestFixedY = 0;
  let bestFixedZ = 0;

  for (const cloud of options.clouds) {
    const { positions, layerId, priority } = cloud;
    const { translation } = cloud.transform;
    const [r00, r01, r02, r10, r11, r12, r20, r21, r22] = rotationMatrix(cloud.transform.rotation);
    const tx = translation[0];
    const ty = translation[1];
    const tz = translation[2];
    const end = Math.min(cloud.start + cloud.count, Math.floor(positions.length / 3));

    for (let index = cloud.start; index < end; index += 1) {
      const offset = index * 3;
      const localX = positions[offset];
      const localY = positions[offset + 1];
      const localZ = positions[offset + 2];
      if (!Number.isFinite(localX) || !Number.isFinite(localY) || !Number.isFinite(localZ)) continue;

      const fixedX = r00 * localX + r01 * localY + r02 * localZ + tx;
      const fixedY = r10 * localX + r11 * localY + r12 * localZ + ty;
      const fixedZ = r20 * localX + r21 * localY + r22 * localZ + tz;

      const clipW = m3 * fixedX + m7 * fixedY + m11 * fixedZ + m15;
      if (clipW <= MIN_CLIP_W || !Number.isFinite(clipW)) continue;

      const ndcPointX = (m0 * fixedX + m4 * fixedY + m8 * fixedZ + m12) / clipW;
      const ndcPointY = (m1 * fixedX + m5 * fixedY + m9 * fixedZ + m13) / clipW;
      const ndcPointZ = (m2 * fixedX + m6 * fixedY + m10 * fixedZ + m14) / clipW;
      if (ndcPointZ < -1 || ndcPointZ > 1) continue;

      const deltaX = (ndcPointX - ndcX) * halfWidth;
      const deltaY = (ndcPointY - ndcY) * halfHeight;
      const distSq = deltaX * deltaX + deltaY * deltaY;
      if (!(distSq <= radiusSq)) continue;

      // Smaller NDC depth is nearer to the camera: an upper stair tread wins over the tread below it.
      const isNearer = ndcPointZ < bestNdcZ - DEPTH_TIE_EPSILON;
      const winsTie = Math.abs(ndcPointZ - bestNdcZ) <= DEPTH_TIE_EPSILON
        && (priority > bestPriority || (priority === bestPriority && distSq < bestDistSq));
      if (!isNearer && !winsTie) continue;

      hasHit = true;
      bestNdcZ = ndcPointZ;
      bestDistSq = distSq;
      bestPriority = priority;
      bestLayerId = layerId;
      bestFixedX = fixedX;
      bestFixedY = fixedY;
      bestFixedZ = fixedZ;
    }
  }

  if (hasHit) {
    const fixedPoint: Vec3 = [bestFixedX, bestFixedY, bestFixedZ];
    const targetPoint = toTargetPoint(fixedPoint);
    if (!isWithinBounds(targetPoint, maxHorizontalM, maxVerticalM)) {
      return { ok: false, reason: OUT_OF_BOUNDS_REASON };
    }
    return {
      ok: true,
      goal: toGoal(targetPoint, targetFrame),
      fixedPoint,
      source: 'pointcloud',
      hitLayerId: bestLayerId,
    };
  }

  // No sampled point under the cursor: intersect the ray with a horizontal plane in the goal frame.
  const targetOrigin = toTargetPoint([originX, originY, originZ]);
  const targetDirection: Vec3 = targetFromFixed
    ? rotateVector([rayX, rayY, rayZ], rotationMatrix(targetFromFixed.rotation))
    : [rayX, rayY, rayZ];
  const targetDirectionZ = targetDirection[2];
  if (!(Math.abs(targetDirectionZ) > MIN_PLANE_DIRECTION_Z)) {
    return { ok: false, reason: PLANE_MISS_REASON };
  }
  const distance = (options.fallbackZInTarget - targetOrigin[2]) / targetDirectionZ;
  if (!(distance > 0) || !Number.isFinite(distance)) {
    return { ok: false, reason: PLANE_MISS_REASON };
  }

  const targetPoint: Vec3 = [
    targetOrigin[0] + distance * targetDirection[0],
    targetOrigin[1] + distance * targetDirection[1],
    options.fallbackZInTarget,
  ];
  if (!isWithinBounds(targetPoint, maxHorizontalM, maxVerticalM)) {
    return { ok: false, reason: OUT_OF_BOUNDS_REASON };
  }
  return {
    ok: true,
    goal: toGoal(targetPoint, targetFrame),
    // A rigid transform keeps distances, so the fixed-frame hit sits at the same ray parameter.
    fixedPoint: [
      originX + distance * rayX,
      originY + distance * rayY,
      originZ + distance * rayZ,
    ],
    source: 'plane',
  };
}

