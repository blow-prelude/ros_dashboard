# ROS Console · 通用被控端地图保存（PCD / Pickle）功能设计方案

- **日期**：2026-12-09（v2.1：解耦外部项目脚本，并完成第二方只读评审修订）
- **阶段定位**：第三阶段受控写操作（地图保存，独立于只读 Foxglove 通道的通用被控端写服务）
- **目标仓库**：`/home/wtr/projects/ros_dashboard`（**零改动**任何外部机器人/导航仓库，运行时**不调用**任何外部项目的 `.sh` / `.py` 工具脚本）
- **上游依据与逻辑参考**：
  - 工作台协作规范：[AGENTS.md](../../AGENTS.md)
  - 地图工具栏入口规范：[2026-12-05-go2-sim-mapping-design.md](./2026-12-05-go2-sim-mapping-design.md)
  - 独立回环侧车与可复用网关路由模式：[2026-12-06-a2w-planner-params-and-telemetry-design.md](./2026-12-06-a2w-planner-params-and-telemetry-design.md) · `deploy/go2-sim/routes.caddy`
  - **逻辑参考对象（仅借鉴核心算法与健壮性逻辑，绝不运行时调用）**：
    - `unitree_A2w_nav/map_save.sh` 与 `tools/mapping_session.py`：ROS 2 服务唯一归属校验（`has_service_owner`）、`SaveMaps`/`Trigger` 调用与超时控制、PCD 二进制头与字节完整性校验逻辑；
    - `unitree_A2w_nav/map_finish.sh`、`tools/build_tomogram.sh`、`src/pct_planner/tomography/scripts/` 与 `navigation_assets.py`：PCD → 5 通道 PCT 层析图（`.pickle`）构建算法、网格对齐与层简化数学定义、同源 `.meta.json` 规范与分目录暂存原子发布逻辑。

---

## 一、设计原则与交付范围

### 核心架构原则：彻底解耦外部项目脚本
当工作台切换接入不同机器人或不同 SLAM 项目（如 Unitree A2W、Go2/Go2w 仿真或其他 FAST-LIO / PGO / LIO-SAM ROS 2 栈）时，外部项目的根目录脚本、会话状态文件和目录组织均会改变。本方案坚持：
1. **绝不调用外部项目脚本**：不调用 `map_save.sh`、`map_finish.sh`、`mapping_session.py` 或 `build_tomogram.sh`，不读写外部项目的 `.mapping/session.json` / `.mapping/lock`，不对 `unitree_A2w_nav` 做任何改动。
2. **保存能力完全由 `ros_dashboard` 自包含提供**：在 `ros_dashboard/deploy/map-saver/` 构建通用被控端保存服务，通过标准 ROS 2 话题或可配置服务适配器导出 PCD，通过内置独立的 5 通道 PCT 层析构建模块生成 `.pickle`（及可选同源 `.meta.json`）。切换其他项目时仅调整配置与部署参数，不改业务代码。
3. **默认非破坏性保存**：保存 PCD 或保存 Pickle 均不终止外部建图进程，用户可在建图过程中随时多次命名保存当前成果。

### 交付范围（In Scope / Out of Scope）

| 模块 | 本次纳入范围（In Scope） | 明确不做（Out of Scope） |
| :--- | :--- | :--- |
| **1. 工具栏右侧二级悬停菜单与命名弹窗（前端）** | 启用「地图工具 ▾」中的「保存地图」；鼠标悬停（及键盘焦点）在「保存地图」上时，在其**右侧**展开 2 个子标签：**「保存 PCD」** 与 **「保存 Pickle」**；点击任一子标签弹出命名弹窗，设置地图名并将当前生成的地图保存至被控端默认路径（非浏览器本地下载）；支持版本绑定的同名覆写二次确认与异步进度跟踪。 | 浏览器本地导出下载 `.pcd` / `.pickle`；历史地图列表管理、删除或重命名。 |
| **2. 前端契约与多网关接入（`src/data/`、`src/config/`）** | 扩展 `RobotDataSource` 通用可选地图保存接口；新增 `mapSaveConfig.ts` 与 `mapSaveClient.ts`（状态码优先分发 + 流式限长 + 幂等恢复）；为 A2W（`/api/a2w/map-save/*`）与 Go2 仿真（`/api/go2-sim/map-save/*`）分别绑定独立保存路径与隧道目标；旧网关/未部署或未显式绑定的手动网关优雅降级提示。 | 前端直连被控端 SSH；改动 Foxglove 只读连接路径。 |
| **3. 通用被控端保存服务与网关路由（`deploy/map-saver/`）** | 常驻回环侧车 `map_saver.py`（HTTP 控制 + 常驻 ROS 2 观察者/有界点云缓存 + 进程组监督）、独立持锁写盘工作进程 `save_worker.py`、PCD 导出适配器与校验器 `pcd_exporter.py`、内置 PCT 层析构建模块 `tomogram_builder.py` + `tomogram_kernels.py`、通用配置模板 `map_saver.yaml` 与可复用 Caddy 路由片段 `routes.caddy`。 | 开放 Foxglove `services` / `clientPublish`；启停外部建图/导航进程；网页编辑 `map_saver.yaml`。 |

---

## 二、对 `map_save.sh` / `map_finish.sh` 核心逻辑的抽象与边界收敛

| 参考来源与原逻辑 | 抽象吸收进 `ros_dashboard/deploy/map-saver/` 的通用实现 | 明确剥离的项目耦合点 |
| :--- | :--- | :--- |
| **`map_save.sh`**：ROS 2 服务唯一节点归属核验、`SaveMaps`/`Trigger` 调用、`validate_pcd` 头与字节长度校验 | 沉淀为 `pcd_exporter.py`：提供通用 `pointcloud_topic` 导出器（零自定义服务依赖）、内置 `pgo_save_maps` 适配器（适配兼容 `pgo_interfaces/srv/SaveMaps` 的 PGO 栈）以及默认关闭的受限 `trigger_service` 适配器；内置通用 PCD 校验器（`binary` / `ascii` / `binary_compressed`）。 | 剥离对 `.mapping/session.json`、固定项目脚本 `map_save.sh` 的调用。 |
| **`map_finish.sh` + `build_tomogram.sh`**：暂存目录构建、5 通道 PCT 层析计算、4D 维度与参数有限性校验、`navigation_assets.py` 同源 `.meta.json` 与原子发布 | 沉淀为 `tomogram_builder.py` + `tomogram_kernels.py`：支持独立虚拟环境 Python 运行，严格对齐 PCT 5 通道数学定义与未知值 `NaN` 掩码，输出标准 `.pickle` 与同源 `.meta.json`，并与 `.pcd` 按各自目录本地暂存完成事务提交。 | 剥离对 `build_tomogram.sh`、`pct.yaml`、外部停机（`finish_session`）与硬编码坐标 `check_plan`（`0 0 0.57 -> 0 -5 0.57`）的调用。 |
| **排他锁与崩溃恢复** | 侧车使用自有状态目录锁 `<state_dir>/map_saver.lock`（仅 `save_worker.py` 与启动恢复阶段持有），持久化在途记录 `inflight.json` 与事务日志 `commit_journal`，保证跨重启可恢复。 | 不绑定外部仓库的 `.mapping/lock` 或进程表。 |

