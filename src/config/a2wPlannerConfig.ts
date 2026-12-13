import { SCENE_THEME } from './themeConfig';

export type PlannerServerId = 'pct' | 'scan';

export type PlannerOverlayId =
  | 'scan_dual_cylinder'
  | 'scan_self_filter'
  | 'scan_goal_rings'
  | 'scan_traversable_ring'
  | 'scan_sliding_bbox'
  | 'pct_goal_cylinder'
  | 'pct_alignment_helper'
  | 'pct_route_drop';

export type PlannerOverlayStatus = 'missing_tf' | 'missing_path' | 'missing_params' | 'disabled';

interface PlannerParameter {
  key: string;
  label: string;
  group: string;
  valueType: 'number' | 'boolean' | 'string';
  readonly?: boolean;
  step?: number;
}

export interface PlannerGroupSpec {
  id: string;
  label: string;
  description?: string;
  defaultOpen?: boolean;
}

interface PlannerOverlay {
  id: PlannerOverlayId;
  label: string;
  defaultVisible: boolean;
  color: string;
}

interface PlannerServer {
  label: string;
  nodes: readonly string[];
  groups: readonly PlannerGroupSpec[];
  overlays: readonly PlannerOverlay[];
  parameters: readonly PlannerParameter[];
}

const parameter = (
  key: string,
  label: string,
  group: string,
  valueType: PlannerParameter['valueType'] = 'number',
  options: Pick<PlannerParameter, 'readonly' | 'step'> = {},
): PlannerParameter => ({ key, label, group, valueType, ...options });

const scan = (key: string, label: string, valueType: PlannerParameter['valueType'] = 'number', step?: number) =>
  parameter('/scan_planner_node.' + key, label, '/scan_planner_node', valueType, { step });
const grid = (key: string, label: string, valueType: PlannerParameter['valueType'] = 'number', step?: number) =>
  scan('grid_map.' + key, label, valueType, step);
const adapter = (key: string, label: string, valueType: PlannerParameter['valueType'] = 'number', step?: number) =>
  parameter('/scan_velocity_adapter.' + key, label, '/scan_velocity_adapter', valueType, { step });
const pct = (
  key: string,
  label: string,
  valueType: PlannerParameter['valueType'] = 'number',
  options: Pick<PlannerParameter, 'readonly' | 'step'> = {},
) => parameter('/pct_planner.' + key, label, '/pct_planner', valueType, options);
const mission = (key: string, label: string, valueType: PlannerParameter['valueType'] = 'number', step?: number) =>
  parameter('/pct_path_mission.' + key, label, '/pct_path_mission', valueType, { step });

