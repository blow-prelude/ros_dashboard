# ROS 2 网页机器人工作台：三阶段设计与第一次实施计划

## Context

目标是建设一个以机器人可视化为中心、兼具设备监控、视频、话题检查和任务控制的网页工作台，而不只是复刻 RViz2。用户明确要求先绘制网页，真实操作须与机器人程序建立契约，并分三次实现、优先复用成熟开源方案。

已确认 `/home/ww/program/projects/ros_dashborad` 是空目录、不是 Git 仓库，没有已有源码、项目指引、模型或可复用函数。本机具有 Node.js `22.22.1`、npm `10.9.4`，无需先升级环境。ROS 2 发行版、机器人类型、真实话题和算法启动接口尚无项目依据，不能假定已经存在。

**推荐批准后的本轮范围：只实施第一次——可运行、可交互、明确标注演示数据的前端。第二、三次是路线图，不在第一次中扫描网络、连接 ROS 或控制机器人。**

以下是建议默认设计，不将其视为已经确认的机器人约束：中文界面、桌面优先、深色工业工作台；`x / y / raw` 暂按 `x / y / yaw` 理解；演示机器人采用差速底盘。

## 一、三次交付与验收边界

| 次数 | 交付主题 | 核心验收 |
|---|---|---|
| **第一次** | 可交互网页原型 | 不依赖 ROS，即可操作场景、图层、键盘模拟、视频演示、话题检查及目标位姿草稿。 |
| **第二次** | 真实设备与数据接入 | 发现并连接已部署 agent 的设备，读取真实整机指标、ROS 数据和视频；后端强制只读。 |
| **第三次** | 建图、导航与遥控 | 基于能力声明执行真实任务，具备反馈、取消、地图保存、控制权及机器人侧超时停止。 |

每次交付都应能单独运行和验收，不以“先把所有按钮摆上，等最后再接通”为完成标准。

## 二、推荐技术方案与开源复用

采用**自有工作台界面 + 成熟组件 + 独立数据适配层**，不整仓改造大型可视化应用，也不自行重写三维引擎、ROS 桥和视频转流。

- **前端**：React、TypeScript、Vite；Zustand 管理界面和低频状态；Radix primitives 提供弹窗、下拉和焦点管理；Lucide 图标；CSS 变量统一主题。
- **场景**：Three.js + React Three Fiber + Drei，复用相机控制、线条和场景辅助组件。
- **测试**：Vitest、React Testing Library、Playwright。
- **版本**：已核查 React 19 / Fiber 9 / Drei 10 的主要 peer 范围相容；本机 Node 满足 Vite 8、Vitest 5、Playwright 的引擎要求。实施时固定构建验证过的具体版本并保留 lockfile，而不是直接使用浮动版本。
- **后续后端**：本地网关与机器人 agent，优先 Python/FastAPI、psutil；ROS 数据通过 rosbridge，控制通过 agent 的原生 ROS 2 客户端。逻辑角色可以先同机部署，不先拆成微服务群。

开源项目调研快照如下，star 只作社区成熟度参考，不替代许可证、维护状况和兼容性检查：

| 项目 | Stars 约数 | 推荐用途 | 授权概况 |
|---|---:|---|---|
| React Three Fiber | 33.9k | 第一次直接复用三维渲染生态 | MIT |
| go2rtc | 14.7k | 第二次复用视频转流 | MIT |
| rosbridge_suite | 1.3k | 第二次复用 ROS WebSocket 桥 | BSD-3-Clause |
| roslibjs | 833 | 第二次复用浏览器 ROS 客户端 | npm `roslib@2.1.0` 标示 BSD-2-Clause |
| urdf-loaders | 822 | 第二次加载真实 URDF | Apache-2.0 |
| ROSboard | 1.2k | 参考轻量话题、图像和监控交互 | 主体 BSD-3-Clause |
| Lichtblick | 1.2k | 参考图层属性和消息检查体验 | 主体 MPL-2.0，当前声明 open-core |

