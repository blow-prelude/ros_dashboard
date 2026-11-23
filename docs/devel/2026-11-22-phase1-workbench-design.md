# ROS 2 网页机器人工作台 · 第一阶段（可交互前端原型）详细设计方案

- **日期**：2026-11-22
- **最近修订**：2026-11-23，统一场景数据契约、遥控输入规则、坐标约定与验收口径。
- **阶段定位**：第一阶段——纯前端可交互网页工作台（不连真机、不装 ROS、不建后端）
- **设计优先级**：v2 原型作为视觉参考；图层可用性、遥控状态和交互行为以本文为准。设置、连接或视频放大弹窗打开时，遥控必须关闭，不能沿用旧原型背景中的“已启用”状态。
- **上游依据**：
  - 总体三阶段方案：[ros2-workbench-plan-v2.md](./ros2-workbench-plan-v2.md)
  - v2 界面视觉原型：[prototypes-v2/index.html](./prototypes-v2/index.html)（含 4 张高保真原型图）
- **环境基线**：本机已确认 Node.js `v22.22.1`、npm `10.9.4`，可直接初始化前端工程。

---

## 一、本阶段目标与范围边界

第一阶段的核心目标，是用最快、最扎实的方式把 v2 原图变成**打开浏览器就能真点、真拖、真开“虚拟小车”的网页应用**，同时明确前端界面与数据层的接口，供团队评审并为二期的数据源适配提供稳定边界。

### 做哪些 vs 刻意不做哪些

| 本阶段要做透（In Scope） | 本阶段刻意不做（Out of Scope） |
|---|---|
| 响应式暗色工作台（1920 大屏 / 1440、1280 笔记本 / 1024 窄屏抽屉） | 自由拖拽拼接多窗口布局 |
| 3D 透视 / 2D 俯视场景（模型、TF、2 万点云、占据地图、代价层、路径） | 真实 ROS 2 / WebSocket / 局域网扫描 / 视频流连接 |
| **7 个可用图层 + 1 个禁用预留项**；可用图层的显隐与对应属性实时联动 | 真实 URDF / Mesh 加载、相机标定与 3D 图像投影渲染 |
| 可自定义键位（默认 `U I O J K L M`）+ 差速平移过滤 + 齿轮改键/限速设置 | 假地图 JSON 文件下载导出（二期直连真机保存） |
| 地图交互选点（初始位姿可瞬移演示车；导航目标生成草稿并双向同步） | 假装导航或建图成功的伪造提示框 |
| 独立画中画模拟相机（Canvas 实时渲染，随虚拟车移动变化视角） | 重型 Playwright 多分辨率网络审计套件 |
| 底部话题检查器（标准 ROS 2 样例 JSON、有界摘要、暂停快照与对应内容复制） | 复杂的 `localStorage` 多版本迁移引擎 |
| 清晰的 `RobotDataSource` 抽象 + 本地确定性模拟器 + 核心数学/交互单测 | 后端 FastAPI Agent / 网关代码 |

图层列表保留 8 个入口以便对齐原型，但 `图像(3D投影)` 在一期**始终禁用**，只展示缺少标定与未实现投影的原因，不列入可用图层的渲染验收。普通相机画面由画中画窗口提供。

---

## 二、技术选型与性能分层策略

### 1. 前端技术栈（求稳、少踩坑）

| 类别 | 选型 | 职责与选型说明 |
|---|---|---|
| 构建与语言 | **Vite + React + TypeScript** | 采用广泛验证的稳定版本组合（不盲目追实验大版本），安装后保留 `package-lock.json` 锁死版本 |
| 3D / 2D 场景 | **Three.js + `@react-three/fiber` + `@react-three/drei`** | 成熟 WebGL 生态，复用相机控制、线条和辅助组件 |
| UI 状态管理 | **Zustand** | 轻量管理面板开关、图层配置、选中设备、遥控设置与草稿表单 |
| 基础交互组件 | **Radix UI Primitives** | 弹窗（Dialog）、下拉（Select）、开关（Switch）、提示（Tooltip），自带键盘无障碍与焦点管理 |
| 图标与样式 | **Lucide Icons + CSS 变量（Design Tokens）** | 与 v2 原型保持一致的暗色工业视觉体系，零重型样式框架负担 |
| 质量与测试 | **ESLint + `tsc --noEmit` + Vitest + React Testing Library** | 把测试精力放在刀刃上：ROS 坐标数学、模拟器状态、遥控归零与核心交互 |

### 2. 高低频状态分离与性能目标

前端做机器人可视化最容易踩的坑，是把 20Hz 的车体坐标和 2 万个点云反复塞进 React 全局 state 导致整页掉帧。本阶段严格按更新频率分两条通道：

```text
【低频 UI 状态 → Zustand Store】
  面板折叠、选中的设备、图层显隐与样式、遥控开关、自定义键位/限速、草稿表单
  └─ 触发对应 React 组件更新

【高频仿真与几何数据 → RobotDataSource 内存快照 + Ref / useFrame】
  20Hz 机器人位姿、TF、点云 Float32Array、栅格与路径
  ├─ 渲染器读取有类型的场景数据，不依赖原始 ROS JSON
  └─ 画中画读取同一位姿快照，在本地以 15 FPS 绘制

【原始消息 → 话题检查器局部状态】
  标准 ROS 2 JSON → 有界预览文档（最多 10Hz 更新）→ 暂停快照 / 复制
  └─ 不驱动三维场景，不把大数组写入全局 UI store
```

- 数值面板可按最多 10Hz 更新自身局部状态；Three.js 对象通过 `useFrame` 读取最新快照，不因位姿更新重渲染整个工作台。
- **性能目标是接近 60fps，不是跨设备保证**。验收记录实际 CPU/GPU、浏览器版本、视口尺寸、设备像素比、点数、可见图层和视频状态。
- 使用固定样例，在旋转视角、遥控移动、话题面板展开和 15 FPS 画中画同时运行时观察不少于 30 秒，记录实际帧率及明显卡顿。未达到目标时记录测量结果与瓶颈，不以状态分层设计本身替代性能验证。