export const A2W_PLANNER_PARAMS = {
  pct: {
    tomogram: pct('tomogram', '已加载的层析图', 'string', { readonly: true }),
    frame: pct('frame_id', '规划器坐标系', 'string', { readonly: true }),
    finishDistance: mission('finish_dist', '任务终点平面到达阈值', 'number', 0.05),
    finishHeight: mission('finish_dist_z', '任务终点高度到达阈值', 'number', 0.05),
    useLocalizer: mission('use_localizer', '使用重定位', 'boolean'),
    lookahead: mission('realign_lookahead_m', '重定位路径前视距离', 'number', 0.1),
    realignTranslation: mission('realign_replan_trans', '重定位平移重规划阈值', 'number', 0.05),
    realignHeight: mission('realign_replan_z', '重定位高度重规划阈值', 'number', 0.05),
    realignYaw: mission('realign_replan_yaw', '重定位偏航重规划阈值', 'number', 0.05),
    spawnX: mission('spawn_x', '静态泊位 X', 'number', 0.1),
    spawnY: mission('spawn_y', '静态泊位 Y', 'number', 0.1),
    spawnZ: mission('spawn_z', '静态泊位 Z', 'number', 0.1),
    spawnYaw: mission('spawn_yaw', '静态泊位偏航', 'number', 0.1),
    routeHeightOffset: pct('route_height_offset', '路径离地高差', 'number', { step: 0.05 }),
    costThreshold: pct('astar_cost_threshold', 'A* 通行代价阈值', 'number', { step: 1 }),
    stepCostWeight: pct('step_cost_weight', '步进代价权重', 'number', { step: 0.1 }),
    gatewayCostDelta: pct('gateway_cost_delta', '跨层通道代价差', 'number', { step: 1 }),
    gatewayHeightDelta: pct('gateway_height_delta', '跨层通道高度差', 'number', { step: 0.05 }),
    layerMaxHeight: pct('layer_change_max_height', '跨层最大高度差', 'number', { step: 0.1 }),
    costlyGatewayHeight: pct('costly_gateway_max_height', '高代价跨层通道最大高度', 'number', { step: 0.1 }),
    simplifyEpsilon: pct('route_simplify_epsilon', '路径简化容差', 'number', { step: 0.05 }),
    optimize: pct('optimize_path', '启用路径优化', 'boolean'),
    mapLoadTimeout: pct('map_load_timeout', '加载地图超时', 'number', { step: 0.5 }),
    planTimeout: pct('plan_timeout', '规划超时', 'number', { step: 0.5 }),
    plannerOdomMaxAge: pct('odom_max_age', '规划器里程计最长有效时间', 'number', { step: 0.1 }),
    missionOdomMaxAge: mission('odom_max_age', '任务里程计最长有效时间', 'number', 0.1),
  },
  scan: {
    collisionRadius: grid('double_cylinder_radius', '碰撞圆柱半径', 'number', 0.05),
    collisionOffset: grid('double_cylinder_offset', '碰撞圆柱前后偏移', 'number', 0.05),
    collisionZUp: grid('obstacles_inflation_z_up', '碰撞圆柱向上范围', 'number', 0.05),
    collisionZDown: grid('obstacles_inflation_z_down', '碰撞圆柱向下范围', 'number', 0.05),
    collisionEnabled: grid('collision_check_enabled', '启用碰撞检查', 'boolean'),
    selfRadius: grid('self_filter_radius', '机身自滤除半径', 'number', 0.05),
    selfHeight: grid('self_filter_height', '机身自滤除半高', 'number', 0.05),
    finishDistance: scan('fsm.finish_dist', 'FSM 平面到达阈值', 'number', 0.05),
    finishHeight: scan('fsm.finish_dist_z', 'FSM 高度到达阈值', 'number', 0.05),
    parkingDistance: adapter('finish_dist', '控制器平面停车阈值', 'number', 0.05),
    parkingHeight: adapter('finish_dist_z', '控制器高度停车阈值', 'number', 0.05),
    useGoalZ: adapter('use_goal_z', '控制器停车检查高度', 'boolean'),
    slowdownDistance: adapter('goal_slowdown_distance', '停车前线性减速距离', 'number', 0.1),
    traversableEnabled: grid('ignore_traversable_occupied', '忽略可跨越地面占据', 'boolean'),
    traversableMinRange: grid('traversable_ground_min_range', '地面采样内半径', 'number', 0.05),
    traversableMaxRange: grid('traversable_ground_radius', '地面采样外半径', 'number', 0.05),
    traversableHeight: grid('traversable_height', '地面可跨越高度阈值', 'number', 0.02),
    slidingX: grid('sliding_map_size_x', '滑动图尺寸 X', 'number', 1),
    slidingY: grid('sliding_map_size_y', '滑动图尺寸 Y', 'number', 1),
    slidingZ: grid('sliding_map_size_z', '滑动图尺寸 Z', 'number', 0.5),
    resolution: grid('resolution', '局部栅格分辨率', 'number', 0.02),
    horizon: scan('fsm.planning_horizon', '局部规划前视距离', 'number', 0.5),
    maxVel: scan('manager.max_vel', '规划器最大速度', 'number', 0.1),
    maxVx: adapter('max_vx', '控制器最大 X 速度', 'number', 0.05),
    maxVy: adapter('max_vy', '控制器最大 Y 速度', 'number', 0.05),
    maxVyaw: adapter('max_vyaw', '控制器最大偏航速度', 'number', 0.1),
    timeForward: adapter('time_forward', '控制器前推时间', 'number', 0.05),
    headingError: adapter('heading_error_threshold', '控制器航向误差阈值', 'number', 0.05),
    dist0: scan('optimization.dist0', '样条优化距离代价阈值', 'number', 0.05),
  },
} as const;