---

## 三、总体系统架构、进程分工与多项目配置

保持现有 `foxglove-readonly.yaml` **严格只读**零改动。被控端常驻 `deploy/map-saver/map_saver.py`（仅监听回环），各网关 profile 通过独立 SSH 本地转发端口与可复用 `deploy/map-saver/routes.caddy` 接入。

```mermaid
flowchart LR
    subgraph browser["浏览器工作台（ros_dashboard）"]
        ui["MapTools 共享 Portal 右侧二级悬停菜单<br/>+ MapSaveModal 命名弹窗"]
        client["mapSaveClient.ts（流式限长 + 幂等键）<br/>LiveRobotDataSource"]
        ui --> client
    end

    subgraph console["操作控制台（Caddy HTTPS）"]
        caddy["站点单次 basic_auth（查看者 + 操作者）<br/>routes.caddy 按 {http.auth.user.id} 授权<br/>+ Origin/CT/4KB 校验 + 注入内部令牌"]
        tA2w["SSH 转发 127.0.0.1:8769（A2W）"]
        tGo2["SSH 转发 127.0.0.1:8770（Go2 仿真）"]
        caddy -->|"/api/a2w/map-save/* → rewrite /api/map-save/*"| tA2w
        caddy -->|"/api/go2-sim/map-save/* → rewrite /api/map-save/*"| tGo2
    end

    subgraph robot["被控端（任意 ROS 2 机器人 / 仿真主机）"]
        subgraph daemon["常驻侧车 map_saver.py（ROS 2 Python）"]
            http["HTTP API（127.0.0.1:8769）<br/>令牌/歧义头/限流/单任务槽"]
            obs["常驻 ROS 2 观察者线程<br/>服务图探测 + TF 缓存 + 有界点云滚动累计"]
        end
        worker["短命工作进程 save_worker.py<br/>（唯一持 map_saver.lock + 持久化 inflight/journal）"]
        tomoProc["独立层析子进程 tomogram_builder.py<br/>（可用独立 tomo_venv Python：CuPy / NumPy）"]
        ros["被控端 ROS 2 图（任意 SLAM 节点）"]
        disk["被控端默认目录（各自目录本地暂存与备份）<br/>&lt;pcd_dir&gt;/&lt;name&gt;.pcd<br/>&lt;pickle_dir&gt;/&lt;name&gt;.pickle + .meta.json"]

        obs <-->|"标准 ROS 2 服务发现 / PointCloud2 / TF"| ros
        http -->|"IPC 快照文件 + handshake-fd"| worker
        worker -->|"服务适配器调用（仅写盘时）"| ros
        worker -->|"仅保存 Pickle"| tomoProc
        worker -->|"同挂载点 dir_fd + O_NOFOLLOW 事务发布"| disk
        tomoProc -->|"读写各自目录暂存区"| disk
    end

    client -->|"HTTPS GET / POST"| caddy
    tA2w --> http
```

### 1. 进程分工与运行环境隔离（消除冷启动与依赖冲突）

| 组件 | 生命周期与 Python 环境 | 明确职责 |
| :--- | :--- | :--- |
| **`map_saver.py`（常驻侧车）** | 常驻进程；使用系统 ROS 2 Python（如 `/usr/bin/python3`，可导入 `rclpy` 及所需接口包） | 1. 监听回环 HTTP，执行令牌/歧义头/限流/单任务槽管理与子进程组监督；<br/>2. 内置**常驻 ROS 2 观察者线程**：持续发现服务与唯一节点名、维护 TF 缓存（按消息时间戳查询、处理仿真时钟回跳清空）、在启用 `pointcloud_topic` 时按配置维护有界滚动体素点云缓存，保证 `GET /status` 瞬时响应且任务触发前即有历史累计点云。 |
| **`save_worker.py`（写盘工作进程）** | 按单次任务派生（`start_new_session=True`）；系统 ROS 2 Python | **唯一持有 `<state_dir>/map_saver.lock`**；负责前置校验与握手回报、持久化 `inflight.json`、执行 PCD 导出（消费常驻观察者交接的快照或调用 ROS 服务适配器）、派生 `tomogram_builder.py`、在进入提交前原子裁决取消、以及执行各目录本地暂存的事务提交与回滚。 |
| **`tomogram_builder.py`（层析子进程）** | 仅保存 Pickle 时由 `save_worker.py` 派生（同进程组）；使用配置项 `tomogram.python_executable`（如 `$HOME/tomo_venv/bin/python`，含 NumPy/CuPy） | 纯数值离线计算（**零 ROS 依赖**），将已校验暂存 PCD 转为标准 5 通道 `.pickle` 并输出结构化 JSON 元数据（精确 `resolution`、`sliceCount`、`sha256`）。将 CUDA/CuPy 虚拟环境与 ROS 2 系统 Python 彻底解耦。 |

### 2. 多网关目标绑定（禁止共站串写）

| Profile | 前端同源保存前缀 | 默认 SSH 回环端口 | 目标绑定规则 |
| :--- | :--- | :--- | :--- |
| **`a2w`** | `/api/a2w/map-save` | `127.0.0.1:8769` | 在 `deploy/a2w/Caddyfile` 的 `respond /api/a2w/* 404` 前导入 `routes.caddy`，显式重写为上游 `/api/map-save/*`。 |
| **`go2_sim`** | `/api/go2-sim/map-save` | `127.0.0.1:8770` | 在 `deploy/go2-sim/routes.caddy` 的 `respond /api/go2-sim/* 404` 前导入 `routes.caddy`，显式重写为上游 `/api/map-save/*`。 |
| **`generic`（手动网关）** | **默认不启用** | — | 手动网关当前仅配置 WS 地址，绝不盲目向页面同源发送保存请求（防写错机器人）；仅当未来手动网关显式配置独立保存端点与目标 ID 时才开放。 |

