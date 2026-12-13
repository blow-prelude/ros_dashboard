import { Quaternion, Vector3 } from 'three';
import {
  A2W_PLANNER_OVERLAY_STYLE as STYLE, A2W_PLANNER_PARAMS, type PlannerOverlayId, type PlannerOverlayStatus,
} from '@/config/a2wPlannerConfig';
import { GO2_SIM_SCAN_PARAM_BY_NAME } from '@/config/go2SimPlannerConfig';
import { LIVE_PROFILES } from '@/config/presetRegistry';
import type { LiveProfileId, PathData, RobotDataSource, RosParamMap, Transform3D } from '@/data/contracts';
import { quaternionToYaw } from './rosMath';

type Point = readonly [number, number, number];
type Accent = 'parking' | 'slowdown';
type Cylinder = { kind: 'cylinder'; center: Point; radius: number; zMin: number; zMax: number; accent?: Accent };

export type PlannerOverlayShape =
  | { kind: 'ring' | 'cross'; center: Point; radius: number; accent?: Accent }
  | Cylinder
  | { kind: 'box'; center: Point; size: Point }
  | { kind: 'polyline'; points: readonly Point[] }
  | { kind: 'heading'; center: Point; yaw: number }
  | { kind: 'drop'; points: readonly Point[]; displacement: Point };

interface OverlayContext {
  profileId?: LiveProfileId;
  fixedFrame: string;
  path: PathData | undefined;
  resolve: NonNullable<RobotDataSource['getLiveTransform']>;
}

interface OverlayGeometry {
  status?: PlannerOverlayStatus;
  transform?: Transform3D;
  shapes: readonly PlannerOverlayShape[];
}

const identity: Transform3D = { translation: [0, 0, 0], rotation: { x: 0, y: 0, z: 0, w: 1 } };
const cameraFrame = LIVE_PROFILES.a2w.worldFrame;
const mapFrame = 'map';
const { pct, scan } = A2W_PLANNER_PARAMS;
const missingParams = { status: 'missing_params', shapes: [] } as const;
const missingPath = { status: 'missing_path', shapes: [] } as const;
const missingTf = { status: 'missing_tf', shapes: [] } as const;
const disabled = { status: 'disabled', shapes: [] } as const;

function numberParam(values: RosParamMap, parameter: { key: string }, min = -Infinity): number | undefined {
  const value = values[parameter.key];
  return typeof value === 'number' && value >= min ? value : undefined;
}

