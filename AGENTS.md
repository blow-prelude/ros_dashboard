# AGENTS.md — ROS Console（ROS 2 网页机器人工作台）协作指南

> 本文档由**用户与 Agent 共同维护**，包括架构边界、阶段范围、关键交互约定或常用命令。

---

## 1. 项目定位与阶段现状

设计并实现一款面向 **ROS 2 机器人**的网页端可视化与运控工作台（类 RViz2，但面向日常调试与运控做全面功能拓展）。

### 核心产品能力
1. **定位与导航可视化**：2D 俯视 / 3D 透视切换，展示机器人模型、TF 坐标系、点云、占据地图、全局/局部代价地图、规划路径，支持地图交互设置初始位姿与导航目标。
2. **设备发现与整机监控**：扫描局域网设备（或手动连接），连接成功后查看整机 CPU、内存、CPU 温度等运行概要及连接新鲜度状态。
3. **实时视频小窗**：通过画中画（PiP）小窗口拉流显示摄像头画面（支持暂停、切源、放大、收起）。
4. **话题数据检查**：搜索 ROS 话题、查看标准 ROS 2 消息结构、暂停刷新与复制（大数组自动摘要，防卡顿）。
5. **遥控与任务控制**：可自定义键位与限速的九键遥控、2D/3D 建图模式与算法配置、地图保存与任务状态追踪。

### 三阶段交付路线（当前处于：第一阶段已完成）
- **第一阶段：纯前端可交互原型（离线模拟数据源，无网络扫描/真实 ROS 连接）。
- **第二阶段：真机只读接入（设备发现、硬件采集、真实 ROS 数据与视频拉流、后端强制只读与鉴权）。
- **第三阶段：真实控制（遥控租约 + `twist_mux` 看门狗刹停、Nav2 Action 导航、SLAM 建图与地图保存）。

---

## 2. 架构分层与模块解耦原则

**总原则：架构严格分层，每层只负责单一职责；模块之间依赖接口契约，禁止依赖对方内部实现。**

```text
src/config/      配置与主题层（纯常量、枚举、目录、色板 —— 零业务逻辑）
    ▲
src/data/        契约与数据源层（contracts.ts 定义接口；DataSourceProvider 注入实现）
    ▲
src/app/         应用壳层与低频状态（AppShell 布局、uiStore 面板/偏好状态、persistence）
    ▲
src/features/    独立业务模块（connection / layers / viewport / teleop / video / topics / tasks）
```

### 强约束规则
1. **单向依赖，禁止跨层抄近路**：
   - `src/features/*` 只能消费 `src/data/contracts.ts`、`src/data/useDataSource.ts`、`src/config/*` 与 `src/app/uiStore.ts` 暴露的公开接口。
   - **禁止**在 UI 组件中直接 `import MockRobotDataSource` 或硬编码 WebSocket / ROS 协议细节；二期接入真机只需新增 `LiveRobotDataSource` 并在 `src/App.tsx` 替换注入。
   - **禁止**跨 feature 导入另一模块的私有内部实现（共享计算逻辑应沉淀到独立接口或配置层）。
2. **高低频状态严格分离**：
   - 低频 UI 状态（面板折叠、图层配置、遥控偏好、表单草稿）进入 `uiStore`（Zustand）。
   - 高频数据（20Hz 位姿、2 万点点云 `Float32Array`、15 FPS 视频帧）**禁止写入全局 React/Zustand 状态**，必须通过数据源订阅 + Ref 直接驱动 Three.js / Canvas。
3. **配置集中，拒绝硬编码**：
   - 断点、Z 轴分层偏移、仿真频率、输入校验边界、二期主选/备选通道与算法目录集中在 `src/config/workbenchConfig.ts`。
   - 场景色板统一在 `src/config/themeConfig.ts` 并与 `src/styles/tokens.css` 保持一致。
   - 遥控键位动作、图层消息类型兼容均采用声明式注册表（`teleopConfig.ts`、`layerConfig.ts`）。

---

## 3. 编码原则：简约、接口校验、内部去防御

1. **保持简约与高可维护性**：
   - 优先写清晰、扁平、易读的代码；不为当前不存在的需求提前搭建泛用框架或过度封装。
   - 组件与函数保持单一职责，避免把布局、仿真与三维渲染耦合进单文件。