> **目标一致性保护**：`POST /jobs` **强制要求**携带 `expectedRobotInstanceId`（来自已连接目标的 `GET /status`，并在侧车端校验完全匹配 `robot_instance_id`，不匹配返回 `409 ROBOT_MISMATCH`）。前端明确区分**用户手动切换设备/profile**（立即重置保存状态与弹窗上下文）与**同一设备的 WS 瞬时断线重连**（保留已知 `jobId` 与 `clientRequestId` 用于恢复进度）。

### 3. 通用项目配置模板（`deploy/map-saver/map_saver.yaml`）

```yaml
robot_instance_id: "a2w-01"                # 必填，唯一标识当前被控端
ros:
  domain_id: 28                            # 可选；留空继承环境 ROS_DOMAIN_ID
  rmw_implementation: "rmw_cyclonedds_cpp" # 可选；Go2 仿真可设 rmw_fastrtps_cpp

storage:
  # 被控端默认保存目录（均须为受控运行账户独占可写的绝对路径，不含符号链接）
  pcd_dir: "/home/unitree/legbot_3D_Nav_ros2/maps"
  pickle_dir: "/home/unitree/legbot_3D_Nav_ros2/data/tomogram"
  state_dir: "/home/unitree/.local/state/ros_console_map_saver"
  write_meta_json: true                    # A2W 同源预检模式要求 true 且坐标系为 map

pcd_export:
  # 按序选择就绪的导出策略（仅在尚未发出任何写请求前允许按序回退）
  strategy_order:
    - pgo_save_maps                        # 内置 PGO SaveMaps 适配器（需环境含 pgo_interfaces 且与 pgo_node 同 UID）
    - pointcloud_topic                     # 通用标准 ROS 2 PointCloud2 导出（任意 SLAM 项目可用）
  timeout_sec: 120

  # 1) 内置 PGO SaveMaps 适配器（对应 unitree_A2w_nav 等兼容 pgo_interfaces/srv/SaveMaps 的项目）
  pgo_save_maps:
    enabled: true
    service_name: "/pgo/save_maps"
    allowed_owners: ["/pgo_node"]          # 完整节点名（含命名空间）；要求提供者唯一

  # 2) 受限 Trigger 适配器（默认禁用！仅当部署预先确认节点固定写入专用暂存文件时才启用）
  trigger_service:
    enabled: false
    service_name: "/map_save"
    allowed_owners: ["/fastlio_mapping"]
    # 必填：预先确认的固定源文件路径（严禁为空；调用前核对、调用后核对回包路径完全一致）
    expected_source_file: null
    # 若该固定路径本身是节点主图而非专用暂存文件，须由前端显式二次确认 allowOverwriteNodeSource
    is_dedicated_staging_file: false

  # 3) 通用 ROS 2 PointCloud2 话题导出器（完全项目无关，Go2 仿真 / 通用 FAST-LIO2 / LIO-SAM 适用）
  pointcloud_topic:
    enabled: true
    topic_name: "/fast_lio/cloud_registered" # Go2 仿真可配 /fastlio2/world_cloud
    qos_reliability: "best_effort"           # "reliable" | "best_effort"（与发布端兼容）
    qos_durability: "volatile"               # "volatile" | "transient_local"
    mode: "accumulate"                       # "single_frame"（全局图话题）或 "accumulate"（滚动体素累计）
    accumulate_window_sec: 120
    voxel_size_m: 0.05
    max_points: 2000000                      # 点数硬上限（防 OOM）
    target_frame: null                       # null 表示保留话题原坐标系（如 A2W 为 camera_init）；设 "map" 时按消息时间戳做 TF 变换，缺 TF 时拒绝伪造坐标

tomogram:
  python_executable: "/home/unitree/tomo_venv/bin/python" # 独立层析环境 Python；留空用当前 Python
  backend: "auto"                            # "cupy" | "numpy_cpu" | "auto"（auto 仅在 CuPy 不可导入或无 CUDA 设备时回退）
  numpy_cpu_enabled: false                   # NumPy CPU 后端须通过逐通道数值等价回归后再显式启用
  build_timeout_sec: 1500
  max_grid_cells: 60000000                   # 分配前限制 n_slice_init * dim_x * dim_y，防 OOM
  default_scene: "default"
  cost:
    clearance_weight: 20.0
    slope_weight: 15.0
    step_weight: 20.0
    standing_slope_factor: 1.2
    distance_influence_factor: 1.5
  scenes:
    default:
      map: { resolution: 0.10, ground_h: 0.0, slice_dh: 0.30, keep_all_slices: false, fill_holes: false, fill_holes_distance: 1.5 }
      trav: { kernel_size: 5, interval_min: 0.0, interval_free: 0.55, slope_max: 0.40, step_max: 0.45, standable_ratio: 0.40, cost_barrier: 50.0, safe_margin: 0.20, inflation: 0.10 }
    A2:
      map: { resolution: 0.10, ground_h: -0.60, slice_dh: 0.20, keep_all_slices: false, fill_holes: false, fill_holes_distance: 1.5 }
      trav: { kernel_size: 5, interval_min: 0.62, interval_free: 0.70, slope_max: 0.70, step_max: 0.28, standable_ratio: 0.25, cost_barrier: 50.0, safe_margin: 0.20, inflation: 0.30 }
    Stair:
      # 默认沿用上游 pct.yaml:30,85（keep_all_slices: false）；爬楼场景如需保留全部切片可显式设为 true
      map: { resolution: 0.10, ground_h: -1.95, slice_dh: 0.10, keep_all_slices: false, fill_holes: false, fill_holes_distance: 1.5 }
      trav: { kernel_size: 3, interval_min: 0.0, interval_free: 0.05, slope_max: 0.70, step_max: 1.80, standable_ratio: 0.15, cost_barrier: 50.0, safe_margin: 0.10, inflation: 0.0 }
```

---

## 四、前端交互与 UI 详细设计（`ros_dashboard`）

### 1. 「地图工具」共享 Portal 右侧二级悬停菜单

在 `SceneToolbar` 右端的 `MapTools.tsx` 中，启用「保存地图」条目并实现右侧二级悬停菜单：

```text
                                        ┌────────────────────────────┐
                                        │  地图工具 ▾                │
                                        └──────────────┬─────────────┘
                                                       ▼
                         ┌───────────────────────────┐   ┌────────────────────────┐
                         │ 📁 加载地图                │   │ 保存 PCD    (.pcd)     │
                         │ 🗂 叠加图层（已有本地图时） │   │ 保存 Pickle (.pickle)  │
                         │ 💾 保存地图             ▸ ├──▶└────────────────────────┘
                         └───────────────────────────┘
```