ROSboard 和 Lichtblick 主要作交互参考，不直接拼接整套应用或复制其全部源码。引入依赖时记录许可证；模型、mesh、字体和转依赖另外核查。第一次只安装实际使用的前端依赖。

## 三、页面布局

明确区分用户提到的**两组左侧区域**：最左是操作与视频栏，靠近场景左侧是显示图层栏。

```text
┌────────────────── 全局连接与硬件监控栏 ──────────────────┐
│ 工作台 / 演示标识 · 设备 / IP · ROS Domain · CPU / 温度 / 内存 │
├────────────┬─────────────────────────────┬─────────────┤
│ 操作与视频栏 │ 中央工作区：视角工具 / 位姿工具 / 保存地图 │ 任务控制栏  │
│            ├──────────┬──────────────────┤ 可收起      │
│ 键盘控制    │ 显示图层栏 │                  │ 初始位姿    │
│ 当前位姿    │ 模型 / TF │   机器人与地图     │ 导航目标    │
│ 速度指令    │ 点云 / 地图│   2D / 3D 场景    │ 建图模式    │
│            │ 路径 / 图像│                  │ 算法选择    │
│ 视频小窗口  ├──────────┴──────────────────┤ 任务状态    │
│            │ 可展开的话题列表与消息检查器  │             │
└────────────┴─────────────────────────────┴─────────────┘
```

- ≥1440px：两组左栏与右栏并列，宽度约 240 / 216 / 288px，中央视图优先分配剩余空间。
- 1100–1439px：操作栏进入抽屉，图层栏保留；右栏默认收起，展开时覆盖而非继续挤压视图。
- <1100px：三个侧栏通过有文字的按钮打开抽屉，一次展开一个。顶部允许换行，页面无整体横向溢出。
- 不在第一次开发任意拖拽拼接布局。侧栏内部滚动；视频保持比例；抽屉支持 Escape 和焦点恢复。
- 使用中性暗色、细边框和适度留白，不做大面积发光装饰。硬件指标采用数值与简洁占用条，不做多核图表、仪表盘或无需求的趋势图。
- 场景类别颜色采用已通过暗色配色脚本检查的蓝、橙、青绿；对象仍通过点/线/线型、图例和标签区分。代价使用有图例的单色渐变，未知区域不能表现成低代价；状态始终包含图标和文字。

## 四、第一次要真正可操作的功能

### 1. 连接与整体硬件栏

- 默认进入明显标记的演示工作区，提供虚拟设备列表、连接/断开演示会话、IP 输入和 Domain 表单。
- Wi-Fi 图标入口命名为“局域网设备”，不暗示浏览器可以枚举无线热点。第一次按钮只展示“示例设备，未探测网络”。
- 手动 IP 可校验并保存连接草稿，但不会尝试连接该地址；只有明确选定的虚拟设备可以建立演示会话，不能把任意 IP 显示为连接成功。
- Domain 默认 0，校验为 0–232 的整数，并提示 Linux 通常推荐 0–101。请求 Domain 与实际会话 Domain 分开；第一次不修改任何 ROS 进程环境。
- 展示设备 IP、整机 CPU 使用率、CPU 温度、整体内存百分比及已用/总量。没有每核数据；不可用温度显示 `—`，不伪造为 0。
- 指标标明演示来源和更新时间，约 1Hz 更新；断开时停止更新，保留的旧值标为过期，而不是继续显示“实时”。

### 2. 中央机器人场景与工具栏

- 用本地、固定种子的样例构造可交互三维场景：非对称地图、障碍物、简化移动机器人、TF、点云、代价层与规划路径。无需外部模型或网络资源。
- 演示模型明确标注为简化模型，不冒充已加载用户 URDF。
- 工具包含平移、旋转、缩放、复位、跟随，以及 2D 正交/3D 透视切换；工具模式互斥，选中状态清楚。
- **2D/3D 视角与 2D/3D 建图模式独立**，切换视角不会启动、停止或改变算法。
- 提供初始位姿与导航目标两种拾取工具：点击确定位置，拖动确定朝向，数值输入与箭头同步，Escape 取消；拾取时暂停相机拖拽。
- 初始位姿可以显式“应用到演示机器人”；导航目标仅生成草稿标记，不显示“已到达”或“导航成功”。

