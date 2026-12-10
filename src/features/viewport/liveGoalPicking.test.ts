import { describe, expect, it } from 'vitest';
import {
  Matrix4,
  OrthographicCamera,
  PerspectiveCamera,
  Quaternion,
  Raycaster,
  Vector2,
  Vector3,
} from 'three';
import type { Transform3D } from '@/data/contracts';
import type {
  GoalPickCamera,
  GoalPickOptions,
  GoalPickResult,
  PickablePointCloud,
} from './liveGoalPicking';
import { applyTransform3D, pickLiveGoalPoint } from './liveGoalPicking';

const VIEWPORT_WIDTH = 800;
const VIEWPORT_HEIGHT = 600;
const PLANE_MISS_REASON = '点击射线未命中地图平面，请调整视角重试';
const OUT_OF_BOUNDS_REASON = '拾取目标超出允许坐标范围';
const INVALID_VIEW_REASON = '视角参数无效，无法拾取目标点';

const identity: Transform3D = {
  translation: [0, 0, 0],
  rotation: { x: 0, y: 0, z: 0, w: 1 },
};

type OkResult = Extract<GoalPickResult, { ok: true }>;

function expectHit(result: GoalPickResult): OkResult {
  if (!result.ok) throw new Error(`expected a goal hit, received: ${result.reason}`);
  return result;
}

function perspectiveCameraAt(
  position: [number, number, number],
  target: [number, number, number],
): PerspectiveCamera {
  const camera = new PerspectiveCamera(60, VIEWPORT_WIDTH / VIEWPORT_HEIGHT, 0.1, 200);
  camera.position.set(...position);
  camera.up.set(0, 0, 1);
  camera.lookAt(...target);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return camera;
}

function orthoCamera(
  position: [number, number, number],
  target: [number, number, number],
  halfWidth: number,
  halfHeight: number,
  zoom = 1,
  near = 0.1,
  far = 200,
): OrthographicCamera {
  const camera = new OrthographicCamera(-halfWidth, halfWidth, halfHeight, -halfHeight, near, far);
  camera.zoom = zoom;
  camera.position.set(...position);
  camera.up.set(0, 1, 0);
  camera.lookAt(...target);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return camera;
}

/** 2D top-down view: 80 x 60 world meters over an 800 x 600 CSS viewport, so 1 px = 0.1 m. */
function topDownCamera(zoom = 1): OrthographicCamera {
  return orthoCamera([0, 0, 20], [0, 0, 0], 40, 30, zoom);
}

function clickCamera(
  camera: PerspectiveCamera | OrthographicCamera,
  ndcX: number,
  ndcY: number,
): GoalPickCamera {
  const raycaster = new Raycaster();
  raycaster.setFromCamera(new Vector2(ndcX, ndcY), camera);
  const { origin, direction } = raycaster.ray;
  return {
    viewProjectionMatrix: new Matrix4()
      .multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    rayOrigin: [origin.x, origin.y, origin.z],
    rayDirection: [direction.x, direction.y, direction.z],
    ndcX,
    ndcY,
    viewportWidthPx: VIEWPORT_WIDTH,
    viewportHeightPx: VIEWPORT_HEIGHT,
  };
}

function cloud(
  layerId: string,
  priority: number,
  points: readonly (readonly [number, number, number])[],
  transform: Transform3D = identity,
  start = 0,
  count = points.length,
): PickablePointCloud {
  const positions = new Float32Array(points.length * 3);
  points.forEach((point, index) => {
    positions[index * 3] = point[0];
    positions[index * 3 + 1] = point[1];
    positions[index * 3 + 2] = point[2];
  });
  return { layerId, priority, positions, start, count, transform };
}

function alongRay(camera: GoalPickCamera, distance: number): [number, number, number] {
  const [ox, oy, oz] = camera.rayOrigin;
  const [dx, dy, dz] = camera.rayDirection;
  return [ox + dx * distance, oy + dy * distance, oz + dz * distance];
}

function pickWith(
  clouds: readonly PickablePointCloud[],
  camera: GoalPickCamera,
  extra: Partial<GoalPickOptions> = {},
): GoalPickResult {
  return pickLiveGoalPoint({ clouds, camera, fixedFrame: 'map', fallbackZInTarget: 0, ...extra });
}