---

## 三、架构分层与目录结构

### 1. 数据流架构

```text
React 功能组件（Connection / Layers / Viewport / Teleop / VideoPiP / Topics / Tasks）
       │
       ├── 读写界面状态 ──▶ uiStore (Zustand)
       │
       └── 订阅数据/发演示指令 ──▶ RobotDataSource（统一接口）
                                      ├── [第一阶段] MockRobotDataSource + demoFixtures
                                      └── [第二阶段] LiveRobotDataSource（另行适配，本阶段不实现）
```

> **架构红线**：场景组件只使用数据源提供的有类型渲染模型；原始 ROS 消息只进入话题检查器。组件不得直接导入 `demoFixtures` 绕过数据源，也不承担 ROS 协议解码。模拟器调度由数据源拥有，渲染帧循环由视口和画中画拥有，各自在生命周期结束时清理。

### 2. 拟新建工程目录结构

```text
ros_dashborad/
├── package.json                     # 依赖与脚本 (dev / build / preview / lint / typecheck / test / check)
├── vite.config.ts
├── tsconfig.json
├── index.html
├── README.md                        # 启动说明、演示玩法、已实现/未实现清单
├── docs/
│   ├── backend-contract-template.md # 供一→二期签字的《真机对接契约模板》
│   └── devel/                       # 设计方案与原型（已有）
└── src/
    ├── main.tsx
    ├── App.tsx
    ├── styles/
    │   ├── tokens.css               # 暗色工业色板、间距、字号、字体变量（对齐 v2 原型）
    │   └── workbench.css            # 三断点自适应网格与抽屉样式
    ├── app/
    │   ├── AppShell.tsx             # 顶栏 / 侧栏 / 中央区 / 右栏 / 底部条总装配
    │   ├── uiStore.ts               # 布局状态、图层配置、遥控偏好、选点草稿（含简单 localStorage 读写）
    │   └── persistence.ts           # 安全的本地偏好读写（读坏自动回默认，绝不存使能/速度）
    ├── data/
    │   ├── contracts.ts             # 全部核心 TypeScript 接口（设备、硬件、图层、话题、能力、DataSource）
    │   ├── demoFixtures.ts          # 确定性种子仓库地图、障碍物、2 万点云、代价层、路径与样例话题
    │   └── mockSource.ts            # 本地模拟数据源（1Hz 硬件、20Hz 运动学积分、可取消订阅）
    └── features/
        ├── connection/
        │   ├── TopStatusBar.tsx     # 56px/52px 顶部全局状态栏（设备、Domain、CPU/内存/温度）
        │   └── ConnectionModal.tsx  # 设备连接弹窗（受控探测主选 + mDNS 备选 + 二期协议预览）
        ├── viewport/
        │   ├── rosMath.ts           # ROS 右手系、Yaw↔四元数、旋转占据栅格坐标换算
        │   ├── rosMath.test.ts      # 核心数学单元测试
        │   ├── SceneToolbar.tsx     # 中央工具栏（视角工具 + 选点 + 2D/3D + 跟随，无重复保存地图）
        │   ├── RobotViewport.tsx    # Three.js Canvas、相机切换、选点射线拾取、WebGL 降级兜底
        │   └── renderers/
        │       ├── RobotModelRenderer.tsx
        │       ├── TfRenderer.tsx
        │       ├── PointCloudRenderer.tsx
        │       ├── GridMapRenderer.tsx      # 占据地图 + 全局/局部代价地图（带 Z 轴分层偏移）
        │       ├── PathRenderer.tsx         # 全局路径（实线+箭头）与局部路径（虚线）
        │       └── PoseDraftMarker.tsx      # 初始位姿 / 导航目标可拖拽箭头标记
        ├── layers/
        │   ├── LayerPanel.tsx       # 图层开关、话题切换、属性滑块、图像(3D投影)说明
        │   └── layerDefaults.ts     # 8 个默认图层定义与合法话题类型校验
        ├── teleop/
        │   ├── teleopDefaults.ts    # 默认键位 U/I/O/J/K/L/M、限速范围与冲突检查
        │   ├── useTeleop.ts         # 键盘监听、差速过滤、安全归零钩子（失焦/切页/弹窗/断连）
        │   ├── useTeleop.test.ts    # 键位映射、差速过滤与全归零条件测试
        │   ├── TeleopPanel.tsx      # 遥控总开关 + 齿轮按钮 + 7 键虚拟按键 + 实时位姿/速度
        │   └── TeleopSettingsModal.tsx # 齿轮弹窗：自定义 7 键重绑 + 速度上限滑块/数值输入
        ├── video/
        │   └── VideoPipWindow.tsx   # 右下角悬浮画中画（Canvas 实时模拟走廊画面、暂停/切源/放大/收起药丸）
        ├── topics/
        │   └── TopicInspector.tsx   # 底部折叠摘要条 + 展开后的搜索/话题表/标准 ROS 2 JSON 预览
        └── tasks/
            └── TaskPanel.tsx        # 右侧可折叠任务栏（导航草稿、初始位姿应用、建图算法、唯一保存地图入口）
```

---

## 四、核心数据契约设计（`src/data/contracts.ts`）

为了让第一阶段代码干净且能平滑过渡到第二阶段，核心接口按以下结构定义：