### 3. 显示图层与话题检查

- 图层至少包括机器人模型、TF、点云、占据地图、全局/局部代价地图、规划路径、图像。
- 每类使用合适的属性：显隐、话题/来源、透明度、点尺寸、线宽、TF 轴长、图像尺寸等；不把模型来源和 TF 配置硬塞进同一种通用 topic 表单。
- 修改属性必须实际改变显示。至少两组可区分的样例话题用于验证切换；不存在或类型不匹配的话题显示“无数据/类型不匹配”，不静默沿用旧数据。
- 底部话题检查器支持搜索、话题名/类型/模拟频率、最新 JSON 消息、暂停查看、复制内容。大数组只展示有界摘要，避免把完整点云刷进 DOM。
- 图像图层负责 ROS 图像查看，左侧视频栏负责视频源播放；没有标定信息时，不宣称图像已经正确投影到三维场景。

### 4. 键盘控制与视频栏

- `x / y / yaw` 表示当前位姿，单位为 m / m / °；另列 `vx / vy / ωz` 指令，单位为 m/s / m/s / rad/s。
- 演示默认差速底盘，W/S 前后、A/D 转向，`vy=0`；全向横移以后由真实能力声明开放。
- 必须显式启用并按住使能键才运动，建议演示限速 0.3m/s、0.6rad/s，20Hz 更新。它们不是实机安全限值。
- 松键归零；松开使能、失焦、页面隐藏、输入框获焦、打开弹窗、断连和卸载时归零并解除使能。刷新不恢复控制，重复按键不生成多个计时器。
- 显示“停止遥控”，不冒充硬件急停；当前仅作用于本地模拟器。
- 视频栏使用本地生成的动态模拟相机，支持暂停/恢复、示例源切换、放大查看，显著标注“模拟相机”。不将 RTSP 地址直接传给 HTML video，也不要求先搭建视频后端。

### 5. 右侧任务栏与保存地图

- 可折叠；包含初始位姿、导航目标、2D/3D 建图模式、示例算法和任务状态区域。
- 2D 建图默认参考 slam_toolbox，导航参考 Nav2，3D 建图参考 RTAB-Map。选项显示“示例配置/未检测部署”，不是已支持所有算法的承诺。
- 第一版允许编辑草稿和预览请求字段；真实“启动建图”“开始导航”“取消任务”禁用并说明依赖的后端能力，不用成功 toast 代替实际执行。
- 顶部“保存地图”打开对话框，可实际下载带 `demo` 标记、分辨率、原点、尺寸和栅格的**演示地图 JSON 快照**。明确它不是机器人保存结果，也不是 map_server 可直接使用的 PGM/YAML。
- 布局、图层和视角偏好可版本化保存到 localStorage；不保存使能状态、非零速度、活动任务、认证凭据或“已连接”状态。

## 五、架构边界与关键约定

### 数据与状态

`React 功能组件 → 前端读模型 / UI store → RobotDataSource → mockSource`

第二次增加真实数据源，替换 mockSource；组件不直接构造 WebSocket、ROSLIB 对象或 ROS 消息。

- `RobotDataSource` 保持小型：连接、断开、获取快照、订阅/取消订阅、更新话题绑定。第一次不实现泛用 RPC 或插件框架。
- `mode: mock | live` 与连接状态分离；第一次只提供 mock 实现，不提供会假成功的 live 占位实现。
- 空间数据保留 `frameId`、ROS 时间戳、接收时间和有效/过期/无 TF 状态；硬件指标不强加空间帧。
- 图层配置采用按种类区分的类型。未知能力默认不可用，并附原因。
- 本地运动明确归属于 `demoControls`，不与未来真实命令接口混在一起。
- 点云使用 Three.js Points/BufferGeometry 与有界缓冲，演示规模约 2 万点，不为每点创建 React 组件。高频几何数据留在数据源/渲染缓存，不反复写入全局 UI store。

