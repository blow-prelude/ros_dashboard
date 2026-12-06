# ROS Console · Go2 / Go2w 仿真实时建图与本地地图加载

> 2026-12-05 · 第二阶段只读接入设计。控制台通过 ROS 2 话题观察仿真建图，地图文件由用户在浏览器中手动打开。

## 1. 交付范围

- 连接 `go2_sim_ws` 的 Go2 或 Go2w 仿真，在核心场景中查看 FAST-LIO2 去畸变点云、移动轨迹和关键 TF。默认开启有界点云累积，能看见机器人经过后留下的成图效果。
- 在核心场景工具栏右上角加入通用的「地图工具」下拉菜单，包含「加载地图」和「保存地图」。保存入口置灰，显示「暂未实现」，本期所有建图、导航、重定位与地图保存写操作仍由外部 ROS 工具执行。
- 「加载地图」打开操作系统文件选择器。用户可单选 `.pcd`、单选 `.pickle`，或同时选择一份同名 PCD 和一份 pickle。单独选择任一格式即可查看。
- 仿真的图层、视角和固定坐标系默认值统一放入 `src/config/go2SimConfig.ts`。通用演示、A2W 建图、A2W 导航沿用各自预设。浏览器本地文件和 A2W 侧车地图拥有各自的入口及数据生命周期。

## 2. 仿真话题与坐标契约

已核对 `go2_sim_ws` 源码快照 `176e9ef`。统一入口 `ros2 launch bringup sim_mapping.launch.py` 默认使用 Go2、`mapping_mode:=lio` 和 `use_sim_time:=true`。Go2w 与 PGO 可通过启动参数切换。两种机型共用 FAST-LIO2 输出，`lidar` 是仿真 LIO 的世界坐标系，`body` 是 LIO 估计的机体系。

| 用途 | 话题及类型 | 帧与显示约定 |
| --- | --- | --- |
| 去畸变点云 | `/fastlio2/world_cloud` · `sensor_msgs/msg/PointCloud2` | 默认开启。FAST-LIO2 输出已配准的单帧点云，默认在 `lidar` 系。按高程着色，按帧滑动累积。 |
| 机体系点云 | `/fastlio2/body_cloud` · `sensor_msgs/msg/PointCloud2` | 可在同一图层切换。按点云时间戳查 `lidar ← body`，以单帧显示。 |
| 移动轨迹 | `/fastlio2/lio_path` · `nav_msgs/msg/Path` | 默认开启，保留 Z。以 `Path.header.frame_id` 为准，消息头时间为零时取最后一个有效位姿的 ROS 时间。有效空路径清空几何。 |
| 关键 TF | `/tf`、`/tf_static` · `tf2_msgs/msg/TFMessage` | 默认显示 `lidar`、`body` 和发布后可用的 `map`。LIO 发布 `lidar → body`，PGO 运行时增发 `map → lidar`。静态 TF 参与图查询，关键帧白名单只约束场景标签和连线。 |
| 仿真时钟 | `/clock` · `rosgraph_msgs/msg/Clock` | 用于识别仿真时间回跳。点云与动态 TF 以 ROS 时间对齐，连接新鲜度以浏览器单调时钟计算。 |

- 默认固定系为 `lidar`，可直接用于 LIO 和 PGO。固定系可切到 `map` 观察 PGO 对齐。仅运行 LIO 时标注「map 未发布」，选中缺失固定系或变换断开时，隐藏依赖该变换的几何并说明缺失帧。
- `lidar` 系的历史点云和 LIO 轨迹保留源坐标。固定系选 `map` 时，对两者统一应用当前有效的 `map ← lidar`，使回环修正后轨迹和累积点云一起移动。当前视图表达 LIO 局部结果的对齐预览，PGO 导出的优化地图可通过文件查看。
- `base_link`、`base`、`go2w_body`、`go2w_lidar` 属于仿真模型链。核心显示只采用 SLAM 的 `lidar`、`body`、`map`，根据实际消息解析关系。ROS 右手系和 Z-up 在 2D、3D 下保持一致。
- FAST-LIO2 在进入 `MAPPING` 后输出点云和轨迹，并检查相应 publisher 是否已有订阅者。频道已发现但尚无消息时显示「等待数据」。使用 `rviz:=false` 时，由网页通过桥建立订阅。Gazebo Mid-360 原始 `/livox/lidar` 是 `CustomMsg`，本次展示使用 FAST-LIO2 的标准输出。