#### 浮层、焦点与防溢出工程方案
核查 `workbench.css:187-248` 与 `tokens.css:88-96`：`.wb-body` 设有 `overflow: hidden`，`.wb-toolbar` 设有 `z-index: 1`，中屏浮动任务栏 `.wb-col-task-overlay` 设有 `z-index: var(--z-drawer)`（`45`）。采用**单一共享 `createPortal(..., document.body)` 容器方案**（零新增 npm 依赖）：

1. **同一 Portal 树共享外点与离焦管理**：
   - 一级下拉菜单与右侧二级子菜单渲染在**同一个 Portal 容器节点（`menuRef`）**内，定位为 `position: fixed; z-index: var(--z-popover)`（`75`），完全逃逸 `.wb-body` 裁剪与 `.wb-toolbar` 堆叠上下文。
   - **外点关闭**：`pointerdown` 检查 `!triggerRef.current?.contains(event.target) && !menuRef.current?.contains(event.target)`。
   - **离焦关闭**：`focusout`（或 React `onBlur`）必须使用 **`event.relatedTarget`**（新获焦元素，而非 `event.target`）判断：仅当 `relatedTarget === null || (!triggerRef.current?.contains(relatedTarget) && !menuRef.current?.contains(relatedTarget))` 时才关闭菜单，确保焦点在一级菜单、触发按钮和右侧子标签间流转绝不误关。
2. **右侧展开与视口边界预留（覆盖右侧与底部裁剪）**：
   - 打开菜单及窗口 `resize` / `scroll` 时测量 `triggerRect`、一级菜单实测宽高 `(w1, h1)`、二级菜单实测宽高 `(w2, h2)`、间距 `gap = 4px` 及 `(window.innerWidth, window.innerHeight)`。
   - 一级菜单横坐标 `left = Math.max(8, Math.min(triggerRect.right - w1, window.innerWidth - 8 - w1 - gap - w2))`；二级子菜单固定置于「保存地图」正右侧 `left = primaryLeft + w1 + gap`，纵坐标按 `Math.min(itemRect.top, window.innerHeight - 8 - h2)` 钳制防止视口底部裁切。
   - 在 `1920×1080` 与 `1440×900`（无论任务栏展开或收起）下，「保存 PCD」「保存 Pickle」**始终保持在「保存地图」右侧**且零横向溢出；仅极限窄屏不足 `w1 + gap + w2 + 16` 时降级垂直展开。
3. **悬停防抖、斜向移入与触屏/键盘支持**：
   - 鼠标移入「保存地图」或二级子菜单立即展开，移出后启用 `150ms` 延迟收起；子菜单左侧添加 `6px` 透明伪元素（`::before`）桥接间隙防斜向移入闪断。
   - 触屏/鼠标点击「保存地图」同样切换展开；键盘支持 `ArrowRight` / `Enter` / `Space` 展开右侧子菜单并聚焦首项、`ArrowDown` / `ArrowUp` 切换子项、`ArrowLeft` / `Escape` 收起子菜单并恢复焦点。
4. **打开弹窗前清理与遥控安全**：
   - 点击「保存 PCD」或「保存 Pickle」前，**先卸载关闭整个 Portal 菜单**（避免 `--z-popover: 75` 压在 `--z-modal: 65` 上），并严格执行既有两步遥控归零约定：`if (robot.mode === 'mock') robot.demoControls.setTwist({ vx: 0, vy: 0, wz: 0 }); setTeleopEnabled(false);`；弹窗关闭后焦点恢复到「地图工具」触发按钮。
5. **不可用态提示**：
   - 悬停「保存地图」始终可见两个子标签；在 Mock、未连接、未绑定保存端点的手动网关、或当前网关未部署/无权限访问保存服务（`403` / `404` / `502`）时，子标签呈禁用态并附简短原因说明；已有活跃任务时点击直接呼出进度视图。

### 2. 「保存地图」命名与确认弹窗（`MapSaveModal.tsx`）

基于既有 `@radix-ui/react-dialog`（宽度 `min(500px, calc(100vw - 32px))`）：

- **打开初始化**：拉取 `GET <prefix>/map-save/status` 获取 `robotInstanceId`、当前就绪的导出策略、动态默认路径展示标签与层析预设列表。
- **表单核心要素**：
  - **地图名称**：必填，实时按 `^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$` 校验（禁止 `-` 开头、`..` 与 `.pcd`/`.pickle`/`.meta.json` 扩展名）。
  - **被控端保存路径预览**：动态读取 `status.defaultPaths` 展示（保存 PCD 展示 `<pcdDirLabel>/<name>.pcd`；保存 Pickle 展示 `<pcdDirLabel>/<name>.pcd` + `<pickleDirLabel>/<name>.pickle` 及可选 `.meta.json`），明确提示「将保存至被控端默认目录，而非本机浏览器下载」。
  - **数据源信息条**：展示实际导出方式（如 `PGO 服务 /pgo/save_maps` 或 `点云话题滚动累计（窗口 120s，当前 18.4 万点）`）；若走滚动累计，显式标明快照覆盖时间窗与点数。保存 Pickle 且当前无实时源时，允许用户显式勾选「从被控端已有 `<pcdDirLabel>/<name>.pcd` 离线构建 Pickle」（绝不静默回退）。
  - **层析场景（仅保存 Pickle）**：下拉选择 `status.tomogram.scenes`，默认 `status.tomogram.defaultScene`，标明实际计算后端（`GPU CuPy` / `CPU NumPy`）。
  - **版本绑定的同名冲突二次确认**：默认 `overwrite: false`。当返回 `409 FILE_EXISTS` 时，列出每条冲突文件的相对路径、体积、修改时间（`mtimeIso`）并记录其 `versionToken`；用户勾选「确认覆盖上述被控端文件」后生成**新的 `clientRequestId`** 并携带 `expectedConflictVersions` 重提交。若启用了非专用暂存的 Trigger 策略，需额外单独勾选确认 `allowOverwriteNodeSource`（绝不与目标产物 `overwrite` 混淆）。若单独覆写 `.pcd` 时被控端存在同名 `.pickle`，弹窗与结果附带同源失效警示。
  - **进度与结果态**：展示实时阶段、已耗时、「后台运行」与「取消」按钮；成功后展示产物路径、精确字节数、点数 / 原始浮点分辨率 / 切片数与 SHA-256 前缀。

---

## 五、被控端核心实现细节（零外部脚本调用）

### 1. 常驻 ROS 2 观察者与三类 PCD 导出策略（`pcd_exporter.py`）