function stringParam(values: RosParamMap, key: string): string | undefined {
  const value = values[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

const go2Param = (name: keyof typeof GO2_SIM_SCAN_PARAM_BY_NAME) => GO2_SIM_SCAN_PARAM_BY_NAME[name];

function cylinder(center: Point, radius: number, down: number, up: number): Cylinder {
  return { kind: 'cylinder', center, radius, zMin: center[2] - down, zMax: center[2] + up };
}

function lookup(context: OverlayContext, target: string, source: string): Transform3D | undefined {
  return target === source ? identity : context.resolve(target, source);
}

function rotateVector(point: Point, { x, y, z, w }: Transform3D['rotation']): Vector3 {
  return new Vector3(...point).applyQuaternion(new Quaternion(x, y, z, w));
}

function withFrame(context: OverlayContext, frame: string,
  shapes: readonly PlannerOverlayShape[], status?: PlannerOverlayStatus): OverlayGeometry {
  const transform = lookup(context, context.fixedFrame, frame);
  if (!transform) return missingTf;
  return { transform, shapes, status };
}

function collisionGeometry(values: RosParamMap, context: OverlayContext): OverlayGeometry {
  const radius = numberParam(values, scan.collisionRadius, 0);
  const offset = numberParam(values, scan.collisionOffset, 0);
  const down = numberParam(values, scan.collisionZDown, 0);
  const up = numberParam(values, scan.collisionZUp, 0);
  const enabled = values[scan.collisionEnabled.key];
  if (radius === undefined || offset === undefined || down === undefined || up === undefined
      || typeof enabled !== 'boolean') return missingParams;

  const base = context.resolve(cameraFrame, 'base');
  if (!base) return missingTf;
  const [x, y, z] = base.translation;
  const yaw = quaternionToYaw(base.rotation);
  const dx = offset * Math.cos(yaw);
  const dy = offset * Math.sin(yaw);
  return withFrame(context, cameraFrame, [
    cylinder([x + dx, y + dy, z], radius, down, up),
    cylinder([x - dx, y - dy, z], radius, down, up),
  ], enabled ? undefined : 'disabled');
}

function selfFilterGeometry(values: RosParamMap, context: OverlayContext): OverlayGeometry {
  const radius = numberParam(values, scan.selfRadius);
  if (radius === undefined) return missingParams;
  if (radius <= STYLE.selfFilterMinRadiusM) return disabled;
  const height = numberParam(values, scan.selfHeight, 0);
  if (height === undefined) return missingParams;

  const body = context.resolve(cameraFrame, 'body');
  if (!body) return missingTf;
  return withFrame(context, cameraFrame, [
    cylinder(body.translation, radius, height, height),
    { kind: 'cross', center: body.translation, radius: Math.min(STYLE.centerMarkerMaxRadiusM, radius / 5) },
  ]);
}

function scanGoalGeometry(values: RosParamMap, context: OverlayContext): OverlayGeometry {
  const { path } = context;
  const center = path?.points.at(-1);
  if (!path || !center) return missingPath;

  const finishDistance = numberParam(values, scan.finishDistance, 0);
  const finishHeight = numberParam(values, scan.finishHeight, 0);
  const parkingDistance = numberParam(values, scan.parkingDistance, 0);
  const parkingHeight = numberParam(values, scan.parkingHeight, 0);
  const useGoalZ = values[scan.useGoalZ.key];
  const slowdownDistance = numberParam(values, scan.slowdownDistance, 0);

  const shapes: PlannerOverlayShape[] = [];
  if (finishDistance !== undefined) shapes.push({ kind: 'ring', center, radius: finishDistance });
  if (parkingDistance !== undefined) {
    const parking = useGoalZ === true && parkingHeight !== undefined
      ? cylinder(center, parkingDistance, parkingHeight, parkingHeight)
      : { kind: 'ring', center, radius: parkingDistance } as const;
    shapes.push({ ...parking, accent: 'parking' });
  }
  if (slowdownDistance !== undefined) shapes.push({ kind: 'ring', center, radius: slowdownDistance, accent: 'slowdown' });
  const hasMissing = finishDistance === undefined || finishHeight === undefined || parkingDistance === undefined
    || typeof useGoalZ !== 'boolean' || (useGoalZ && parkingHeight === undefined) || slowdownDistance === undefined;
  return shapes.length ? withFrame(context, path.frameId, shapes, hasMissing ? 'missing_params' : undefined) : missingParams;
}

function traversableGeometry(values: RosParamMap, context: OverlayContext): OverlayGeometry {
  const enabled = values[scan.traversableEnabled.key];
  if (enabled === false) return disabled;
  const min = numberParam(values, scan.traversableMinRange, 0);
  const max = numberParam(values, scan.traversableMaxRange, min ?? 0);
  const height = numberParam(values, scan.traversableHeight, 0);
  if (enabled !== true || min === undefined || max === undefined || height === undefined) return missingParams;

  const body = context.resolve(cameraFrame, 'body');
  const base = context.resolve(cameraFrame, 'base');
  if (!body || !base) return missingTf;
  const center: Point = [body.translation[0], body.translation[1], base.translation[2] - STYLE.groundBelowBaseM];
  return withFrame(context, cameraFrame, [
    { kind: 'ring', center, radius: min },
    { kind: 'ring', center, radius: max },
  ]);
}

function slidingGeometry(values: RosParamMap, context: OverlayContext): OverlayGeometry {
  const x = numberParam(values, scan.slidingX, 0);
  const y = numberParam(values, scan.slidingY, 0);
  const z = numberParam(values, scan.slidingZ, 0);
  if (x === undefined || y === undefined || z === undefined) return missingParams;
  const body = context.resolve(cameraFrame, 'body');
  if (!body) return missingTf;
  return withFrame(context, cameraFrame, [{ kind: 'box', center: body.translation, size: [x, y, z] }]);
}

function pctGoalGeometry(values: RosParamMap, context: OverlayContext): OverlayGeometry {
  const { path } = context;
  const center = path?.points.at(-1);
  if (!path || !center) return missingPath;
  const radius = numberParam(values, pct.finishDistance, 0);
  const height = numberParam(values, pct.finishHeight, 0);
  if (radius === undefined || height === undefined) return missingParams;
  if (values[pct.useLocalizer.key] === false) {
    return withFrame(context, path.frameId, [cylinder(center, radius, height, height)]);
  }

  // Localizer-mode completion compares the stopped pose and target in map XY/Z.
  const mapFromPath = lookup(context, mapFrame, path.frameId);
  if (!mapFromPath) return missingTf;
  const mapCenter = rotateVector(center, mapFromPath.rotation).add(new Vector3(...mapFromPath.translation)).toArray();
  return withFrame(context, mapFrame, [cylinder(mapCenter, radius, height, height)]);
}

function interpolate(a: Point, b: Point, t: number): Point {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function routeAhead(points: PathData['points'], [x, y, z]: Point, remaining: number): readonly Point[] {
  let first: Point = points[0];
  let nextIndex = 1;
  let closest = Infinity;
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1];
    const b = points[index];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const dz = b[2] - a[2];
    const lengthSq = dx * dx + dy * dy + dz * dz;
    if (!lengthSq) continue;
    const fraction = ((x - a[0]) * dx + (y - a[1]) * dy + (z - a[2]) * dz) / lengthSq;
    const t = Math.max(0, Math.min(1, fraction));
    const distanceSq = (a[0] + t * dx - x) ** 2 + (a[1] + t * dy - y) ** 2 + (a[2] + t * dz - z) ** 2;
    if (distanceSq < closest) {
      closest = distanceSq;
      first = interpolate(a, b, t);
      nextIndex = index;
    }
  }
  const result = [first];
  let previous = first;
  for (let index = nextIndex; index < points.length && remaining > 0; index += 1) {
    const point = points[index];
    const length = Math.hypot(point[0] - previous[0], point[1] - previous[1], point[2] - previous[2]);
    if (length > remaining) {
      result.push(interpolate(previous, point, remaining / length));
      break;
    }
    if (length > 0) result.push(point);
    remaining -= length;
    previous = point;
  }
  return result;
}

function alignmentGeometry(values: RosParamMap, context: OverlayContext): OverlayGeometry {
  const useLocalizer = values[pct.useLocalizer.key];
  if (useLocalizer === false) {
    const x = numberParam(values, pct.spawnX);
    const y = numberParam(values, pct.spawnY);
    const z = numberParam(values, pct.spawnZ);
    const yaw = numberParam(values, pct.spawnYaw);
    if (x === undefined || y === undefined || z === undefined || yaw === undefined) return missingParams;
    return withFrame(context, mapFrame, [{ kind: 'heading', center: [x, y, z], yaw }]);
  }
  if (useLocalizer !== true) return missingParams;

  const { path } = context;
  if (!path?.points.length) return missingPath;
  const lookahead = numberParam(values, pct.lookahead, 0);
  const drift = numberParam(values, pct.realignTranslation, 0);
  if (lookahead === undefined || drift === undefined) return missingParams;
  const base = context.resolve(path.frameId, 'base');
  if (!base) return missingTf;
  return withFrame(context, path.frameId, [
    { kind: 'polyline', points: routeAhead(path.points, base.translation, lookahead) },
    { kind: 'ring', center: base.translation, radius: drift },
  ]);
}

function routeDropGeometry(values: RosParamMap, context: OverlayContext): OverlayGeometry {
  if (values[pct.optimize.key] === true) return disabled;
  const { path } = context;
  if (!path?.points.length) return missingPath;
  const offset = numberParam(values, pct.routeHeightOffset);
  if (offset === undefined) return missingParams;
  // A* adds this height along map Z before the mission transforms the route to odometry.
  const pathFromMap = lookup(context, path.frameId, mapFrame);
  if (!pathFromMap) return missingTf;
  const displacement = rotateVector([0, 0, -offset], pathFromMap.rotation).toArray();
  return withFrame(context, path.frameId, [{ kind: 'drop', points: path.points, displacement }]);
}

function go2CollisionGeometry(values: RosParamMap, context: OverlayContext): OverlayGeometry {
  const radius = numberParam(values, go2Param('map.inflate_radius'), 0);
  const offset = numberParam(values, go2Param('map.double_cylinder_offset'), 0);
  const down = numberParam(values, go2Param('map.inflation_z_down'), 0);
  const up = numberParam(values, go2Param('map.inflation_z_up'), 0);
  if (radius === undefined || offset === undefined || down === undefined || up === undefined) return missingParams;

  const planningFrame = stringParam(values, go2Param('frames.planning').key) ?? mapFrame;
  const robotFrame = stringParam(values, go2Param('frames.robot').key) ?? 'body';
  const pose = lookup(context, planningFrame, robotFrame);
  if (!pose) return missingTf;
  const [x, y, z] = pose.translation;
  const yaw = quaternionToYaw(pose.rotation);
  const dx = offset * Math.cos(yaw);
  const dy = offset * Math.sin(yaw);
  return withFrame(context, planningFrame, [
    cylinder([x + dx, y + dy, z], radius, down, up),
    cylinder([x - dx, y - dy, z], radius, down, up),
  ]);
}

function go2GoalGeometry(values: RosParamMap, context: OverlayContext): OverlayGeometry {
  const { path } = context;
  const center = path?.points.at(-1);
  if (!path || !center) return missingPath;
  const goalTolerance = numberParam(values, go2Param('tracker.goal_tolerance'), 0);
  const slowdownDistance = numberParam(values, go2Param('tracker.slow_down_distance'), 0);
  if (goalTolerance === undefined || slowdownDistance === undefined) return missingParams;

  const shapes: PlannerOverlayShape[] = [{ kind: 'ring', center, radius: goalTolerance, accent: 'parking' }];
  if (slowdownDistance > 0) shapes.push({ kind: 'ring', center, radius: slowdownDistance, accent: 'slowdown' });
  return withFrame(context, path.frameId, shapes);
}

function go2SlidingGeometry(values: RosParamMap, context: OverlayContext): OverlayGeometry {
  const x = numberParam(values, go2Param('map.x_size'), 0);
  const y = numberParam(values, go2Param('map.y_size'), 0);
  const z = numberParam(values, go2Param('map.z_size'), 0);
  const groundHeight = numberParam(values, go2Param('map.ground_height'));
  if (x === undefined || y === undefined || z === undefined || groundHeight === undefined) return missingParams;

  const planningFrame = stringParam(values, go2Param('frames.planning').key) ?? mapFrame;
  const robotFrame = stringParam(values, go2Param('frames.robot').key) ?? 'body';
  const pose = lookup(context, planningFrame, robotFrame);
  if (!pose) return missingTf;
  const center: Point = [pose.translation[0], pose.translation[1], groundHeight + z / 2];
  return withFrame(context, planningFrame, [{ kind: 'box', center, size: [x, y, z] }]);
}

export function buildPlannerOverlay(id: PlannerOverlayId, values: RosParamMap, context: OverlayContext): OverlayGeometry {
  if (context.profileId === 'go2_sim') {
    switch (id) {
      case 'scan_dual_cylinder': return go2CollisionGeometry(values, context);
      case 'scan_goal_rings': return go2GoalGeometry(values, context);
      case 'scan_sliding_bbox': return go2SlidingGeometry(values, context);
      default: return disabled;
    }
  }
  switch (id) {
    case 'scan_dual_cylinder': return collisionGeometry(values, context);
    case 'scan_self_filter': return selfFilterGeometry(values, context);
    case 'scan_goal_rings': return scanGoalGeometry(values, context);
    case 'scan_traversable_ring': return traversableGeometry(values, context);
    case 'scan_sliding_bbox': return slidingGeometry(values, context);
    case 'pct_goal_cylinder': return pctGoalGeometry(values, context);
    case 'pct_alignment_helper': return alignmentGeometry(values, context);
    case 'pct_route_drop': return routeDropGeometry(values, context);
  }
}
