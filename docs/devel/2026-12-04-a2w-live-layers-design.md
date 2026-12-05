# ROS 2 网页工作台 · Unitree A2W 真机核心图层接入设计方案

- **日期**：2026-12-04
- **修订**：2026-12-04（按评审意见）：① 离线地图固定存放目录，由侧车启动参数指定地图，前端不做地图浏览/选择；② 建图期 `base` 直接标注“未发布”，不补外参；③ 移动路径只认 `/path`，未发布则不显示，不再由里程计前端拼轨迹。
- **修订**（2026-12-05）：默认改用控制台本地离线地图，双方校验原始地图文件后才启动受校验的导航。保留可显式启用的 SSH 地图转发。见[第十节](#十控制台本地离线地图与导航启动契约)。
- **评审状态**：已完成源码核对与离线地图验证，现场接入有前置条件。见[实施评审与联调门槛](#九实施评审与联调门槛)。
- **阶段定位**：第二阶段核心可视化先行——接入局域网 Unitree A2-W / A2-W Pro（`unitree_A2w_nav`）建图与三维导航真实图层
- **关联仓库**：
  - 前端工作台：`/home/ww/program/projects/ros_dashborad`
  - 机器狗导航栈：`/home/ww/program/projects/unitree_A2w_nav`
- **上游依据**：
  - 总体方案：[ros2-workbench-plan-v2.md](./ros2-workbench-plan-v2.md)
  - 一期前端设计：[2026-11-22-phase1-workbench-design.md](./2026-11-22-phase1-workbench-design.md)
  - 对接契约草稿：[backend-contract-template.md](../backend-contract-template.md)

---

## 一、设计目标与范围边界

本方案面向局域网运行的 **Unitree A2-W / A2-W Pro** 真机工程（`unitree_A2w_nav`），打通网页工作台的真实三维核心显示链路，使网页在**建图**与**导航**两个阶段能准确、流畅地渲染现场感知、地图、规划轨迹与关键 TF 坐标系，并将这套机器狗专属配置作为**独立特例预设**与通用默认配置完全解耦。

### 1. 本次范围（In Scope vs Out of Scope）

| 本次纳入设计（In Scope） | 本次明确不做（Out of Scope） |
|---|---|
| 建图期图层：**FAST-LIO 去畸变点云**、**移动轨迹路径** | 视频画中画（PiP）真实相机拉流 |
| 导航期图层：**离线 `.pcd` 点云地图**、**`.pickle` 层析地图**、**PCT 全局路径**、**SCAN 局部路径** | 键盘遥控下发与 `twist_mux` 控制租约 |
| 关键 TF 实时渲染：**`map`、`camera_init`、`body`、`base`**（6-DoF 三维刚体变换 + 缺失帧告警） | 机器狗 URDF / Mesh 三维模型加载（该预设默认关闭模型图层） |
| **独立特例配置文件**（`src/config/unitreeA2wConfig.ts`），不污染默认预设 | 网页端远程启停 `map_start.sh` / `nav_start.sh` 或保存地图写操作 |
| 高频二进制数据接入（`foxglove_bridge` + 静态地图轻量 HTTP 读取），复用渲染缓冲并测量帧耗时 | 占据栅格 `/map`（2D Nav2）及二维代价地图的额外拓展 |

> **脚本名称核对说明**：`unitree_A2w_nav` 两个核对版本的机器人端入口均为 **`nav_start.sh`**（启动 `a2_pct_nav.launch.py`），操作端入口为 **`run3d.sh`**。两棵 Git 树均未包含 `start_nav3d.sh`，现场若使用该文件，联调时核对它调用的入口及传入参数。

---

## 二、`unitree_A2w_nav` 源码现状核查与关键技术发现

以下结论来自 `unitree_A2w_nav` 的启动脚本、Launch、C++/Python 源码与 RViz 配置。

### 1. 建图期（`map_start.sh` -> `tools/mapping_session.py`）
- **去畸变点云有两个可选坐标系**：
  - `/fast_lio/cloud_registered`（`sensor_msgs/msg/PointCloud2`，`frame_id: "camera_init"`，约 10 Hz）：已配准到里程计世界系的去畸变单帧点云（PGO 模式下为降采样特征云，`--no-pgo` 下开启 `dense_publish_en:=true`）。
  - `/fast_lio/cloud_registered_body`（`sensor_msgs/msg/PointCloud2`，`frame_id: "body"`，约 10 Hz）：雷达/IMU 机体系下的**全分辨率去畸变单帧点云**。
  - **注意**：为节省机载算力与无线带宽，PGO 建图模式显式设置了 `publish.map_en:=false`（不发布累积 `/Laser_map`）。RViz（`map_bag_viz.rviz`）是通过客户端侧 `Decay Time` 滑动累积单帧 `/fast_lio/cloud_registered` 来预览成图效果的，前端点云图层需同样支持可选的客户端环状缓冲累积。
- **移动路径话题 `/path` 默认未发布**：
  - `mapping_session.py` 加载的 `config/a2_jt128_nav.yaml` 中设置了 **`publish.path_en: false`**，启动参数未覆盖；因此 `map_start.sh` 默认不发布 FAST-LIO 的 `/path`（`nav_msgs/msg/Path`，`frame_id: "camera_init"`，每 10 帧追加一个位姿）。
  - **约定**：前端移动路径图层只订阅 `/path`，收到有效路径才绘制。FAST-LIO 会创建 `/path` publisher，即使 `path_en=false` 也可能发现频道。频道存在但未收到消息时显示 `无数据：/path`。需要轨迹时，在机器人端通过 FAST-LIO 启动参数或实际安装目录中的 YAML 启用 `publish.path_en`，重启建图节点后生效。

### 2. 导航期（`nav_start.sh` -> `a2_pct_nav.launch.py`）的离线地图体量与通道差异
- **离线 `.pcd` 默认不走 ROS 话题，且单文件可达 200 MB+**：
  - 仓库样本 `maps/indoor_scene9.pcd` 约 **237 MiB**，`data/tomogram/indoor_scene9_go2.pickle` 约 **22 MiB**。
  - `main` 分支的 `a2_pct_nav.launch.py` **不加载也不发布原始 `.pcd`**；即便是 `localizer` 重定位分支，`localizer.yaml` 也默认 `publish_map_cloud: false`（避免数百万点 `PointCloud2` 占用 DDS 传输带宽并挤占 `scan_planner` 实时算力）。
- **`.pickle` 层析地图有两种获取途径**：
  1. **ROS 锁存话题**：`pct_plan`（`plan.py`）加载 `.pickle` 后，用 `TRANSIENT_LOCAL` QoS 在 `map` 系发布两个 `PointCloud2`：
     - `/tomogram`：过滤同层重叠后的多层可通行表面点云，`intensity` 通道存导航通行代价（`traversability`）；
     - `/global_points`：由层析图所有有效高程网格重建的类 PCD 地形表面点云，`intensity = z`。
     - *注：地图加载完成时先发布一次，随后最多约 20 秒内等待订阅者并再发布一次。晚加入须逐跳检验 `TRANSIENT_LOCAL` 和重放行为。*
  2. **仓库已有的文件抽稀逻辑（`tools/lan_map_viewer.py`）**：普通二进制 PCD 可用 `np.memmap`，压缩 PCD 走 LZF 解压。可信 `.pickle` 使用受限 `TomogramUnpickler`，样本按切片组织。两类地图均可输出 `<f4 [x, y, z, scalar]`，30 万点的载荷为 `4.8 MB`。

### 3. PCT 全局路径与 SCAN 局部路径的消息类型及三维特性不同
- **PCT 全局路径**：
  - `/pct_path`（`nav_msgs/msg/Path`，`frame_id: "camera_init"`，`TRANSIENT_LOCAL`，由 `pct_path_mission` 转换发布）及 `/pct_path_raw`（`frame_id: "map"`）。
  - **空路径抢占语义**：每次重新选点触发新任务时，`pct_path_mission` 会先发布一条 `poses: []` 的空 `Path` 以清除旧全局路线；前端收到空 `poses` 必须立即清空旧轨迹几何体，而非当作“无数据”保留残影。
- **SCAN 局部路径（并非 `nav_msgs/msg/Path`）**：
  - `scan_planner_node` 成功生成局部轨迹后，在有订阅者时向 **`/local_planner/optimal_path`**（`visualization_msgs/msg/Marker`，`frame_id: "camera_init"`）先发 `SPHERE_LIST`，随后发 `id + 1000` 的 **`LINE_STRIP`**（含按本条轨迹速度范围归一化的红黄 `colors[]`）。测试应等待合法规划事件，并确认链路传到了折线帧。
- **三维 Z 高度不可拍平**：
  - 一期 `PathRenderer` 为防 2D 地面闪烁，将所有路径点硬编码拍平到了 `z = LAYER_Z_OFFSETS.globalPath (0.035 m)`。但 A2W 跨楼梯、斜坡导航与三维建图轨迹均携带真实三维高程 `z`，拍平会导致爬楼路径陷入地下或悬空错位。

### 4. TF 树结构、父子方向反转与 6-DoF 姿态
不同运行模式下 TF 树存在以下差异：

| 运行模式 | `/tf` 动态变换 | `/tf_static` 静态变换 | 关键帧缺失情况 |
|---|---|---|---|
| **建图（默认 PGO）** | `map -> camera_init` (`pgo_node`)<br>`camera_init -> body` (`fastlio_mapping`) | *无*（`mapping_session.py` 未启动 `body_to_base_tf`） | `base` 未由狗端广播 |
| **建图（`--no-pgo`）** | `camera_init -> body` (`fastlio_mapping`) | *无* | `map`、`base` 未由狗端广播 |
| **导航（`main` 静态对齐）** | `camera_init -> body` (`fastlio_mapping`)<br>`camera_init -> scan_sliding_map` | **`camera_init -> map`** (`pct_path_mission`)<br>`body -> base` (`[-0.30, 0, -0.27]`) | 四帧齐全（注意 `camera_init` 是 `map` 的父节点） |
| **导航（`localizer` 分支）** | 有效定位期间发布 **`map -> camera_init`** (`localizer_node`)<br>`camera_init -> body` (`fastlio_mapping`) | `body -> base` (`[-0.30, 0, -0.27]`) | 定位有效时四帧连通。待定位或定位丢失时，地图系与里程计系之间的叠加应隐藏 |

- **关键结论**：
  1. `map` 与 `camera_init` 的父子方向在建图/重定位（`map -> camera_init`）与静态导航（`camera_init -> map`）之间**相反**，TF 解析必须保持**无向图双向求逆**，使得无论 `Fixed Frame` 选 `map` 还是 `camera_init` 都能正确对齐。
  2. **建图期 `base` 不存在**：建图会话只启动雷达桥、FAST-LIO 与 PGO，没有 `body -> base` 静态 TF。前端按实情标注 `base 未发布`，不在前端补外参、不推测位置。
  3. 机器狗上下坡/爬楼时 `body` 存在显著俯仰（pitch）与横滚（roll），一期 `rosMath.ts` 仅含平面 `yawRad` 的 `Transform2D` 会导致机体系点云（`/fast_lio/cloud_registered_body`）和 `body -> base` 外参在倾斜时算错三维位置，必须升级为 **SE(3) 四元数三维刚体变换**。

---

## 三、通信与接入架构设计

《真机对接契约模板》选择了 **网关模式、Humble / Cyclone DDS、`foxglove_bridge`**。网页通过网关同源的 WSS 与 HTTPS 分别接收实时数据和静态地图，`LiveRobotDataSource` 封装两类通道。上游桥部署位置和热点连通性以现场实测为准。

```mermaid
flowchart LR
    subgraph Dog["机器狗 (ROS_DOMAIN_ID=28)"]
        ROS["A2W ROS 2 节点栈<br/>(map_start.sh / nav_start.sh)"]
        FB["foxglove_bridge<br/>(WS :8765 · CDR 二进制)"]
        FS[("狗端原始地图<br/>maps/ 与 data/tomogram/")]
        VERIFY["狗端地图校验与导航启动入口"]
        REMOTE["狗端地图侧车<br/>仅 SSH 地图模式启用"]

        ROS -->|/tf, /tf_static, 点云, Odometry, Path, Marker| FB
        FS -->|原始文件 SHA-256| VERIFY
        FS -.-> REMOTE
    end

    subgraph Console["控制台项目与网关"]
        LOCAL[("data/a2w/maps/ 与 data/a2w/tomogram/")]
        MS["地图侧车 (默认本地模式)"]
        PROXY["同源地图 API"]
        LOCAL --> MS
        MS --> PROXY
        MS <-->|SSH 交换地图契约 JSON| VERIFY
        REMOTE -.->|显式启用 SSH 地图转发| PROXY
    end

    subgraph Web["前端浏览器"]
        LDS["LiveRobotDataSource<br/>(CDR 解码 + TF 历史 + 地图缓存)"]
        STORE["uiStore (低频图层配置 / A2W 特例预设)"]
        R3F["Three.js / R3F 场景渲染器<br/>(Ref + useFrame + 复用缓冲)"]

        FB == "经鉴权网关 WSS (CDR)" ==> LDS
        PROXY == "HTTPS GET (Float32 XYZS)" ==> LDS
        LDS -->|高频 Ref / 版本号| R3F
        LDS -->|1Hz 话题状态摘要| STORE
        STORE -->|显隐/配色/尺寸/FixedFrame| R3F
    end
```

### 1. 网关到机器狗的两种上游链路

- **首选，网关转发狗端只读数据**。Foxglove Bridge 在机器人端订阅脚本实际所在的 ROS Domain（默认 `28`）。地图侧车默认运行于控制台，使用校验通过的本地副本。网关反代两路服务并统一鉴权。这条链路绕开现有 RViz TCP 中继的话题和 QoS 限制，须实测网关可访问配置的上游端点。
- **备选，网关订阅操作端 ROS 域**。当确实需要复用现有 `ros_tcp_bridge` 时，Foxglove Bridge 必须加入 TCP 客户端重新发布消息的同一 Domain。`run3d.sh` 默认 `42`，对接模板登记的现场常用值为 `41`，以实际进程设置为准。按[评审中的 TCP 中继问题](#2-p1-现有-tcp-中继不满足全部图层契约)验证后方可启用。实时 ROS 链路的选型与地图源模式独立。
- 浏览器选择的是经网关授权的设备与数据入口。Domain 由后端 ROS 进程决定，前端表单值无法改变一个已运行的 Bridge 的 DDS 域。

### 2. 离线 `.pcd` 与 `.pickle` 地图加载策略（固定目录 + 参数指定）

**地图存放与指定约定**：
- 狗端 PCD 位于 `$WS/maps/<name>.pcd`，层析图位于 `$WS/data/tomogram/<name>.pickle`。默认本地模式从控制台项目的 `data/a2w/maps/` 和 `data/a2w/tomogram/` 读取同名副本。
- 地图对由部署参数 `--pcd` 和 `--tomogram` 指定，只接受不带扩展名的名称。本地模式要求两份原始文件通过双端校验，契约导航也要求完整地图对。旧版侧车仍可单独发布其中一项用于查看。
- 前端**不提供地图浏览、搜索或切换**，只读取侧车当前指定的那张地图；换图即重启侧车并传入新参数，前端刷新图层即可。

1. **离线 `.pcd` 图层**：
   - **主选（HTTP 二进制抽稀流）**：前端先请求 `GET /api/a2w/map` 获取侧车指定的地图名与元数据，再通过 `GET /api/a2w/map/pcd` 拉取小端序 `Float32`（`[x, y, z, scalar]`，30 万点约 `4.8 MB`），上传至 GPU 静态缓冲。原始 PCD 由侧车读取。
   - **未指定或侧车未启动**：图层显示 `未指定 PCD 地图（侧车启动参数 --pcd）` 或 `地图服务未连接`，不绘制任何内容。可手动把话题切到 `/localizer/map_cloud`（重定位分支开启地图发布时）作为备选。
2. **`.pickle` 层析地图图层**：
   - **主选 A（HTTP 切片模式）**：通过 `GET /api/a2w/map/tomogram` 拉取 `[x, y, z, cost]` 与各切片高度区间元数据，支持在图层属性面板中**按楼层/台阶切片筛选查看**。
   - **备选（ROS `/tomogram`）**：显式切换至 `pct_plan` 发布的 `/tomogram`（`sensor_msgs/msg/PointCloud2`，`XYZI` 中 `I` 即通行代价）。该来源由导航配置决定，逐跳验证晚加入接收后才可用，无切片筛选。
   - 图层明确显示当前来源。ROS 模式的 `PointCloud2` 未携带地图名，界面显示 `导航地图名未验证`。有可信部署元数据时才比较侧车地图与 `nav_start.sh -t`，匹配关系及版本由部署记录或网关提供。

---

## 四、特例配置文件隔离设计

遵循 `AGENTS.md` **“配置集中，拒绝硬编码”** 原则，以及用户 **“作为特例单独放在一个配置文件里，与默认预设不同”** 的要求，不在 `workbenchConfig.ts` 或组件内写 `if (isA2w)` 分支，而是引入轻量**场景预设配置表（Scene Preset Profile）**。

### 1. 目录与文件划分

```text
src/config/
├── workbenchConfig.ts       # 保持原有通用 ROS 2 (Nav2) 默认预设不变
├── themeConfig.ts           # 统一色板（补充层析代价渐变与轨迹色值 token）
├── presetRegistry.ts        # 预设注册表接口（ScenePresetProfile 类型与枚举）
└── unitreeA2wConfig.ts      # 【新增】Unitree A2W 专属特例配置文件（建图 + 导航）
```

### 2. `src/config/unitreeA2wConfig.ts` 核心配置结构

特例配置文件纯声明式定义以下内容（零业务逻辑）：

1. **连接与环境默认值（`A2W_CONNECTION_DEFAULTS`）**：
   - `defaultRobotIp: '192.168.123.164'`
   - `foxglovePort: 8765`
   - `mapSidecarPort: 8767`
   - `robotDomainId: 28`（网关常用域提示 `41` / `42`）
   - `rosBridge: 'foxglove_bridge'`
2. **视口与网格覆盖（`A2W_VIEWPORT_CONFIG`）**：
   - `sceneCenter: [0, 0, 0]`（覆盖默认演示仓库的 `[11, 8, 0]`，因为真机 `map` 与 `camera_init` 均以起点 `(0, 0, 0)` 附近为中心）
   - `showDemoWarehouseObstacles: false`（严禁在真机点云中渲染一期虚拟货架与围墙）
   - `perspective3d: { position: [-8, -8, 7], target: [0, 0, 0.3] }`
   - `orthographic2d: { position: [0, 0, 30], target: [0, 0, 0], defaultZoom: 28 }`
3. **坐标系与关键 TF 规格（`A2W_TF_CONFIG`）**：
   - `fixedFrameOptions`: `['map', 'camera_init', 'body', 'base']`（建图默认 `camera_init`，便于直接覆盖 PGO 和 `--no-pgo`；需要观察回环纠偏时切到 `map`。导航默认 `map`，等待对齐时可切到 `camera_init`）
   - `keyFramesWhitelist`: `['map', 'camera_init', 'body', 'base']`（默认只渲染并标注这 4 个核心坐标系，过滤可能残留的 20+ 个腿部关节帧，避免遮挡点云）
   - `missingFrameNotes`: `{ base: 'base 未发布（建图期不启动 body→base）', map: 'map 未发布（--no-pgo 纯里程计模式）' }`（仅作状态说明文案，不提供任何外参补全）
4. **两套子模式图层预设（支持一键切换 `A2W · 3D 建图` / `A2W · 3D 导航`）**：

#### （1）`a2w_mapping`（适配 `map_start.sh` 建图期）

| 图层 ID | `kind` | 名称 | 默认显隐 | 绑定源 / 话题 | 关键默认属性 |
|---|---|---|---|---|---|
| `robot_model` | `robot_model` | 机器人模型 | **`false`** | — | 按需求不加载模型 |
| `tf` | `tf` | 关键 TF 坐标系 | **`true`** | `/tf` + `/tf_static` | 白名单 `map, camera_init, body, base`；`axisLength: 0.8m`；显示名称与父子连线 |
| `a2w_lio_cloud` | `pointcloud` | FAST-LIO 去畸变点云 | **`true`** | 主：`/fast_lio/cloud_registered`<br>备：`/fast_lio/cloud_registered_body`（链路提供时） | `colorMode: 'axis_z'`（高程彩虹/渐变）；`pointSize: 2.0`；`decaySec` 默认 `0s`。`camera_init` 源可选有界体素累积预览，`body` 源首版只绘制单帧 |
| `a2w_lio_traj` | `path` | 建图移动路径 | **`true`** | `/path`（仅此一个，无备选） | `preserveZ: true`；颜色 `#28dc5a`（亮绿）；`lineWidth: 3.0`；未收到有效路径时显示 `无数据：/path` |

#### （2）`a2w_navigation`（适配 `nav_start.sh` / `run3d.sh` 导航期）

| 图层 ID | `kind` | 名称 | 默认显隐 | 绑定源 / 话题 | 关键默认属性 |
|---|---|---|---|---|---|
| `robot_model` | `robot_model` | 机器人模型 | **`false`** | — | 按需求不加载模型 |
| `tf` | `tf` | 关键 TF 坐标系 | **`true`** | `/tf` + `/tf_static` | 白名单 `map, camera_init, body, base`；`axisLength: 0.7m`；显示名称标签 |
| `a2w_offline_pcd` | `pointcloud` | 离线 PCD 点云地图 | **`true`** | 主：`asset://pcd`（侧车 `--pcd` 指定的固定目录地图）<br>备：`/localizer/map_cloud` | `frameId: 'map'`；`colorMode: 'axis_z'`（备选 `'intensity'`）；`pointSize: 1.8`；`opacity: 0.35`（半透明背景防遮挡路径） |
| `a2w_tomogram` | `pointcloud` | Pickle 层析地图 | **`true`** | 主：`asset://tomogram`（侧车 `--tomogram` 指定，含切片信息）<br>备：`/tomogram`（ROS 锁存） | `frameId: 'map'`；`colorMode: 'traversability'`（低代价青紫 → 高代价橙红）；`pointSize: 3.0`；`opacity: 0.75`；文件源支持切片下拉筛选 |
| `a2w_pct_path` | `path` | PCT 全局规划路径 | **`true`** | `/pct_path`；`/pct_path_raw` 仅供显式切换诊断 | `preserveZ: true`；`zBias: 0.03`；颜色 `#eb5fe6`（品红，对齐 `scan_a2.rviz`）；`lineWidth: 3.5`；显示方向箭头。空路径清除绘制结果 |
| `a2w_scan_path` | `path` | SCAN 局部避障路径 | **`true`** | `/local_planner/optimal_path`（`Marker` `LINE_STRIP`） | `preserveZ: true`；`zBias: 0.05`；`colorMode: 'vertex_color'`（保留速度红黄渐变，或纯色 `#22b58b`）；`lineWidth: 3.0` |
| `a2w_live_scan` | `pointcloud` | 实时配准点云（对齐校验） | **`false`**（按需勾选） | `/fast_lio/cloud_registered` | `colorMode: 'flat'`（浅灰 `#b4c2cc`）；`opacity: 0.45`；方便核对定位与离线地图是否重合 |

### 3. 界面预设切换交互
- 在左侧 `LayerPanel` 顶部（搜索框上方）增加紧凑的**“配置预设”下拉框**：
  - `通用默认预设 (Nav2)`（对应 `workbenchConfig.ts`，保持一期默认体验与全部单测兼容）
  - `Unitree A2W · 建图预设`（加载 `unitreeA2wConfig.ts` 的 `a2w_mapping`）
  - `Unitree A2W · 导航预设`（加载 `unitreeA2wConfig.ts` 的 `a2w_navigation`）
- **持久化隔离**：`persistence.ts` 将图层与固定系偏好按 `presetId` 分槽保存，旧版 `layers` 与 `fixedFrame` 迁入通用槽。预设只选择显示配置。连接来源与授权由用户显式选择，刷新后不根据持久化的预设自动连狗。

---

## 五、数据契约与 6-DoF TF 引擎升级设计

Foxglove WebSocket、CDR 反序列化与地图传输封装在 `src/data/`，向上暴露类型化读取与订阅接口。高频帧通过引用或订阅交给渲染器。频道发现、当前图层状态和连接状态用独立的低频通知触发界面刷新。

### 1. 核心类型契约扩展（`src/data/contracts.ts`）

1. **放宽 `FixedFrameId` 为受配置约束的字符串联合**：
   ```ts
   export type FixedFrameId = 'map' | 'odom' | 'base_link' | 'camera_init' | 'body' | 'base';
   ```
2. **升级 `TfEdge` 为完整 6-DoF 刚体变换**。一期的平面 TF 在数据源边界转为相同格式。
   ```ts
   export interface Transform3D {
     translation: readonly [number, number, number]; // [x, y, z] in meters
     rotation: Quaternion;                           // normalized unit quaternion {x, y, z, w}
   }

   export interface TfEdge {
     parentFrame: string;
     childFrame: string;
     translation: readonly [number, number, number];
     rotation: Quaternion;
     isStatic: boolean;
     stampNs: bigint;      // ROS 消息时间，供动态 TF 查找
     receivedAtMs: number; // 本机单调时间，供接收状态展示
   }
   ```
3. **升级 `PointCloudData` 支持标量通道（高程/反射强度/通行代价）与切片索引**：
   ```ts
   export interface TomogramSliceMeta {
     index: number;
     start: number;
     count: number;
     heightRange: readonly [number, number];
   }

   export interface PointCloudData {
     frameId: string;
     pointCount: number;
     /** Packed [x0, y0, z0, x1, y1, z1, ...] */
     positions: Float32Array;
     /** Optional per-point scalar [s0, s1, ...] (intensity or traversability cost) */
     scalars?: Float32Array;
     scalarRange?: readonly [number, number];
     slices?: readonly TomogramSliceMeta[];
     /** Monotonic sequence number for zero-React-rerender GPU buffer updates */
     seq: number;
     stampNs?: bigint; // ROS 采集时间，静态地图无此字段
   }
   ```
4. **解耦多实例 `PathLayerConfig` 与三维 `PathData`**：
   - 将原 `PathLayerConfig` 中硬绑定的 `showLocalPath` 拆解为独立的多个 `path` 图层实例（同时保留向后兼容默认值）；增加 `preserveZ: boolean`、`color: string`、`useVertexColor?: boolean`、`showArrows?: boolean`。
   - `PathData` 增加 `seq: number` 与可选顶点颜色 `colors?: Float32Array`（RGB `[r0,g0,b0,...]`，用于渲染 SCAN 局部路径的速度渐变色）。

### 2. 三维 SE(3) 无向 TF 树求解（`src/features/viewport/rosMath.ts`）

新增纯数学函数（全部配套确定性单元测试）：
- `composeTransform3D(a: Transform3D, b: Transform3D): Transform3D`：$T_{ac} = (R_a t_b + t_a,\; q_a \otimes q_b)$（结果四元数归一化）。
- `invertTransform3D(t: Transform3D): Transform3D`：$T^{-1} = (-R^T t,\; q^*)$。
- `resolveTfTransform3D(edges: readonly TfEdge[], targetFrame: string, sourceFrame: string)`：
  - 在 `/tf` + `/tf_static` 合并构成的无向图上执行 BFS；
  - 无论狗端发布的是 `map -> camera_init`（PGO / Localizer）还是 `camera_init -> map`（`main` 静态导航），都能精确求出 $T_{\text{fixedFrame} \leftarrow \text{sourceFrame}}$；
  - 动态边以 ROS 时间保存有界历史，按消息时间查找 `body` 机体变换。显示超时用本机单调时间统计。`map` 对齐的新鲜度按运行模式判定，Localizer 分支参考其对齐状态和有效期。
  - 静态边按 TF 帧关系保存到当前机器人会话结束。重连、上游换代或 ROS 时间倒退时清除对应数据。对同时出现的反向边、重复父节点或环路报告冲突，暂停受影响图层，等当前有效拓扑确认后恢复。

### 3. `LiveRobotDataSource` 模块拆分（`src/data/live/`）

为保持单文件职责清晰，将真机数据源拆分为 4 个内聚子模块：
- `foxgloveClient.ts`：按现场固定的 Bridge 版本校验协商的 WebSocket 子协议、频道和编码，以录制的握手与 CDR 样本验证客户端。管理退避重连、频道增删及订阅需求。可见图层、话题检查器与必要 TF 共用订阅计数，最后一个消费者退出后释放高频订阅。
- `rosDecoders.ts`（**外部边界严格校验层**）：
  - `decodeTfMessage`：校验四元数模长（非有限值或模长接近 0 的非法帧直接丢弃并计数告警），归一化后写入 `TfTreeBuffer`；
  - `decodePointCloud2`：校验尺寸上限、`width/height`、`point_step/row_step`、字段偏移及类型、计数和实际数据长度。按行处理填充，按 `is_bigendian` 解读字段或明确报告不支持，过滤 `NaN/Inf` 坐标。收帧前检查有效载荷上限，避免在检查前按消息声明分配内存。
  - `decodePath`：解析 `nav_msgs/msg/Path`（保留 `poses.length === 0` 的清空语义）；
  - `decodeMarkerPath`：对 `/local_planner/optimal_path` 只采用 `LINE_STRIP=4`，采用 `header.frame_id`、`pose` 与 `points[]`，颜色长度匹配时保留顶点色。`SPHERE_LIST=7` 跳过。空线、适用的删除消息或会话失效清除几何体。
  - 移动路径只走 `decodePath` 订阅 `/path`，**不实现**里程计累积轨迹；话题无发布者即图层无数据。
- `mapAssetClient.ts`：经网关请求地图清单及其二进制文件，校验版本、点数上限、`byteLength === count * 16` 和切片范围。地图按设备与清单版本缓存，重连或手动刷新重新读取清单。切换设备、请求被取消或会话已失效时，旧响应不得覆盖当前地图。
- `liveSource.ts`：组合上述模块实现 `RobotDataSource` 接口，与 `MockRobotDataSource` 可在连接弹窗中随时切换。

---

## 六、核心三维渲染器改造设计

### 1. `RobotViewport.tsx`：多实例图层与坐标系对齐
- **移除单实例限制**：将 `layers.find(...)` 改为 `layers.filter(...)`，按 `layer.id` 循环渲染所有可见的 `pointcloud` 图层与 `path` 图层。
- **图层级 TF 挂载（`<TfFrameAnchor>`）**。每个图层只执行一次源到固定系的变换，真机图层不得再继承一期 `base_link` 根容器变换。
  - 每个点云图层（如 `body` 系的 `/fast_lio/cloud_registered_body`、`camera_init` 系的实时点云、`map` 系的离线 PCD/层析图）和每个路径图层（`camera_init` 系的 `/pct_path`、`map` 系的 `/pct_path_raw`）外层包裹一个轻量 `<TfFrameAnchor sourceFrame={data.frameId} fixedFrame={fixedFrame}>`。
  - 在 `useFrame` 中直接读取 `TfTreeBuffer` 计算 $T_{\text{fixedFrame} \leftarrow \text{sourceFrame}}$，更新 Three.js `Group` 的 `position` 与 `quaternion`：
    - 若 TF 连通：GPU 自动完成刚体变换（无需在 CPU 里每帧重算 30 万个点的世界坐标，PGO 回环纠偏 `map -> camera_init` 更新时整幅点云与轨迹瞬时对齐！）；
    - 若 TF 缺失（`!tfResult.ok`）：**立即隐藏该 `Group`**（绝不静默画在原点 `(0,0,0)`），并在 `LayerPanel` 对应图层行点亮红色告警图标说明具体缺失的边（如 `缺少 TF 变换：map → camera_init`）。
- **真机环境纯净场景**：当使用真机数据源或 A2W 预设时，不渲染 `<WarehouseGeometry />` 演示障碍物，地面参考网格中心置于 `(0, 0, LAYER_Z_OFFSETS.worldGrid)`。

### 2. `TfRenderer.tsx`：动态 6-DoF 关键帧渲染
替换一期写死的 `map / base_link / laser_link` 三元组，改为数据驱动渲染：
- 遍历 `TfLayerConfig.frameWhitelist`（A2W 预设为 `['map', 'camera_init', 'body', 'base']`）：
  - 固定系已确认存在时，其坐标轴绘制在场景原点。固定系未出现时显示缺失状态，同名查询的单位变换不能制造一个在线坐标系。
  - 其余帧在 `useFrame` 中通过 `resolveTfTransform3D(tfEdges, fixedFrame, frameName)` 实时更新三维位置与四元数姿态（真实反映爬坡/上下楼时的机头俯仰角）；
  - 可选绘制半透明细线连接 `parentFrame -> childFrame`（如 `map — camera_init — body — base`），直观展示里程计漂移补偿量与雷达-底盘安装偏置。
- **关键帧完备性状态栏**：在 `LayerPanel` 展开 `TF 坐标系` 属性时，逐一列出 `map`、`camera_init`、`body`、`base` 四个徽章：
  - 已连通帧显示绿色 `在线`（区分动态 `/tf` 与静态 `/tf_static`）；
  - 未收到帧显示灰色 `未发布` 徽章及原因，不补外参、不推测位置：建图期 `base` 固定显示 `base 未发布（建图期不启动 body→base）`；`--no-pgo` 模式 `map` 显示 `map 未发布（纯里程计模式，请将固定系切为 camera_init）`。
  - 已收到帧但当前不可用时显示对应状态，例如 `等待对齐`、`变换缺失`、`已过期` 或 `TF 冲突`。

### 3. `PointCloudRenderer.tsx`：点数预算、缓冲复用与多模式着色
- **原位复用缓冲，杜绝显存泄漏**：
  - 预分配 `BufferAttribute` 或仅在容量不足时按 1.5 倍扩容；`useFrame` 对比 `cloud.seq !== renderedSeqRef.current` 时原位拷贝/绑定最新 `Float32Array`，调用 `geometry.setDrawRange(0, activeCount)` 与 `posAttr.needsUpdate = true`。
- **轻量自定义着色器（`ShaderMaterial` / 顶点色映射）支持高程、强度、代价及纯色**：
  1. `flat`：纯色（用于叠加校验的实时配准点云）；
  2. `axis_z`：按点的高程 `Z` 自动或按分位数区间 `[p1, p99]` 映射渐变色（用于建图点云与离线 PCD，台阶、墙面层次一目了然）；
  3. `traversability`：按 `scalars` 通行代价映射颜色（低代价青蓝或紫色，高代价亮橙红色）。按 `TomogramSliceMeta` 选择单一切片时只更新 `geometry.setDrawRange(slice.start, slice.count)`。
  4. `intensity`：只在源数据确实提供反射强度时启用。PCD 缺失 `intensity` 时使用高程模式。

### 4. `PathRenderer.tsx`：真实三维高程与多源样式
- `preserveZ` 开启时，两种视角共用相同的三维路径。先完成 TF 变换，再沿场景 Z 轴加显示偏移。二维相机按实际视角与高程配置正的 `near/far` 距离，保证上下层都在可见范围内。
- 支持顶点色模式（`useVertexColor`）：当 `/local_planner/optimal_path` 携带速度渐变 `colors` 时直接启用 `Line` 的 `vertexColors`，还原 SCAN 规划器原生的加减速可视化效果。

---

## 七、只读地图侧车接口契约（`a2w_map_sidecar`）

地图侧车复用 `unitree_A2w_nav/tools/lan_map_viewer.py` 的 `read_pcd` / `read_tomogram` 读取逻辑，并在网关后提供只读 HTTP 接口。

| 接口 | 方法 | 响应格式 | 说明 |
|---|---|---|---|
| `/api/a2w/map` | `GET` | `application/json` | 返回 `version`、完整地图对的 `mapContract`，以及按资产分组的地图名（未指定为 `null`）、`frameId`、原始与抽稀点数、坐标范围、标量类型和范围、层析图分辨率与切片元数据 |
| `/api/a2w/map/pcd` | `GET` | `application/octet-stream` | 返回 `--pcd` 指定地图的 `<f4` 小端序二进制流 `[x, y, z, scalar] * N`。清单标明 `scalar` 是强度还是高程。未指定返回 `404` |
| `/api/a2w/map/tomogram` | `GET` | `application/octet-stream` | 对可信的 `--tomogram` 地图返回 `[x, y, z, cost] * N`。未指定返回 `404` |

**SSH 备选模式的狗端侧车启动参数**：

```bash
python3 tools/a2w_map_sidecar.py --pcd indoor_scene9 --tomogram indoor_scene9_go2 \
  [--ws /home/unitree/legbot_3D_Nav_ros2] [--host 127.0.0.1] [--port 8767] [--max-points 300000]
```

- `--pcd` 在 `$WS/maps/` 中解析为 `<name>.pcd`，`--tomogram` 在 `$WS/data/tomogram/` 中解析为 `<name>.pickle`；名称含 `/`、`..` 或 `realpath` 落在固定目录外时启动即失败，Git LFS 指针文件同样拒绝。
- 地图在启动时读取并抽稀一次。清单以 `version` 标识完整快照，两个二进制响应都返回 `X-A2W-Map-Version`。浏览器发现版本不一致时丢弃该批数据，重拉清单和受影响的二进制文件。HTTP 接口只暴露启动时指定的地图。

侧车默认绑定本机，跨主机时仅对网关开放受控接口。固定根目录、规范路径与符号链接校验覆盖本地和 SSH，SSH 按对应的 `maps` 或 `data/tomogram` 子目录分别检查。`max_points` 范围为 `[1_000, 1_000_000]`，另设输入文件尺寸和压缩展开上限。运行账户仅有受信数据的读取权限。网页请求采用网关同源访问。

---

## 八、分步实施路线与验收方案

### 1. 实施拆分（5 步闭环）

先完成第九节的部署校验，记录 `foxglove_bridge` 版本、子协议、两路数据所在设备与域，并收集只读回放样本。

1. **Step 1 · 特例配置与三维 TF 数学库**：
   - 新增 `src/config/presetRegistry.ts` 与 `src/config/unitreeA2wConfig.ts`；
   - 在 `src/features/viewport/rosMath.ts` 中实现 6-DoF SE(3) 四元数变换合成、求逆与双向查找。验证俯仰/横滚外参、两种地图 TF 方向、时间戳和会话冲突。
2. **Step 2 · 数据契约与多实例渲染器升级**：
   - 升级 `contracts.ts`、`uiStore.ts`、`persistence.ts`（支持预设切换与多实例同类型图层）；
   - 改造 `RobotViewport.tsx`（`.filter` 多图层 + `<TfFrameAnchor>`）、`TfRenderer.tsx`（4 个关键帧动态姿态 + 缺失提示）、`PointCloudRenderer.tsx`（原位更新 + 高程/代价着色 + 切片范围渲染 + 建图滑动累积）、`PathRenderer.tsx`（三维 `preserveZ` + 空路径清空 + 顶点色）。
3. **Step 3 · `LiveRobotDataSource` 真机通道接入**：
   - 实现 `src/data/live/` 下的 Foxglove WebSocket 二进制客户端、`PointCloud2` / `TFMessage` / `Path` / `Marker` 边界解码器与 `mapAssetClient.ts`；
   - 在 `ConnectionModal.tsx` 中打通 `Mock` 演示模式与 `Live (Unitree A2W)` 真实连接切换。
4. **Step 4 · 地图侧车、双端校验与启动联调**：
   - 提供只读 `a2w_map_sidecar.py`、Foxglove Bridge 配置和网关接入说明，验证鉴权、子协议协商与逐跳 `TRANSIENT_LOCAL` QoS。
5. **Step 5 · 全量回归与真机/回放验收**：
   - `npm run check` 退出码为 `0`，ESLint 无告警，记录测试运行和构建诊断。界面与渲染改动按 `1920×1080`、`1440×900` 检查溢出、控制台和弹窗与标签层级。

### 2. 验收清单

| 场景 | 验收项与预期表现 |
|---|---|
| **预设隔离** | 默认打开仍为通用预设；切至 `A2W · 建图` 或 `A2W · 导航` 后，机器人模型自动隐藏，相机对准 `(0,0,0)`，无虚拟仓库围墙；刷新页面保持所选预设且互不串改。 |
| **建图期（`map_start.sh`）** | 1. 实时显示 `/fast_lio/cloud_registered`（或 `_body`）去畸变点云及可选累积效果；<br>2. 狗端默认 `path_en=false` 时移动路径图层不绘制，并显示 `无数据：/path`；开启 `publish.path_en:=true` 后显示三维移动路径；<br>3. PGO 回环更新 `map -> camera_init` 时，`Fixed Frame = map` 下轨迹与点云同步纠偏；<br>4. TF 准确画出 `map`、`camera_init`、`body`，`base` 显示 `未发布`，不画坐标轴。 |
| **导航期（`nav_start.sh` / `run3d.sh`）** | 1. PCD 根据固定目录配置显示，记录地图首帧耗时与实际载荷。侧车未指定 PCD 时显示对应状态；<br>2. `.pickle` 层析地图按通行代价着色并支持切片；<br>3. PCT 与 SCAN 保留三维 Z，收到空 `/pct_path` 时清除该次任务的全局与局部旧图形；<br>4. 确认对齐有效后四个 TF 连通，验证两种 TF 方向，以及 Localizer 失效时及时隐藏跨系叠加。 |
| **异常与边界鲁棒性** | 断网重连不崩页；点云含 `NaN` 或非法四元数时在边界过滤；切换至缺失 TF 的坐标系时立即隐藏对应几何体并在图层面板标红提示原因。 |

---

## 九、实施评审与联调门槛

2026-12-04 静态评审核对 `unitree_A2w_nav` 的 `main`（`04fc897`）和 `codex/a2-navigation-localizer`（`9b43a74`），以及网页的一期实现（`f289727`）。保留 A2W 独立预设、固定目录地图和建图期如实显示缺失帧。先验证网关的真实协议和只读通道，再接入图层。机器人端的部署版本、现场网关及实际 DDS 数据仍待联调确认。

### 1. P0 上线前落实后端只读与 Foxglove 协议选型

- **只读由后端执行。** 网关统一负责设备授权及 HTTPS/WSS。Foxglove Bridge 使用最小话题白名单，关闭 `clientPublish`、参数读写、服务调用和资产访问等本次无需的能力。现有 RViz TCP 桥为双向链路，与浏览器入口隔离。验收时用隔离测试域和无副作用测试话题验证无凭证连接被拒绝，已授权会话只能读，写入请求在到达 ROS 前被拒绝。 [对接契约](../backend-contract-template.md) · [Foxglove Bridge 参数](https://github.com/foxglove/foxglove-sdk/blob/main/ros/src/foxglove_bridge/README.md)
- **部署前确认实际版本和 WebSocket 子协议。** 旧 `@foxglove/ws-protocol` 对应 `foxglove.websocket.v1`，仓库已归档。SDK Bridge 的 ROS 2 实现使用 `foxglove.sdk.v1`，客户端需实现与部署一致的协议。记录版本、协商结果及 TF 和点云的频道 schema/encoding，拿到握手、频道发现、订阅和首帧解码的回放样本后再固定客户端方案。网络失败、认证失败与协议不匹配应有各自的提示。 [旧版协议](https://github.com/foxglove/ws-protocol/blob/main/docs/spec.md) · [SDK 握手源码](https://github.com/foxglove/foxglove-sdk/blob/096635ed9dbd1e00fcec1feaecb7e9d6138b0d01/rust/foxglove/src/websocket/handshake.rs) · [ROS Bridge 协议常量](https://github.com/foxglove/foxglove-sdk/blob/096635ed9dbd1e00fcec1feaecb7e9d6138b0d01/ros/src/foxglove_bridge/include/foxglove_bridge/common.hpp)

### 2. P1 现有 TCP 中继不满足全部图层契约

| 核对项 | 源码行为及接入要求 |
|---|---|
| **核心话题覆盖** | 现有桥转发 `/fast_lio/cloud_registered`（抽稀和限频）、`/path`、`/pct_path` 及 SCAN Marker。`/fast_lio/cloud_registered_body`、`/pct_path_raw` 和 `/localizer/map_cloud` 不在默认下行表，`--with-maps` 也不增加这三项。采用 TCP 中继时，这些备选源只有经部署验证后才显示可用。 |
| **SCAN 折线帧** | 源码先发 `SPHERE_LIST`，紧接着发 `LINE_STRIP`。中继以话题为单位限频至 5 Hz，可能转发球体并丢弃同批折线。若使用中继，须在限频前选择 `LINE_STRIP`，或对折线单独限频。验收须证明连续送出 Marker 对时，浏览器稳定收到折线及其顶点色。 |
| **静态 TF 与地图 QoS** | `/tf_static` 采用整条消息的单槽缓存，并以话题限频。不同发布者的 `body -> base` 与 `camera_init -> map` 可能互相覆盖或被丢弃，尤其影响晚开网页。中继应按帧合并当前会话的静态边，并完整重放。`--with-maps` 必须在服务端启用才能订阅 `/tomogram`，现有配置未给该话题设置 `latched`。在启动超过 20 秒后打开网页、断线重连并再次订阅，逐跳验证 `/tf_static`、`/tomogram` 和 `/pct_path` 的可见结果。 |
| **上游会话切换** | `main` 的中继会缓存静态 TF，`/pct_path` 的 `NO_REPLAY` 也未贯穿服务端缓存和客户端重放逻辑。旧 TCP 会话结束时，浏览器的 Foxglove 连接可能仍存活。需要使用可信的上游会话标识或重启该设备的专用 Bridge 并使网页连接重建，防止切栈后旧路径与旧 `map` 变换重现。Localizer 分支的中继内部消费对齐状态用于自身会话判断，网关若需要该状态，须验证另有只读渠道提供给网页。 |

源码依据：[TCP 中继](../../../unitree_A2w_nav/src/legbot_bringup/scripts/ros_tcp_bridge) · [SCAN Marker 发布](../../../unitree_A2w_nav/src/scan_planner/algorithm/traj_utils/src/planning_visualization.cpp) · [PCT 地图发布](../../../unitree_A2w_nav/src/pct_planner/planner/scripts/plan.py) · [Humble QoS 兼容性](https://github.com/ros2/ros2_documentation/blob/humble/source/Concepts/Intermediate/About-Quality-of-Service-Settings.rst)

### 3. P1 按采集时间放置机体点云，按会话管理规划图形

- `_body` 点云和 FAST-LIO 的 `camera_init -> body` 使用同一雷达扫描结束时间。按点云 `header.stamp` 查询该姿态，再将点云放入 `camera_init`。TF 暂未到达时只等待有界时间，查不到就隐藏该帧。已在 `camera_init` 中的点云与 `/path`、`/pct_path` 和 SCAN 路径可应用当前有效的 `map` 对齐整体重定位。FAST-LIO 的 `/path` 顶层 stamp 在节点初始化时设置，不能拿它推断消息新鲜度。源点云在 `body` 时，高程着色使用对齐后的世界系 Z。 [FAST-LIO 源码](../../../unitree_A2w_nav/src/fast_lio/src/laserMapping.cpp) · [ROS 2 tf2 时间查询](https://github.com/ros2/ros2_documentation/blob/humble/source/Tutorials/Intermediate/Tf2/Learning-About-Tf2-And-Time-Cpp.rst)
- 当前固定系为 `map` 时，声明为 `map` 的离线地图可独立显示。若 `map` 尚未与里程计系连通，隐藏实时跨系叠加并提示原因。Localizer 提供 `/localizer/alignment` 中的状态和有效期，主链路应读取该状态并处理失效，不能把最近收到的对齐 TF 按统一 15 秒阈值一直显示。验收覆盖待定位、定位有效、定位丢失和重新定位。建图 PGO、纯 FAST-LIO 与静态导航在各自会话内使用对应 TF。
- `/pct_path` 的空消息代表清除，先于帧校验处理，因为中继初始化空消息可没有 `frame_id`。`/pct_path_raw` 是规划器产出的原始路线，单独标明诊断来源，禁止在主路径清空时自动回退。SCAN Marker 默认没有任务编号，也没有自动过期时间。收到 PCT 清空或会话结束即清除局部旧轨迹，拒收可判定早于新任务的 Marker，停更后显示过期状态。没有足够信息区分任务时，图层只能标为最近一次局部规划预览。验证清空后旧锁存数据不回填且新路线恢复显示。 [PCT 任务与路径发布](../../../unitree_A2w_nav/src/legbot_bringup/scripts/pct_path_mission) · [Marker 消息定义](https://github.com/ros2/common_interfaces/blob/humble/visualization_msgs/msg/Marker.msg)

### 4. P1 地图需校验来源、一致性与尺寸

- `frameId=map` 需要部署保证 PCD 与生成该层析图时使用的 PCD 同源且坐标原点一致。`main` 下记录本次 `-t` 与地图文件配对，有重定位分支的部署可另核对其 `map_id`。无法确认时明确提示来源未验证，避免把同名文件当作同一张地图。切换侧车版本、PCD 缺失与数据错误分别测试。
- `lan_map_viewer.py` 可复用读取和抽样，现有切片元数据为 `layers[].height`，侧车须显式映射为本方案的 `slices[].heightRange`。校验切片索引、范围、连续布局和有限的坐标值。现有读取器把非有限代价替换为 `0`，侧车应在此转换之前把未知代价标为单独状态或过滤对应点，避免按低代价着色。层析图只接受可信的离线产物，额外校验反序列化后数组的类型、形状与尺寸。 [地图读取器](../../../unitree_A2w_nav/tools/lan_map_viewer.py)

### 5. P1 数据源生命周期与 P2 性能验收

- 一期 `RobotViewport` 对 `getSceneSnapshot()` 按数据源实例做了 memo，单独注入 Live 实现无法更新每帧数据。新增可订阅或按帧读取的场景接口，由 App/Provider 管理数据源和连接生命周期。连接状态取决于实际握手，频道与数据状态按各自通知刷新。Live 时禁用演示遥控和初始位姿应用，隐藏或明确停用演示视频与假数据。切换设备、Mock/Live、预设或会话后，旧帧、告警及异步响应不得串入当前场景。 [视口](../../src/features/viewport/RobotViewport.tsx) · [连接弹窗](../../src/features/connection/ConnectionModal.tsx) · [现有数据源契约](../../src/data/contracts.ts)
- 复用 TypedArray 和 GPU 几何体仅减少分配与上传次数。每个新点云帧仍会解包，更新顶点缓冲仍需上传至 GPU。积累预览同时控制时间窗口、点数和字节预算，切源或换会话时释放，30 万点静态地图每层约 `4.8 MB` 的数值载荷不能当作动态带宽预算。在两种规定分辨率下，以实际设备和代表性回放记录首帧时间、WebSocket 吞吐、掉帧、帧耗时和内存峰值。双地图、动态点云和轨迹同时显示时也应测试。 [PointCloud2 消息定义](https://github.com/ros2/common_interfaces/blob/humble/sensor_msgs/msg/PointCloud2.msg) · [Three.js 缓冲上传](https://threejs.org/docs/pages/BufferAttribute.html)

### 6. 本次验证记录

| 检查 | 结果 |
|---|---|
| **PCD 离线读取** | `indoor_scene9.pcd` 实际约 237 MiB，`DATA binary`，原始 7,771,003 点。现有读取器在 30 万点上限下输出 300,000 点，`<f4` 载荷 4,800,000 字节，含反射强度。 |
| **层析图离线读取** | `indoor_scene9_go2.pickle` 实际约 22 MiB，读取出 123,215 个有效网格点，5 个切片合计覆盖所有输出点，`<f4` 载荷 1,971,440 字节，网格分辨率 0.1 m。 |
| **TCP 中继离线复现** | 在本地直接调用 `main` 的转发函数，以连续样本验证同题限频会丢弃 SCAN 折线，也会丢弃紧随其后的第二条静态 TF 消息。 |
| **网页基线** | `npm run check` 退出码 `0`，5 个测试文件、20 项测试通过。测试日志仍有 jsdom Canvas、Three.js 重复实例和 Dialog 描述警告，构建有大包提示。 |
| **现场未验收项** | 实机 Foxglove 协议与鉴权、晚加入锁存、两条部署链路的实际可达性、运行期间地图配对及切栈、两档真实浏览器分辨率和帧耗时。以上需用实际部署或回放验收。 |


---

## 十、控制台本地离线地图与导航启动契约

默认使用控制台本地地图，以稳定加载大文件。先将生成自同一原点的原始 PCD 和 PCT 层析图分别复制到控制台项目的 `data/a2w/maps/`、`data/a2w/tomogram/`。两个目录中的地图资产忽略提交。狗端继续使用导航工作区的 `maps/`、`data/tomogram/`。

### 地图源开关

部署入口 `deploy/a2w/console_maps.py serve` 读取 `A2W_MAP_SOURCE`，支持 `local`（默认）和 `ssh`。也可以通过 `serve --source` 指定。两种模式均使用网关上游 `127.0.0.1:8767`，浏览器的三个地图 API、缓存与渲染逻辑沿用原契约。

| 模式 | 地图入口 | 启动校验 |
|---|---|---|
| `local` | 控制台侧车从项目专用目录读原始地图，在本机抽样并提供 HTTP。 | 侧车使用 SSH 把小型契约 JSON 发给狗端校验脚本。狗端拒绝、不可达或超时时，侧车退出且不监听地图端口。 |
| `ssh` | 复用原来的狗端侧车，通过 SSH 正向转发地图端口。 | 同一狗端地图源负责生成清单。受校验的导航入口读取该清单并由狗端复核，旧端点可继续查看地图。 |

Foxglove 的实时 WSS 通道独立部署。本地模式的地图校验只交换 JSON 和校验结果，原始地图与抽样地图文件均从控制台本机读取。

### 校验与启动顺序

1. 契约版本为 `1`。对 `pcd` 与 `tomogram` 分别记录原始文件名、字节数、SHA-256；`mapId` 为按固定键序编码的这两项资产描述的 SHA-256。它与浏览器验证抽样响应使用的 `version` 分开。文件名相同也必须核对内容。缺文件、LFS 指针、越出固定目录、文件读取中变动或版本不支持均报错。
2. 控制台本地侧车预处理同一份已计算哈希的文件，在启动监听前由狗端标准库脚本 `deploy/a2w/a2w_map_contract.py verify` 重新读取狗端文件验证。
3. 从控制台执行 `deploy/a2w/console_maps.py nav` 时，读取当前地图服务清单中的完整契约，经 SSH 传给狗端 `launch`。机器狗再次校验原始文件，随后才调用既有 `nav_start.sh`。导航的 `-t` 由已验证契约生成，有 Localizer 的版本还显式传入已验证的 PCD。缺清单、校验不一致或试图覆盖这两项选图参数时，退出并打印原因。启动成功的判断沿用原导航脚本。
4. 本次导航期间保持已选文件及侧车配置固定。换图时先结束当前导航，再重启地图服务，重新通过受校验入口发起导航，并在网页刷新离线地图。`map_start.sh` 继续独立用于建图。直接使用原 `nav_start.sh` 或 `run3d.sh` 属于旧入口，使用控制台配对地图时走新入口。

### 验收

- 两端同名同字节的地图通过检查，控制台打开本地地图 API，导航测试替身收到契约中的地图参数。
- 分别篡改一个 PCD 或层析字节、删除文件、替换成 LFS 指针、断开狗端验证通道，确认本地地图服务或受校验的导航拒绝启动。
- 显式切换 `ssh` 验证旧转发路径仍能提供地图 API，切回 `local` 后无需通过机器人链路下载地图文件。
- 用真实地图副本核对原始内容的 SHA-256、抽样点数与切片，验证原有前端和构建回归。