1. **常驻观察者（位于 `map_saver.py`）**：
   - 使用独立 `SingleThreadedExecutor` 线程维护 ROS 2 图（服务名/类型/唯一提供者节点全名）与 TF 缓冲区。
   - 当 `pointcloud_topic.enabled: true` 时，按配置的 `qos_reliability` / `qos_durability` 订阅目标 `PointCloud2` 话题：
     - `single_frame`：保留最新一帧完整有效点云及其时间戳/坐标系；
     - `accumulate`：按 `voxel_size_m`、`accumulate_window_sec` 与 `max_points` 维护有界体素字典，定时淘汰过期体素，检测到仿真时钟回跳（参考 `liveSource.ts` 的 `2s` 阈）时自动清空历史缓冲；
     - 若配置了 `target_frame`，按点云消息时间戳查询 TF 变换到目标系；缺少对应时间戳 TF 时拒收并记录告警（绝不伪造零变换）。
   - 任务提交走 `pointcloud_topic` 时，常驻观察者将当前缓存快照编码为标准二进制 PCD 0.7（`FIELDS x y z [intensity]`）写入临时文件并把只读路径/元数据（含实际坐标系、点数与时间窗）交接给 `save_worker.py`。
2. **内置 `pgo_save_maps` 适配器（A2W 等 PGO 栈优先）**：
   - 前置说明：属于内置 `pgo_interfaces/srv/SaveMaps` 适配器，需侧车启动环境已 `source` 含 `pgo_interfaces` 的 ROS 工作区，且侧车与 `pgo_node` 具有对 `pcd_dir` 暂存目录的兼容写权限（通常为同运行账户）。
   - 在 `save_worker.py` 持锁并持久化 `inflight.json` 之前，重验服务类型、唯一节点全名（命中 `allowed_owners`）与就绪状态；随后在 `pcd_dir/.map_save_stage/<jobId>/` 下传入不存在的绝对路径 `.../export`（`save_patches=False`），校验响应 `Map saved to <export_dir>` 并用 `validate_pcd` 核验 `export/map.pcd`。
3. **受限 `trigger_service` 适配器（默认禁用）**：
   - 仅当配置 `enabled: true` 且 `expected_source_file` 非空（明确预知节点写盘位置）时启用；若 `is_dedicated_staging_file: false` 且文件已存在，必须收到前端显式的 `allowOverwriteNodeSource: true` 才允许调用；调用前记录签名，调用后严格比对响应路径与 `expected_source_file` 完全一致且签名已更新，再流式复制到 `pcd_dir` 暂存区。
4. **策略回退边界**：仅在**尚未向外部 ROS 节点发出任何写请求前**允许按 `strategy_order` 自动回退下一就绪策略；一旦发出写请求绝不静默切换策略。
5. **通用 PCD 校验器（`validate_pcd`）**：支持 `binary`、`ascii` 与 `binary_compressed`（LZF 解压前校验压缩头，解压后数据硬限 `<= 512 MiB`），核验 `x/y/z` 浮点字段、`POINTS > 0` 与精确字节数，返回 `pointCount` 与 `sha256`。

### 2. 独立内置 PCT 层析图构建器（`tomogram_builder.py` + `tomogram_kernels.py`）

- 严格对齐 `unitree_A2w_nav/src/pct_planner/tomography/scripts/`（`tomography.py:36-104`、`tomogram.py:165-285`、`kernels.py`）的数学定义：
  - 纯 NumPy/PCD 解析器读取暂存 PCD 提取 `(N, 3)` `float32` 点集（不强依赖 Open3D）；
  - 栅格尺寸与中心坐标计算与上游一致：`dim_x = ceil((max_x - min_x)/res) + 4`、`dim_y = ceil((max_y - min_y)/res) + 4`、`center = ((max_xy + min_xy)/2).astype(np.float32)`（1D `float32` 长度 2）、`slice_h0 = ground_h + slice_dh`；
  - 分配网格前校验 `n_slice_init * dim_x * dim_y <= max_grid_cells` 与估算峰值内存上限，防止超大规模点云打爆机器狗内存；
  - 严格实现 5 通道 `(layers_t, trav_grad_x, trav_grad_y, layers_g, layers_c)`（含中心差分梯度、层简化索引规则、未知地面/天花板 `-1e6`/`1e6` → `np.nan` 掩码），导出 `float16` 四维数组及 `pickle.HIGHEST_PROTOCOL` 字典；
  - 产物校验与前端 `ros_dashboard/src/data/maps/tomogram.ts:15-68` 完全对齐：验证 `shape == (5, S, X, Y)`、`0 < S <= 4096`、`center` 为长度 2 有限 1D 浮点数组、`resolution > 0`、`slice_dh > 0`、`slice_h0` 有限，且**至少存在 1 个同时满足 `layers_g > -99` 有限且对应 `layers_t` 有限的栅格**；
  - `backend: "auto"` 仅在 CuPy 不可导入或无可用 CUDA 设备时回退 `numpy_cpu`（且仅在 `numpy_cpu_enabled: true` 并通过逐通道数值等价测试后才启用）。
- **同源元数据 `.meta.json` 与坐标系约束**：
  - `write_meta_json: true` 时在 `pickle_dir` 暂存目录写出 `{"schema_version": 1, "frame_id": "<actual_frame>", "source_pcd": "<name>.pcd", "source_pcd_sha256": "...", "tomogram_sha256": "..."}`（当用于 A2W 重定位同源预检时，配置要求 `frame_id == "map"`）；
  - 若 `write_meta_json: false` 且覆盖已有 `.pickle`，提交阶段同步删除同名的遗留旧 `.meta.json`，避免陈旧元数据干扰后续读取。

### 3. 锁模型、分目录本地暂存与崩溃自愈（`save_worker.py`）

1. **单一持锁与持久化在途状态**：
   - `save_worker.py` 获取 `<state_dir>/map_saver.lock`（`LOCK_EX | LOCK_NB`），完成前置校验后经 `--handshake-fd` 同步回报 `accepted` 或 `rejected`（限 `2s`），使 HTTP 层可靠返回 `202` 或 `409`。
   - 在发出任何外部 ROS 写盘请求**前**，向 `<state_dir>/inflight.json` 持久化（`fsync`）在途记录（`jobId`、`clientRequestId`、请求规范哈希、暂存路径、阶段 `ros_invoked`）；终态摘要持久化至 `<state_dir>/history.json`（保留最近 16 条），保证侧车重启后既可通过 `clientRequestId` 幂等找回结果，也不会误删外部节点可能仍在写入的暂存目录。