```ts
export type DataMode = 'mock' | 'live';
export type ConnectionStatus = 'connected' | 'disconnected';
export type ChassisType = 'differential' | 'omnidirectional';

export interface RobotCapabilities {
  canTeleop: boolean;           // 一期演示车为 true（仅作用于本地模拟器）
  supportsStrafe: boolean;      // 差速车为 false，全向车为 true
  canNavigate: boolean;         // 一期固定 false，并附原因
  canMapping: boolean;          // 一期固定 false
  canSaveMap: boolean;          // 一期固定 false
  hardMaxVx: number;            // 后端/设备声明的最大线速度上限 (m/s)
  hardMaxVy: number;            // 最大平移速度上限 (m/s)，差速车为 0
  hardMaxWz: number;            // 最大角速度上限 (rad/s)
  disabledReasons: Record<string, string>;
}

export interface DeviceProfile {
  id: string;
  name: string;                 // 如 "Rover-01"
  ip: string;                   // 如 "192.0.2.10"
  chassisType: ChassisType;
  domainId: number;             // 0 - 232
  agentReady: boolean;          // 未装 Agent 的设备不可连接（如 DepthCam-01）
  description: string;
  capabilities: RobotCapabilities;
}

export interface HardwareMetrics {
  cpuPercent: number;           // 0 - 100
  memoryUsedGb: number;
  memoryTotalGb: number;
  cpuTempC: number | null;      // 不可用时为 null，界面显示 "—"
  updatedAt: number;            // epoch ms
  freshness: 'fresh' | 'stale' | 'unavailable';
}

export interface Pose2D {
  x: number;                    // meters
  y: number;                    // meters
  yawRad: number;               // 内部统一弧度，UI 表单换算为角度 (°)
  frameId: string;              // 默认 "map"
}

export interface Twist2D {
  vx: number;                   // m/s
  vy: number;                   // m/s（差速底盘恒为 0）
  wz: number;                   // rad/s
}

export interface TopicMeta {
  name: string;                 // 如 "/odom"
  messageType: string;          // 如 "nav_msgs/msg/Odometry"
  hz: number;
  status: 'active' | 'no_data' | 'type_mismatch';
}

export type FixedFrame = 'map' | 'odom' | 'base_link';
export type MapPose2D = Omit<Pose2D, 'frameId'> & { frameId: 'map' };
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface RosTime {
  sec: number;
  nanosec: number;
}

export type DataSample<T> =
  | { status: 'ready'; value: T }
  | { status: 'stale' | 'disconnected'; value: T | null; reason: string }
  | { status: 'no_data' | 'type_mismatch'; value: null; reason: string };

export interface SpatialHeader {
  frameId: string;
  stamp: RosTime;
  revision: number;             // 该数据变化时递增，不随无关的 UI 更新递增
}

export interface PointCloudRenderData extends SpatialHeader {
  positions: Float32Array;       // 连续 xyz，单位米，坐标相对于 frameId
}

export interface GridRenderData extends SpatialHeader {
  width: number;
  height: number;
  resolution: number;            // m/cell
  origin: Pose2D;                // 栅格原点在 frameId 中的位姿，含 yaw
  encoding: 'occupancy' | 'normalized_cost';
  cells: Int16Array;             // 一期统一 -1 未知、0–100；按 encoding 分别着色
}

export interface PathRenderData extends SpatialHeader {
  positions: Float32Array;       // 连续 xyz，坐标相对于 frameId
}

export interface TfEdge {
  parentFrameId: string;
  childFrameId: string;
  translation: readonly [number, number, number];
  rotation: readonly [number, number, number, number]; // xyzw，child → parent
}

export interface SceneBindings {
  pointCloudTopic: string;
  occupancyMapTopic: string;
  globalCostmapTopic: string;
  localCostmapTopic: string;
  globalPathTopic: string;
  localPathTopic: string;
}

export interface SceneSnapshot {
  deviceId: string | null;       // 数据所属设备；null 表示尚无设备样本
  sessionId: number;             // 每次成功连接/切换递增，用于拒绝旧会话回调
  revision: number;
  stamp: RosTime;                // 本次模拟 tick；robot 与 tf 使用同一 tick
  robot: DataSample<{ pose: MapPose2D; twist: Twist2D }>;
  tf: DataSample<readonly TfEdge[]>;
  pointCloud: DataSample<PointCloudRenderData>;
  occupancyMap: DataSample<GridRenderData>;
  globalCostmap: DataSample<GridRenderData>;
  localCostmap: DataSample<GridRenderData>;
  globalPath: DataSample<PathRenderData>;
  localPath: DataSample<PathRenderData>;
}

export interface TopicMessageSnapshot {
  topicName: string;
  messageType: string | null;
  sessionId: number;
  revision: number;
  stamp: RosTime | null;
  receivedAt: number | null;     // epoch ms，尚无消息时为 null
  message: DataSample<JsonValue>; // 完整标准 ROS JSON；摘要由检查器生成
}

export interface RobotDataSource {
  readonly mode: DataMode;
  listDevices(): DeviceProfile[];
  connect(deviceId: string): void;
  disconnect(): void;
  getStatus(): ConnectionStatus;
  getActiveDevice(): DeviceProfile | null;

  getSceneSnapshot(): SceneSnapshot;
  setSceneBindings(bindings: SceneBindings): void;
  subscribeScene(cb: (snapshot: SceneSnapshot) => void): () => void;
  subscribeHardware(cb: (metrics: HardwareMetrics | null) => void): () => void;
  subscribeTopics(cb: (topics: readonly TopicMeta[]) => void): () => void;
  subscribeTopicMessage(topicName: string, cb: (snapshot: TopicMessageSnapshot) => void): () => void;

  demoControls: {
    setTwist(twist: Twist2D): void;
    applyInitialPose(pose: MapPose2D): void;
  } | null;                     // 仅 mock 实例提供；一期不实现 live 实例
}
```

### 数据通道、快照与切换语义

