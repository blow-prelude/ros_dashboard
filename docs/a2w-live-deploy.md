# Unitree A2W 详细操作指南

在控制台查看机器狗的实时建图，或加载控制台本机的 PCD 和 PCT 层析图，叠加 2.5D 导航路径。快速命令见 [README 的 A2W 真机图层](../README.md#unitree-a2w-真机图层)。

## 数据怎么流到网页

```mermaid
flowchart LR
    subgraph robot["机器狗"]
        ros["ROS 2 建图或导航节点"]
        bridge["只读 Foxglove Bridge<br/>127.0.0.1:8765"]
        control["操作员 Foxglove Bridge<br/>127.0.0.1:8766"]
        adapter["A2W 单实例运动转接"]
        params["规划参数侧车<br/>127.0.0.1:8768"]
        robotFiles["狗端 PCD 和层析图"]
        guard["地图校验脚本"]
        nav["nav_start.sh"]
        ros -->|"点云、TF、路径、实际速度"| bridge
        control -->|"遥控总线发布"| adapter
        control -->|"/clicked_point"| ros
        adapter -->|"能力与状态"| bridge
        adapter -->|"能力、状态与租约回执"| control
        params -->|"GetParameters"| ros
        robotFiles --> guard
        guard -->|"再次核对通过后启动"| nav
        nav --> ros
    end
    subgraph console["控制台"]
        tunnel["SSH 本地转发<br/>127.0.0.1:8765"]
        controlTunnel["SSH 本地转发<br/>127.0.0.1:8766"]
        paramsTunnel["SSH 本地转发<br/>127.0.0.1:8768"]
        consoleFiles["data/a2w 下的原始地图"]
        maps["本地地图侧车<br/>127.0.0.1:8767"]
        caddy["Caddy 网关<br/>HTTPS 8443"]
        launcher["console_maps.py nav"]
        consoleFiles --> maps
        tunnel --> caddy
        controlTunnel --> caddy
        paramsTunnel --> caddy
        maps --> caddy
        maps -->|"读取当前清单"| launcher
    end
    bridge -->|"实时数据经过 SSH 隧道"| tunnel
    control <-->|"操作员数据经过独立 SSH 隧道"| controlTunnel
    params -->|"规划参数经过 SSH 隧道"| paramsTunnel
    maps -.->|"SSH 发送地图契约，校验通过才监听"| guard
    launcher -.->|"SSH 传入当前地图契约"| guard
    caddy -->|"WSS 实时数据、HTTPS 地图与规划参数"| browser["浏览器工作台"]
```

| 通道 | 网页入口 | 数据怎么走 |
|---|---|---|
| 实时数据 | `wss://localhost:8443/api/a2w/ws` | 狗端 ROS 2 话题 → Foxglove Bridge → 控制台的 SSH 转发端口 `8765` → Caddy → 浏览器。浏览器按可见图层订阅和解码。 |
| 操作员控制 | `wss://localhost:8443/api/a2w/control-ws` | Caddy 仅允许操作员账号以同源 WebSocket 连接控制台的 `8766` SSH 转发端口，随后由狗端控制 Bridge 发布目标点与遥控指令。 |
| 离线地图 | `https://localhost:8443/api/a2w/map`，以及其下的 `/pcd`、`/tomogram` | 控制台地图侧车从本机磁盘读取，默认每份最多抽样 30 万点。网页先取 JSON 清单，再下载对应的二进制点数据。请求经 Caddy 转发到控制台 `8767`。 |
| 规划参数 | `GET /api/a2w/planner-params/pct` 或 `GET /api/a2w/planner-params/scan` | Caddy 通过控制台 SSH 转发端口 `8768` 访问狗端侧车。侧车从对应 ROS 节点按需读取白名单内的参数。 |
| 地图校验 | 控制台终端的 `console_maps.py serve` 和 `console_maps.py nav` | SSH 远程执行狗端校验脚本，传递文件名、字节数与 SHA-256 的 JSON 契约。默认本地模式的大地图文件通过控制台侧车提供。 |

浏览器统一访问网关的 HTTPS 站点。Caddy 完成网页账号鉴权后才向回环端口转发请求，并在转发前移除鉴权和 Cookie 请求头。狗端 ROS 节点、Foxglove Bridge 和规划参数侧车使用相同的 ROS Domain 和 Cyclone DDS。 [ROS 2 RMW 配置](https://github.com/ros2/ros2_documentation/blob/humble/source/How-To-Guides/Working-with-multiple-RMW-implementations.rst)

## 一、部署狗端配置和校验脚本

示例使用机器狗 `unitree@192.168.123.164`，导航工作区为 `/home/unitree/legbot_3D_Nav_ros2`。按现场替换这两项。机器狗需有已构建的 ROS 2 Humble 工作区、Foxglove Bridge 和 `ros-humble-rmw-cyclonedds-cpp`。运行 RViz 或 ROS 桥接的操作电脑也要安装该 RMW。仅运行网页网关的控制台需有 Node.js 20 或以上和 Caddy 2.10 或以上。控制台使用已核对主机密钥的免交互 SSH，便于地图脚本在启动时直接校验。

在**控制台项目根目录**运行。后续新打开的控制台终端也要使用相同的两个变量。

```bash
export A2W_ROBOT_SSH=unitree@192.168.123.164
export A2W_ROBOT_WS=/home/unitree/legbot_3D_Nav_ros2

ssh "$A2W_ROBOT_SSH" "mkdir -p -- '$A2W_ROBOT_WS/deploy/a2w'"
scp deploy/a2w/foxglove-readonly.yaml deploy/a2w/foxglove-teleop.yaml deploy/a2w/start-control-bridge.sh \
  deploy/a2w/a2w_map_contract.py deploy/a2w/planner_params.py \
  "$A2W_ROBOT_SSH:$A2W_ROBOT_WS/deploy/a2w/"
```

| 命令或变量 | 含义 |
|---|---|
| `A2W_ROBOT_SSH` | SSH 的登录账号与目标地址。转发、复制部署文件和远端校验都使用它。 |
| `A2W_ROBOT_WS` | **狗端**导航工作区的绝对路径。校验脚本也从这里查找狗端原始地图和 `nav_start.sh`。 |
| `ssh … mkdir -p -- …` | 在机器狗上创建部署子目录。目录已存在时会继续使用。 |
| `scp …` | 复制 Foxglove 话题白名单、地图校验脚本和使用 ROS 2 `rclpy` 的规划参数侧车。 |

## 二、接通实时 ROS 数据

### 机器狗终端启动 Foxglove Bridge

```bash
cd /home/unitree/legbot_3D_Nav_ros2
source /opt/ros/humble/setup.bash
source install/setup.bash
export ROS_DOMAIN_ID=28
export RMW_IMPLEMENTATION=rmw_cyclonedds_cpp
ros2 run foxglove_bridge foxglove_bridge --ros-args \
  -r __node:=a2w_readonly_bridge \
  --params-file deploy/a2w/foxglove-readonly.yaml
```

| 命令或参数 | 含义 |
|---|---|
| `cd …` | 进入狗端导航工作区，确保下面的相对路径正确。 |
| 两个 `source` | 先加载 ROS 2 Humble，再加载导航工作区的安装环境。重定位分支由此提供 `localizer_interfaces` 等消息类型。 |
| `ROS_DOMAIN_ID=28` | 加入狗端建图或导航栈所在的 DDS 域。现场使用其他域时，填实际值。 |
| `RMW_IMPLEMENTATION=rmw_cyclonedds_cpp` | 让 Foxglove Bridge 与建图、导航和录包使用同一套 ROS 2 中间件 Cyclone DDS。 |
| `ros2 run … --ros-args --params-file …` | 启动 Bridge 并加载仓库的只读配置。它在狗端 `127.0.0.1:8765` 监听，按话题白名单提供数据。 |

保持终端运行。Bridge 可以先于建图或导航节点启动，话题会在节点开始发布后出现。若在现场切换 RMW，先按现有流程退出旧建图或导航会话、Foxglove、RViz 和 TCP 桥，再用 Cyclone DDS 配置启动。记录现场 Bridge 版本与浏览器协商的 WebSocket 子协议。 [Foxglove Bridge 参数](https://github.com/foxglove/foxglove-sdk/blob/main/ros/src/foxglove_bridge/README.md#configuration)

### 机器狗终端启动规划参数侧车

使用另一个狗端终端，按上节加载导航工作区和同一套 ROS 环境，再运行：

```bash
python3 -B deploy/a2w/planner_params.py
```

保持进程运行。侧车在 `127.0.0.1:8768` 监听，可先于导航节点启动。PCT 查询 `/pct_planner`、`/pct_path_mission`，SCAN 查询 `/scan_planner_node`、`/scan_velocity_adapter`。两节点并行读取，每次 HTTP 查询最多等待 3 秒。

### 控制台终端建立 SSH 隧道

```bash
/mnt/c/Windows/System32/OpenSSH/ssh.exe -N -T -o ExitOnForwardFailure=yes \
  -L 127.0.0.1:8765:127.0.0.1:8765 \
  -L 127.0.0.1:8768:127.0.0.1:8768 "$A2W_ROBOT_SSH"
```

- `-N` 只建立转发，`-T` 禁用伪终端。命令持续运行属于正常状态。
- 两条 `-L` 分别转发 Foxglove 的 `8765` 与规划参数侧车的 `8768`。每条转发左侧为控制台的回环监听，右侧为狗端的回环地址。
- `ExitOnForwardFailure=yes` 让本地绑定失败时明确报错退出。若端口被占用，先检查是否已有本次使用的实时转发。

## 三、启动 Caddy 并打开工作台

在**控制台项目根目录**的另一个终端执行。示例将网页和浏览器放在同一台控制台电脑。

```bash
npm ci
npm run build
export A2W_SITE=localhost:8443
export A2W_WEB_ROOT="$PWD/dist"
export A2W_VIEWER_USER=viewer
A2W_VIEWER_PASSWORD_HASH="$(caddy hash-password)"
export A2W_VIEWER_PASSWORD_HASH
caddy validate --config deploy/a2w/Caddyfile --adapter caddyfile
caddy run --config deploy/a2w/Caddyfile --adapter caddyfile
```

| 命令或变量 | 含义 |
|---|---|
| `npm ci` | 按 `package-lock.json` 安装前端依赖。 |
| `npm run build` | 进行类型检查并构建网页，产物位于 `dist/`。 |
| `A2W_SITE` | 浏览器访问的主机名和 HTTPS 端口，需与访问地址一致。跨电脑访问时改为浏览器可解析的控制台地址。 |
| `A2W_WEB_ROOT` | Caddy 提供静态网页的绝对目录。示例从项目根目录指向 `dist/`。 |
| `A2W_VIEWER_USER` | 网页查看账号，与 SSH 登录账号分别配置。 |
| `caddy hash-password` 与后面的 `export` | 交互输入查看密码并把哈希交给 Caddy。浏览器登录时使用原密码。 |
| `caddy validate …` | 检查 Caddyfile 和当前环境变量形成的配置。看到 `Valid configuration` 表示配置有效。 |
| `caddy run …` | 前台启动网关。它提供网页，并将实时、地图、规划参数请求分别代理到 `8765`、`8767`、`8768`。 |

首次访问时，用 `caddy environ` 找到运行 Caddy 的用户所对应的 `caddy.AppDataDir`，将其中的 `pki/authorities/local/root.crt` 加入浏览器信任。打开 [https://localhost:8443/](https://localhost:8443/)，用 `viewer` 登录。在「连接管理」点击「连接 A2W 网关（只读）」后，网页会建立同源 WSS 连接。 [Caddy 本地 HTTPS](https://caddyserver.com/docs/automatic-https#local-https) · [Caddy Basic Auth](https://caddyserver.com/docs/caddyfile/directives/basic_auth)

按需配置地图保存账号 `MAP_SAVE_OPERATOR_USER`、`MAP_SAVE_OPERATOR_PASSWORD_HASH` 与侧车使用的 `MAP_SAVE_TOKEN`。操作员控制使用独立账号，配置见[启用操作员控制](#九启用操作员控制)。

在**控制台**可按需验证参数入口。`curl --user viewer` 会提示输入查看密码。将 `--cacert` 指向上面的 Caddy 根证书。

```bash
curl -fsS --cacert /path/to/root.crt --user viewer https://localhost:8443/api/a2w/planner-params/pct
curl -fsS --cacert /path/to/root.crt --user viewer https://localhost:8443/api/a2w/planner-params/scan
```

响应的 `values` 使用 `/节点名.参数名` 为键，只包含已读取的布尔值、有限数值和字符串。`unavailableNodes` 记录暂未发现服务（`not_ready`）、响应超时（`timeout`）或查询错误（`error`）的节点。其余节点的结果仍会返回。仅在相关模式声明的字段会随实际节点配置出现。导航启动后，可在狗端对照 `ros2 param list /pct_planner`、`ros2 param get /pct_planner tomogram` 和 `ros2 param get /pct_planner plan_timeout` 检查启动值。

## 四、查看实时建图

如果狗端已经在建图，可以直接进入网页查看。否则在**机器狗另一个终端**进入导航工作区，按第二节加载 ROS 环境和 Domain，再运行：

```bash
./map_start.sh a2w_live_preview
```

`map_start.sh` 启动一个建图会话，默认使用 FAST-LIO 和 PGO。`a2w_live_preview` 是本次地图名，需与后续收尾命令对应。终端输出「建图就绪」后，在网页选 **Unitree A2W · 建图**，保持 A2W 网关连接。

- 固定坐标系保持 `camera_init`，查看 `/fast_lio/cloud_registered` 的已配准点云和关键 TF。展开点云属性，可从「实时单帧」切换到「最近 60 秒」观察累积效果。
- 建图轨迹读取 `/path`。狗端默认 `publish.path_en=false` 时，轨迹图层显示无数据，点云和 TF 可正常查看。建图只需要实时数据通道。

结束后如需输出导航地图，在**机器狗导航工作区**运行 `./map_finish.sh a2w_live_preview`。它按狗端收尾流程保存 PCD、生成层析图并结束建图会话。以脚本输出的产物名称和路径为准。

## 五、加载控制台本地地图

控制台需要 Python 3.10 或以上和 NumPy。地图侧车通过本地 `unitree_A2w_nav/tools/lan_map_viewer.py` 读取上游地图格式。若该仓库和控制台项目不在同一父目录，启动时加 `--reader-ws /path/to/unitree_A2w_nav`。狗端校验脚本只依赖 Python 标准库。

### 放置原始地图

两端使用同一场景的同源 PCD 与层析图。以 `indoor_scene9` 为例。

| 文件 | 控制台项目下 | 狗端导航工作区下 |
|---|---|---|
| 原始 PCD | `data/a2w/maps/indoor_scene9.pcd` | `maps/indoor_scene9.pcd` |
| 原始 PCT 层析图 | `data/a2w/tomogram/indoor_scene9_go2.pickle` | `data/tomogram/indoor_scene9_go2.pickle` |

若同级仓库保存了与狗端一致的原始地图，可在**控制台项目根目录**运行：

```bash
mkdir -p data/a2w/maps data/a2w/tomogram
cp -n ../unitree_A2w_nav/maps/indoor_scene9.pcd data/a2w/maps/
cp -n ../unitree_A2w_nav/data/tomogram/indoor_scene9_go2.pickle data/a2w/tomogram/
```

`mkdir -p` 创建两类地图的固定目录。`cp -n` 分别复制两份原始文件，并保留已有副本。新旧文件同名时，侧车启动校验仍按原始字节内容比较。地图目录由 Git 忽略。

### 启动侧车与验证地图

在**控制台项目根目录**的新终端启动。复用第一节的 SSH 与工作区变量。

```bash
python3 -B deploy/a2w/console_maps.py serve --source local \
  --pcd indoor_scene9 --tomogram indoor_scene9_go2
```

| 参数 | 含义 |
|---|---|
| `python3 -B` | 执行部署脚本，避免生成 Python 字节码缓存。 |
| `serve --source local` | 在控制台启动本地地图侧车。`local` 是默认模式，显式写出便于确认本次来源。 |
| `--pcd indoor_scene9` | 选择控制台 `data/a2w/maps/indoor_scene9.pcd`，参数填写去掉扩展名的文件名。 |
| `--tomogram indoor_scene9_go2` | 选择控制台 `data/a2w/tomogram/indoor_scene9_go2.pickle`，参数填写去掉扩展名的文件名。 |
| `--reader-ws`（可选） | 指向控制台上包含地图读取器的机器人源码仓库。它与狗端的 `A2W_ROBOT_WS` 各自独立。 |

侧车先在控制台计算原始文件摘要并生成抽样数据，然后通过 SSH 调用狗端 `a2w_map_contract.py verify`。双方的文件名、字节数和 SHA-256 匹配后才开始监听。正常启动会先打印「A2W 地图校验通过」，再打印「A2W 地图服务 127.0.0.1:8767」。保持该终端运行。

可从**控制台另一个终端**读取地图清单。这个请求获取 JSON 元数据。

```bash
curl -fsS http://127.0.0.1:8767/api/a2w/map
```

`curl -f` 让 HTTP 错误返回非零退出码，`-sS` 隐藏进度并保留错误信息。清单中的 `mapContract.mapId` 对应两份原始文件的身份，`version` 对应侧车当前发布的抽样快照。网页会用 `X-A2W-Map-Version` 核对清单和两份二进制响应的版本。

## 六、查看 2.5D 导航和叠加实时路径

### 先看静态地形

在已连接 A2W 网关的网页切换到 **Unitree A2W · 导航**，固定坐标系选择 `map`。打开「离线 PCD 点云地图」与「层析地图」。侧车刚启动或地图变更后，点击「刷新离线地图」。

用 `3D` 视角查看坡道、台阶和楼层高差，展开「层析地图」后可在「层析切片」中查看全部或单层。切到 `2D` 可俯视。静态地形在地图校验通过且实时网关已连接时即可显示。

### 启动配对导航

从建图切过来时，先在狗端完成建图收尾。新会话切换时重启只读 Foxglove Bridge，再让网页重连，使上一会话的 TF 和路径退出当前视图。

在**控制台项目根目录**的另一个终端执行。地图侧车需保持运行。

```bash
python3 -B deploy/a2w/console_maps.py nav -- --wait-click --no-ready
```

| 参数 | 含义 |
|---|---|
| `nav` | 读取控制台 `8767` 当前清单中的 `mapContract`，然后把契约送给狗端 `a2w_map_contract.py launch`。狗端再次核对原件，通过后调用自己的 `nav_start.sh`。 |
| `--` | 把之后的选项转交狗端原导航脚本。层析图名由契约生成，重定位分支还会收到校验过的绝对 PCD 路径，并沿用机器狗的 `.meta.json` 同源校验。 |
| `--wait-click` | 等待 RViz 的 Publish Point 目标。 |
| `--no-ready` | 保留手动就绪。它放在 `--wait-click` 后，覆盖该选项原有的自动就绪设置。 |

成功时，控制台看到狗端「A2W 地图校验通过」以及导航脚本的启动输出。现场导航就绪并发布任务后，浏览器从实时通道收到 `/pct_path` 与 `/local_planner/optimal_path`，将 PCT 全局路径和 SCAN 局部路径叠加到地图上。网页查看账号可以监看该过程。

换地图时，先结束当前导航，用新的文件名重启侧车，再通过配对入口启动导航并刷新网页地图。

### 核对实际速度与规划参数

速度遥测使用 Unitree SDK2 DDS Domain 0 的 `rt/lf/sportmodestate`。首次在目标固件部署时，记录 SDK 状态的线速度、姿态和偏航角速度。在可安全进行遥控的场地，观察静止、前后移动、左右移动和两向原地转身，并在转过约 90° 后再做一次前进，区分 SDK 线速度是机体系还是里程计参考系。确认参考轴与符号后，在**狗端导航工作区**的 `.a2_velocity_frame` 写入一行 `body` 或 `world`。`world` 要求 SDK 线速度与同帧 IMU 姿态使用同一参考坐标系；启动脚本据此转换为机体系。导航和建图脚本都会读取该文件，直接在狗端启动时可用 `A2_VELOCITY_FRAME` 环境变量覆盖。现场尚未确认时保持默认禁用，也可写入 `disabled`。

重启导航或建图会话后，在**狗端**按第二节加载同样的 ROS Domain 和 RMW，查看 ROS 速度：

```bash
ros2 topic info /a2/telemetry/velocity
ros2 topic echo /a2/telemetry/velocity --qos-reliability best_effort
```

消息类型为 `geometry_msgs/msg/TwistStamped`，帧为 `base`。同时查看网页左侧「实际速度」卡，核对 `linear.x` 以前方为正，`linear.y` 以左方为正，单位为 m/s。`angular.z` 俯视逆时针为正，单位为 rad/s。有效零速度显示 `0.00`，停止收到样本 500 ms 后显示 `—`。运动由现场遥控器或导航栈执行。

右栏选择 `PCT Planner` 和 `SCAN Planner` 后各读取一次参数，可手动刷新。参数项所需字段齐备时可开关对应几何叠加。旧网关缺少参数入口时，网页仍可查看原有实时图层。

## 七、SSH 地图转发

需要复用旧方式时，在**机器狗导航工作区**部署 `tools/a2w_map_sidecar.py` 和 `deploy/a2w/a2w_map_contract.py`，保持相对目录。狗端使用 NumPy 和工作区内的地图读取器来抽样。

```bash
A2W_WS=/home/unitree/legbot_3D_Nav_ros2
python3 -B tools/a2w_map_sidecar.py --ws "$A2W_WS" \
  --pcd indoor_scene9 --tomogram indoor_scene9
```

`--ws` 指向狗端地图和读取器所在的工作区。只有同时配置两份地图时，新侧车才给出完整的 `mapContract`。旧版侧车仍可提供地图浏览，配对导航入口要求完整契约。

停止控制台的本地地图侧车后，在**控制台项目根目录**运行：

```bash
A2W_MAP_SOURCE=ssh python3 -B deploy/a2w/console_maps.py serve
```

`A2W_MAP_SOURCE=ssh` 令 `serve` 建立地图 SSH 端口转发，也可用 `serve --source ssh`。此模式从狗端侧车把抽样地图转发到控制台 `8767`。实时 WSS 继续走独立的 `8765` 隧道。两个地图模式共用 `8767`，切换时先停止当前进程。

## 八、按链路排查

| 现象 | 检查顺序 |
|---|---|
| 网页证书错误或反复要求登录 | 用配置中的 `A2W_SITE` 打开页面，检查访问设备对 Caddy 根证书的信任，再检查查看账号密码。 |
| 网页可打开，A2W 网关无法连接 | 检查浏览器网络面板的 `/api/a2w/ws`。正常升级状态是 `101`。依次检查控制台实时转发和狗端 Foxglove Bridge，尤其是两端 `8765`。 |
| 网页可查看，控制入口不可用 | 检查 `/api/a2w/control-ws`。`401` 或 `403` 时核对操作员登录、Origin 与 Caddy 账号配置。`502` 时检查控制台 `8766` 转发、狗端控制 Bridge 与版本门禁。 |
| 网关已连接，点云或 TF 无数据 | 确认相应的建图或导航节点正在发布，Bridge 的 ROS Domain 和 RMW 与它们一致。在狗端加载 ROS 环境，设置 `RMW_IMPLEMENTATION=rmw_cyclonedds_cpp` 后运行 `ros2 topic list`。若 ROS CLI 守护进程仍用旧 RMW，先在相同 ROS Domain 下运行 `ros2 daemon stop` 再查询。 |
| 规划参数读取失败或只返回部分 | 查阅第三节的两个 HTTPS 入口。`404` 时检查 Caddy 配置版本，`502` 时检查控制台 `8768` 转发与狗端侧车。收到 `not_ready` 时检查导航节点是否启动、两端 ROS Domain 与 RMW 是否一致，再刷新参数。 |
| 网页实际速度一直等待或超时 | 先在狗端查看 `/a2/telemetry/velocity`，检查速度参考系配置和 SDK 状态源。狗端有样本时，确认 Foxglove 已加载包含该话题的新白名单并重连网页。 |
| 侧车报「地图校验未通过」 | 核对两端对应文件名、原始文件内容和狗端工作区路径，检查是否复制了 Git LFS 指针。文件名一致时也应检查内容摘要。 |
| 侧车正常但地图未出现 | 先从控制台读取 `/api/a2w/map`，确认清单两份地图都有点数。回到网页确认 A2W 已连接，导航预设的地图图层开启，再点「刷新离线地图」。 |
| 底图有了，实时路径缺失或提示缺 TF | 确认狗端已就绪并有导航任务，查看网页话题检查器的 `/pct_path`、`/local_planner/optimal_path`、`/tf` 和 `/tf_static`，核对 `camera_init` 到 `map` 的变换。重定位分支还需确认对齐有效。 |

联调可先使用隔离 ROS 域或现有 bag。检查晚加入时的 `/tf_static` 与锁存路径、导航地图配准和实际帧率。现有 RViz TCP 中继可另行运行。 [A2W 设计评审](./devel/2026-12-04-a2w-live-layers-design.md#九实施评审与联调门槛)

## 九、启用操作员控制

查看账号和地图保存账号仅能使用只读实时通道。操作员账号同时能查看、发送导航目标点和使用遥控。控制端口只在狗端和控制台各自的回环地址监听，通过独立 SSH 隧道和 Caddy HTTPS 提供访问。

1. **狗端**保留第二节的只读 Bridge，并在另一个终端加载相同的 Humble 环境、工作区、ROS Domain 和 RMW，执行：

   ```bash
   bash deploy/a2w/start-control-bridge.sh
   ```

   脚本在启动前检查 Debian 软件包 `ros-humble-foxglove-bridge`。要求已安装 `3.7.0` 或以上版本以强制执行客户端发布白名单。旧版本继续使用 `8765` 只读服务。升级旧部署时，先将 `8765` 切换到 `foxglove-readonly.yaml`，再启动 `8766`。

2. **控制台**另开一个终端转发操作员 Bridge：

   ```bash
   ssh -N -T -o ExitOnForwardFailure=yes \
     -L 127.0.0.1:8766:127.0.0.1:8766 "$A2W_ROBOT_SSH"
   ```

   同站部署 Go2 时，须先将 Go2 的 Foxglove Bridge、自定义代理和 SSH 转发一起迁移到 `8771`，避免查看路由连入控制端口。 [Go2 同站部署](go2-sim-guide.md)

3. **控制台 Caddy**使用第三节的查看账号，同时设置独立的操作员账号。操作员用户名须与查看、地图保存账号不同。

   ```bash
   export TELEOP_OPERATOR_USER=motion_operator
   TELEOP_OPERATOR_PASSWORD_HASH="$(caddy hash-password)"
   export TELEOP_OPERATOR_PASSWORD_HASH
   caddy validate --config deploy/a2w/Caddyfile --adapter caddyfile
   caddy run --config deploy/a2w/Caddyfile --adapter caddyfile
   ```

   修改账号后重启原 Caddy 进程。用独立浏览器会话和操作员身份登录站点，在「连接管理」连接 A2W，然后在键盘遥控面板显式连接操作员通道。使用查看账号核对 `/api/a2w/ws` 可升级到 `101`，`/api/a2w/control-ws` 返回 `401` 或 `403`。

控制 Bridge 发布白名单仅包括 `/clicked_point`、`/console/teleop/cmd_vel`、`/console/teleop/action` 和 `/console/teleop/estop`。能力和脱敏状态可以在两个通道订阅。含租约令牌的 `/console/teleop/lease_grant` 仅通过操作员通道公布。操作员账号只分发给受信任人员。Caddy 的账号凭证到达 ROS 之前会被移除，狗端另外要求隔离 ROS/DDS 网络和信任域。使用独立 VLAN、主机防火墙或 DDS 安全策略限制 ROS 发布者。若部署自定义 ROS 命名空间，同步修改机器人、前端和双 Bridge 的话题白名单。

`8766` 回环端口属于受信部署环境。给其他用户提供查看服务时，将 Caddy 和 SSH 隧道放在独立网关主机或网络命名空间，只对用户开放 Caddy 的 HTTPS 端口。共享主机上应通过本机防火墙限制控制端口仅供 Caddy 进程访问。

### 自定义命名空间与其他机型

默认总线前缀为 `/console/teleop`。使用其他前缀时，将机器人端 `teleop_namespace`、构建时的 `VITE_TELEOP_NAMESPACE` 及双 Bridge 白名单同步到同一命名空间。若改用其他同源控制路由，配置 `VITE_TELEOP_CONTROL_PATH` 及对应的 Caddy 鉴权路由。

适配器须提供标准 ROS 2 消息和 v1 能力、状态与回执。租约通过操作员专用 `lease_grant` 返回，共享 `state` 只包含脱敏回执和下一条速度可用的最小代次 `minMotionEpoch`。差速车应声明 `supportsStrafe: false`，没有扩展动作时公布空 `actions`。Nav2 差速或全向适配器应在遥控接管时取消当前 Nav2 Goal，并将限幅后的遥控速度送入 `twist_mux`，释放后等待新目标。 [分层遥控总线与扩展规范](devel/2026-12-10-layered-teleop-design.md)

### 运动与现场验证

在狗端使用 `./teleop_start.sh` 启动纯遥控转接，也可在建图期间使用。网页遥控与导航联用时，完成建图收尾后在导航启动参数中追加 `--enable-teleop`。RViz TCP 桥改用 `8772`，为操作员 Foxglove 上游保留 `8766`。静态 `/cmd_vel` 导航被遥控抢占后须重新启动导航。

遥控须等待狗端运动转接在线并确认租约，再通过九宫格点按或键盘选择方向。按键放开后持续运动，后续方向覆盖原方向。`K`、空格或 `Esc` 发出软停。阻尼急停可能使机身下沉或失稳。网页停止与软件急停受网络和进程状态影响，现场全程保留独立物理遥控器和安全员。首次上机按设计的[真机放行矩阵](devel/2026-12-10-layered-teleop-design.md#3-真机放行验收矩阵全部通过方可上机放行)测量制停时间与距离，再开放移动场景。

### 网页导航目标

- 默认两步确认。点击场景工具栏「导航目标点」或任务栏「在地图上点击选点」，在场景中拾取带高度的 `map` 坐标，核对 `X / Y / Z` 后点击「发送目标点」。该操作向 `/clicked_point` 发布 `geometry_msgs/msg/PointStamped`。
- 「点击即发送（单次直发）」仅本次会话有效，刷新或断连后关闭。拾取参考平面时进入草稿确认。
- 重定位模式要求 `/localizer/alignment` 有效。下发依赖已同步的机器人 ROS 时钟。遥控持有租约期间，狗端拒绝新导航目标。

可在安装 Caddy 2.10+ 与 Python PyYAML 的控制台运行 `python3 -B -m unittest tools.test_a2w_teleop_gateway -v`，用本地替身检查版本和 Caddy 路由。

## 本地回放记录（2026-12-05）

- 用 Humble 消息序列化生成 TF、FAST-LIO 点云、建图路径、PCT 路径和 SCAN Marker 样本，经本地 Foxglove SDK 协议测试端点送到浏览器。地图请求由实际侧车处理，使用机器人仓库中的 `indoor_scene9.pcd` 与 `indoor_scene9_go2.pickle`。
- Edge WebGL2 在 `1920×1080` 和 `1440×900` 验证预设切换、2D/3D、5 个层析切片、TF 标签、弹窗层级及断开重连和返回演示。两档分辨率无横向溢出与控制台错误。
- 本地 Caddy 通过 HTTPS/WSS 鉴权检查。未携带凭证访问地图和 WebSocket 返回 `401`，授权 WebSocket 升级返回 `101`。地图写请求与异源 WebSocket 请求被网关拒绝。
- 真机 Foxglove Bridge 版本、DDS 晚加入重放以及机载负载与实际帧率仍需现场测量。

- 以真实地图副本和导航替身经本地 OpenSSH 验证两种地图模式。在本地模式，校验和启动各发送 372 字节契约。狗端层析图同名同大小但内容改动后，门禁拒绝启动。SSH 模式成功通过端口转发获取同一地图清单和二进制响应。
