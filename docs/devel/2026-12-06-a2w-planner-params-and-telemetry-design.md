# ROS Console · A2W 导航规划参数检视、几何叠加与左侧遥测设计方案

- **日期**：2026-12-06
- **修订**：通过独立 HTTP 入口按需查询 PCT 和 SCAN 参数，PCT 使用普通 ROS 参数声明。场景绘制两个独立碰撞圆柱，路径相关叠加复用现有订阅。左侧「键盘遥控」栏可收起，展开时显示机器狗实际速度和可用的地图位姿。
- **阶段定位**：第二阶段导航观测增强
- **关联仓库**：
  - 前端工作台：`/home/ww/program/projects/ros_dashborad`
  - 机器狗导航栈：`/home/ww/program/projects/unitree_A2w_nav`
- **上游依据**：
  - 协作规范：[AGENTS.md](../../AGENTS.md)
  - A2W 核心图层设计：[2026-12-04-a2w-live-layers-design.md](./2026-12-04-a2w-live-layers-design.md)
  - Go2 仿真与本地地图设计：[2026-12-05-go2-sim-mapping-design.md](./2026-12-05-go2-sim-mapping-design.md)

---

## 一、设计目标与交付范围

连接 Unitree A2W 网关进行三维导航时，工作台需补齐规划器与控制器的空间几何包络可视化（如 `SCAN Planner` 双圆柱碰撞模型、机身自滤除半径等）以及左侧栏的收起、实时速度与地图位姿显示能力。

| 模块 | 本次纳入范围（In Scope） | 明确不做（Out of Scope） |
| :--- | :--- | :--- |
| **1. 右侧「任务控制」参数检视与场景绘制** | 在 A2W 视图分别选择 `Planner Server`（`PCT Planner`）和 `Controller Server`（`SCAN Planner`）。选择时通过独立 HTTP 入口向 ROS 2 发起一次查询，展示关键参数并在 3D/2D 场景中绘制几何。绘制总开关和各子项显隐放在右侧面板，路径相关叠加复用现有订阅。A2W 视图隐藏一期虚拟发点和建图草稿表单。 | 网页参数编辑、轮询或订阅参数事件、远程启停导航进程 |
| **2. 左侧「键盘遥控」栏收起、实际速度与地图位姿** | 大屏遥控栏从 `236px` 收起为 `34px` 导轨。Tab 切换和抽屉关闭同样收起遥控内容。遥控栏离开可见状态时关闭演示遥控并归零。展开时显示机器狗机体系实际 `vx / vy / yaw rate`，以及可用的地图位姿 `(X, Y, Z, Yaw°)`。 | 真机键盘速度下发与 `twist_mux` 控制租约 |
| **3. `pct_planner` 参数声明** | 在 `unitree_A2w_nav` 的 `src/pct_planner/planner/scripts/plan.py` 中补充普通 ROS 参数声明，使 `/pct_planner` 和已有的 `/pct_path_mission` 参数可通过标准 ROS 参数接口读取。 | 改动 PCT 规划求解算法与任务状态机逻辑 |

---

## 二、`unitree_A2w_nav` 源码核查与关键技术结论

### 1. `base` 与前置雷达 `body` 坐标系分离（严禁混用锚点）
在 `src/legbot_bringup/launch/a2_pct_nav.launch.py` 中，`body_to_base_tf` 发布静态变换 `body -> base = [-0.30, 0.0, -0.27] m`（前置禾赛 JT128 雷达位于基座前方 `0.30 m`、上方 `0.27 m`）：
- **双圆柱碰撞模型锚定在 `base`**：在 `src/scan_planner/algorithm/plan_env/include/plan_env/grid_map.h`（`getInflateOccupancy`）与 `scan_replan_fsm.cpp`（`publishSelfInflationMarker`）中，位姿中心来自 `/fast_lio/odometry_base`（`base` 系），朝向仅取 `camera_init` 系下的**水平偏航角 `yaw`**（`heading = (cos(yaw), sin(yaw), 0)`，不随爬坡俯仰/横滚倾斜），前后圆心位于 `base_pos ± double_cylinder_offset * heading`，半径为 `double_cylinder_radius`。
- **机身自滤除圆柱锚定在 `body`**：在 `src/scan_planner/algorithm/plan_env/src/grid_map.cpp` 第 670–673 行中，滤除判据为 `(pt_w - md_.ray_pos_).head<2>().norm() < self_filter_radius && |pt_w.z - md_.ray_pos_.z| < self_filter_height`，其中 `md_.ray_pos_` 来自 `/fast_lio/odometry_lidar`（`lidar_frame = body`，`need_extrinsic = false`）。
- **结论**：渲染器分别查询 `base` 与 `body` 的 TF 位姿。同屏绘制后可直接观察车头雷达滤除圈相对于机身碰撞包络的前探盲区与后腿覆盖边界。