- **场景通道**：`subscribeScene` / `getSceneSnapshot` 提供渲染模型，包含机器人、TF、点云、地图和两条路径。位姿数字与模拟相机也读取同一份 `robot` 数据，不各自维护一套模拟位姿。
- **消息通道**：`subscribeTopicMessage` 只供话题检查器使用，返回标准 ROS JSON 和消息元信息；渲染器不从这里解码几何数据。`demoFixtures` 由数据源持有，组件不能直接导入。
- **首个样本**：所有 `subscribe*` 在注册后同步回放当前快照，并返回可重复调用的取消函数。尚无数据时，场景/消息回放 `no_data`，硬件回放 `null`，话题目录回放空列表；不等待下一次定时器才初始化 UI。
- **快照所有权**：消费者只读。数据源替换快照对象，不原地修改已交付的 JSON、位姿或数组内容；未变化的几何数组共享引用，变化时更换数组并递增该数据的 `revision`。不因每次位姿 tick 重建 2 万点或整张栅格。Three.js 几何体、材质由对应渲染器创建与释放，不能把 GPU 对象放进数据源。
- **话题绑定**：`SceneBindings` 从图层配置派生，不另设一套可编辑状态。修改话题时通过 `setSceneBindings` 原子替换相应槽位：有匹配缓存就发布新数据，否则发布 `no_data` / `type_mismatch` 且 `value: null`；返回后不再显示该槽位的旧话题内容。局部路径有独立话题绑定，不从全局路径名称猜测。
- **连接与清理**：一期 `connect` 为本地同步操作，拒绝未知或未就绪设备；成功连接后更新 `sessionId`，先清除旧设备数据及输入，再发布新快照。断开时停止仿真与指标更新，将保留样本标为 `disconnected` / `stale`；快照中的设备 ID 仅表示数据来源，不代表仍已连接。取消订阅和旧会话回调均不得继续更新 UI。
- **控制约束**：只有 mock、已连接且设备声明 `canTeleop` 时才能启用遥控。数据源对指令做有限数值检查、能力上限限幅和差速 `vy=0` 过滤，拒绝断连后的非零指令；UI 不能仅凭缓存位姿判断可控制。
- **TF 错误归属**：数据源提供 TF 边，视口通过 `rosMath` 计算到当前 Fixed Frame 的变换。缺少所需链路时，受影响图层显示 `missing_tf` 和缺失关系并停止绘制，不将其放到原点；正常图层继续显示。一期只实现当前模拟 tick 的 TF 链，不实现真实历史 TF 缓冲。

### 图层配置联合类型（按类型专用，不硬塞通用表单）

```ts
export type LayerConfig =
  | { id: 'robot_model'; kind: 'robot_model'; label: string; visible: boolean; modelName: string }
  | { id: 'tf'; kind: 'tf'; label: string; visible: boolean; axisLength: number; showLabels: boolean }
  | { id: 'pointcloud'; kind: 'pointcloud'; label: string; visible: boolean; topic: string; pointSize: number; color: string; opacity: number }
  | { id: 'occupancy_map'; kind: 'occupancy_map'; label: string; visible: boolean; topic: string; opacity: number }
  | { id: 'global_costmap'; kind: 'costmap'; label: string; visible: boolean; topic: string; opacity: number }
  | { id: 'local_costmap'; kind: 'costmap'; label: string; visible: boolean; topic: string; opacity: number }
  | { id: 'path'; kind: 'path'; label: string; visible: boolean; topic: string; localTopic: string; lineWidth: number; showLocalPath: boolean }
  | { id: 'image_3d'; kind: 'image_projection'; label: string; visible: false; calibrated: false; disabledReason: string };
```

`image_3d` 只保留禁用说明，无可编辑话题绑定、不创建渲染器。即使旧本地偏好含 `visible: true`，恢复配置时也强制归为 `false`。

---

## 五、分模块详细设计（完全对齐 v2 原型）

### 5.1 顶部全局状态栏与连接管理弹窗（对齐原型 01 / 04）

- **顶部状态栏**：大屏高 `56px`，笔记本屏高 `52px`，单行布局不溢出。
  - **设备快速切换器**：展示当前虚拟设备名、IP、底盘类型，点击可直接切换已就绪的演示设备（`Rover-01` 差速 / `Rover-02` 全向）或断开会话。
  - **连接管理按钮**：打开连接管理弹窗。
  - **Domain 显示**：默认 `0`，校验范围 `0–232`（提示 Linux 通常推荐 `0–101`），仅保存连接草稿，不修改本机环境。
  - **整机硬件指标**：CPU 占用率（带简洁进度条）、内存 `已用 / 总量 GB`（大屏附百分比徽章）、CPU 温度；约 1Hz 平滑更新；断开后停止更新，旧数值置灰并标注“已断开”。
  - **演示身份标识**：右侧常驻琥珀色 `DEMO · 未连接真机` 徽章与快照时间戳。
- **连接管理弹窗**：
  - 左侧**局域网设备发现**：提供 `受控子网探测（主选）` 与 `mDNS 广播发现（备选）` 两个切换页签用于原型预览，扫描按钮禁用并展示醒目黄色提示“一期仅展示内置虚拟设备，不会向真实局域网发包”。内置 3 台设备：`Rover-01`（差速、Agent 就绪）、`Rover-02`（全向、Agent 就绪）、`DepthCam-01`（未安装 Agent，不可选中连接）。
  - 右侧**手动连接与二期通道预览**：支持输入 IP（IPv4 合法性校验）、端口（1–65535）、Domain（0–232）并点击“保存地址草稿”；明确展示二期可选的 ROS 数据桥（`rosbridge_suite` 主选 / 备选 `foxglove_bridge`、Agent 降采样流）和视频通道（`go2rtc` 主选 / 备选 ROS 图像话题）；“连接真实设备”按钮禁用并注明“二期开放”。

### 5.2 三断点自适应布局（对齐原型 01 / 02）

| 屏幕宽度 | 左侧区域 | 中央视口与工具栏 | 右侧任务栏 | 底部话题栏 | 画中画视频 |
|---|---|---|---|---|---|
| **≥ 1680px**（大屏） | 双左栏并列（遥控 `232px` + 图层 `216px`） | 占剩余全部宽度（1920 下宽 `1152px`） | 默认展开（`272px`，可一键折叠） | 默认折叠为 `36px` 摘要条 | 默认展开于视口右下角（`296×224`） |
| **1280–1679px**（主流笔记本，重点 `1440×900`） | 合并为单栏 `240px`，顶部 `[显示图层 \| 键盘遥控]` Tab 切换 | 占剩余全部宽度（1440 下宽 `1130px`） | 默认收起为右侧 `34px` 竖条，点击覆盖展开 | 默认折叠 `36px`，点开 `214px` | 默认收起为右下角悬浮药丸，点开展开 |
| **< 1280px**（窄屏） | 均收为顶部按钮触发的侧滑抽屉（一次展开一个） | 全宽展示 | 抽屉打开（不挤压视口） | 折叠条 / 点击展开 | 收起为药丸，可展开 |