### 坐标与消息语义

- 遵循 ROS 米、弧度、右手系，X 前、Y 左、Z 上；渲染世界采用 Z-up。2D 相机沿 −Z 看，屏幕上方为 +Y，避免 up 与视线平行。
- yaw 内部为弧度，表单展示角度；测试 +90° 从 +X 转向 +Y。目标提交前生成合法、归一化四元数。
- 默认 fixed frame 为 `map`。第一次实现样例需要的小型 TF 链；缺变换时明确报出关系，不能把数据误放到原点。
- 栅格按分辨率、行列顺序和完整原点位姿定位；必须测试旋转原点和非对称图案，避免上下翻转。不同消息类型的占据值、代价值和未知值不能混用解释。
- 初始位姿与导航目标是不同意图：前者保留不确定度/协方差配置，后者对应未来带反馈的导航 action，不以发布一个 PoseStamped 冒充完成导航。

### 代表性文件

以下路径均相对于项目根目录，全部为拟新建文件；没有已有函数需要迁移。

| 路径 | 职责 |
|---|---|
| `package.json`、`vite.config.ts`、`tsconfig*.json` | 工程、依赖和校验脚本 |
| `src/app/AppShell.tsx`、`src/app/uiStore.ts` | 分区布局、抽屉、UI 偏好 |
| `src/styles/tokens.css`、`src/styles/workbench.css` | 主题和响应式布局 |
| `src/data/contracts.ts`、`src/data/mockSource.ts`、`src/data/demoFixtures.ts` | 读模型、模拟连接、确定性数据 |
| `src/features/connection/ConnectionBar.tsx` | 设备、Domain、整机指标 |
| `src/features/viewport/RobotViewport.tsx`、`rosMath.ts` | 相机、拾取、ROS 坐标计算 |
| `src/features/viewport/renderers/` | 按模型/TF/点云/栅格/路径拆分渲染 |
| `src/features/layers/LayerPanel.tsx`、`layerConfig.ts` | 图层配置和类型约束 |
| `src/features/topics/TopicInspector.tsx` | 话题搜索、消息预览和暂停 |
| `src/features/teleop/useTeleop.ts`、`TeleopPanel.tsx` | 按键状态、安全归零和速度显示 |
| `src/features/video/CameraPanel.tsx` | 模拟相机和播放状态 |
| `src/features/tasks/TaskPanel.tsx`、`src/features/maps/exportDemoMap.ts` | 任务草稿、演示地图导出 |
| `playwright.config.ts`、`tests/workbench.spec.ts` | 浏览器端验收 |
| `README.md`、`docs/architecture.md`、`docs/backend-contract.md`、`THIRD_PARTY_NOTICES.md` | 使用说明、阶段边界和授权记录 |

单元/组件测试与对应模块同目录。按功能职责拆分，避免把整套 UI、模拟器与场景全部写进 `App.tsx`。

## 六、第一次实施顺序

所有任务采用“先写关键行为测试，确认失败，再做最小实现并验证”的顺序。只初始化项目文件，不自动初始化 Git、提交或发布。

- [ ] **任务 1：工程与测试基线。** 建立上述工程配置、样式 token、Vitest/Testing Library/Playwright 和 scripts；先完成应用挂载与布局入口测试。只安装本阶段依赖并锁版本。
- [ ] **任务 2：契约与确定性模拟。** 在 `contracts.ts`、`mockSource.ts`、`demoFixtures.ts` 实现样例设备、话题目录、数据状态及可取消订阅。测试断连、超时、旧会话回调、错误话题和资源清理；`rosMath.test.ts` 覆盖 yaw、TF 和旋转栅格。
- [ ] **任务 3：工作台外壳。** 实现顶部硬件栏、双左栏、右侧折叠栏和话题抽屉。组件测试覆盖 IP/Domain 校验、抽屉焦点、禁用原因，以及损坏 localStorage 的安全回退。
- [ ] **任务 4：场景与图层闭环。** 逐项接入模型、TF、地图、点云、代价层、路径、图像；实现相机模式与属性绑定。验证显隐、尺寸、透明度、话题切换及缺失 TF 的实际显示效果。
- [ ] **任务 5：操作闭环。** 完成遥控、两种位姿草稿、模拟相机、话题 JSON、示例算法选择和地图 JSON 导出。测试所有归零条件、位姿输入同步、消息暂停、下载内容及不触发真实请求。
- [ ] **任务 6：端到端与文档。** 运行完整检查，在真实浏览器中查看场景和多尺寸截图；修复 WebGL、计时器、订阅与 Three 资源生命周期问题，补齐启动说明、已实现/未实现清单和后端契约草案。

