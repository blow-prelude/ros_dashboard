import { describe, expect, it } from 'vitest';
import { Euler, Quaternion, Vector3 } from 'three';
import type { PathData, Transform3D } from '@/data/contracts';
import { buildPlannerOverlay } from './plannerOverlayGeometry';

const identity = { x: 0, y: 0, z: 0, w: 1 };
const rotation = new Quaternion().setFromEuler(new Euler(0.22, -0.44, Math.PI / 2, 'ZYX'));
const transforms: Record<string, Transform3D> = {
  'camera_init:base': { translation: [2, 3, 4], rotation },
  'camera_init:body': { translation: [8, 9, 10], rotation },
  'map:camera_init': { translation: [-8, -9, -10], rotation: identity },
  'map:base': { translation: [2, 1, 2], rotation: identity },
};
const path: PathData = { frameId: 'map', points: [[0, 0, 2], [4, 0, 2], [4, 6, 2]] };
const resolve = (target: string, source: string) => transforms[target + ':' + source];
const context = { fixedFrame: 'map', path, resolve };
const pitch = new Quaternion().setFromEuler(new Euler(0, Math.PI / 4, 0));
const inversePitch = pitch.clone().invert();
const mapFromCamera: Transform3D = { translation: [1, 3, 2], rotation: pitch };
const cameraFromMap: Transform3D = {
  translation: new Vector3(...mapFromCamera.translation).negate().applyQuaternion(inversePitch).toArray(),
  rotation: inversePitch,
};
const odomPath = { ...path, frameId: 'camera_init' };
const pitchedContext = {
  fixedFrame: 'camera_init',
  path: odomPath,
  resolve: (target: string, source: string) => ({
    'camera_init:map': cameraFromMap, 'map:camera_init': mapFromCamera,
  } as Record<string, Transform3D>)[target + ':' + source],
};
const grid = '/scan_planner_node.grid_map.';
const fsm = '/scan_planner_node.fsm.';
const adapter = '/scan_velocity_adapter.';
const mission = '/pct_path_mission.';
const collision = {
  [grid + 'double_cylinder_radius']: 0.2,
  [grid + 'double_cylinder_offset']: 0.5,
  [grid + 'obstacles_inflation_z_down']: 0.27,
  [grid + 'obstacles_inflation_z_up']: 0.61,
  [grid + 'collision_check_enabled']: true,
  '/scan_planner_node.optimization.dist0': 99,
};
const scanThresholds = {
  [fsm + 'finish_dist']: 1,
  [fsm + 'finish_dist_z']: 5,
  [adapter + 'finish_dist']: 0.3,
  [adapter + 'finish_dist_z']: 0.22,
  [adapter + 'use_goal_z']: true,
  [adapter + 'goal_slowdown_distance']: 2,
};

