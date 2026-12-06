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
}

interface PlannerOverlay {
  id: PlannerOverlayId;
  label: string;
  defaultVisible: boolean;
  color: string;
}

interface PlannerServer {
  label: string;
  overlays: readonly PlannerOverlay[];
  parameters: readonly PlannerParameter[];
}

const parameter = (key: string, label: string): PlannerParameter => ({ key, label });
const scan = (key: string, label: string) => parameter('/scan_planner_node.' + key, label);
const grid = (key: string, label: string) => scan('grid_map.' + key, label);
const adapter = (key: string, label: string) => parameter('/scan_velocity_adapter.' + key, label);
const pct = (key: string, label: string) => parameter('/pct_planner.' + key, label);
const mission = (key: string, label: string) => parameter('/pct_path_mission.' + key, label);

export const A2W_PLANNER_PARAMS = {
  pct: {
    tomogram: pct('tomogram', '已加载的层析图'),
    frame: pct('frame_id', '规划器坐标系'),
    finishDistance: mission('finish_dist', '任务终点平面到达阈值'),
    finishHeight: mission('finish_dist_z', '任务终点高度到达阈值'),
    useLocalizer: mission('use_localizer', '使用重定位'),
    lookahead: mission('realign_lookahead_m', '重定位路径前视距离'),
    realignTranslation: mission('realign_replan_trans', '重定位平移重规划阈值'),
    realignHeight: mission('realign_replan_z', '重定位高度重规划阈值'),
    realignYaw: mission('realign_replan_yaw', '重定位偏航重规划阈值'),
    spawnX: mission('spawn_x', '静态泊位 X'),
    spawnY: mission('spawn_y', '静态泊位 Y'),
    spawnZ: mission('spawn_z', '静态泊位 Z'),
    spawnYaw: mission('spawn_yaw', '静态泊位偏航'),
    routeHeightOffset: pct('route_height_offset', '路径离地高差'),
    costThreshold: pct('astar_cost_threshold', 'A* 通行代价阈值'),
    stepCostWeight: pct('step_cost_weight', '步进代价权重'),
    gatewayCostDelta: pct('gateway_cost_delta', '跨层通道代价差'),
    gatewayHeightDelta: pct('gateway_height_delta', '跨层通道高度差'),
    layerMaxHeight: pct('layer_change_max_height', '跨层最大高度差'),
    costlyGatewayHeight: pct('costly_gateway_max_height', '高代价跨层通道最大高度'),
    simplifyEpsilon: pct('route_simplify_epsilon', '路径简化容差'),
    optimize: pct('optimize_path', '启用路径优化'),
    mapLoadTimeout: pct('map_load_timeout', '加载地图超时'),
    planTimeout: pct('plan_timeout', '规划超时'),
    plannerOdomMaxAge: pct('odom_max_age', '规划器里程计最长有效时间'),
    missionOdomMaxAge: mission('odom_max_age', '任务里程计最长有效时间'),
  },
  scan: {
    collisionRadius: grid('double_cylinder_radius', '碰撞圆柱半径'),
    collisionOffset: grid('double_cylinder_offset', '碰撞圆柱前后偏移'),
    collisionZUp: grid('obstacles_inflation_z_up', '碰撞圆柱向上范围'),
    collisionZDown: grid('obstacles_inflation_z_down', '碰撞圆柱向下范围'),
    collisionEnabled: grid('collision_check_enabled', '启用碰撞检查'),
    selfRadius: grid('self_filter_radius', '机身自滤除半径'),
    selfHeight: grid('self_filter_height', '机身自滤除半高'),
    finishDistance: scan('fsm.finish_dist', 'FSM 平面到达阈值'),
    finishHeight: scan('fsm.finish_dist_z', 'FSM 高度到达阈值'),
    parkingDistance: adapter('finish_dist', '控制器平面停车阈值'),
    parkingHeight: adapter('finish_dist_z', '控制器高度停车阈值'),
    useGoalZ: adapter('use_goal_z', '控制器停车检查高度'),
    slowdownDistance: adapter('goal_slowdown_distance', '停车前线性减速距离'),
    traversableEnabled: grid('ignore_traversable_occupied', '忽略可跨越地面占据'),
    traversableMinRange: grid('traversable_ground_min_range', '地面采样内半径'),
    traversableMaxRange: grid('traversable_ground_radius', '地面采样外半径'),
    traversableHeight: grid('traversable_height', '地面可跨越高度阈值'),
    slidingX: grid('sliding_map_size_x', '滑动图尺寸 X'),
    slidingY: grid('sliding_map_size_y', '滑动图尺寸 Y'),
    slidingZ: grid('sliding_map_size_z', '滑动图尺寸 Z'),
    resolution: grid('resolution', '局部栅格分辨率'),
    horizon: scan('fsm.planning_horizon', '局部规划前视距离'),
    maxVel: scan('manager.max_vel', '规划器最大速度'),
    maxVx: adapter('max_vx', '控制器最大 X 速度'),
    maxVy: adapter('max_vy', '控制器最大 Y 速度'),
    maxVyaw: adapter('max_vyaw', '控制器最大偏航速度'),
    timeForward: adapter('time_forward', '控制器前推时间'),
    headingError: adapter('heading_error_threshold', '控制器航向误差阈值'),
    dist0: scan('optimization.dist0', '样条优化距离代价阈值'),
  },
} as const;

const colors = SCENE_THEME.plannerOverlay;

export const A2W_PLANNER_SERVERS: Readonly<Record<PlannerServerId, PlannerServer>> = {
  pct: {
    label: 'PCT Planner (pct_planner)',
    overlays: [
      { id: 'pct_goal_cylinder', label: '路径终点到达参考圆柱', defaultVisible: true, color: colors.pctArrival },
      { id: 'pct_alignment_helper', label: '重定位前视与漂移门限 / 静态泊位', defaultVisible: false, color: colors.pctAlignment },
      { id: 'pct_route_drop', label: '全局路径离地高差标尺', defaultVisible: false, color: colors.pctRouteDrop },
    ],
    parameters: Object.values(A2W_PLANNER_PARAMS.pct),
  },
  scan: {
    label: 'SCAN Planner (scan_planner)',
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