2. **受信目录与单 `fd` 离线转换防护**：
   - 所有目录（`pcd_dir`、`pickle_dir`、`state_dir`）必须由运行账户独占可写（禁止独立非授权并发写入者）。Python 逐级 `os.open(..., O_RDONLY | O_DIRECTORY | O_NOFOLLOW)` 取得固定 `dir_fd` 并 `fstat` 核验。
   - **离线模式（`source: "existing_pcd"`）**：通过 `pcd_dir_fd + O_NOFOLLOW` 打开目标 PCD 拿到唯一 `fd`，从**同一个 `fd`** 完成 `fstat`（记录 `file_signature`）、拷贝到暂存文件、`validate_pcd` 与 `sha256` 计算；构建完 `.pickle` 与 `.meta.json` 进入提交前，**再次核对正式 PCD 的 `file_signature` 与 `sha256` 未发生变化**（若已变则中止并返回 `409 SOURCE_PCD_CHANGED`），确认一致后仅发布 `.pickle` 与 `.meta.json`。
3. **同挂载点分目录暂存 + 副本备份 + 事务日志回滚（杜绝 `EXDEV`）**：
   - `pcd_dir` 的暂存与备份位于 `pcd_dir/.map_save_stage/<jobId>/`，`pickle_dir` 的暂存与备份位于 `pickle_dir/.map_save_stage/<jobId>/`（所有 `link` / `replace` 均严格发生在同一目录树/同一挂载点内，彻底消除跨挂载点 `EXDEV`！）；`<state_dir>/commit_journal/<jobId>.json` 仅保存纯文本事务日志。
   - 提交前由 `save_worker.py` 原子检查取消标志（一旦置 `committing` 拒绝取消信号中断，彻底消除父进程状态滞后打断提交窗口）。
   - **提交与 `fsync` 顺序**：
     1. 各暂存产物逐个 `fsync(file_fd)` → `fsync(stage_dir_fd)`；
     2. 将将被覆盖的旧目标文件按内容流式复制为同目录独立备份副本（不用硬链接，防止外部就地写入污染备份）并 `fsync`；
     3. 写 `journal.json`（状态 `committing`、新旧路径、备份路径与哈希）并 `fsync`；
     4. 依次在各自目录内基于固定 `dir_fd` 发布目标文件（`overwrite=false` 用 `os.link` + `unlink`；`overwrite=true` 核验 `expectedConflictVersions` 匹配且非符号链接后 `os.replace`）并 `fsync(target_dir_fd)`；
     5. 任一步失败即按 `journal.json` 幂等回滚（删除新发布文件、恢复备份旧文件）并 `fsync`；全部成功后标记 `committed` 并清理暂存、备份与日志。
   - **平铺路径读一致性边界说明**：针对沿用现有平铺目录（`maps/` + `data/tomogram/`）的外部无锁读取者（如 `nav_start.sh`、`a2w_map_sidecar.py`），本方案保证**单文件原子替换与失败/崩溃全量回滚**；外部无锁读者若恰好落在毫秒级跨文件发布窗口内，可能触发同源校验短暂失败（重试读取即恢复）。若未来需要跨三文件严格瞬时原子可见，需读写双方共同采用版本化子目录与单次原子符号链接切换。
4. **重启自愈**：侧车启动时先获取同一把 `map_saver.lock`：先处理残留 `commit_journal` 执行幂等回滚/清理；再检查 `inflight.json`——若处于 `ros_invoked`，保留 `indeterminate` 占位与暂存目录不误删，其余中断阶段清理孤立暂存目录。

---

## 六、HTTP 契约与 Caddy 单次认证安全架构

### 1. 前端契约（`src/data/contracts.ts`）

```ts
export type MapSaveFormat = 'pcd' | 'pickle';
export type MapSaveSource = 'live_mapping' | 'existing_pcd';
export type MapSaveJobStatus =
  | 'queued'
  | 'saving_pcd'
  | 'building_tomogram'
  | 'committing'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'indeterminate';

export interface MapSaveConflictItem {
  relativePath: string;
  sizeBytes: number;
  mtimeIso: string;
  versionToken: string; // "<size>:<mtimeNs>"，用于覆盖确认版本绑定
}

export interface MapSaveArtifact {
  kind: 'pcd' | 'pickle' | 'metadata';
  relativePath: string;
  sizeBytes: number;
  sha256Prefix: string;
  pointCount?: number;
  sliceCount?: number;
  resolution?: number;
}

export interface MapSaveJob {
  jobId: string;
  clientRequestId: string;
  format: MapSaveFormat;
  mapName: string;
  source: MapSaveSource;
  scene?: string;
  cancelRequested: boolean;
  status: MapSaveJobStatus;
  stageLabel: string;
  startedAt: string;
  finishedAt?: string;
  elapsedSec: number;
  artifacts: readonly MapSaveArtifact[];
  warning?: string;
  error?: {
    code: string;
    message: string;
    conflicts?: readonly MapSaveConflictItem[];
  };
}

export interface MapSaveCapabilityStatus {
  supported: boolean;
  robotInstanceId: string;
  defaultPaths: {
    pcdDirLabel: string;
    pickleDirLabel: string;
  };
  pcdExport: {
    ready: boolean;
    activeStrategy: 'pgo_save_maps' | 'trigger_service' | 'pointcloud_topic' | null;
    sourceDescription: string;
    coverageNote?: string;
    requiresNodeSourceOverwriteConfirm: boolean;
  };
  tomogram: {
    available: boolean;
    backend: 'cupy' | 'numpy_cpu' | null;
    defaultScene: string | null;
    scenes: readonly string[];
    unavailableReason: string | null;
  };
  activeJob: MapSaveJob | null;
  recentJobs: readonly MapSaveJob[];
}

export interface MapSaveRequest {
  clientRequestId: string;
  expectedRobotInstanceId: string;
  format: MapSaveFormat;
  mapName: string;
  overwrite: boolean;
  expectedConflictVersions?: Readonly<Record<string, string>>;
  allowOverwriteNodeSource?: boolean;
  source: MapSaveSource;
  scene?: string;
}
```

### 2. HTTP 路由、分层校验与失败语义

| 路由（上游侧车统一路径；Caddy 按 profile 前缀重写） | 方法 | 失败码与语义 |
| :--- | :--- | :--- |
| `/api/map-save/status` | `GET` | `200 OK` 返回 `MapSaveCapabilityStatus`（响应耗时 `<= 3s`）；`401` 未登录；`403` 非操作者账号；`404` 旧网关未部署；`502` 隧道或侧车离线。 |
| `/api/map-save/jobs` | `POST` | `202 Accepted`（同 `clientRequestId` 且参数一致时幂等返回原任务）；`400` 参数或歧义头非法；`403` 非操作者/跨站 Origin/非 JSON 类型/令牌错误；`409`（`JOB_IN_PROGRESS` / `LOCK_BUSY` / `NO_MAP_SOURCE` / `ROBOT_MISMATCH` / `IDEMPOTENCY_CONFLICT` / `FILE_EXISTS` / `CONFLICT_VERSION_CHANGED` / `NODE_SOURCE_CONFIRM_REQUIRED` / `EXISTING_PCD_NOT_FOUND` / `SOURCE_PCD_CHANGED`）；`413` 请求体超过 `4 KiB`；`503`（`TOMOGRAM_ENV_UNAVAILABLE` 或连接限流）。 |
| `/api/map-save/jobs/{jobId}` | `GET` | `jobId` 匹配 `^[0-9a-f]{32}$`；`200 OK`；`404` 不存在或已过期。 |
| `/api/map-save/jobs/{jobId}/cancel` | `POST` | 携带固定 JSON `{}`；`200 OK` 返回最新状态；`404` / `409`（已终态）。 |