describe('A2W planner overlay geometry', () => {
  it('keeps two separate vertical collision cylinders at camera_init yaw offsets from base', () => {
    const geometry = buildPlannerOverlay('scan_dual_cylinder', collision, context);
    expect(geometry.transform).toBe(transforms['map:camera_init']);
    expect(geometry.shapes).toEqual([
      { kind: 'cylinder', center: [2, 3.5, 4], radius: 0.2, zMin: 3.73, zMax: 4.61 },
      { kind: 'cylinder', center: [2, 2.5, 4], radius: 0.2, zMin: 3.73, zMax: 4.61 },
    ]);
    expect(geometry.status).toBeUndefined();
  });

  it('retains the collision geometry in disabled style when the planner disables checking', () => {
    const geometry = buildPlannerOverlay('scan_dual_cylinder',
      { ...collision, [grid + 'collision_check_enabled']: false }, context);
    expect(geometry.status).toBe('disabled');
    expect(geometry.shapes).toHaveLength(2);
  });

  it('centers the symmetric self-filter and its center marker on body', () => {
    const geometry = buildPlannerOverlay('scan_self_filter', {
      [grid + 'self_filter_radius']: 0.18, [grid + 'self_filter_height']: 0.39,
    }, context);
    expect(geometry.shapes).toEqual([
      { kind: 'cylinder', center: [8, 9, 10], radius: 0.18, zMin: 9.61, zMax: 10.39 },
      { kind: 'cross', center: [8, 9, 10], radius: 0.036 },
    ]);
  });

  it('hides self-filter when its radius is at or below the disable threshold', () => {
    expect(buildPlannerOverlay('scan_self_filter', { [grid + 'self_filter_radius']: 0.001 }, context))
      .toEqual({ status: 'disabled', shapes: [] });
  });

  it('treats dist0 as parameter metadata and requires real collision dimensions', () => {
    expect(buildPlannerOverlay('scan_dual_cylinder', { '/scan_planner_node.optimization.dist0': 1 }, context))
      .toEqual({ status: 'missing_params', shapes: [] });
  });

  it('reports a missing TF without leaving stale geometry at the last pose', () => {
    expect(buildPlannerOverlay('scan_dual_cylinder', collision, { ...context, resolve: () => undefined }))
      .toEqual({ status: 'missing_tf', shapes: [] });
  });

  it('anchors each arrival, parking and slowdown threshold to the subscribed PCT endpoint', () => {
    const geometry = buildPlannerOverlay('scan_goal_rings', scanThresholds, context);
    expect(geometry.shapes).toEqual([
      { kind: 'ring', center: [4, 6, 2], radius: 1 },
      { kind: 'cylinder', center: [4, 6, 2], radius: 0.3, zMin: 1.78, zMax: 2.22, accent: 'parking' },
      { kind: 'ring', center: [4, 6, 2], radius: 2, accent: 'slowdown' },
    ]);
    expect(geometry.status).toBeUndefined();
  });

  it('leaves only planar parking geometry when the adapter ignores goal Z', () => {
    const geometry = buildPlannerOverlay('scan_goal_rings', {
      ...scanThresholds, [adapter + 'use_goal_z']: false, [adapter + 'finish_dist_z']: undefined,
    }, context);
    expect(geometry.status).toBeUndefined();
    expect(geometry.shapes[1]).toEqual({
      kind: 'ring', center: [4, 6, 2], radius: 0.3, accent: 'parking',
    });
  });

  it('retains available threshold geometry when other parameters are missing', () => {
    const geometry = buildPlannerOverlay('scan_goal_rings', { [adapter + 'goal_slowdown_distance']: 2 }, context);
    expect(geometry.status).toBe('missing_params');
    expect(geometry.shapes).toEqual([{ kind: 'ring', center: [4, 6, 2], radius: 2, accent: 'slowdown' }]);
  });

  it('hides the goal overlay when the existing path snapshot is empty or gone', () => {
    for (const missing of [undefined, { ...path, points: [] }]) {
      expect(buildPlannerOverlay('scan_goal_rings', scanThresholds, { ...context, path: missing }))
        .toEqual({ status: 'missing_path', shapes: [] });
    }
  });

  it('anchors the ground sampling rings to body XY at base Z minus 0.28 m', () => {
    const geometry = buildPlannerOverlay('scan_traversable_ring', {
      [grid + 'ignore_traversable_occupied']: true, [grid + 'traversable_ground_min_range']: 0.4,
      [grid + 'traversable_ground_radius']: 2.5, [grid + 'traversable_height']: 0.15,
    }, context);
    expect(geometry.shapes).toEqual([
      { kind: 'ring', center: [8, 9, 3.7199999999999998], radius: 0.4 },
      { kind: 'ring', center: [8, 9, 3.7199999999999998], radius: 2.5 },
    ]);
  });

  it('anchors the axis-aligned sliding box at the lidar body', () => {
    const geometry = buildPlannerOverlay('scan_sliding_bbox', {
      [grid + 'sliding_map_size_x']: 4, [grid + 'sliding_map_size_y']: 6, [grid + 'sliding_map_size_z']: 8,
    }, context);
    expect(geometry.shapes).toEqual([{ kind: 'box', center: [8, 9, 10], size: [4, 6, 8] }]);
  });

  it('builds the PCT goal cylinder with symmetric altitude tolerance', () => {
    const geometry = buildPlannerOverlay('pct_goal_cylinder', {
      [mission + 'finish_dist']: 0.3, [mission + 'finish_dist_z']: 1,
    }, context);
    expect(geometry.shapes).toEqual([{ kind: 'cylinder', center: [4, 6, 2], radius: 0.3, zMin: 1, zMax: 3 }]);
  });

  it('uses map XY/Z for the PCT localizer arrival cylinder with a pitched alignment', () => {
    const geometry = buildPlannerOverlay('pct_goal_cylinder', {
      [mission + 'finish_dist']: 0.3, [mission + 'finish_dist_z']: 1, [mission + 'use_localizer']: true,
    }, pitchedContext);
    const center = new Vector3(4, 6, 2).applyQuaternion(pitch).add(new Vector3(...mapFromCamera.translation)).toArray();
    expect(geometry.transform).toBe(cameraFromMap);
    expect(geometry.shapes).toEqual([{
      kind: 'cylinder', center, radius: 0.3, zMin: center[2] - 1, zMax: center[2] + 1,
    }]);
  });

  it('uses the odometry path frame for the static PCT arrival cylinder', () => {
    const geometry = buildPlannerOverlay('pct_goal_cylinder', {
      [mission + 'finish_dist']: 0.3, [mission + 'finish_dist_z']: 1, [mission + 'use_localizer']: false,
    }, { ...pitchedContext, resolve: () => undefined });
    expect(geometry.shapes).toEqual([{ kind: 'cylinder', center: [4, 6, 2], radius: 0.3, zMin: 1, zMax: 3 }]);
  });

  it('hides the PCT localizer arrival cylinder when the map transform disappears', () => {
    const geometry = buildPlannerOverlay('pct_goal_cylinder', {
      [mission + 'finish_dist']: 0.3, [mission + 'finish_dist_z']: 1, [mission + 'use_localizer']: true,
    }, { ...pitchedContext, resolve: () => undefined });
    expect(geometry).toEqual({ status: 'missing_tf', shapes: [] });
  });

  it('starts the PCT lookahead from a segment projection and cuts through subsequent segments', () => {
    const geometry = buildPlannerOverlay('pct_alignment_helper', {
      [mission + 'use_localizer']: true, [mission + 'realign_lookahead_m']: 3, [mission + 'realign_replan_trans']: 0.4,
    }, context);
    expect(geometry.shapes).toEqual([
      { kind: 'polyline', points: [[2, 0, 2], [4, 0, 2], [4, 1, 2]] },
      { kind: 'ring', center: [2, 1, 2], radius: 0.4 },
    ]);
  });

  it('draws the static map spawn and heading without needing an active path', () => {
    const geometry = buildPlannerOverlay('pct_alignment_helper', {
      [mission + 'use_localizer']: false, [mission + 'spawn_x']: -4,
      [mission + 'spawn_y']: 2, [mission + 'spawn_z']: 1, [mission + 'spawn_yaw']: Math.PI / 4,
    }, { ...context, path: undefined });
    expect(geometry.shapes).toEqual([{ kind: 'heading', center: [-4, 2, 1], yaw: Math.PI / 4 }]);
  });

  it('uses every existing path waypoint for the configured ground-drop offset', () => {
    const geometry = buildPlannerOverlay('pct_route_drop', { '/pct_planner.route_height_offset': 0.45 }, context);
    expect(geometry.shapes).toEqual([{ kind: 'drop', points: path.points, displacement: [0, 0, -0.45] }]);
  });

  it('subtracts map Z from an odometry-frame path when the alignment is tilted', () => {
    const geometry = buildPlannerOverlay('pct_route_drop', { '/pct_planner.route_height_offset': 0.5 }, pitchedContext);
    expect(geometry.shapes[0]).toMatchObject({ kind: 'drop', points: odomPath.points });
    const shape = geometry.shapes[0];
    if (shape.kind !== 'drop') throw new Error('Expected ground-drop geometry');
    const inMap = new Vector3(...shape.displacement).applyQuaternion(pitch);
    expect(inMap.x).toBeCloseTo(0);
    expect(inMap.y).toBeCloseTo(0);
    expect(inMap.z).toBeCloseTo(-0.5);
  });

  it('hides odometry-frame ground-drop geometry if the map axis cannot be resolved', () => {
    expect(buildPlannerOverlay('pct_route_drop', { '/pct_planner.route_height_offset': 0.5 },
      { ...pitchedContext, resolve: () => undefined })).toEqual({ status: 'missing_tf', shapes: [] });
  });

  it('disables ground-drop geometry for optimized PCT paths', () => {
    expect(buildPlannerOverlay('pct_route_drop',
      { '/pct_planner.route_height_offset': 0.5, '/pct_planner.optimize_path': true }, pitchedContext))
      .toEqual({ status: 'disabled', shapes: [] });
  });

  it('builds Go2 simulation SCAN Planner overlays from /scan_planner_interactive_node parameters', () => {
    const go2Values = {
      '/scan_planner_interactive_node.frames.planning': 'map',
      '/scan_planner_interactive_node.frames.robot': 'body',
      '/scan_planner_interactive_node.map.inflate_radius': 0.4,
      '/scan_planner_interactive_node.map.double_cylinder_offset': 0.35,
      '/scan_planner_interactive_node.map.inflation_z_up': 0.4,
      '/scan_planner_interactive_node.map.inflation_z_down': 0.2,
      '/scan_planner_interactive_node.map.x_size': 50,
      '/scan_planner_interactive_node.map.y_size': 50,
      '/scan_planner_interactive_node.map.z_size': 5,
      '/scan_planner_interactive_node.map.ground_height': 0,
      '/scan_planner_interactive_node.tracker.goal_tolerance': 0.35,
      '/scan_planner_interactive_node.tracker.slow_down_distance': 1.0,
    };
    const go2Context = {
      profileId: 'go2_sim' as const,
      fixedFrame: 'map',
      path: { frameId: 'map', points: [[0, 0, 0], [5, 2, 0.2]] as [number, number, number][] },
      resolve: (target: string, from: string) => {
        if (target === 'map' && from === 'body') {
          return { translation: [1, 0, 0.3] as const, rotation: { x: 0, y: 0, z: 0, w: 1 } };
        }
        return undefined;
      },
    };
    const dual = buildPlannerOverlay('scan_dual_cylinder', go2Values, go2Context);
    expect(dual.shapes).toHaveLength(2);
    expect(dual.shapes[0]).toMatchObject({ kind: 'cylinder', center: [1.35, 0, 0.3], radius: 0.4, zMin: expect.closeTo(0.1), zMax: 0.7 });

    const rings = buildPlannerOverlay('scan_goal_rings', go2Values, go2Context);
    expect(rings.shapes).toEqual([
      { kind: 'ring', center: [5, 2, 0.2], radius: 0.35, accent: 'parking' },
      { kind: 'ring', center: [5, 2, 0.2], radius: 1.0, accent: 'slowdown' },
    ]);

    const bbox = buildPlannerOverlay('scan_sliding_bbox', go2Values, go2Context);
    expect(bbox.shapes).toEqual([{ kind: 'box', center: [1, 0, 2.5], size: [50, 50, 5] }]);
  });
});