> 所有抽屉和弹窗均支持 `Esc` 关闭并恢复触发按钮焦点；任何尺寸下页面整体不出现横向滚动条。

### 5.3 3D / 2D 机器人场景与渲染规范（对齐原型 01 / 02）

1. **确定性演示场景（`demoFixtures.ts`）**：
   - 使用固定随机种子构造一个 **22m × 16m 非对称室内仓库**（外墙带缺口、不同尺寸货架、通道），方便肉眼立刻判断地图有无翻转或旋转偏差；
   - **机器人模型**：明确标注“简化模型”，由底盘、4 个轮子和顶部激光雷达圆柱体组成，随遥控或初始位姿设置实时移动与旋转；
   - **TF 坐标系**：内置小型 TF 链 `map → odom → base_link → laser_link`；固定的 `map → odom` 样例包含非零平移和旋转，`base_link → laser_link` 包含安装偏移，不能全部使用恒等变换来验收。可调整坐标轴长度；提供缺失边的错误样例，验证 `missing_tf` 状态及受影响数据不被误画到原点；
   - **点云**：约 **20,000 点**沿墙体和货架立面分布，由数据源提供有类型的 `positions` 数组；渲染器复用 `THREE.BufferGeometry` + `THREE.Points`，仅在对应 `revision` 改变时更新缓冲。支持 `/points`（2 万点）和 `/points_sparse`（5 千点）切换；至少一份测试数据位于非 `map` 帧，以验证 TF 对齐；
   - **占据地图 + 代价地图**：分辨率 `0.05 m/cell`，占据地图按 0 空地 / 100 障碍 / -1 未知解释；一期代价层归一化为 0–100，-1 仍表示未知，用单色渐变呈现。两者通过 `encoding` 区分着色语义，未知区域不着色；
   - **规划路径**：橙色实线带方向箭头（全局路径 `/plan`）+ 青绿虚线（局部路径 `/local_plan`）；全局另提供 `/plan_alt` 用于验证话题切换，局部路径通过 `localTopic` 独立配置。

2. **ROS 坐标系与防闪烁 Z 轴分层（`rosMath.ts`）**：
   - **坐标约定**：使用米、弧度、右手系和 Z-up。`base_link` 中 X 朝前、Y 朝左、Z 朝上；`map` 是固定世界参考，不随机器人朝向旋转；
   - **2D 正交俯视相机**：沿显示参考系的 `-Z` 俯视，设 `camera.up.set(0, 1, 0)`（屏幕上方为 `+Y`、右方为 `+X`），避免 up 与视线平行产生退化；
   - **Yaw 与四元数**：内部使用弧度、表单显示角度；`+90°` 对应从 `+X` 逆时针转向 `+Y`，生成归一化四元数 `(0, 0, sin(θ/2), cos(θ/2))`；
   - **权威位姿与草稿**：模拟器中的机器人位姿、初始位姿草稿、导航目标草稿统一为 `MapPose2D`。两种草稿分别存储，右侧表单明确显示 `frame: map`，Fixed Frame 切换不改写草稿或其地图位置；
   - **变换方向**：记 `T_A_B` 为 B 帧到 A 帧的变换。显示时 `p_fixed = inverse(T_map_fixed) × p_map`；射线拾取和朝向计算均经 `T_map_fixed` 转回 `map`，再更新草稿。栅格先应用完整 origin 位姿，再做帧变换，不能只交换轴或移动原点；
   - **运动学**：`Twist2D` 的线速度定义在 `base_link`。积分使用 `dx/dt = vx·cos(yaw) - vy·sin(yaw)`、`dy/dt = vx·sin(yaw) + vy·cos(yaw)`、`dyaw/dt = wz`；例如 yaw 为 `90°` 时前进增加地图 Y，左平移减少地图 X；
   - **模拟器一致性**：每次 tick 先更新 `map` 位姿，再计算 `T_odom_base = inverse(T_map_odom) × T_map_base`。`/odom` 的位姿使用 `odom` 帧，速度使用 `base_link` 帧；TF、UI 位姿和消息从同一 tick 派生。`applyInitialPose` 只接受有限数值的 `MapPose2D`，应用前归零并关闭遥控，随后同步更新上述数据；
   - **坐标验收**：覆盖非零平移/旋转 TF 链、栅格旋转原点、Fixed Frame 切换不改变目标地图位置。专项例子：`T_map_base=(10,0,90°)` 时，base_link 中的点 `(1,0)` 应转换为 map 中的 `(10,1)`；
   - **图层 Z 轴分层偏移表**：下表是样例场景的渲染偏移，不写回原始数据、TF、草稿或选点计算。结合相机 near/far 和透明层深度设置检查闪烁，不宣称仅靠固定偏移就能保证所有设备无 Z-fighting：

     | 渲染层 | Z 轴偏移 | 说明 |
     |---|---:|---|
     | 世界参考网格 | `-0.004 m` | 最底层 |
     | 占据栅格地图 (`/map`) | `0.000 m` | 基准地面 |
     | 全局代价地图 (`/global_costmap`) | `+0.008 m` | 半透明覆盖在占据地图上 |
     | 局部代价地图 (`/local_costmap`) | `+0.016 m` | 覆盖在全局代价上 |
     | 全局 / 局部规划路径 (`/plan`) | `+0.035 m` | 清晰悬浮不穿模 |
     | 初始位姿 / 导航目标箭头标记 | `+0.050 m` | 始终可见可交互 |