#### 分层 HTTP 防护职责
- **Caddy 网关层**：
  - 站点外层**仅执行一次 `basic_auth`**，同时接受只读查看者与操作者账号；保存路由内部**绝不再嵌套 `basic_auth`**（避免双层 `401` 死循环），改为校验 `{http.auth.user.id}` 是否为配置的操作者账号，查看者访问保存接口直接返回 `403 Forbidden`；
  - 写接口强校验 `Origin` 与精确 `Content-Type`，并用 `request_body { max_size 4KB }` 网关级限长；
  - 使用 `header_up X-Map-Save-Token {$MAP_SAVE_TOKEN}` 覆盖剥离客户端任意伪造同名头。
- **侧车层（`map_saver.py`）**：
  - 启动时强制检查 `MAP_SAVE_TOKEN` 非空且长度 `>= 32` 字节，否则拒绝启动；
  - 核查原始请求头列表（`headers.get_all(...)`），若 `X-Map-Save-Token`、`Content-Type`、`Content-Length` 出现重复多值直接拒绝（`400/403`）；以 `hmac.compare_digest` 校验唯一令牌；
  - 兼容反向代理后的定长或分块传输，无论是否存在 `Content-Length`，均按实际读取字节流硬限 `4096` 字节（超限立即停止读取并返回 `413`）；并发请求信号量上限 `8`，单连接读超时 `5s`，序列化响应严格 `<= 64 KiB`。
- **前端层（`mapSaveClient.ts`）**：
  - 先按 HTTP 状态码处理非 JSON 网关响应（`401/403/404/413/502/504`），再验证响应 `Content-Type` 为 `application/json` 后使用 `response.body.getReader()` 流式按字节累计读取，超过 `65536` 字节立即 `reader.cancel()` 并报错；
  - 串行单在途轮询（`1000ms`），按连接代次丢弃旧响应；断连保留上下文，重连优先查 `jobId`，丢失 `202` 时按 `clientRequestId` 从 `activeJob` / `recentJobs` 找回。

### 3. 可复用 Caddy 路由片段（`deploy/map-saver/routes.caddy`）

站点外层 `basic_auth` 统一纳入查看者与操作者两套账号（若现场只需单账号，配置相同凭据即可）：

```caddyfile
# deploy/a2w/Caddyfile（外层仅一次 basic_auth，同时允许查看者与操作者）
basic_auth * bcrypt {
	{$A2W_VIEWER_USER} {$A2W_VIEWER_PASSWORD_HASH}
	{$MAP_SAVE_OPERATOR_USER} {$MAP_SAVE_OPERATOR_PASSWORD_HASH}
}
# ... 原有 @live / @maps / @planner_params 路由 ...
# 在 respond /api/a2w/* 404 之前引入（Go2 仿真同理引入 /api/go2-sim/map-save 127.0.0.1:8770）：
import ../map-saver/routes.caddy /api/a2w/map-save https://{$A2W_SITE} 127.0.0.1:8769
```

`deploy/map-saver/routes.caddy` 内容：

```caddyfile
# 参数：{args[0]} 外部前缀（如 /api/a2w/map-save）；{args[1]} 站点 Origin；{args[2]} 回环上游
@map_save_scope path {args[0]}/*
handle @map_save_scope {
	@not_operator expression `{http.auth.user.id} != {$MAP_SAVE_OPERATOR_USER}`
	respond @not_operator 403

	@map_save_read {
		method GET
		path_regexp ms_read ^{args[0]}/(status|jobs/[0-9a-f]{32})$
	}
	handle @map_save_read {
		rewrite * /api/map-save/{re.ms_read.1}
		reverse_proxy {args[2]} {
			header_up -Authorization
			header_up -Cookie
			header_up X-Map-Save-Token {$MAP_SAVE_TOKEN}
		}
	}

	@map_save_write {
		method POST
		path_regexp ms_write ^{args[0]}/(jobs(?:/[0-9a-f]{32}/cancel)?)$
		header Origin {args[1]}
		header_regexp ct Content-Type ^(?i)application/json(?:\s*;\s*charset=utf-8)?$
	}
	handle @map_save_write {
		request_body {
			max_size 4KB
		}
		rewrite * /api/map-save/{re.ms_write.1}
		reverse_proxy {args[2]} {
			header_up -Authorization
			header_up -Cookie
			header_up X-Map-Save-Token {$MAP_SAVE_TOKEN}
		}
	}

	respond 403
}
```

---

## 七、代码模块变更规划（全部位于 `ros_dashboard`，外部仓库零改动）