### 2. 机器狗实际线速度与偏航角速度

- **数据源**。Unitree SDK2 的 A2 示例从机器人网口的 DDS Domain 0 订阅 `rt/lf/sportmodestate`，消息使用 `SportModeState`，提供 `velocity` 和 `yaw_speed`。部署前在目标 A2W 固件上核对话题可用性、速度参考系、单位和正负方向。若线速度以里程计坐标系表示，由狗端桥根据同帧姿态变换到机体系。 [A2 状态示例](https://github.com/unitreerobotics/unitree_sdk2/blob/main/example/a2/sport/a2_sport_state.cpp) · [SportModeState 消息定义](https://github.com/unitreerobotics/unitree_sdk2/blob/main/include/unitree/idl/go2/SportModeState_.hpp)
- **ROS 出口**。在 `hardware_unitree_sdk2` 增加独立速度遥测节点，供导航与建图会话使用。节点在与 Foxglove Bridge 相同的 ROS 域发布 `/a2/telemetry/velocity`（`geometry_msgs/msg/TwistStamped`）。`header.frame_id` 为 `base`，`header.stamp` 为桥收到该样本的 ROS 时间，有效字段为 `linear.x`、`linear.y` 和 `angular.z`。机体轴按 ROS 约定为 X 前、Y 左，俯视逆时针为正。ROS 发布采用 volatile QoS，按最新有效样本限频至 20 Hz，每个样本只发布一次。状态源缺失时让速度卡进入不可用状态，导航和建图可继续运行。
- **显示新鲜度**。收到有效速度样本后以浏览器单调时钟计时，连续 `500 ms` 没有有效新样本即显示 `—` 和 `速度反馈超时`。未收到首帧或网关断开时同样显示 `—`，有效零速度显示 `0.00`。`/cmd_vel` 保持导航速度指令语义，FAST-LIO 的里程计可继续用于位姿。

### 3. 机器狗在 `map` 地图中位姿的可解算条件
依托现有 `TfBuffer` 无向树双向求逆与 `/localizer/alignment` 有效期门控，四种运行态均可精确处理：

| 运行模式 | TF 链路 | 左侧边栏「地图位姿」显示行为 |
| :--- | :--- | :--- |
| **导航 · 重定位模式（默认）** | `map -> camera_init -> body -> base` | 当 `/localizer/alignment` 处于 `VALID (state=4)` 且在有效期内时，解算并显示 `map ← base` 的 `(X, Y, Z, Yaw°)`。待定位或对齐失效时提示 `等待重定位对齐`，如果里程计位姿仍有效则显示带 `camera_init` 标签的回退值。 |
| **导航 · 静态对齐模式（`--no-localizer`）** | `camera_init -> map`（静态）+ `camera_init -> body -> base` | 经 `TfBuffer` 逆变换解算并显示 `map ← base` 的 `(X, Y, Z, Yaw°)` |
| **建图 · PGO 模式（默认 `map_start.sh`）** | `map -> camera_init -> body`（无 `base`） | 自动回退解算 `map ← body`，帧标签注明 `map ← body` |
| **建图 · 纯里程计模式（`--no-pgo`）** | `camera_init -> body`（无 `map`） | 标注 `map 未发布`，降级显示 `camera_init ← body` 位姿 |

遥测卡展开时，数据层按位姿更新节奏检查 TF 和对齐期限。即使上游停止发帧，到期也要主动移除地图位姿。没有有效回退位姿时显示 `—`。位姿计算独立使用上述帧链，与场景 `Fixed Frame` 的选项无关。

### 4. `/pct_planner` 补充 ROS 参数声明

在 `plan.py` 解析出 YAML 配置、启动参数覆盖值和所选层析图后，使用 `declare_parameter` 暴露现有配置。地图名与超时等从解析完成的启动值读取。求解器继续使用既有配置加载流程。
- 字符串/布尔：`tomogram`（当前加载的层析图基名）、`frame_id`、`optimize_path`
- 数值：`astar_cost_threshold`、`step_cost_weight`、`gateway_cost_delta`、`gateway_height_delta`、`layer_change_max_height`、`costly_gateway_max_height`、`route_simplify_epsilon`、`route_height_offset`、`map_load_timeout`、`plan_timeout`、`odom_max_age`

---

## 三、总体架构与通信契约设计

### 1. 数据流架构图

遵循 `AGENTS.md` 单向依赖与高低频严格分离原则：
- **低频状态（`uiStore` + 组件局部状态）**：保存左右面板折叠态、所选 Server ID、一次性查询所得参数快照、右侧绘制总开关与子几何项显隐集合。
- **高频数据（数据源订阅 + Ref / 叶组件节流）**。TF 和速度样本保存在数据源。三维叠加在 `useFrame` 中使用 `getLiveTransform` 更新 `THREE.Group`。遥测卡展开时订阅并按 10 Hz 刷新数值。首次归零、过期和断连时立即刷新状态。

```mermaid
flowchart LR
    subgraph Robot["机器狗"]
        SDK["Unitree DDS Domain 0<br/>rt/lf/sportmodestate"]
        VEL["A2 速度遥测节点<br/>/a2/telemetry/velocity"]
        LIO["FAST-LIO + TF<br/>/tf, /tf_static, /localizer/alignment"]
        NODES["/scan_planner_node · /scan_velocity_adapter<br/>/pct_planner · /pct_path_mission"]
        FB["Foxglove Bridge<br/>ROS Domain 28"]
        PARAMS["参数查询侧车<br/>ROS Domain 28"]
        SDK --> VEL
        LIO & VEL --> FB
        PARAMS -->|"GetParameters"| NODES
    end

    subgraph Web["前端工作台 (ros_dashborad)"]
        CFG["a2wPlannerConfig.ts<br/>参数表与几何映射"]
        FC["FoxgloveClient<br/>CDR 话题订阅"]
        HTTP["参数查询客户端"]
        LDS["LiveRobotDataSource<br/>速度解码与 map 位姿解算"]
        LP["左侧 TeleopPanel<br/>地图位姿 + 机体系实际速度"]
        TP["右侧 TaskPanel (A2W 检视)<br/>Planner/Controller 选择 · 参数卡 · 显隐开关"]
        OV["LivePlannerOverlays.tsx<br/>useFrame 实时 TF 锚定渲染"]

        FB ==>|"WSS · Caddy + SSH"| FC
        HTTP -->|"HTTPS · Caddy + SSH"| PARAMS
        FC --> LDS
        LDS --> HTTP
        CFG --> LDS & TP & OV
        LDS -->|"subscribeTelemetry (展开时按需订阅)"| LP
        TP -->|"一次性触发 queryParameters()"| LDS
        TP -->|"总开关 / 子项显隐 (uiStore)"| OV
        LDS -->|"现有 TF 和路径快照"| OV
    end
```

### 2. 独立 HTTP 参数查询与 Foxglove 速度话题

- **HTTP 入口**。`GET /api/a2w/planner-params/pct` 查询 `/pct_planner` 和 `/pct_path_mission`。`GET /api/a2w/planner-params/scan` 查询 `/scan_planner_node` 和 `/scan_velocity_adapter`。入口复用 Caddy 的现有站点鉴权，经两端 `127.0.0.1:8768` 的 SSH 转发访问狗端参数侧车。侧车与导航节点使用相同的 ROS Domain 和 RMW。
- **一次性查询**。侧车维护每组选项的固定节点和参数清单，以 §二.4 和 §四为准。按节点并行发出标准 ROS 2 `GetParameters`，每次最多请求 64 个参数，侧车等待最多 `3000 ms`，浏览器请求超时为 `4000 ms`。结果包含成功返回的参数和查询失败的节点。浏览器校验有限标量值，按返回内容展示，可在部分参数缺失时绘制依赖已齐全的子项。
- **客户端状态**。连接后选择 Server 或点击刷新时各发起一次查询。切换选项或断连时取消请求，忽略迟到响应，同时清理相关快照和绘制。旧部署缺少 HTTP 入口时在参数卡提示网关版本，实时话题照常使用。
- **实时话题**。`deploy/a2w/foxglove-readonly.yaml` 的 `topic_whitelist` 新增 `^/a2/telemetry/velocity$`。Foxglove 保持现有能力配置和握手检查，参数查询与 WebSocket 能力协商解耦。

### 3. 数据层类型契约扩展（`src/data/contracts.ts`）

```ts
export type RosParamScalar = boolean | number | string;
export type RosParamMap = Readonly<Partial<Record<string, RosParamScalar>>>;

export interface PlannerParameterResult {
  values: RosParamMap;
  unavailableNodes: Readonly<Record<string, 'not_ready' | 'timeout' | 'error'>>;
}

export interface Pose3D {
  x: number;
  y: number;
  z: number;
  yawRad: number;
  frameId: string;
  childFrameId: string;
}

export type MapPoseState =
  | { status: 'ok'; pose: Pose3D }
  | { status: 'waiting_alignment'; note: string; fallbackPose: Pose3D | null }
  | { status: 'unavailable'; note: string; fallbackPose: Pose3D | null };

export type VelocityState =
  | { status: 'active' | 'demo'; twist: Twist2D; frameId: string }
  | { status: 'stale' | 'unpublished' | 'disconnected' };

export interface RobotTelemetrySnapshot {
  velocity: VelocityState;
  mapPose: MapPoseState;
}
```

`RobotDataSource` 扩展接口：
- `queryParameters?(serverId: 'pct' | 'scan', signal?: AbortSignal): Promise<PlannerParameterResult>`
- `getTelemetrySnapshot(): RobotTelemetrySnapshot`
- `subscribeTelemetry(cb: (snapshot: RobotTelemetrySnapshot) => void): () => void`。遥测卡在展开时加入速度话题的订阅需求，收起时释放。位姿复用现有 TF 订阅。用户通过话题检查器订阅同一速度话题时，沿用现有的共享订阅。

---

## 四、`Planner Server` 与 `Controller Server` 参数检视与几何绘制规范

前端展示和绘制使用的参数键、默认显隐与配色集中在 `src/config/a2wPlannerConfig.ts`。侧车的查询清单按同一参数定义配置。

### 1. Controller Server：`SCAN Planner`（`/scan_planner_node` + `/scan_velocity_adapter`）

| 子几何项 ID | 名称 | 默认显隐 | 依赖 ROS 参数（含节点前缀） | 锚定基准与 3D / 2D 绘制规则 |
| :--- | :--- | :---: | :--- | :--- |
| `scan_dual_cylinder` | **双圆柱碰撞模型** | **开启** | `/scan_planner_node.grid_map.double_cylinder_radius`<br/>`/scan_planner_node.grid_map.double_cylinder_offset`<br/>`/scan_planner_node.grid_map.obstacles_inflation_z_up`<br/>`/scan_planner_node.grid_map.obstacles_inflation_z_down`<br/>`/scan_planner_node.grid_map.collision_check_enabled` | 在 `camera_init` 中取 **`base` 位置与水平偏航**。沿前后 `±offset` 各画一个半径 `radius` 的独立圆柱，范围为 `[base.z - z_down, base.z + z_up]`。2D 画两个圆环，保留圆柱之间按真实参数形成的空隙。`collision_check_enabled=false` 时以灰色虚线标明模型停用。 |
| `scan_self_filter` | **机身自滤除圆柱** | **开启** | `/scan_planner_node.grid_map.self_filter_radius`<br/>`/scan_planner_node.grid_map.self_filter_height` | 锚定 **`body`（前置雷达）位置**，沿 `camera_init` Z 轴竖直绘制，范围为 `[body.z - h, body.z + h]`。2D 画带雷达中心标记的滤除圆。`self_filter_radius ≤ 0.001 m` 时隐藏几何并显示停用。 |
| `scan_goal_rings` | **路径终点到达与减速参考圈** | **开启** | `/scan_planner_node.fsm.finish_dist`<br/>`/scan_planner_node.fsm.finish_dist_z`<br/>`/scan_velocity_adapter.finish_dist`<br/>`/scan_velocity_adapter.finish_dist_z`<br/>`/scan_velocity_adapter.use_goal_z`<br/>`/scan_velocity_adapter.goal_slowdown_distance` | 以现有 `/pct_path` 路径末点为中心标出 FSM 到达、适配器锁存停车和线性减速的平面阈值。3D 停车圈仅在 `use_goal_z=true` 时标出适配器的高度容差。参数卡分别注明 FSM 到达和控制器停车阈值。 |
| `scan_traversable_ring` | **可跨越地面采样环** | 关闭（可勾选） | `/scan_planner_node.grid_map.ignore_traversable_occupied`<br/>`/scan_planner_node.grid_map.traversable_ground_min_range`<br/>`/scan_planner_node.grid_map.traversable_ground_radius`<br/>`/scan_planner_node.grid_map.traversable_height` | 锚定 **`body` 水平位置**（高度置于近地面 `base.z - 0.28 m`），绘制 `[min_range, ground_radius]` 内外双环 |
| `scan_sliding_bbox` | **局部滑动地图边界盒** | 关闭（可勾选） | `/scan_planner_node.grid_map.sliding_map_size_x`<br/>`/scan_planner_node.grid_map.sliding_map_size_y`<br/>`/scan_planner_node.grid_map.sliding_map_size_z` | 锚定 **`body` 位置**，按 `camera_init` 轴向对齐绘制 `size_x × size_y × size_z` 细线框盒 |

- **右侧附加参数**。`grid_map.resolution`、`grid_map.traversable_height`、`fsm.planning_horizon`、`manager.max_vel`、`/scan_velocity_adapter.max_vx / max_vy / max_vyaw`、`time_forward`、`heading_error_threshold`，以及 `/scan_planner_node.optimization.dist0`。将 `dist0` 标为「样条优化距离代价阈值」。

### 2. Planner Server：`PCT Planner`（`/pct_planner` + `/pct_path_mission`）

| 子几何项 ID | 名称 | 默认显隐 | 依赖 ROS 参数（含节点前缀） | 锚定基准与 3D / 2D 绘制规则 |
| :--- | :--- | :---: | :--- | :--- |
| `pct_goal_cylinder` | **路径终点到达参考圆柱** | **开启** | `/pct_path_mission.finish_dist`<br/>`/pct_path_mission.finish_dist_z` | 锚定现有 `/pct_path` 终点，绘制半径 `finish_dist`、高度 `±finish_dist_z` 的线框圆柱与底面圆环。 |
| `pct_alignment_helper` | **重定位前视段与漂移门限 / 静态泊位基准** | 关闭（可勾选） | `/pct_path_mission.use_localizer`<br/>`/pct_path_mission.realign_lookahead_m`<br/>`/pct_path_mission.realign_replan_trans`<br/>`/pct_path_mission.spawn_x / spawn_y / spawn_z / spawn_yaw` | `use_localizer=true` 时：沿全局路径从机身最近投影点向前截取 `realign_lookahead_m` 高亮探测折线，并在基座处画半径 `realign_replan_trans` 触发重规划阈值圈；`use_localizer=false` 时：在 `map` 系绘制 `spawn_x/y/z/yaw` 初始泊位基准坐标与朝向箭头 |
| `pct_route_drop` | **全局路径离地高差标尺** | 关闭（可勾选） | `/pct_planner.route_height_offset` | 沿全局路径航点向下绘制 `-route_height_offset`（默认 `-0.5 m`）垂线段与地面落点，核对路线是否贴合层析图地面切片 |

- **右侧附加参数**。`/pct_planner` 的 `tomogram`、`astar_cost_threshold`、`step_cost_weight`、`route_simplify_epsilon`、`layer_change_max_height`、`gateway_height_delta`、`optimize_path`、`plan_timeout`，以及 `/pct_path_mission` 的 `use_localizer`、`odom_max_age`、`realign_replan_z / yaw`。

### 3. 场景叠加渲染器（`LivePlannerOverlays.tsx`）约束
- **显隐**。由 `LiveScene.tsx` 直接挂载。用户通过右侧「任务控制」的 Server 选项、绘制总开关和子项复选框控制显隐。
- **路径依赖**。到达圈、前视段等从现有 `SceneSnapshot.paths` 读取已订阅的路径。叠加开关只影响绘制。对应路径为空、现有订阅停止或 TF 失效时，隐藏依赖该路径的叠加。路径终点仅提供位置参考。
- **坐标系与视角**。先在几何所属坐标系构建模型，再整体变换到 `fixedFrame`。所需 TF 缺失或重定位失效导致该帧链不可解时，隐藏对应几何并提示。2D 只画顶视轮廓，偏移量沿用 `LAYER_Z_OFFSETS`。3D 使用关闭深度写入的半透明柱面和轮廓线。

---

## 五、左右侧边栏交互改造设计

### 1. 左侧「键盘遥控」侧边栏：支持收起 + 实时位姿与速度（`AppShell.tsx` / `TeleopPanel.tsx`）

1. **三断点收起与展开**：
   - **`wide`（`>= 1680px`）**：`TeleopPanel` 标题栏右侧增加 `<PanelLeftClose>` 收起按钮；收起后折叠为宽 `34px` 的竖向导轨 `.wb-teleop-rail`（含 `<ChevronRight>`、`键盘遥控` 竖排标题与 `<Keyboard>` 图标，与右侧 `.wb-task-rail` 对称），释放约 `202px` 视口宽度。
   - **`laptop`（`1280–1679px`）**：保持左栏 `[显示图层 | 键盘遥控]` Tab 切换（切到 `显示图层` 即收起遥控内容）。
   - **`narrow`（`< 1280px`）**：标题栏收起按钮、遮罩点击和 Esc 都关闭遥控抽屉。
   - **安全联锁**。大屏导轨收起、笔记本切换到「显示图层」、窄屏抽屉关闭或跨断点导致遥控栏隐藏时，关闭 `teleopEnabled`、清空按键状态并立即归零演示速度。重新展开时须手动启用。真机速度卡按遥测状态显示数值。

2. **A2W 实时模式下的左侧栏内容（`LiveTeleopPanel`）**
   保留与一期左侧栏一致的上下视觉结构，将原来的空白占位升级为实用的实时运动遥测面板：
   - **卡片 1 · 地图位姿（`map`）**：
     - 标题行：`地图位姿` + 帧链与对齐状态徽章（如 `map ← base · 已对齐` / `等待重定位` / `map 未发布`）；
     - 2×2 紧凑网格等宽展示：`X / m`、`Y / m`、`Z / m`、`Yaw / °`（`map` 暂不可用时若存在里程计位姿，则降级显示 `camera_init` 位姿并在右上角醒目标注 `camera_init`）。
   - **卡片 2 · 实际速度**
     - 标题为「实际速度 · base」，状态为「在线」「等待速度反馈」「速度反馈超时」或「网关断开」。
     - 三列分别显示 `vx (m/s)`、`vy (m/s)` 和 `yaw rate (rad/s、°/s)`。无有效速度时显示 `—`。
   - **卡片 3 · 遥控状态说明**：
     - 提示当前运动控制由机器人侧导航栈或物理遥控器执行。

### 2. 右侧「任务控制」侧边栏：专注规划/控制参数检视（`TaskPanel.tsx`）

- **通用默认演示预设（`source.mode === 'mock' && presetId === 'default'`）**：保持一期 `DemoTaskPanel` 原样不变。
- **A2W 导航/建图视图（`A2wTaskPanel`）**：隐藏一期虚拟发点与建图草稿表单，聚焦导航服务参数检视：
  1. **Planner Server 卡片**：
     - 下拉框：`未选择（关闭）` | `PCT Planner (pct_planner)`；
     - 标题右侧：手动「刷新参数」图标按钮 + 场景绘制总开关（`Switch`）；
     - 查询状态栏（`等待连接` / `查询中…` / `已读取 N 项参数` / `部分节点未就绪`）；
     - 带图例色块的子项勾选列表和关键参数表。
  2. **Controller Server 卡片**：
     - 下拉框：`未选择（关闭）` | `SCAN Planner (scan_planner)`；
     - 标题右侧：手动「刷新参数」图标按钮 + 场景绘制总开关（`Switch`）；
     - 默认绘制双圆柱、机身自滤除和有对应路径时的到达圈，各项可独立关闭。地面采样环、滑动地图框由用户选择绘制。参数表分别显示 FSM 到达阈值、适配器停车阈值和 `dist0`。
  3. **导航链路就绪概览（底部紧凑提示）**：只读展示当前 `Fixed Frame`、重定位对齐状态及全局/局部路径话题活跃状态。

---

## 六、模块分层改动清单与验收方案

### 1. 代码改动边界

| 仓库与层级 | 文件路径 | 改动内容 |
| :--- | :--- | :--- |
| **`unitree_A2w_nav`** | `src/pct_planner/planner/scripts/plan.py` | 使用标准 ROS 参数声明暴露已有配置、`tomogram` 和 `frame_id`。 |
| **`unitree_A2w_nav`** | `src/hardware_unitree_sdk2/`<br/>`src/legbot_bringup/launch/a2_pct_nav.launch.py`<br/>`tools/mapping_session.py` | 编译速度遥测节点，将 SDK2 状态转成带帧与时间戳的 ROS 2 速度。纳入导航和建图的进程管理，跟随会话启停。 |
| **`ros_dashborad` 配置层** | `src/config/a2wPlannerConfig.ts`（新增）<br/>`src/config/unitreeA2wConfig.ts`<br/>`src/config/themeConfig.ts` | 声明 Server 选项、参数展示和几何规格、默认显隐、速度话题与超时、叠加层配色。 |
| **`ros_dashborad` 数据层** | `src/data/contracts.ts`<br/>`src/data/live/plannerParamsClient.ts`（新增）<br/>`src/data/live/rosDecoders.ts`<br/>`src/data/live/liveSource.ts`<br/>`src/data/mockSource.ts` | HTTP 客户端负责参数查询、响应解析、超时和取消。数据源按需订阅并解码速度反馈，主动更新速度与地图位姿的有效状态。演示数据源继续使用明确标注的模拟数据。 |
| **`ros_dashborad` 状态层** | `src/app/uiStore.ts`<br/>`src/app/persistence.ts` | 新增 `teleopPanelOpen`（收起联动关闭 `teleopEnabled`）、`selectedPlannerServerId`、`selectedControllerServerId`、两侧绘制总开关与子几何项显隐状态 |
| **`ros_dashborad` 视图与渲染层** | `src/app/AppShell.tsx`<br/>`src/styles/workbench.css`<br/>`src/features/teleop/TeleopPanel.tsx`<br/>`src/features/tasks/TaskPanel.tsx`<br/>`src/features/viewport/LiveScene.tsx`<br/>`src/features/viewport/renderers/LivePlannerOverlays.tsx`（新增） | 实现左侧遥控折叠导轨 `.wb-teleop-rail` 与 `LiveTeleopPanel` 实时位姿/速度卡；实现右侧 `A2wTaskPanel` 参数查询与子项开关；实现 `useFrame` 高频无重渲染几何叠加 |
| **参数侧车、部署与文档** | `deploy/a2w/planner_params.py`（新增）<br/>`deploy/a2w/Caddyfile`<br/>`deploy/a2w/foxglove-readonly.yaml`<br/>`docs/a2w-live-deploy.md` | 增加狗端参数侧车、HTTP 路由和回环 SSH 转发。Foxglove 话题表新增 `/a2/telemetry/velocity`，部署说明记录查询入口和实际速度的设备验证方法。 |

### 2. 验收标准

1. **ROS 参数与网关**。运行 PCT 离线检查，启动后用 `ros2 param list /pct_planner` 和 `ros2 param get` 核对地图名、超时与启动值。对两个 HTTP 选项分别验证完整、部分和超时响应。用缺少 HTTP 入口的旧部署验证 WebSocket 与已有图层正常，参数卡能说明当前状态。
2. **自动化**。`npm run check` 通过。覆盖 `TwistStamped` 正常帧、截断帧、非有限值和速度帧校验。模拟速度归零、断连、500 ms 断流、TF 与对齐静默过期。验证 Server 选择只查一次、手动刷新和迟到响应处理。关闭对应路径的现有订阅后，终点叠加随路径快照移除。切换叠加开关时验证路径订阅集合保持一致。
3. **真机实际速度**。在 A2W 目标固件上记录 SDK2 反馈、ROS 速度和网页显示，核对静止、前后移动、左右移动及原地转向的单位和正负方向。有效零样本显示 `0.00`。切断遥测后显示 `—`。手持遥控移动时仍能观察机身速度。地图位姿按 §二.3 核对真实帧标签和等待状态。
4. **浏览器与遥控联锁**。在真实浏览器验证 `1920×1080`、`1440×900` 以及窄屏抽屉下无横向溢出或未捕获异常，弹窗与 3D 标签层级正确。验证 2D 和 3D 的双圆柱间隙、高度范围、自滤除停用和缺失 TF 隐藏。按住演示移动键后依次验证导轨收起、Tab 切换、抽屉按钮、遮罩、Esc 和跨断点隐藏，重新展开时遥控关闭且速度为零。