const colors = SCENE_THEME.plannerOverlay;

export const A2W_PLANNER_SERVERS: Readonly<Record<PlannerServerId, PlannerServer>> = {
  pct: {
    label: 'PCT Planner (pct_planner)',
    nodes: ['/pct_planner', '/pct_path_mission'],
    groups: [
      { id: '/pct_planner', label: '/pct_planner · 全局规划', defaultOpen: true },
      { id: '/pct_path_mission', label: '/pct_path_mission · 任务与重定位', defaultOpen: false },
    ],
    overlays: [
      { id: 'pct_goal_cylinder', label: '路径终点到达参考圆柱', defaultVisible: true, color: colors.pctArrival },
      { id: 'pct_alignment_helper', label: '重定位前视与漂移门限 / 静态泊位', defaultVisible: false, color: colors.pctAlignment },
      { id: 'pct_route_drop', label: '全局路径离地高差标尺', defaultVisible: false, color: colors.pctRouteDrop },
    ],
    parameters: Object.values(A2W_PLANNER_PARAMS.pct),
  },
  scan: {
    label: 'SCAN Planner (scan_planner)',
    nodes: ['/scan_planner_node', '/scan_velocity_adapter'],
    groups: [
      { id: '/scan_planner_node', label: '/scan_planner_node · 局部规划与碰撞', defaultOpen: true },
      { id: '/scan_velocity_adapter', label: '/scan_velocity_adapter · 速度与停车控制', defaultOpen: false },
    ],
    overlays: [
      { id: 'scan_dual_cylinder', label: '双圆柱碰撞模型', defaultVisible: true, color: colors.scanCollision },
      { id: 'scan_self_filter', label: '机身自滤除圆柱', defaultVisible: true, color: colors.scanSelfFilter },
      { id: 'scan_goal_rings', label: '路径终点到达与减速参考圈', defaultVisible: true, color: colors.scanArrival },
      { id: 'scan_traversable_ring', label: '可跨越地面采样环', defaultVisible: false, color: colors.scanTraversable },
      { id: 'scan_sliding_bbox', label: '局部滑动地图边界盒', defaultVisible: false, color: colors.scanSliding },
    ],
    parameters: Object.values(A2W_PLANNER_PARAMS.scan),
  },
};

export const A2W_PLANNER_PARAM_KEYS: Readonly<Record<PlannerServerId, readonly string[]>> = {
  pct: A2W_PLANNER_SERVERS.pct.parameters.map((param) => param.key),
  scan: A2W_PLANNER_SERVERS.scan.parameters.map((param) => param.key),
};

export const A2W_PLANNER_WRITABLE_SPECS: Readonly<Record<PlannerServerId, Readonly<Record<string, PlannerParameter>>>> = {
  pct: Object.fromEntries(A2W_PLANNER_SERVERS.pct.parameters.filter((p) => !p.readonly).map((p) => [p.key, p])),
  scan: Object.fromEntries(A2W_PLANNER_SERVERS.scan.parameters.filter((p) => !p.readonly).map((p) => [p.key, p])),
};

export const A2W_PLANNER_OVERLAY_STYLE = {
  groundBelowBaseM: 0.28,
  selfFilterMinRadiusM: 0.001,
  centerMarkerMaxRadiusM: 0.05,
  dockArrowLengthM: 0.6,
  circleSegments: 48,
  cylinderOpacity: 0.17,
  dashSizeM: 0.07,
  gapSizeM: 0.04,
  dropPointSizePx: 3,
} as const;