3. **中央工具栏与地图选点交互**：
   - 工具模式互斥：`平移` / `旋转`（2D 俯视时自动禁用）/ `缩放` / `设置初始位姿` / `导航目标点`；另提供 `复位视角`、`2D | 3D 视角切换`、`跟随机器人`；
   - **工具栏不放“保存地图”按钮**（已统一收口到右侧任务栏）；
   - **选点交互**：激活“初始位姿”或“导航目标点”后关闭遥控、暂停相机拖拽与跟随，并提示“单击定位置，拖动定朝向，按 Esc 取消”。拾取使用真实地图平面而不是渲染层偏移高度，结果转换到 `map` 后更新当前类型的草稿与表单；数值输入也只编辑该类型的 map 草稿。仅单击未拖动时保留草稿原朝向（首次取当前机器人朝向）。
   - 松开完成草稿；Esc 恢复本次操作前的草稿。选点期间暂停 Fixed Frame 切换；完成或取消后恢复此前的相机工具/跟随设置，但不自动恢复遥控。缺少变换或无地图数据时禁止拾取与应用，并说明原因。

### 5.4 显示图层面板（对齐原型 01 / 02）

- 图层列表保留 8 项：7 个可用图层为 `机器人模型`、`TF 坐标系`、`点云`、`占据地图`、`全局代价地图`、`局部代价地图`、`规划路径`；第 8 项 `图像(3D投影)` 为禁用预留项；
- 支持按名称或话题搜索过滤、顶部切换 `固定坐标系`（默认 `map`，支持 `odom` / `base_link`）。它只改变显示参考，不改变模型的权威地图位姿或任务草稿；
- 可用图层提供各自适用的属性：模型来源、TF 轴长/标签、几何数据话题与样式等。属性变更即时反映到场景，不要求不适用的话题字段出现在每个图层；
- 话题选择器分别提供正常样例、“无数据”和“类型不匹配”演示项。切换时按数据源绑定规则清空或替换对应槽位，显示具体原因，不保留旧话题的假画面；
- **`图像(3D投影)` 图层**：勾选框禁用、`visible` 固定为 `false`，标注“一期不可用”；只能展开只读说明“缺少标定数据，本阶段未实现 3D 投影；普通相机画面请使用视频画中画”。不提供可编辑属性、不创建投影渲染器。

### 5.5 键盘遥控、差速过滤与齿轮设置弹窗（对齐原型 01 / 03）

1. **遥控面板主交互**：
   - 顶部：`键盘遥控` 标题 + **总开关（Toggle，默认关闭）** + 紧挨右侧的 **齿轮设置按钮（⚙️）**；
   - 实时展示当前位姿 `X / Y / Yaw`（m / m / °）、实时速度指令 `vx / vy / ωz`（m/s、rad/s）、当前生效的速度上限摘要、底盘控制会话信息；
   - **7 键可视化按键区**（支持真实键盘按下高亮，也支持鼠标按住虚拟按键单手试玩）：

     | 默认按键 | 动作 | 指令分量 | 差速底盘（`Rover-01`） | 全向底盘（`Rover-02`） |
     |---|---|---|---|---|
     | `U` | 左转 | `+ωz` | 正常响应 | 正常响应 |
     | `I` | 前进 | `+vx` | 正常响应 | 正常响应 |
     | `O` | 右转 | `-ωz` | 正常响应 | 正常响应 |
     | `J` | 左平移 | `+vy` | **直接过滤**（`vy = 0`，虚线置灰标“已过滤”） | 正常响应 |
     | `K` | 停止 | `vx = vy = ωz = 0` | 立即归零停车 | 立即归零停车 |
     | `L` | 右平移 | `-vy` | **直接过滤**（`vy = 0`，虚线置灰标“已过滤”） | 正常响应 |
     | `M` | 后退 | `-vx` | 正常响应 | 正常响应 |

   - 醒目红色系按钮 **“停止遥控”**固定执行“归零并关闭总开关”；另显示“停止键：K（仅停车）”提示，字母从当前绑定读取，重绑后同步更新虚拟按键、提示和无障碍标签，不硬编码 `K`。底部明确“仅控制本地模拟器，不等同于硬件物理急停”。

2. **齿轮设置弹窗（`TeleopSettingsModal.tsx`）**：
   - **左侧——自定义 7 动作键位绑定**：
     - 以稳定的动作 ID 保存绑定，使用 `KeyboardEvent.code` 的 `KeyA–KeyZ` / `Digit0–Digit9` 表示物理键位；显示对应字母/数字，不区分大小写，不支持组合快捷键；
     - 点击某一行进入专属捕获状态（提示“请按下新按键… Esc 取消”），忽略自动重复、输入法组合事件与带 Ctrl/Alt/Meta/Shift 的按键。此时事件仅用于改键，不能进入遥控；Esc 优先取消捕获，再次按 Esc 才关闭弹窗；
     - 自动拦截已绑定到其他动作的冲突按键；提供一键 `恢复默认`（`U I O J K L M`），在左右平移动作旁保留差速过滤提示。
   - **右侧——速度上限设置**：
     - 滑块 + 数值输入分别设置 `max_vx`（演示偏好范围 `0.05–1.00 m/s`，默认 `0.30`）、`max_vy`（`0.05–0.80 m/s`，默认 `0.25`）和 `max_ωz`（`0.10–1.50 rad/s`，默认 `0.60`）；差速车标明“运行时 vy 强制为 0”；
     - 空值、NaN、Infinity 和越界输入不能保存。实际各轴上限取有效用户偏好与当前设备能力上限的较小值，一期模拟器也执行最终限幅；全向组合按各轴限幅，不额外承诺合成线速度的模长上限。
   - 打开弹窗先归零、清空活动输入并关闭遥控。编辑的是设置草稿，“保存设置”校验通过才写入偏好；取消或直接关闭不保存。关闭弹窗后不自动启用遥控。

