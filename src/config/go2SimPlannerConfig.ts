import type { PlannerOverlayId } from './a2wPlannerConfig';
import { SCENE_THEME } from './themeConfig';

export const GO2_SIM_SCAN_NODE = '/scan_planner_interactive_node';

export type Go2SimScanGroupId = 'obstacle' | 'map' | 'planner' | 'optimizer' | 'tracker' | 'runtime';

export interface Go2SimPlannerParamSpec {
  /** Full Foxglove parameter name (`<node>.<param>`). */
  key: string;
  /** Short parameter name on `/scan_planner_interactive_node`. */
  name: string;
  label: string;
  group: Go2SimScanGroupId;
  readonly?: boolean;
  rebuildsMap?: boolean;
  step?: number;
  min?: number;
  max?: number;
  exclusiveMin?: number;
  exclusiveMax?: number;
  unit?: string;
}

export interface Go2SimPlannerGroupSpec {
  id: Go2SimScanGroupId;
  label: string;
  description?: string;
  defaultOpen?: boolean;
  readonlyGroup?: boolean;
}

const scanParam = (
  group: Go2SimScanGroupId,
  name: string,
  label: string,
  options: Omit<Go2SimPlannerParamSpec, 'key' | 'name' | 'label' | 'group'> = {},
): Go2SimPlannerParamSpec => ({
  key: `${GO2_SIM_SCAN_NODE}.${name}`,
  name,
  label,
  group,
  ...options,
});

export const GO2_SIM_SCAN_GROUPS: readonly Go2SimPlannerGroupSpec[] = [
  { id: 'obstacle', label: 'obstacle · 障碍物过滤', defaultOpen: false },
  { id: 'map', label: 'map · 局部地图与双圆柱碰撞', description: '修改后会原地重建局部体素地图', defaultOpen: true },
  { id: 'planner', label: 'planner · 局部规划与约束', defaultOpen: true },
  { id: 'optimizer', label: 'optimizer · B 样条优化权重', defaultOpen: false },
  { id: 'tracker', label: 'tracker · 轨迹跟踪与速度输出', defaultOpen: false },
  { id: 'runtime', label: 'frames & inputs · 运行期只读项', readonlyGroup: true, defaultOpen: false },
];