源码位置均相对于 `go2_sim_ws`。启动与命名空间见 `src/bringup/launch/sim_mapping.launch.py` 和 `src/bringup/bringup/slam.py`，默认帧见 `src/bringup/config/lio_sim.yaml`，发布行为见 `src/slam/FASTLIO2_ROS2/fastlio2/src/lio_node.cpp`，PGO 对齐见 `src/slam/FASTLIO2_ROS2/pgo/{config/pgo.yaml,src/pgo_node.cpp}`。

## 3. 控制台接入与兼容

### 实时链路

在运行仿真的主机上部署只读 `foxglove_bridge`，使用与 Gazebo/SLAM 相同的 `ROS_DOMAIN_ID`、RMW 和 DDS 发现设置。桥仅在本机监听，通过控制台同源网关的 `/api/go2-sim/ws` 提供 Foxglove WebSocket/CDR。局域网部署沿用现有网关鉴权与 TLS。仿真联调给桥分配与 A2W 不同的监听端口，并以独立 ROS Domain 与 Gazebo Master 隔离测试会话。

桥的订阅白名单由上表话题组成，client publish、参数写入、服务调用和资产访问能力关闭。浏览器侧继续校验只读握手和频道类型。联调时验证 `/tf_static` 的晚加入重放及各频道 QoS，桥的 DDS 订阅与仿真发布端相容。连接路径与部署参数在控制台侧管理，浏览器表单的 Domain 值只作配置说明。参见 [Foxglove Bridge](https://docs.foxglove.dev/docs/fleet/bridge) 与 [ROS 2 Bridge 参数](https://github.com/foxglove/foxglove-sdk/blob/main/ros/src/foxglove_bridge/README.md)。

### 代码边界

| 位置 | 职责 |
| --- | --- |
| `src/config/go2SimConfig.ts` | 声明 `go2_sim_mapping` 预设。默认 3D、固定系 `lidar`、视角中心为 LIO 原点，点云、轨迹、关键 TF 默认可见。Go2 与 Go2w 共用预设。包含话题选择、累积预算、跟随帧 `body` 及网关入口。 |
| `src/config/presetRegistry.ts`、`src/app/persistence.ts` | 注册仿真预设，将 `lidar` 加入 `FixedFrameId`，用当前预设的选项验证图层与固定系偏好。首次使用填入仿真默认值，原有偏好槽及旧版迁移规则继续生效。 |
| `src/data/` | 在现有 `RobotDataSource` 注入边界选择演示、A2W 或 Go2 仿真连接；复用 Foxglove 握手、CDR 解码和 TF 缓冲。将网关路径、设备标签、话题规则、世界参考帧及断流策略由对应配置传入。A2W 对齐协议、SCAN 路径和侧车地图读取仍在 A2W 专属接入路径。 |
| `src/features/viewport/`、`src/features/layers/` | 复用 Three.js 的实时点云、Path、TF 渲染器。通过预设接收相机、跟随帧、TF 白名单和累积策略，替换当前共享代码中写死的 `camera_init`、A2W 相机和话题条件。图层状态读取数据源的低频摘要。 |
| `src/data/maps/` | 统一处理浏览器文件读取、校验、Worker 解析与本地地图快照。通过数据层公开接口提供导入操作、状态与几何快照。 |

连接管理提供「演示设备」「Unitree A2W 网关」「Go2 / Go2w 仿真网关」。两类网关共享 `mode: 'live'`，连接标识与场景预设独立。显式连接仿真时选中 `go2_sim_mapping`。手动切换显示预设只更新视图，来源与预设不匹配时显示对应连接提示。每次仅一个数据源会话活动，切换连接先释放旧订阅和实时缓冲，再建立新会话。刷新页面可恢复预设，连接须由用户发起。顶栏对仿真显示「仿真 · 只读」，对 A2W 显示「真机 · 只读」。实时会话打开时只开放观察类工具，遥控与任务控制保持只读。

| 用法 | 默认显示 | 地图来源 |
| --- | --- | --- |
| 通用演示 | 既有 Nav2 演示图层和模拟交互 | 演示场景，另可打开浏览器本地地图 |
| A2W 建图 / 导航 | 既有 A2W 点云、关键 TF 和路径，导航仍显示配置的侧车地图 | A2W 导航使用既有 `/api/a2w/map`，另可打开浏览器本地地图 |
| Go2 / Go2w 仿真 | FAST-LIO2 点云、轨迹、关键 TF | 仿真实时点云，另可打开浏览器本地地图 |

### 高频数据与会话状态

- 点云默认按 60 秒窗口和 0.08 m 体素累积，上限 100,000 个体素，每扫描最多抽取 8,000 点。这些数值作为仿真预设初值。将 `world_cloud` 按引用和帧戳增量纳入缓冲，复用 GPU 几何。路径绘制上限 10,000 点，抽样保留首尾。数据帧、TF 历史与文件缓冲均在数据源或渲染 Ref 内，Zustand 只记录低频偏好。
- 上游 `lio_path` 在订阅期间持续增长，每次仍发送完整 ROS 路径。复用现有 CDR 帧大小和原始位姿数量上限，超限时在轨迹图层显示原因，点云和 TF 继续刷新。长会话验收记录路径带宽和主线程耗时，供后续评估桥前限频或抽稀。
- 仿真时钟回跳时清空上一轮动态 TF、点云历史和路径。同一连接上，按新仿真时钟过滤时间戳明显超前的旧帧。FAST-LIO2 进程若在回跳后继续发布同一条累计路径，仅渲染位姿时间最近一次回跳后的连续尾段。桥会话重建时重置实时缓冲并重新订阅静态 TF。临时收不到仿真数据时显示「等待仿真数据」或「数据已过期」，已导入的本地地图仍可查看。

## 4. 地图工具与文件选择

### 入口和交互

1. 在核心视图区现有 `SceneToolbar` 右端增加「地图工具 ▾」。菜单包含「保存地图（暂未实现）」和「加载地图」。保存占位集中到该下拉菜单，移除任务栏的保存按钮和折叠栏对应图标，同步更新 `AGENTS.md` 的入口约定。保存占位无点击处理。
2. 点击「加载地图」时同步打开浏览器原生文件选择器，使用 `<input type="file" multiple accept=".pcd,.pickle">`。清除上次输入值以允许重新选择同一文件。菜单支持键盘操作与 Esc 收起，关闭选择器后焦点回到地图工具。打开选择器时按既有弹窗规则归零并关闭演示键盘遥控。参见 [WHATWG 文件输入规范](https://html.spec.whatwg.org/multipage/input.html#file-upload-state-(type=file))。
3. 选中文件后显示「正在读取地图…」及取消操作。导入成功后在同一核心视图区开启「场景 / 本地地图」切换，并显示本地地图。PCD 按高程着色，层析地图按通行代价着色，可在图层栏分别显隐。导入后相机根据地图范围取景，继续支持 2D/3D、平移和缩放。两个视图各自保留相机状态。
4. 本地地图视图使用文件原始坐标，同名文件一起显示时标注「文件坐标，对齐未验证」。地图导入与实时 TF、导航地图和仿真进程独立。查看本地地图时，实时场景保留订阅和累积器，暂停绘制和选点。返回场景即可看到最新数据。

### 文件选择与替换规则

| 文件选择 | 结果 |
| --- | --- |
| `office.pcd` | 加载一个 PCD 点云图层。 |
| `office.pickle` | 加载一个 PCT 层析图层。 |
| `office.v2.pcd` + `office.v2.PICKLE` | 校验并一次性加载两个图层，选择顺序不限。 |
| `office.pcd` + `office_go2.pickle` | 提示「同时加载时，PCD 和 pickle 的文件名（去掉扩展名后）必须一致」，显示两个选中的名称。 |
| 两份同格式、超过两份、其他扩展名、空文件 | 提示具体失败原因。 |
| 取消选择、取消解析或任一文件格式有误 | 保留最近一次成功加载的地图与当前视图。 |

扩展名匹配忽略大小写。主体取最后一个点之前的非空文件名，做 Unicode NFC 规范化后精确比较并区分大小写。每次以**本次选择**为完整导入批次。成功后整体替换上一批图层，单选成功时只显示这一份文件。不同名的历史文件沿用同一校验规则。

## 5. 文件解析与地图数据

选择器提供的 `File` 在 Web Worker 中解析，由可转移的 `ArrayBuffer` 返回已抽稀几何。原始文件和结果仅保留在本页内存，刷新后重新选择。每次非空提交产生新的导入编号并终止前一个任务，只有当前任务可提交结果。当前地图在校验和解析完成前保持可用。切换实时连接与地图导入彼此独立，页面离开时释放 Worker 和几何缓冲。

| 格式 | 首版支持与校验 |
| --- | --- |
| PCD | 支持 PCD 0.7 的 `DATA ascii`、`binary`、`binary_compressed`（LZF）。校验头部、字段步长、点数和有效载荷，必需字段为标量 `x`、`y`、`z`，可读取标量 `intensity`。剔除非有限坐标，有效点为空时显示错误。`VIEWPOINT` 作为采集视点元数据，点位按文件坐标解释。 |
| pickle | 支持当前 PCT 导出的 Python pickle protocol 5、文件内 NumPy 数值数组，兼容生产文件使用的 NumPy 1.x / 2.x 模块名。解析器将受支持的结构解释为数据，NumPy 数组和标量使用固定解码规则。禁止执行 pickle 中引用的对象或回调。校验字典键、浮点 dtype、字节序、维度、缓冲长度和有限中心坐标，拒绝任意 Python 对象和外部缓冲。 |

单文件上限初值为 PCD 256 MiB、pickle 64 MiB，PCD 解压结果上限 256 MiB，每层渲染上限 300,000 点。这些限制放在共享地图导入配置。大 PCD 分段读取，压缩数据边界在分配缓冲前验证。文件超限时在加载状态中显示具体上限。格式依据见 [PCL PCD 规范](https://pointclouds.org/documentation/tutorials/pcd_file_format.html) 和 [Python pickle 文档](https://docs.python.org/3/library/pickle.html)。

PCT 层析数据的核心字段为 `data[C,S,X,Y]`、`center[2]`、`resolution`，附带 `slice_h0` 和 `slice_dh`。分辨率须为有限正数。从 `data[3]` 读地面高程、从 `data[0]` 读通行代价。抽样只保留高程大于 `-99` 且高程、代价均为有限数值的网格。XY 按 PCT 导出惯例计算，`x = (i - floor(X/2)) × resolution + center[0]`，Y 同理。输出保留 Z、代价标量和各切片范围，按有效切片分配抽样预算。

两种格式均输出数据层可直接交给点云渲染器的类型化缓冲。来源为「本地文件」，坐标标识为本地视图使用的 `local_map`，不进入 ROS TF 树、ROS 话题列表或 A2W 侧车资源命名空间。Go2 仿真的样本 PCD 来自 `src/bringup/maps/*/map.pcd`，已核对为二进制 XYZI。PCT 契约依照 `unitree_A2w_nav` 的 `src/pct_planner/tomography/scripts/tomography.py` 导出逻辑及两个 protocol 5 样本核对，Go2 仿真工作区已有的目录命名无需调整。

## 6. 实施验收

| 检查项 | 通过条件 |
| --- | --- |
| Go2 + LIO | 以 `model:=go2 mapping_mode:=lio rviz:=false` 启动。操控仿真运动后，浏览器在 `lidar` 固定系显示持续增长的局部成图、三维轨迹和 `lidar → body`。无 PGO 时正确提示 `map` 未发布。 |
| Go2w + PGO | 以 `model:=go2w mapping_mode:=pgo rviz:=false` 启动。选择 `map` 时可看到 `map → lidar → body`，回环修正后轨迹与累积点云同步对齐。两种机型都可切换到机体系点云并核对姿态。 |
| 时间与连接 | 晚接入仍可解析已发布的静态 TF。覆盖暂停、仿真时间回跳、桥断线、重连和切换 A2W。等待期间显示实际状态，源切换后画面没有上一个会话残留。 |
| 单文件与同名双选 | 用仿真导出的 PCD 和 PCT 格式样本分别验证单选。用同名测试副本验证双选、两层显隐和返回实时场景。验证异名、同格式双选、损坏、超限及解析取消时保留上一批地图。 |
| 任务范围与兼容 | 将 `src/app/workbench.test.tsx` 的保存入口断言更新为工具栏中的唯一置灰占位。导入文件不产生 HTTP 上传、ROS 写入或侧车请求。演示偏好、A2W 建图以及 A2W 导航侧车图层可按原流程使用。 |
| 体验与工程检查 | 记录持续建图 30 分钟时的路径数据量、可见点数与 GPU 缓冲，确认渲染与缓冲保持有界。真实浏览器检查 `1920×1080`、`1440×900` 无横向溢出和未捕获报错，菜单位于 3D 标签及 Canvas 上方。通过 `npm run check`。 |

当前文档核对了启动参数、发布端、现有控制台接入点与地图样本。上表是实现后的验收条件，Gazebo、只读网关与浏览器的端到端联调随实现验证。