## 七、第二、三次需要遵守的接口边界

这部分只写入设计和契约文档，第一次不创建后端服务或空实现。

### 第二次：设备、真实数据和视频

推荐链路：**浏览器 → 同源网关 → 机器人 agent / 受限 rosbridge / 视频网关**。

- **设备发现**由网关执行，扫描管理员允许的本地子网；优先 agent 服务发现，必要时限速探测已约定服务，提供范围、进度、超时与取消。不做任意公网或全端口扫描。手动 IP 同样校验目标，防止 SSRF。
- **发现不等于可监控**：没有 agent 的设备可以显示为“已发现、不可连接”，不能凭 IP 就读取 CPU。Wi-Fi 按钮表达局域网设备发现，不是无线接入点扫描。
- **Domain**由网关选择或启动匹配的 ROS 桥接会话，反馈实际 Domain；切换必须结束旧订阅/会话，不声称改变了所有已运行机器人节点的环境。Domain 不代替认证隔离。
- **硬件**由目标设备 agent 通过 psutil/系统传感器采集整体 CPU、整体内存和可用的 CPU package 温度，明确来源；不能把网关主机指标当作机器人指标。
- **ROS 数据**锁定实际发行版、roslib/rosbridge 组合及消息类型；处理 QoS、静态 TF/地图的持久性、ROS 时间和变换缓存。点云按字段/步长/字节序解析，图像按编码/行步长处理，采用有界队列、限频和必要降采样。
- **URDF**通过受控资源映射加载 `package://` mesh，限制路径和资源大小；缺模型时显示缺失状态。
- **视频**优先复用 go2rtc 将 RTSP 等源转为 WebRTC，按编码兼容性提供 MSE/HLS 降级。凭据和原始 go2rtc 管理 API 留在服务端；不承诺浏览器原生播放 RTSP。
- **安全在此阶段开始**：身份认证、只读角色、HTTPS/WSS、Origin 校验、读操作白名单和限流。不能只靠前端隐藏按钮来实现只读，也不能裸露任意 rosbridge 发布/服务调用能力。

### 第三次：真实任务和控制

- 以 **slam_toolbox 的 2D 建图、Nav2 导航、RTAB-Map 的 3D 建图**作为首批适配目标；具体设备必须满足各自传感器、TF、里程计和启动条件。3D 建图不等于支持三维飞行导航。
- 后端返回实际安装的算法 ID、模式、参数范围、planner/controller 选项、保存产物和不可用原因。新增下拉选项不等于实现算法适配；浏览器不能提交任意 shell/launch 命令。
- 真正的控制经专用接口到 agent 原生 ROS 2 客户端；Nav2 `NavigateToPose` 按 action 管理接受/拒绝、反馈、取消与结果。请求 ID、任务 ID、超时和错误状态可追踪，断线后能查询，而非把“收到请求”显示为成功。
- 初始位姿按实际定位契约提交；建图/定位/导航/遥控互斥或抢占由后端执行。
- 遥控具备控制权租约、机器人限速、命令序号/有效期和**机器人侧独立看门狗**。浏览器发零仅为尽力而为；失联和重连不得自动恢复运动。Twist/TwistStamped 由具体接口声明，不猜测。
- 保存地图区分 2D 栅格、SLAM pose graph、3D 点云/数据库。Nav2 SaveMap 不用作所有 3D 算法的统一保存接口；保存位置受服务端约束，返回校验过的产物而非虚假完成提示。
- 使用仿真和可控 ROS 样例验证成功、失败、取消、断连、缺 TF/传感器等路径；实际硬件另做低速、安全环境验收，并记录控制审计。