export const GO2_SIM_SCAN_PARAM_SPECS: readonly Go2SimPlannerParamSpec[] = [
  // 1. obstacle (3 writable)
  scanParam('obstacle', 'obstacle.min_z', '障碍物最小高度', { step: 0.05, unit: 'm' }),
  scanParam('obstacle', 'obstacle.max_z', '障碍物最大高度', { step: 0.05, unit: 'm' }),
  scanParam('obstacle', 'obstacle.cloud_resolution', '二维投影降采样分辨率', { step: 0.02, exclusiveMin: 0, unit: 'm' }),

  // 2. map (9 writable, rebuildsMap)
  scanParam('map', 'map.resolution', '局部体素分辨率', { step: 0.02, exclusiveMin: 0, rebuildsMap: true, unit: 'm' }),
  scanParam('map', 'map.x_size', '局部地图长度 X', { step: 1, exclusiveMin: 0, rebuildsMap: true, unit: 'm' }),
  scanParam('map', 'map.y_size', '局部地图宽度 Y', { step: 1, exclusiveMin: 0, rebuildsMap: true, unit: 'm' }),
  scanParam('map', 'map.z_size', '局部地图高度 Z', { step: 0.5, exclusiveMin: 0, rebuildsMap: true, unit: 'm' }),
  scanParam('map', 'map.ground_height', '局部地图下边界高度', { step: 0.1, rebuildsMap: true, unit: 'm' }),
  scanParam('map', 'map.inflate_radius', '碰撞圆柱膨胀半径', { step: 0.05, min: 0, rebuildsMap: true, unit: 'm' }),
  scanParam('map', 'map.inflation_z_up', '圆柱向上膨胀高度', { step: 0.05, min: 0, rebuildsMap: true, unit: 'm' }),
  scanParam('map', 'map.inflation_z_down', '圆柱向下膨胀高度', { step: 0.05, min: 0, rebuildsMap: true, unit: 'm' }),
  scanParam('map', 'map.double_cylinder_offset', '双圆柱前后偏移', { step: 0.05, min: 0, rebuildsMap: true, unit: 'm' }),

  // 3. planner (6 writable)
  scanParam('planner', 'planner.replan_period', '最小重规划周期', { step: 0.05, min: 0, unit: 's' }),
  scanParam('planner', 'planner.local_path_horizon', '前瞻截取弧长', { step: 0.5, min: 0, unit: 'm' }),
  scanParam('planner', 'planner.max_vel', '规划最大速度', { step: 0.1, exclusiveMin: 0, unit: 'm/s' }),
  scanParam('planner', 'planner.max_acc', '规划最大加速度', { step: 0.1, exclusiveMin: 0, unit: 'm/s²' }),
  scanParam('planner', 'planner.ctrl_pt_dist', 'B 样条控制点间距', { step: 0.05, exclusiveMin: 0, unit: 'm' }),
  scanParam('planner', 'planner.feasibility_tolerance', '动力学可行性容差', { step: 0.01, min: 0 }),

  // 4. optimizer (5 writable)
  scanParam('optimizer', 'optimizer.lambda_smooth', '平滑项权重', { step: 0.1, min: 0 }),
  scanParam('optimizer', 'optimizer.lambda_collision', '避障惩罚权重', { step: 50, min: 0 }),
  scanParam('optimizer', 'optimizer.lambda_feasibility', '可行性惩罚权重', { step: 0.05, min: 0 }),
  scanParam('optimizer', 'optimizer.lambda_fitness', '参考拟合权重', { step: 0.1, min: 0 }),
  scanParam('optimizer', 'optimizer.dist0', '避障安全裕度 dist0', { step: 0.05, exclusiveMin: 0, unit: 'm' }),

  // 5. tracker (7 writable + 3 readonly)
  scanParam('tracker', 'tracker.lookahead_distance', '纯追踪前视距离', { step: 0.05, exclusiveMin: 0, unit: 'm' }),
  scanParam('tracker', 'tracker.goal_tolerance', '终点判定半径', { step: 0.05, exclusiveMin: 0, unit: 'm' }),
  scanParam('tracker', 'tracker.max_linear_vel', '输出最大线速度', { step: 0.05, exclusiveMin: 0, unit: 'm/s' }),
  scanParam('tracker', 'tracker.max_angular_vel', '输出最大角速度', { step: 0.1, exclusiveMin: 0, unit: 'rad/s' }),
  scanParam('tracker', 'tracker.angular_gain', '航向角速度增益', { step: 0.1, exclusiveMin: 0 }),
  scanParam('tracker', 'tracker.heading_tolerance', '边走边转航向容差', { step: 0.05, exclusiveMin: 0, exclusiveMax: Math.PI, unit: 'rad' }),
  scanParam('tracker', 'tracker.slow_down_distance', '终点减速距离', { step: 0.1, min: 0, unit: 'm' }),
  scanParam('tracker', 'tracker.publish_cmd_vel', '发布速度指令', { readonly: true }),
  scanParam('tracker', 'tracker.cmd_vel_topic', '速度指令话题', { readonly: true }),
  scanParam('tracker', 'tracker.cmd_vel_rate', '控制输出频率', { readonly: true, unit: 'Hz' }),

  // 6. runtime (7 readonly)
  scanParam('runtime', 'frames.planning', '规划固定坐标系', { readonly: true }),
  scanParam('runtime', 'frames.robot', '机器人本体坐标系', { readonly: true }),
  scanParam('runtime', 'frames.use_tf_pose', '从 TF 读取位姿', { readonly: true }),
  scanParam('runtime', 'inputs.use_global_path', '订阅全局路径', { readonly: true }),
  scanParam('runtime', 'inputs.global_path_topic', '全局路径话题', { readonly: true }),
  scanParam('runtime', 'inputs.use_obstacle_cloud', '订阅障碍物点云', { readonly: true }),
  scanParam('runtime', 'inputs.obstacle_cloud_topic', '障碍物点云话题', { readonly: true }),
];

export const GO2_SIM_SCAN_PARAM_KEYS: readonly string[] = GO2_SIM_SCAN_PARAM_SPECS.map((spec) => spec.key);

export const GO2_SIM_SCAN_WRITABLE_SPECS: Readonly<Record<string, Go2SimPlannerParamSpec>> = Object.fromEntries(
  GO2_SIM_SCAN_PARAM_SPECS.filter((spec) => !spec.readonly).map((spec) => [spec.key, spec]),
);

export const GO2_SIM_SCAN_PARAM_BY_NAME = Object.fromEntries(
  GO2_SIM_SCAN_PARAM_SPECS.map((spec) => [spec.name, spec]),
) as Readonly<Record<string, Go2SimPlannerParamSpec>>;

const overlayColors = SCENE_THEME.plannerOverlay;

export interface Go2SimPlannerOverlaySpec {
  id: PlannerOverlayId;
  label: string;
  defaultVisible: boolean;
  color: string;
}

export const GO2_SIM_SCAN_OVERLAYS: readonly Go2SimPlannerOverlaySpec[] = [
  { id: 'scan_dual_cylinder', label: '双圆柱碰撞模型', defaultVisible: true, color: overlayColors.scanCollision },
  { id: 'scan_goal_rings', label: '路径终点到达与减速参考圈', defaultVisible: true, color: overlayColors.scanArrival },
  { id: 'scan_sliding_bbox', label: '局部地图边界盒', defaultVisible: false, color: overlayColors.scanSliding },
];