3. **输入仲裁与焦点规则（`useTeleop.ts`）**：
   - 只有总开关开启、当前设备可遥控、页面可见且遥控面板可见时才接收运动输入；按键状态与指针状态由一个控制器统一管理，不为每次按下创建定时器。
   - 键盘按 code、虚拟按键按 pointerId 记录输入来源，合并为活动动作集合。同一动作被多个来源按住不叠加速度；不同轴可组合，例如 `I+U` 为前进并左转，同轴相反动作相互抵消。正常释放某一来源后只移除该来源并重算其余动作：`I+U` 释放 `U` 后仍前进，所有运动输入释放后才全零；差速过滤与限幅在合成之后执行。
   - 运动只由新的非重复 `keydown` 或 `pointerdown` 开始；忽略 `event.repeat`、输入法组合事件及带修饰键的运动输入。不拦截浏览器或组件自身快捷键；`keyup` / 指针释放即使在屏蔽状态下也必须清理已记录的输入。
   - 停止动作优先于全部运动：按下停止键或虚拟停止键立即归零、清空活动输入，总开关保持开启。停止动作按住期间禁止新运动；停止前仍按住、或停止期间按下的运动输入均失效，必须释放后重新按下。松开停止键、其他旧键或收到 repeat 都不能自动恢复运动。
   - 焦点进入原生输入、`contenteditable`、Radix Select 触发器/弹层、菜单、滑块等非遥控交互控件时，归零并清空活动输入，暂停遥控响应。需结合焦点祖先/事件路径与弹层打开状态判定，不能只检查 `input/textarea/select` 标签；例如下拉框 typeahead 输入 `I` 不能驱动车辆。遥控总开关和虚拟按键是允许的控制入口，不被自身焦点误屏蔽。
   - 非模态交互可保留总开关，但退出后必须重新按下运动键，不能恢复旧输入。所有模态弹窗（含设置、连接和视频放大）则关闭总开关；改键捕获期间事件独占。
   - 虚拟按键在 `pointerdown` 后捕获指针或使用等效全局释放监听，移出按钮后松开也能结束动作。正常 `pointerup` 先移除该来源再释放 capture；`pointercancel` 或意外 `lostpointercapture` 则归零、清空全部输入并关闭遥控，不能将正常释放 capture 误判为异常。

4. **归零与状态矩阵（必须覆盖关键单元/组件测试）**：

   | 触发事件 | 速度与活动输入 | 遥控总开关 / 恢复条件 |
   |---|---|---|
   | 正常松开运动键 / 虚拟运动按钮 | 移除对应来源并重算，无剩余运动动作才全零 | 保持；其他有效按住动作可继续 |
   | 停止键 / 虚拟停止键（默认 `K`） | 立即全零，清空活动输入；旧输入等待释放 | 保持；停止释放后需新的有效按下 |
   | 点击“停止遥控” / 手动关闭总开关 | 立即全零并清空活动输入 | 关闭，须手动重新启用 |
   | 进入非遥控输入控件 / 打开非模态下拉或菜单 | 立即全零并清空活动输入，屏蔽遥控 | 可保持开启；离开后需新的按下 |
   | 打开任意模态 / 激活地图选点工具 | 立即全零并清空活动输入 | 关闭；结束后不自动恢复 |
   | 切离遥控 Tab / 收起遥控栏或抽屉 / 断点变化导致遥控隐藏 | 立即全零并清空活动输入 | 关闭；重新显示后不自动恢复 |
   | `pointercancel` / 意外失去指针捕获 | 立即全零并清空活动输入 | 关闭 |
   | 窗口 `blur` / 页面变为 hidden | 立即全零并清空活动输入 | 关闭 |
   | 切换设备 / 断开连接 / 刷新 / 控制器卸载 | 立即全零并清理输入、监听与订阅 | 关闭；刷新或重连不恢复 |

   测试至少覆盖：`I+U` 释放 `U`、`I+M` 抵消、键盘与指针同动作不叠加、按住 `I` 时停止且 repeat 不恢复、重绑停止键、Radix Select 输入 `I`、改键捕获、视频放大、指针移出后释放/取消、切设备与刷新。模拟器定时器由数据源统一拥有，单个遥控或渲染组件卸载不负责关闭共享数据源。

### 5.6 视频画中画窗口（`VideoPipWindow.tsx`，对齐原型 01 / 02）

- 停靠于场景视口右下角，大屏默认展开（`296×224`），1440px 笔记本屏默认收起为悬浮药丸（`视频画中画 · 展开`），一键切换展开/收起；
- 使用本地 HTML5 `<canvas>` 按 15 FPS 绘制随虚拟机器人位置和朝向动态变化的仓库走廊模拟画面（叠加 `FRONT / SIM`、实时时钟、分辨率和醒目“模拟画面”角标），无任何外部视频请求；
- 支持 **暂停/恢复**、**切换示例相机源**（前视 `CAM 01` / 后视 `CAM 02`）、**放大模态查看**、**收起为药丸**。

### 5.7 右侧任务控制栏（`TaskPanel.tsx`，对齐原型 01）

- 大屏默认展开（`272px`），支持一键收起为 `34px` 竖条；笔记本屏默认收起；
- **导航目标草稿**：与地图选点双向同步 `X / Y / Yaw`；“发送导航目标”禁用并附提示“需接入第三阶段 Nav2 Action 接口”；
- **初始位姿设置**：提供“应用到演示车”按钮，点击后立刻将模拟机器人移动到草稿位姿并更新 TF、`/odom` 和模拟相机视角；
- **建图与地图管理（唯一“保存地图”入口）**：
  - 支持切换 `2D 建图` / `3D 建图`（与中央 2D/3D 视角独立），联动切换示例算法（2D：`slam_toolbox` + `Nav2`；3D：`RTAB-Map`），均标明“示例配置”；
  - `开始建图` 与 **`保存地图`** 按钮在第一阶段保持禁用并附清晰原因说明（“需接入后端建图服务，三期按 2D/3D 地图产物保存”）；
