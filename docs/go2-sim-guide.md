# Go2 / Go2w 仿真建图、导航与本地地图使用指南

ROS Console 可以接入 `go2_sim_ws` 的 FAST-LIO2 建图与 Go2 仿真导航（全局/局部路径查看、TF 监控、目标点下发与 `SCAN Planner` 在线调参）。浏览器本地地图可在演示、仿真或 A2W 会话中使用。只看本地文件时，启动控制台即可。

## 1. 准备环境

| 组件 | 要求 |
| --- | --- |
| 仿真 | Ubuntu 22.04、ROS 2 Humble、Gazebo Classic 11，以及已构建的 `go2_sim_ws`。PGO 模式还需要仿真项目配置的 GTSAM。 |
| 仿真数据桥 | Humble 版本的 `foxglove_bridge`。用 `ros2 pkg prefix foxglove_bridge` 检查，缺少时安装 `ros-humble-foxglove-bridge` 或加载已安装的 ROS overlay。 |
| 控制台 | Node.js 20 或更高版本。浏览器需要 WebGL，推荐开启硬件加速。 |
| 网关 | 本机开发使用 Vite。局域网交付使用 Caddy 2.10 或更高版本。 |

以下命令在同一台电脑上运行仿真、Bridge 和 Vite。示例 ROS Domain 为 `117`，Gazebo Master 端口为 `11471`。已有仿真运行时，Bridge 使用该会话实际的 ROS Domain、RMW 和 DDS 发现设置。涉及新增仿真会话时，给它选用空闲的 Domain 与 Gazebo Master 端口。

## 2. 本机接入

### 在终端 A 启动 Gazebo 和 FAST-LIO2

```bash
cd /home/ww/program/projects/go2_sim_ws
source /opt/ros/humble/setup.bash
source install/local_setup.bash
export ROS_DOMAIN_ID=117 ROS_LOCALHOST_ONLY=1 RMW_IMPLEMENTATION=rmw_fastrtps_cpp
export GAZEBO_MASTER_URI=http://127.0.0.1:11471 GAZEBO_IP=127.0.0.1

ros2 launch bringup sim_mapping.launch.py model:=go2 mapping_mode:=lio gui:=false rviz:=false
```

等待控制器启动、MID360 IMU 稳定和 `Simulation ready`。想同时查看 Gazebo 界面时，启动参数使用 `gui:=true`。换 Go2w 时用 `model:=go2w`。需要 PGO 回环和全局固定系 `map` 时用 `mapping_mode:=pgo`。

如需指定办公场景，可在启动命令附加下列参数。以源码目录中的实际场景文件为准。

```bash
world:=/home/ww/program/projects/go2_sim_ws/src/bringup/worlds/office/service.world
```

### 在终端 B 启动只读 Bridge

```bash
cd /home/ww/program/projects/ros_dashborad
source /opt/ros/humble/setup.bash
source /home/ww/program/projects/go2_sim_ws/install/local_setup.bash
export ROS_DOMAIN_ID=117 ROS_LOCALHOST_ONLY=1 RMW_IMPLEMENTATION=rmw_fastrtps_cpp

ros2 run foxglove_bridge foxglove_bridge --ros-args \
  --params-file deploy/go2-sim/foxglove.yaml
```

Bridge 默认监听 `127.0.0.1:8771`，开启 `clientPublish` 与全话题公布。网页内置连接使用控制台同源的 `/api/go2-sim/ws`。

### 在终端 C 启动控制台

```bash
cd /home/ww/program/projects/ros_dashborad
npm ci
npm run dev -- --host 127.0.0.1
```