| 文件路径（`ros_dashboard` 内） | 变更类型 | 职责说明 |
| :--- | :--- | :--- |
| `src/config/mapSaveConfig.ts` | 新增 | 基名校验正则（禁 `-` 开头、`..` 与扩展名）、各 profile 保存前缀配置、轮询间隔、`64 KiB` 限长与错误码文案 |
| `src/data/contracts.ts` | 修改 | 新增 `MapSave*` 契约（含 `versionToken`、`expectedRobotInstanceId`、`allowOverwriteNodeSource`、`indeterminate`）与 `RobotDataSource` 可选方法 |
| `src/data/live/mapSaveClient.ts` | 新增 | 状态码优先分发、流式 `64 KiB` 限长读取、白名单校验、幂等提交与取消 |
| `src/data/live/liveSource.ts` | 修改 | 为 `a2w` 与 `go2_sim` 绑定各自保存前缀实现保存方法；`generic` 默认关闭；区分切设备与同设备重连 |
| `src/features/viewport/MapTools.tsx` | 修改 | 共享 `createPortal` 一级/二级右侧悬停菜单、`relatedTarget` 离焦管理、右侧与底部防裁剪、打开弹窗前关菜单并归零遥控、工具栏进度条 |
| `src/features/viewport/MapSaveModal.tsx` | 新增 | Radix Dialog 命名弹窗、动态路径预览、策略/滚动覆盖提示、版本绑定覆写确认、Pickle 场景与离线转换选项、进度与结果展示 |
| `src/styles/workbench.css` | 修改 | 共享 Portal 菜单与右侧子菜单样式、`6px` 悬停桥接伪元素、弹窗与冲突/进度样式 |
| `deploy/map-saver/map_saver.py` | 新增 | 常驻回环侧车（HTTP 令牌/歧义头/限流 + 常驻 ROS 2 观察者与滚动点云缓存 + 进程组监督 + 启动自愈） |
| `deploy/map-saver/save_worker.py` | 新增 | 唯一持锁写盘工作进程（握手管道、`inflight.json` 持久化、单 `fd` 离线校验、同挂载点分目录暂存/副本备份/事务日志回滚与原子取消裁决） |
| `deploy/map-saver/pcd_exporter.py` | 新增 | 内置 `pgo_save_maps` 适配器、受限 `trigger_service` 适配器、通用 `pointcloud_topic` 导出器与通用 PCD（含 LZF 限长）校验器 |
| `deploy/map-saver/tomogram_builder.py`、`tomogram_kernels.py` | 新增 | 独立 5 通道 PCT `.pickle` 构建器（CuPy GPU + 可选 NumPy CPU）、网格体量限额、与前端一致的有效性校验与 `.meta.json` 写出 |
| `deploy/map-saver/map_saver.yaml`、`routes.caddy` | 新增 | 通用配置模板（A2W / Go2 / Generic 示例）与可复用 Caddy 路由片段 |
| `deploy/a2w/Caddyfile`、`deploy/go2-sim/Caddyfile`、`deploy/go2-sim/routes.caddy` | 修改 | 单次 `basic_auth` 接纳操作者账号并导入 `../map-saver/routes.caddy` |
| `docs/a2w-live-deploy.md`、`docs/go2-sim-guide.md`、`AGENTS.md` | 修改 | 补充通用保存侧车部署、独立操作者账号/令牌配置、SSH 转发与入口说明 |
| `src/data/live/mapSaveClient.test.ts`、`src/features/viewport/MapTools.test.tsx`、`tools/test_map_saver.py` | 新增/修改 | 前端单测、组件交互测试与 Python 侧车/层析等价性/安全/事务回归测试 |

---

## 八、测试与验收方案

### 1. 前端与协议层自动化测试（`ros_dashboard`）
- `npm run check` 退出码 `0`（0 lint warning、0 TS error、全部单测通过、build 成功）。
- **单测与组件重点**：
  - `mapSaveConfig`：基名边界（空串、129 字符、`-h`、`--help`、`-a`、`../evil`、`a/b`、`.hidden`、带 `.pcd`/`.pickle`/`.meta.json` 后缀、空格与中文）。
  - `mapSaveClient`：非 JSON `401/403/404/413/502/504`、无 `Content-Length` 流式 `64 KiB` 中止、畸形 JSON、`409` 全错误码、取消与连接代次丢弃。
  - `MapTools` + `MapSaveModal`：悬停右侧展开与斜向移入、触屏点击展开、`relatedTarget` 离焦不误关、键盘导航与弹窗关闭焦点恢复、打开弹窗前关菜单并两步归零遥控、冲突版本绑定覆写确认（生成新 `clientRequestId`）、断连期间完成找回与手动切换设备清理。

### 2. 被控端通用服务回归测试（`tools/test_map_saver.py`）
- **三策略隔离回归**（`ROS_LOCALHOST_ONLY=1` + 合成节点，零外部仓库依赖）：
  - `pgo_save_maps`：验证私有暂存导出、回包路径一致核验、`overwrite=false` 保护；
  - `trigger_service`：验证默认关闭、未配 `expected_source_file` 拒启、未确认 `allowOverwriteNodeSource` 拒写；
  - `pointcloud_topic`：验证 `single_frame` 与 `accumulate`（含过期淘汰、点数上限、仿真时钟回跳清空、缺 TF 拒收）写出标准二进制 PCD。
- **PCT 数值一致性回归**：
  - 使用固定合成点云（含地面与多层楼梯）与参考实现做**逐通道数值对比**（5 通道值、保留层索引、`NaN` 掩码、`center`/`resolution`/`slice_h0`/`slice_dh`），并用前端实际 `tomogram.ts` 解析器加载验证；覆盖「有地面但代价全非有限」拒收、网格体量超限拒收与 LZF 解压超限拒收。
- **安全、事务与崩溃自愈回归**：
  - 空/短 `MAP_SAVE_TOKEN` 拒绝启动、重复/歧义头与缺令牌返回 `400/403`、流式超 `4 KiB` 返回 `413`、并发限流；
  - 模拟不同挂载点（`pcd_dir` 与 `pickle_dir` 独立目录）提交验证无 `EXDEV`；模拟提交第 1/2/3 步断电或异常，验证 `journal.json` 幂等回滚与独立备份不被污染；
  - 模拟离线 `existing_pcd` 构建期间源文件被替换，验证返回 `409 SOURCE_PCD_CHANGED`；模拟取消打在 `committing` 前后，验证原子裁决不损坏产物；模拟 `ros_invoked` 期间侧车重启，验证重启持锁恢复保留 `indeterminate` 占位不误删暂存目录。

### 3. 浏览器与网关端到端验收
1. **分辨率与视觉验收**：在真实浏览器检查 `1920×1080` 与 `1440×900`（右侧任务栏展开与收起、页面缩放），确认悬停「保存地图」时「保存 PCD」「保存 Pickle」始终显示在**右侧**、无右侧/底部裁剪、零横向溢出、无控制台未捕获报错。
2. **Caddy 鉴权与共站回归**：
   - 验证操作者凭据可一次性正常访问静态站点、WebSocket、只读地图、规划参数与保存 API（无双层 `401`）；
   - 验证只读查看者访问保存 API 直接返回 `403`（不影响其正常查看站点与 WS）；
   - 验证错误/重复 `Origin`、非 JSON `Content-Type`、缺失内部令牌与超 `4 KiB` POST 请求全部被拒；
   - 验证 A2W（`/api/a2w/map-save/*`）与 Go2 仿真（`/api/go2-sim/map-save/*`）共站互不串写。
3. **跨项目无改代码切换验证**：
   - 使用 A2W 配置（`pgo_save_maps`）完成网页命名保存 PCD 与 Pickle，核验产物通过工作台加载与同源校验；
   - 切换为 Go2 仿真配置（无保存服务、仅 `pointcloud_topic`），不改代码完成网页命名保存 PCD 与 Pickle 至被控端默认目录。