2. **接口边界做适当校验，内部不做防御型编程**：
   - **外部边界（必须校验与清洗）**：
     - 用户表单输入（IPv4、端口、ROS Domain 0–232、速度上限数值范围、键位冲突）；
     - 外部持久化读取（`src/app/persistence.ts` 读取 `localStorage` 时捕获损坏 JSON 并回退安全默认值）；
     - 外部设备/网络/ROS 数据入口（设备能力声明检查、差速底盘过滤横向平移、二/三期后端协议校验与硬件安全限幅）。
   - **模块内部（信任类型契约，拒绝防御型编程）**：
     - 数据通过边界进入内部并满足 TypeScript `strict` 类型后，内部逻辑（如 `rosMath.ts`、各 `renderers/`、内部状态流转）直接按契约编写；
     - **不要**在内部四处写无意义的 `?.` 兜底、重复判空、或在出错时用空 `try/catch` 静默吞掉异常掩盖 Bug；让契约错误在编译期或测试期尽早暴露。

---

## 4. 关键领域与产品约定（不可随意破坏）

- **真实性边界**：演示数据必须明确标注；未接入后端的能力（导航发送、开始建图、保存地图、真实扫描）必须禁用并说明原因，绝不用成功提示冒充真操作。
- **ROS 坐标系与渲染**：遵循 ROS 右手系（米、弧度、X 前 Y 左 Z 上，Z-up）；2D 正交俯视沿 `-Z` 看、`up=(0,1,0)`；共面图层严格使用 `LAYER_Z_OFFSETS` 防 Z-fighting；缺失 TF 必须明确提示，不能静默放到原点。
- **概念边界**：
  - 2D/3D **视角切换** 与 2D/3D **建图模式** 完全独立。
  - **视频画中画**（`VideoPipWindow`）负责实时视频监看；图层中的 **`图像(3D投影)`** 仅用于带相机标定信息的 3D 空间投影。
  - **地图工具**统一放在核心场景工具栏右上角。保存地图悬停在右侧展开「保存 PCD」「保存 Pickle」，经独立被控端保存侧车写入被控端默认目录（演示/未接入保存网关时禁用并提示原因）；本地加载支持单份 PCD、单份 PCT pickle 或同名配对。
  - 浏览器本地地图在独立视图中使用文件坐标，实时 ROS 图层继续订阅。Go2 / Go2w 仿真默认图层、相机与固定坐标系在 `src/config/go2SimConfig.ts`。
  - 显示预设用于初始化工作区。用户可增删图层、绑定实际 ROS 话题并交换控制台的 JSON 显示配置。
- **A2W 目标点与遥控单通道**：A2W 实时模式使用单一 Foxglove Bridge（`deploy/a2w/foxglove.yaml`，`127.0.0.1:8765`，开启 `clientPublish` 与 `[".*"]`）与单账号全权限 Caddy（`A2W_USER` / `A2W_PASSWORD_HASH`），不再拆分只读/管理员通道。在 3D/2D 场景拾取 `map` 坐标系下的 3D 点云目标并发布 `geometry_msgs/msg/PointStamped` 至 `/clicked_point`（默认两步确认，单次直发开关绝不持久化，未命中点云的平面回退始终转为草稿确认）；遥控复用同一 WebSocket 直发标准 4 话题抽象总线（`/console/teleop/cmd_vel`、`action`、`capabilities`、`state`），零租约握手。
- **实时连接与发现**：手动网关保存地址、端口和 ROS Domain 等部署信息，DDS 域由上游 Bridge 进程设置。话题检查器使用网关公布的真实频道，兼容类型由数据层解码，其他可订阅类型提供有界消息摘要。
- **键盘遥控约定**：
  - 默认键位：`U/I/O` 左弧线前进、前进、右弧线前进，`J/K/L` 左转、停止、右转，`N/M/,` 左平移、后退、右平移。总开关旁齿轮支持自定义 9 键与速度上限。键盘或鼠标点按保持运动（无 15s 定时打断），后续方向覆盖原方向。
  - 差速底盘直接过滤左右平移指令（`vy = 0`）；全向底盘正常响应。
  - 失焦、切页、输入框获焦、打开设置或连接弹窗、断连均立即归零并关闭总开关。仅高危扩展动作（阻尼急停、趴下、开启自动翻身）弹窗确认并先归零停车，常规步态与档位直点生效。总开关与非零速度**绝不持久化**；现场保留独立物理急停路径。