describe('applyTransform3D', () => {
  it('applies rotation then translation without mutating the input point', () => {
    const point: [number, number, number] = [1, 0, 0];
    const yaw = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2);
    const transform: Transform3D = { translation: [1, 2, 3], rotation: yaw };
    const transformed = applyTransform3D(point, transform);
    expect(transformed[0]).toBeCloseTo(1, 12);
    expect(transformed[1]).toBeCloseTo(3, 12);
    expect(transformed[2]).toBeCloseTo(3, 12);
    expect(point).toEqual([1, 0, 0]);
  });

  it('keeps the identity transform exact', () => {
    expect(applyTransform3D([1.25, -2.5, 0.75], identity)).toEqual([1.25, -2.5, 0.75]);
  });
});

describe('pickLiveGoalPoint', () => {
  it('picks the upper stair tread when both treads share the click ray', () => {
    const camera = clickCamera(perspectiveCameraAt([0, -6, 2], [0, 0, 0.5]), 0, 0);
    const upper = alongRay(camera, 3);
    const lower = alongRay(camera, 4.5);
    const tread = (origin: [number, number, number]): [number, number, number][] => [
      origin,
      [origin[0] + 0.03, origin[1], origin[2]],
      [origin[0] - 0.03, origin[1] + 0.03, origin[2]],
      [origin[0], origin[1] - 0.03, origin[2]],
    ];

    const stairs = cloud('a2w_live_scan', 10, [...tread(upper), ...tread(lower)]);
    const result = expectHit(pickWith([stairs], camera));
    expect(result.source).toBe('pointcloud');
    expect(result.hitLayerId).toBe('a2w_live_scan');
    expect(result.fixedPoint[2]).toBeCloseTo(upper[2], 5);
    expect(result.goal.z).toBeCloseTo(upper[2], 2);
    expect(result.goal.z).toBeGreaterThan(lower[2] + 0.2);
    expect(result.goal.frameId).toBe('map');

    const onlyLower = expectHit(pickWith([cloud('a2w_live_scan', 10, tread(lower))], camera));
    expect(onlyLower.goal.z).toBeCloseTo(lower[2], 2);
  });

  it('respects the draw range of a sliced cloud', () => {
    const camera = clickCamera(perspectiveCameraAt([0, -6, 2], [0, 0, 0.5]), 0, 0);
    const points = [2, 3, 4, 5].map((distance) => alongRay(camera, distance));

    const slice = cloud('a2w_tomogram', 30, points, identity, 1, 2);
    const result = expectHit(pickWith([slice], camera));
    expect(result.fixedPoint[2]).toBeCloseTo(points[1][2], 5);
    // The vertex at t = 2 m is nearer to the camera but sits outside [start, start + count).
    expect(result.fixedPoint[2]).toBeLessThan(points[0][2] - 0.1);

    const tail = cloud('a2w_tomogram', 30, points, identity, 3, 99);
    const clamped = expectHit(pickWith([tail], camera));
    expect(clamped.fixedPoint[2]).toBeCloseTo(points[3][2], 5);
  });

  it('breaks near-equal depth ties by layer priority and still prefers clearly nearer points', () => {
    const camera = clickCamera(perspectiveCameraAt([0, -6, 2], [0, 0, 0.5]), 0, 0);
    const scan = () => cloud('a2w_live_scan', 10, [alongRay(camera, 3.5)]);
    const tomogram = () => cloud('a2w_tomogram', 30, [alongRay(camera, 3.5005)]);

    expect(expectHit(pickWith([scan(), tomogram()], camera)).hitLayerId).toBe('a2w_tomogram');
    expect(expectHit(pickWith([tomogram(), scan()], camera)).hitLayerId).toBe('a2w_tomogram');

    const nearScan = cloud('a2w_live_scan', 10, [alongRay(camera, 3)]);
    const farTomogram = cloud('a2w_tomogram', 30, [alongRay(camera, 3.5)]);
    expect(expectHit(pickWith([farTomogram, nearScan], camera)).hitLayerId).toBe('a2w_live_scan');
    expect(expectHit(pickWith([nearScan, farTomogram], camera)).hitLayerId).toBe('a2w_live_scan');
  });

  it('applies the cloud transform from local coordinates into the fixed frame', () => {
    const world: [number, number, number] = [1.5, 2, 0.8];
    const camera = clickCamera(perspectiveCameraAt([0, -8, 3], world), 0, 0);
    const yaw = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2);
    const transform: Transform3D = { translation: [1.5, -2, 0.5], rotation: yaw };
    const local = new Vector3(...world)
      .sub(new Vector3(...transform.translation))
      .applyQuaternion(yaw.clone().invert());

    const placed = cloud('a2w_live_scan', 10, [[local.x, local.y, local.z]], transform);
    const result = expectHit(pickWith([placed], camera));
    expect(result.source).toBe('pointcloud');
    expect(result.fixedPoint[0]).toBeCloseTo(world[0], 3);
    expect(result.fixedPoint[1]).toBeCloseTo(world[1], 3);
    expect(result.fixedPoint[2]).toBeCloseTo(world[2], 3);
    expect(result.goal.x).toBeCloseTo(world[0], 2);
    expect(result.goal.z).toBeCloseTo(world[2], 2);

    const unplaced = cloud('a2w_live_scan', 10, [[local.x, local.y, local.z]]);
    expect(expectHit(pickWith([unplaced], camera)).source).toBe('plane');
  });

  it('keeps the CSS pixel tolerance stable across orthographic zoom levels', () => {
    const pickLateral = (zoom: number, lateral: number) =>
      pickWith([cloud('a2w_live_scan', 10, [[lateral, 0, 0]])], clickCamera(topDownCamera(zoom), 0, 0));

    // 1 px = 0.1 m at zoom 1 and 0.05 m at zoom 2.
    expect(expectHit(pickLateral(1, 0.4)).goal.x).toBeCloseTo(0.4, 3);
    expect(expectHit(pickLateral(2, 0.2)).goal.x).toBeCloseTo(0.2, 3);
    expect(expectHit(pickLateral(1, 1)).goal.x).toBeCloseTo(1, 3);
    expect(expectHit(pickLateral(2, 0.5)).goal.x).toBeCloseTo(0.5, 3);
    // 20 px away is outside the 12 px radius at every zoom, so the plane fallback takes over.
    expect(expectHit(pickLateral(1, 2)).source).toBe('plane');
    expect(expectHit(pickLateral(2, 1)).source).toBe('plane');
    // A 4 px offset misses only when the tolerance is tightened explicitly.
    const narrowed = pickWith(
      [cloud('a2w_live_scan', 10, [[0.4, 0, 0]])],
      { ...clickCamera(topDownCamera(1), 0, 0), pixelRadius: 2 },
    );
    expect(expectHit(narrowed).source).toBe('plane');
  });

  it('picks the nearest point of several inside the orthographic tolerance circle', () => {
    const camera = clickCamera(topDownCamera(1), 0, 0);
    const layer = cloud('a2w_live_scan', 10, [[0, 0, 2], [0.3, 0, 0], [0.6, -0.6, 1]]);
    const result = expectHit(pickWith([layer], camera));
    expect(result.goal.z).toBe(2);
    expect(result.goal.x).toBe(0);
    expect(result.goal.y).toBe(0);
  });

  it('falls back to the horizontal plane in the target frame', () => {
    const camera = clickCamera(topDownCamera(1), 0.25, -0.5);
    const direct = expectHit(pickWith([], camera, { fallbackZInTarget: 0.35 }));
    expect(direct.source).toBe('plane');
    expect(direct.goal).toEqual({ x: 10, y: -15, z: 0.35, frameId: 'map' });
    expect(direct.fixedPoint[0]).toBeCloseTo(10, 6);
    expect(direct.fixedPoint[1]).toBeCloseTo(-15, 6);
    expect(direct.fixedPoint[2]).toBeCloseTo(0.35, 6);

    const yaw = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2);
    const mapFromFixed: Transform3D = { translation: [3, -1, 0.6], rotation: yaw };
    const converted = expectHit(pickWith([], camera, {
      fixedFrame: 'camera_init',
      targetFromFixed: mapFromFixed,
      fallbackZInTarget: 0.35,
    }));
    expect(converted.source).toBe('plane');
    expect(converted.goal.frameId).toBe('map');
    expect(converted.goal.z).toBe(0.35);
    expect(converted.fixedPoint[2]).toBeCloseTo(-0.25, 6);

    // Independent expectation: rotate the ray into the goal frame, then intersect z = 0.35 there.
    const [originX, originY, originZ] = camera.rayOrigin;
    const [directionX, directionY, directionZ] = camera.rayDirection;
    const mapOrigin = applyTransform3D([originX, originY, originZ], mapFromFixed);
    const mapDirection = new Vector3(directionX, directionY, directionZ).applyQuaternion(yaw);
    const distance = (0.35 - mapOrigin[2]) / mapDirection.z;
    expect(distance).toBeGreaterThan(0);
    expect(converted.goal.x).toBeCloseTo(mapOrigin[0] + distance * mapDirection.x, 2);
    expect(converted.goal.y).toBeCloseTo(mapOrigin[1] + distance * mapDirection.y, 2);
    expect(converted.fixedPoint[2]).toBeCloseTo(originZ + distance * directionZ, 6);
  });

  it('reports a missing fixed-to-target transform instead of guessing one', () => {
    const camera = clickCamera(topDownCamera(1), 0, 0);
    expect(pickWith([], camera, { fixedFrame: 'camera_init' })).toEqual({
      ok: false,
      reason: '缺少 map 坐标变换，无法转换目标点',
    });
    expect(pickWith([], camera, { fixedFrame: 'camera_init', targetFrame: 'odom' })).toEqual({
      ok: false,
      reason: '缺少 odom 坐标变换，无法转换目标点',
    });
  });

  it('rejects a ray that climbs away from the fallback plane', () => {
    const camera = clickCamera(orthoCamera([0, 0, 5], [0, 0, 10], 40, 30), 0, 0);
    expect(camera.rayDirection[2]).toBeGreaterThan(0.9);
    expect(pickWith([], camera)).toEqual({ ok: false, reason: PLANE_MISS_REASON });
  });

  it('rejects goals outside the sanity bounds', () => {
    const camera = clickCamera(orthoCamera([0, 0, 50], [0, 0, 0], 800, 600, 1, 0.1, 2000), 0.75, 0);
    const far = cloud('offline_pcd', 20, [[600, 0, 0]]);
    expect(pickWith([far], camera)).toEqual({ ok: false, reason: OUT_OF_BOUNDS_REASON });

    const allowed = expectHit(pickWith([far], camera, { maxHorizontalM: 1000 }));
    expect(allowed.source).toBe('pointcloud');
    expect(allowed.goal.x).toBe(600);

    const tall = cloud('a2w_live_scan', 10, [[0, 0, 1]]);
    expect(pickWith([tall], clickCamera(topDownCamera(1), 0, 0), { maxVerticalM: 0.5 }))
      .toEqual({ ok: false, reason: OUT_OF_BOUNDS_REASON });
  });

  it('skips non-finite vertices without losing valid neighbours', () => {
    const camera = clickCamera(topDownCamera(1), 0, 0);
    const layer = cloud('a2w_live_scan', 10, [
      [Number.NaN, 0, 0],
      [0, Number.POSITIVE_INFINITY, 0],
      [0.5, 0.5, 0],
      [Number.NaN, Number.NaN, Number.NaN],
    ]);
    const result = expectHit(pickWith([layer], camera));
    expect(result.source).toBe('pointcloud');
    expect(result.goal).toEqual({ x: 0.5, y: 0.5, z: 0, frameId: 'map' });
  });

  it('rejects degenerate viewport and ray parameters', () => {
    const camera = clickCamera(topDownCamera(1), 0, 0);
    expect(pickWith([], { ...camera, viewportWidthPx: 0 })).toEqual({
      ok: false,
      reason: INVALID_VIEW_REASON,
    });
    expect(pickWith([], { ...camera, viewportHeightPx: Number.NaN })).toEqual({
      ok: false,
      reason: INVALID_VIEW_REASON,
    });
    expect(pickWith([], { ...camera, ndcX: Number.NaN })).toEqual({
      ok: false,
      reason: INVALID_VIEW_REASON,
    });
    expect(pickWith([], { ...camera, rayDirection: [0, 0, 0] })).toEqual({
      ok: false,
      reason: INVALID_VIEW_REASON,
    });
  });
});