- **任务状态区**：显示空闲状态与“按后端能力声明开放操作”提示。

### 5.8 底部话题与数据检查器（`TopicInspector.tsx`，对齐原型 01 / 02）

- 默认折叠为 `36px` 摘要条（显示活跃话题数与样例频率），点击展开为 `214px` 检查面板；
- 左侧话题表：支持关键词搜索过滤，展示话题名、标准 ROS 2 消息类型、模拟频率；
- 右侧消息预览：
  - `/odom` 严格展示标准 `nav_msgs/msg/Odometry` 嵌套 JSON（含 `header.stamp`、`pose.pose.position`、`pose.pose.orientation` 四元数、`twist.twist.linear/angular`），且数值随虚拟小车运动实时变化；
  - `/points`、`/map`、`/camera/compressed` 等大数组字段自动展示有界摘要（如点数、分辨率、步长与前 3 项样本），绝不把数万元素刷进 DOM；
  - 支持 **暂停刷新**（冻结当前帧方便阅读）与 **一键复制 JSON**。

---

## 六、本地持久化与异常兜底

1. **轻量 `localStorage` 偏好保存（单一键名 `ros_workbench_prefs_v1`）**：
   - **保存**：侧栏展开/收起状态、图层显隐与样式属性、遥控自定义键位映射、遥控速度上限、手动 IP/Domain 输入草稿；
   - **严禁保存**：遥控总开关状态、非零速度指令、连接态、活动任务；
   - **损坏兜底**：读取时用 `try/catch` + 字段类型校验，遇到损坏或非法 JSON 自动忽略并回退到默认值，不白屏报错。
2. **WebGL 降级与生命周期安全**：
   - 若运行环境不支持 WebGL 或发生 `webglcontextlost`，场景区展示友好降级卡片（提示刷新或检查显卡加速），其余控制栏、话题检查器仍可正常操作；
   - React StrictMode 下重复挂载/卸载组件时，严格清理所有 `setInterval`、`requestAnimationFrame`、键盘/窗口事件监听、数据源订阅以及 Three.js 几何体与材质资源（`dispose()`）。

---

## 七、第一阶段实施步骤与验收标准

### 5 步实施里程碑

| 里程碑 | 核心产出 | 完成标志 |
|---|---|---|
| **M1：工程基线与样式体系** | `package.json`、Vite/TS/ESLint/Vitest 配置、`tokens.css`、空白工作台骨架 | `npm run typecheck && npm run build` 退出码 0 |
| **M2：契约、ROS 数学与模拟器** | `contracts.ts`、`rosMath.ts` + 单测、`demoFixtures.ts`、`mockSource.ts` | Yaw/四元数/旋转栅格单测全绿；20Hz 模拟运动、1Hz 硬件、差速/全向设备切换就绪 |
| **M3：自适应外壳与两个核心弹窗** | `AppShell`、`TopStatusBar`、`ConnectionModal`、`TeleopSettingsModal` | 1920 / 1440 / 1280 三尺寸无横向溢出；IP/Domain 校验、改键冲突检查与本地偏好回退正常 |
| **M4：3D/2D 场景与图层闭环** | `RobotViewport`、6 个渲染器、`SceneToolbar`、`LayerPanel` | 2D/3D 切换平滑无闪烁；8 图层开关/属性/话题切换肉眼可见生效；缺 TF 提示清晰 |
| **M5：操作闭环、联调验收与文档** | `TeleopPanel` + 单测、`VideoPipWindow`、`TopicInspector`、`TaskPanel`、`README.md`、`docs/backend-contract-template.md` | 遥控 `U/I/O/J/K/L/M` + 差速过滤 + 改键限速 + 选点 + 模拟相机 + 话题 JSON 全链路跑通 |

### `package.json` 校验脚本约定

```json
{
  "scripts": {
    "dev": "vite",
    "build": "tsc -b && vite build",
    "preview": "vite preview",
    "lint": "eslint .",
    "typecheck": "tsc --noEmit",
    "test": "vitest run",
    "check": "npm run lint && npm run typecheck && npm run test && npm run build"
  }
}
```

### 验收清单（交付前逐项核对）

1. **构建与单测**：`npm run check` 全绿退出码为 0（包含 `rosMath` 坐标/四元数/栅格测试、`useTeleop` 差速过滤与全部归零条件测试、核心组件交互测试）。
2. **三分辨率真浏览器目视验收**：在真实浏览器打开生产预览 `npm run preview`，检查 `1920×1080`、`1440×900`、`1280×720` 下布局美观、核心场景宽敞、3D 画布真实有内容（非空白 Canvas）、无横向滚动条、控制台无未捕获错误。
3. **核心交互手测闭环**：
   - 打开遥控总开关，按 `I / M / U / O` 虚拟小车平滑移动、位姿数字与画中画视角同步变化；差速车 `Rover-01` 按 `J / L` 被过滤（`vy = 0`），切到全向车 `Rover-02` 后 `J / L` 正常平移；
   - 点击齿轮图标修改键位并调低速度上限，保存后按新键位生效、速度不超过新上限；切出窗口后立即停车并关闭总开关；刷新页面后键位保留但总开关默认关闭；
   - 2D/3D 视角切换不影响建图模式；地图选点拖动箭头与右侧数值实时同步；应用初始位姿后小车立刻瞬移；
   - 展开话题检查器看到标准 ROS 2 `/odom` JSON 随小车运动更新，大数组折叠不卡顿；
   - “保存地图”全页面仅在右侧任务栏出现一次且禁用提示清晰；`图像(3D投影)` 与画中画分工明确。
4. **网络隔离与诚实性**：生产预览中 DevTools Network 面板仅有同源静态资源请求，零外部网络访问、零伪造连接成功。
5. **文档齐备**：附带清晰的 `README.md`（启动方式、演示操作指引）以及可直接给机器人后端同事填表的 `docs/backend-contract-template.md`（覆盖第二阶段主选/备选通道拍板项）。