- **话题消息约定**：`/odom` 严格遵循标准 ROS 2 `nav_msgs/msg/Odometry` 嵌套结构；点云/栅格/图像等大数组仅展示有界摘要。
- **二/三期通道主选与备选**：
  - ROS 数据桥：主选 `rosbridge_suite` + `roslibjs`；备选 `foxglove_bridge`（C++ 二进制）或 Agent 降采样二进制流。
  - 视频通道：主选 `go2rtc`（RTSP → WebRTC）；备选 ROS 图像话题转流 / 降频 `CompressedImage`。
  - 设备发现：主选网关受控子网探测 + 手动 IP；备选 mDNS / ZeroConf 局域网广播。
  - 三期速度仲裁：复用 ROS 2 标准 `twist_mux` + 机器人侧看门狗超时刹停。

---

## 5. 目录索引与核心文档

| 路径 | 说明 |
|---|---|
| `src/config/` | `workbenchConfig.ts`（全局配置与选项目录）、`themeConfig.ts`（场景色板） |
| `src/data/` | `contracts.ts`（统一接口）、`DataSourceContext.tsx` & `useDataSource.ts`（DI）、`demoFixtures.ts`、`mockSource.ts` |
| `src/app/` | `AppShell.tsx`（三断点布局与抽屉）、`uiStore.ts`（低频状态）、`persistence.ts`（本地偏好） |
| `src/features/connection/` | 顶栏设备/硬件监控、连接管理弹窗 |
| `src/features/viewport/` | 场景工具栏、3D/2D Canvas、`rosMath.ts`、`renderers/`（6 个单一职责渲染器） |
| `src/features/layers/` | 8 图层配置与属性面板 |
| `src/features/teleop/` | 遥控配置注册表、`useTeleop` 钩子、遥控面板、齿轮设置弹窗 |
| `src/features/video/` | 悬浮画中画模拟相机 |
| `src/features/topics/` | 底部折叠/展开话题与 ROS 2 JSON 检查器 |
| `src/features/tasks/` | 右侧可折叠任务控制栏 |
| `src/data/maps/` | 浏览器地图文件选择校验、Worker 解析及本地快照 |
| `docs/go2-sim-guide.md` | Go2 / Go2w 仿真实时建图、本地地图加载和部署操作指南 |
| `docs/devel/ros2-workbench-plan-v2.md` | 总体三阶段修订方案（保留原 `ros2-workbench-plan.md` 不覆盖） |
| `docs/devel/2026-11-22-phase1-workbench-design.md` | 第一阶段前端详细设计方案 |
| `docs/devel/prototypes-v2/` | v2 静态矢量/高清产品原型与校验脚本（保留原 `prototypes/` 不覆盖） |
| `docs/backend-contract-template.md` | 一→二期真机对接契约签字模板 |

> **文档保护规则**：`docs/devel/` 下带有版本号或日期的历史设计方案与原型属于归档参考，未经用户明确要求不要覆盖或删除旧版本文件。

---

## 6. 开发与验收命令

环境基线：Node.js `>= 20`（当前验证 `v22.22.1` / npm `10.9.4`）。

```bash
npm ci                                  # 安装锁定依赖
npm run dev -- --host 127.0.0.1         # 启动开发服务
npm run lint                            # ESLint 检查（要求 0 error, 0 warning）
npm run typecheck                       # TypeScript 严格类型检查
npm run test                            # Vitest 单元与组件集成测试
npm run build                           # 生产构建（tsc -b && vite build）
npm run check                           # 串行执行 lint + typecheck + test + build
npm run preview -- --host 127.0.0.1     # 预览生产包
```

静态原型校验（仅修改原型脚本时需要）：
```bash
python3 docs/devel/prototypes-v2/tools/check_prototypes_v2.py
```

### 提交/交付前最低要求
1. `npm run check` 退出码为 `0`（0 lint warning、0 TS error、全部单测通过、build 成功）。
2. 涉及界面或三维渲染改动时，在真实浏览器检查 `1920×1080` 与 `1440×900` 无横向溢出、无控制台未捕获报错、弹窗与 3D 标签层级正确。