打开 Vite 打印的本机地址，通常为 [http://127.0.0.1:5173/](http://127.0.0.1:5173/)。Vite 在同一站点将 WebSocket 转发至 Bridge。手动网关可以直接连接自定义地址和端口，见[手动网关连接](#8-手动网关连接)。

## 3. 在浏览器查看实时建图

1. 点击顶栏「连接管理」，选择「连接 Go2 / Go2w 仿真网关（只读）」。控制台会切到「Go2 / Go2w 仿真 · 建图」预设。看到仿真连接状态为「已连接」后关闭弹窗。
2. 展开左侧「显示图层」。窄屏点顶栏「图层」打开抽屉。默认固定坐标系为 `lidar`，默认视角为 3D。
3. 使用仿真项目的控制入口移动虚拟机器人。控制台会显示沿运动路径逐步累积的点云和 LIO 移动轨迹。可以开启「跟随机器人」、切换 2D/3D，或使用「复位」回到初始视角。
4. 点击点云行展开属性。「建图预览」可选实时单帧或最近 60、180、600 秒。默认 60 秒，点云按 8 cm 体素累积，最多显示 100,000 个体素。切换「话题来源」到 `/fastlio2/body_cloud` 可看机体系单帧。
5. 点击「关键 TF 坐标系」行查看各帧状态。LIO 显示 `lidar → body`。PGO 增加 `map → lidar` 后，可把固定系设为 `map` 观察对齐。纯 LIO 会话选择 `lidar`。
   固定坐标系列表会加入网关已发现的帧。要查看独立的机身 TF 树，可选 `base`（Go2w）、`base_link`（Go2）或它们所在树中的其他帧。TF 图层的「显示范围」默认为「自动」。选中预设外的固定系时，它会显示当前树。选「当前 TF 树」可在任意固定系下显示当前树，或选「仅预设帧」恢复关键帧视图。
6. PGO 检测到回环后，「PGO 回环」图层会显示回环位置和连线。下方检查器也可查看 `/pgo/loop_markers`。启动 PGO 后尚无回环时，图层等待消息。
7. 打开底部「话题与数据检查器」，按话题名或消息类型搜索网关已公布的话题。选中话题后开始读取消息。若 Bridge 已连接但某个图层仍在等待数据，检查仿真和 FAST-LIO2 是否已进入建图状态。

| 常用话题 | 用途 |
| --- | --- |
| `/fastlio2/world_cloud` | 默认去畸变点云，`lidar` 系，支持累积。 |
| `/fastlio2/body_cloud` | `body` 系点云，可切换为单帧显示。 |
| `/fastlio2/lio_path` | FAST-LIO2 三维移动轨迹，保留实际高程。 |
| `/pgo/loop_markers` | PGO 回环节点和配对连线，`visualization_msgs/msg/MarkerArray`。 |
| `/tf`、`/tf_static` | 动态和静态变换，视图默认显示 `lidar`、`body`、`map`。 |
| `/clock` | Gazebo 仿真时钟，用于处理仿真时间回跳。 |
| `/fastlio2/lio_odom` | FAST-LIO2 里程计，可在话题检查器中查看。 |

PGO 的 `map` 视图把 LIO 路径和点云一起变换到当前全局坐标系。需要查看 PGO 导出的优化地图时，加载对应的 PCD。

使用 Go2 时，可以在加载了终端 A 同一套 ROS 环境变量的另一终端运行 `ros2 run teleop_twist_keyboard teleop_twist_keyboard`，将速度发到仿真的 `/cmd_vel`。该命令需要安装 `ros-humble-teleop-twist-keyboard`。使用 Go2w 时，可用 `gui:=true` 启动，并通过仿真项目的高层控制窗口移动机器人。

## 3.5 在浏览器接入 Go2 仿真导航

1. 在终端 A 与终端 B 分别启动仿真与导航栈（关闭仿真侧 RViz），并在终端 C 用 `deploy/go2-sim/foxglove.yaml` 启动 `foxglove_bridge`（已开启 `clientPublish` 与 `parameters`）：

```bash
# 终端 A（仿真）
ros2 launch bringup sim.launch.py rviz:=false

# 终端 B（导航栈：FAST-LIO2 + localizer + PCT + SCAN-Planner）
ros2 launch bringup nav.launch.py rviz:=false

# 终端 C（Foxglove Bridge，同一 ROS_DOMAIN_ID）
ros2 run foxglove_bridge foxglove_bridge --ros-args --params-file deploy/go2-sim/foxglove.yaml
```

2. 在控制台顶栏「连接管理」连接「Go2 / Go2w 仿真网关」，随后在左侧「显示图层 → 配置预设」切换到 **「Go2 仿真 · 导航」**（默认固定系 `map`）。
3. 预设默认包含并开启：
   - **关键 TF 坐标系**：`map`、`lidar`、`body`
   - **本地 PCD 底图 / 本地 PCT 层析地图**：展开图层属性可分别独立导入 `.pcd` 与 `.pickle`（不强制同名），与右上角「地图工具」的静态预览完全隔离，直接叠在 `map` 系中并支持层析切片切换与 3D 表面拾取。
   - **PCT 全局规划路径**（`/pct_path`）、**SCAN 局部轨迹**（`/plan`）、**PCT 起终点标记**（`/pct_marker`）以及 **FAST-LIO2 实时点云**（`/fastlio2/world_cloud`，默认实时单帧）。
4. **发布目标点**：在右侧「任务控制 → 导航目标下发」或顶部工具栏点击「导航目标点」，在 3D/2D 视图左键单击点云/地图即可拾取 `map` 系 3D 坐标并下发至 `/clicked_point`（默认两步确认，可按需开启单次「点击即发送」）。
5. **SCAN Planner 在线调参与 3D 参考叠加**：在右侧「Controller Server」选择 `SCAN Planner (scan_planner)`，即可按 `obstacle / map / planner / optimizer / tracker` 5 组折叠查看与编辑全部 30 个运行期可调参数（含 10 个只读参数），点击「应用修改」批量下发到 `/scan_planner_interactive_node`，并在场景中叠加双圆柱碰撞模型、到达/减速圈与局部地图边界盒。

## 4. 查看本地地图

1. 点击核心场景右上角「地图工具」，选择「加载地图」。
2. 在系统文件选择器里选择一份 `.pcd` 或一份 `.pickle`。也可按 Ctrl 或 Command 多选同一份地图的两个文件，例如 `office.pcd` 和 `office.pickle`。主体区分大小写，扩展名大小写均可。
3. 已有地图时，可以用「地图工具」里的「叠加图层」再选一份文件。这个入口接受不同文件名，保留另一种格式的图层及其设置。同格式文件会替换对应图层。「加载地图」会替换整批图层。取消或导入失败时，当前地图仍可查看。
4. 在左侧「本地地图图层」勾选显隐，点击图层名称展开设置。每层可调点尺寸、不透明度和着色方式。PCD 默认按高程着色，有强度字段时也可按反射强度着色。PCT 默认按通行代价着色，可切换到高程或选择单个切片。两层都使用高程着色时，相同文件 Z 值对应相同颜色。
5. 切到 2D 可俯视检查布局，切回 3D 可查看高差。点击「场景」回到实时建图或演示场景，用「本地地图」可再次打开本页最近一次成功导入的地图。

文件仅在浏览器内存中解析和展示，页面刷新后需重新选择。地图使用文件坐标。同名配对只验证文件名，双图层视图会提示「文件坐标，对齐未验证」。

| 格式 | 支持内容 | 大小限制 |
| --- | --- | --- |
| PCD | PCD 0.7 的 ASCII、二进制和 LZF 压缩二进制。必须包含 `x`、`y`、`z` 标量字段。 | 原文件 2 GiB（ASCII 与非压缩二进制分块流式读取），LZF 压缩解压数据 512 MiB。 |
| Pickle | PCT 导出的 protocol 5 NumPy 层析地图，包含 `data`、`center` 和 `resolution`。 | 1 GiB（整文件读入 Worker 内存，实际可加载体积受浏览器可用内存限制）。 |

每层最多渲染 300,000 点。通用 Python 对象 pickle、损坏文件以及 Git LFS 指针会显示格式错误。仓库中历史文件若名称不同，可以各自单选。需要配对时，先确认两份文件来自同一地图，再将副本命名为同一主体。

「保存地图」仍是置灰占位。需要从正在运行的 PGO 仿真导出时，在加载了**同一仿真 ROS 环境**的终端操作。PGO 服务在仿真主机上写入已存在的目录。

```bash
map_dir=$(mktemp -d /tmp/go2-pgo-map.XXXXXX)
ros2 service call /pgo/save_maps interface/srv/SaveMaps \
  "{file_path: '$map_dir', save_patches: false}"
ls -lh "$map_dir/map.pcd"
```

服务成功后，在浏览器选择生成的 `map.pcd`。PCT pickle 由对应的 PCT 地图生成流程导出，可和 PCD 一同选择，也可独立查看。

## 5. 局域网访问与 A2W 共存

准备好仿真和 Bridge 后，在控制台根目录构建网页并启动带 TLS 与登录鉴权的网关。示例让浏览器通过 `localhost:8444` 访问，跨电脑查看时换成浏览器能解析的主机名和实际端口。

```bash
npm ci
npm run build
export GO2_SIM_SITE=localhost:8444
export GO2_SIM_WEB_ROOT="$PWD/dist"
export GO2_SIM_USER=operator
GO2_SIM_PASSWORD_HASH="$(caddy hash-password)"
export GO2_SIM_PASSWORD_HASH

caddy validate --config deploy/go2-sim/Caddyfile --adapter caddyfile
caddy run --config deploy/go2-sim/Caddyfile --adapter caddyfile
```

打开 [https://localhost:8444/](https://localhost:8444/) 并登录。使用内置 CA 时，将该 Caddy 实例产生的根证书加入浏览器信任。证书可在 `caddy environ` 显示的 `caddy.AppDataDir` 下找到，路径为 `pki/authorities/local/root.crt`。Bridge 绑定回环地址。当 Caddy 与仿真主机分开部署时，需在网关主机把上游转发到本机的 `127.0.0.1:8771`。

已经使用 A2W Caddy 站点时，可在该站点的鉴权 `route` 内、静态文件处理前引入 Go2 路由片段。此示例假定配置与仓库 `deploy/a2w/Caddyfile` 放在同级目录。

```caddyfile
import ../go2-sim/routes.caddy https://{$A2W_SITE}
```

同一站点中，A2W 使用 `/api/a2w/ws` 和本机端口 `8765`，Go2 使用 `/api/go2-sim/ws` 和 `8771`。在「连接管理」中切换活动会话。选择显示预设只会更新图层，重新打开页面后须显式连接。 [A2W 使用指南](a2w-live-deploy.md)

## 6. 故障排查

| 现象 | 检查方法 |
| --- | --- |
| 未连接或握手超时 | 检查终端 B 中 Bridge 是否监听 `127.0.0.1:8771`，浏览器是否从 Vite 或 Caddy 站点进入。局域网检查主机名、证书和登录凭据。 |
| 已连接，图层仍显示「等待仿真数据」 | 在与仿真同环境的终端执行 `ros2 topic list -t`。核对 `ROS_DOMAIN_ID`、RMW、`ROS_LOCALHOST_ONLY` 和仿真是否已就绪。 |
| 只有 TF，点云或轨迹没有变化 | 确认图层可见、Gazebo 物理未暂停、IMU 已完成初始化。可用 `ros2 topic hz /fastlio2/world_cloud` 检查实际发布频率。 |
| 选择 `map` 时点云不显示 | LIO 使用 `lidar`。PGO 模式可用 `ros2 run tf2_ros tf2_echo map lidar` 检查全局对齐发布。 |
| 快照或路径在暂停后显示过期 | 恢复 Gazebo 模拟时钟并等待新帧。仿真时间回跳会重置控制台的动态显示缓冲。要重启建图算法本身，重启仿真工作空间的建图会话。 |
| 长时间运行后提示轨迹超限 | FAST-LIO2 会发送完整累计路径。控制台正常绘制时最多保留 10,000 个采样点。原始消息超限时，轨迹图层显示具体原因，点云和 TF 继续更新。 |
| 双文件提示不同名 | 同时「加载地图」要求名称主体一致。确信两份文件坐标对齐时，可以先加载一份再用「叠加图层」加入另一份。 |
| 导入提示文件过大或格式无效 | 检查文件大小、PCD 头部及 PCT 导出格式。Git LFS 仓库需要拉取实际地图内容。 |
| 浏览器显示 WebGL 不可用 | 启用浏览器硬件加速后刷新。连接状态和话题检查器仍可用于排查。 |

## 7. 修改仿真显示默认值

Go2 / Go2w 的图层、固定系、视角、话题、点云累积及跟随帧集中在 [go2SimConfig.ts](../src/config/go2SimConfig.ts)。已有浏览器会按预设恢复用户偏好。验证修改后的默认值时，可使用新的浏览器资料目录。

运行 `npm run check` 检查 ESLint、TypeScript、Vitest 与生产构建。接入思路及实施验收条件见 [设计文档](devel/2026-12-05-go2-sim-mapping-design.md)。

## 8. 手动网关连接

在「连接管理」的「手动添加 Foxglove 网关」区域填入名称、主机、监听端口、ROS Domain、协议及 WebSocket 路径。点击「保存并连接」开始读取数据，或点击「保存网关」供之后选择。浏览器保存这些网关配置，连接由用户发起。

| 字段 | 本机直连示例 | 说明 |
| --- | --- | --- |
| 名称 | Go2 仿真 117 | 控制台用于区分多台机器人和多个仿真会话。 |
| 主机 | `127.0.0.1` | 使用 Bridge 或反代的主机地址。 |
| 监听端口 | `8771` | 直连填 Bridge 端口。走反代时填浏览器访问的网关端口。 |
| ROS Domain | `117` | 与 Bridge 所在终端的 `ROS_DOMAIN_ID` 一致。 |
| 协议 | `ws` | 本机 HTTP 开发使用 WS。HTTPS 控制台使用 WSS。 |
| 路径 | `/` | Bridge 直连用根路径。反代场景填网关配置的路径，如 `/api/go2-sim/ws`。 |

例如在开启 ROS Domain 117 的本机仿真环境中，可在控制台根目录执行以下命令，为当前 Bridge 指定监听端口 `8877`。然后在网页手动记录中也填 `8877`。

```bash
source /opt/ros/humble/setup.bash
source /home/ww/program/projects/go2_sim_ws/install/local_setup.bash
export ROS_DOMAIN_ID=117 ROS_LOCALHOST_ONLY=1 RMW_IMPLEMENTATION=rmw_fastrtps_cpp
ros2 run foxglove_bridge foxglove_bridge --ros-args \
  --params-file deploy/go2-sim/foxglove.yaml -p port:=8877
```

切换实际 DDS 域时，仿真或机器人节点、Bridge 与手动记录应使用同一个 Domain。网页通过 `deploy/go2-sim/foxglove.yaml` 连接 Bridge 时支持订阅观测、`clientPublish` 指令发布与 `parameters` 参数读写（不开放服务与资产能力）。

## 9. 自定义显示和话题监控

1. 在「显示图层」选择一个预设作为起点。纯手动 ROS 2 网关可以从「自定义 ROS 2」开始。
2. 用「添加图层」选择 TF、点云或激光扫描、栅格、轨迹或 Marker 等类型。在属性里选择实际公布的兼容话题，或预先输入稍后上线的话题名。各图层可分别设置名称、显隐和显示参数。
3. 使用「保存配置」下载当前显示配置。使用「加载配置」从本机选取之前保存的 `.ros2-display.json`，应用到当前显示预设。配置文件包含视角、固定系和图层设置。
4. 若要在其他机器人上使用同一配置，先连接其网关，再加载 JSON。核对话题名称和固定坐标系。比如 PGO 的回环话题位于 `map` 系，若换了固定系，需有对应的 TF。
5. 展开底部话题检查器，搜索并选中网关实际公布的任意频道。支持的消息结构以 JSON 查看，大数组自动摘要。无法结构化解码的 CDR 消息仍显示类型和字节数。

A2W 的 PGO 建图也可添加「可视化标记」图层并绑定 `/pgo/loop_markers`。采用旧版 A2W Bridge 配置时，更新其话题白名单后重启 Bridge。

显示配置与地图文件有各自入口。「保存配置」导出图层 JSON，「加载地图」打开 `.pcd` 或 `.pickle`。