## 八、第一次验证与交付标准

拟在 `package.json` 中提供 `dev`、`lint`、`typecheck`、`test:unit`、`build`、`preview`、`test:setup`、`test:e2e`、`check`。其中 `test:e2e` 先构建再运行 Playwright，`check` 串行运行 lint、类型检查、单元/组件测试和端到端测试。

项目创建、生成 lockfile 后执行：

```bash
npm --prefix /home/ww/program/projects/ros_dashborad ci
npm --prefix /home/ww/program/projects/ros_dashborad run test:setup
npm --prefix /home/ww/program/projects/ros_dashborad run check
npm --prefix /home/ww/program/projects/ros_dashborad run dev -- --host 127.0.0.1
```

Playwright 自动管理本机生产预览服务，避免开发热更新 WebSocket 干扰网络隔离检查。验收必须包括：

1. **视觉与布局**：1920×1080、1440×900、1280×720、1024×768 下无页面横向溢出，双左栏职责明确，右栏可收起，中央可用；保存截图并人工检查，不把空 Canvas 当作渲染成功。
2. **交互**：相机、图层、话题切换、位姿拖动、键盘模拟、视频暂停、话题 JSON 与地图下载均产生可见且正确的结果。
3. **安全与真实性**：所有演示数据清楚标记；生产预览中只有同源静态资源访问，没有 LAN 探测、ROS WebSocket、外部视频或机器人控制请求；未知 IP 不显示真机连接成功。
4. **异常与恢复**：无效 IP/Domain、坏配置、类型不匹配、缺 TF、指标过期、断连、WebGL 不可用都有明确状态；归零逻辑及刷新后不恢复控制经过测试。
5. **资源与质量**：关键测试不跳过，lint/typecheck/build/tests 退出码为 0；卸载和重复挂载不泄漏订阅/计时器，不持续累积点云、视频帧或消息历史。
6. **可复现**：README 包含启动方式、演示操作、阶段范围和待真实环境提供的契约字段；实际未执行的检查如实记录。

**当前仅完成只读调研与计划编写；没有安装依赖、修改项目源码或运行应用测试。已执行的配色检查不等同于网页实现或视觉验收。**

## Sources

- [React Three Fiber](https://github.com/pmndrs/react-three-fiber) · [URDF loaders](https://github.com/gkjohnson/urdf-loaders)
- [rosbridge_suite](https://github.com/RobotWebTools/rosbridge_suite) · [roslibjs](https://github.com/RobotWebTools/roslibjs) · [roslib 发布元数据](https://registry.npmjs.org/roslib/latest)
- [ROSboard](https://github.com/dheera/rosboard) · [ROSboard 许可证](https://raw.githubusercontent.com/dheera/rosboard/main/LICENSE)
- [Lichtblick](https://github.com/Lichtblick-Suite/lichtblick) · [Lichtblick 的 ROS 2 连接说明](https://lichtblick-suite.github.io/docs/docs/connecting-to-data/frameworks/ros2/)
- [go2rtc](https://github.com/AlexxIT/go2rtc)
- [ROS 2 Domain ID 官方文档源文件](https://raw.githubusercontent.com/ros2/ros2_documentation/humble/source/Concepts/Intermediate/About-Domain-ID.rst)
- [Nav2 NavigateToPose](https://api.nav2.org/actions/jazzy/navigatetopose.html) · [Nav2 SaveMap](https://api.nav2.org/srvs/jazzy/savemap.html)
- [slam_toolbox](https://github.com/SteveMacenski/slam_toolbox) · [rtabmap_ros](https://github.com/introlab/rtabmap_ros)
