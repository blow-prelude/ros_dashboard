# Unitree A2W 详细操作指南

在控制台查看机器狗的实时建图，或加载控制台本机的 PCD 和 PCT 层析图，叠加 2.5D 导航路径。快速命令见 [README 的 A2W 真机图层](../README.md#unitree-a2w-真机图层)。

## 数据怎么流到网页

```mermaid
flowchart LR
    subgraph robot["机器狗"]
        ros["ROS 2 建图或导航节点"]
        bridge["只读 Foxglove Bridge<br/>127.0.0.1:8765"]
        robotFiles["狗端 PCD 和层析图"]
        guard["地图校验脚本"]
        nav["nav_start.sh"]
        ros -->|"点云、TF、Path、Marker"| bridge
        robotFiles --> guard
        guard -->|"再次核对通过后启动"| nav
        nav --> ros
    end
    subgraph console["控制台"]
        tunnel["SSH 本地转发<br/>127.0.0.1:8765"]
        consoleFiles["data/a2w 下的原始地图"]
        maps["本地地图侧车<br/>127.0.0.1:8767"]
        caddy["Caddy 网关<br/>HTTPS 8443"]
        launcher["console_maps.py nav"]
        consoleFiles --> maps
        tunnel --> caddy
        maps --> caddy
        maps -->|"读取当前清单"| launcher
    end
    bridge -->|"实时数据经过 SSH 隧道"| tunnel
    maps -.->|"SSH 发送地图契约，校验通过才监听"| guard
    launcher -.->|"SSH 传入当前地图契约"| guard
    caddy -->|"WSS 实时数据、HTTPS 地图"| browser["浏览器图层"]
```

| 通道 | 网页入口 | 数据怎么走 |
|---|---|---|
| 实时数据 | `wss://localhost:8443/api/a2w/ws` | 狗端 ROS 2 话题 → Foxglove Bridge → 控制台的 SSH 转发端口 `8765` → Caddy → 浏览器。浏览器按可见图层订阅和解码。 |
| 离线地图 | `https://localhost:8443/api/a2w/map`，以及其下的 `/pcd`、`/tomogram` | 控制台地图侧车从本机磁盘读取，默认每份最多抽样 30 万点。网页先取 JSON 清单，再下载对应的二进制点数据。请求经 Caddy 转发到控制台 `8767`。 |
| 地图校验 | 控制台终端的 `console_maps.py serve` 和 `console_maps.py nav` | SSH 远程执行狗端校验脚本，传递文件名、字节数与 SHA-256 的 JSON 契约。默认本地模式的大地图文件通过控制台侧车提供。 |

浏览器统一访问网关的 HTTPS 站点。Caddy 完成网页账号鉴权后才转发请求。`8765` 和 `8767` 都是控制台的回环端口。狗端 ROS 节点和 Foxglove Bridge 使用相同的 ROS Domain 和 Cyclone DDS。 [ROS 2 RMW 配置](https://github.com/ros2/ros2_documentation/blob/humble/source/How-To-Guides/Working-with-multiple-RMW-implementations.rst)

## 一、部署狗端配置和校验脚本

示例使用机器狗 `unitree@192.168.123.164`，导航工作区为 `/home/unitree/legbot_3D_Nav_ros2`。按现场替换这两项。机器狗需有已构建的 ROS 2 Humble 工作区、Foxglove Bridge 和 `ros-humble-rmw-cyclonedds-cpp`。运行 RViz 或 ROS 桥接的操作电脑也要安装该 RMW。仅运行网页网关的控制台需有 Node.js 20 或以上和 Caddy 2.8 或以上。控制台使用已核对主机密钥的免交互 SSH，便于地图脚本在启动时直接校验。

在**控制台项目根目录**运行。后续新打开的控制台终端也要使用相同的两个变量。

```bash
export A2W_ROBOT_SSH=unitree@192.168.123.164
export A2W_ROBOT_WS=/home/unitree/legbot_3D_Nav_ros2

ssh "$A2W_ROBOT_SSH" "mkdir -p -- '$A2W_ROBOT_WS/deploy/a2w'"
scp deploy/a2w/foxglove-readonly.yaml deploy/a2w/a2w_map_contract.py \
  "$A2W_ROBOT_SSH:$A2W_ROBOT_WS/deploy/a2w/"
```

| 命令或变量 | 含义 |
|---|---|
| `A2W_ROBOT_SSH` | SSH 的登录账号与目标地址。转发、复制部署文件和远端校验都使用它。 |
| `A2W_ROBOT_WS` | **狗端**导航工作区的绝对路径。校验脚本也从这里查找狗端原始地图和 `nav_start.sh`。 |
| `ssh … mkdir -p -- …` | 在机器狗上创建部署子目录。目录已存在时会继续使用。 |
| `scp …` | 复制 Foxglove 配置和标准库地图校验脚本。配置决定可订阅话题，脚本负责地图复核和导航入口。 |

## 二、接通实时 ROS 数据

### 机器狗终端启动 Foxglove Bridge

```bash
cd /home/unitree/legbot_3D_Nav_ros2
source /opt/ros/humble/setup.bash
source install/setup.bash
export ROS_DOMAIN_ID=28
export RMW_IMPLEMENTATION=rmw_cyclonedds_cpp
ros2 run foxglove_bridge foxglove_bridge --ros-args \
  --params-file deploy/a2w/foxglove-readonly.yaml
```

| 命令或参数 | 含义 |
|---|---|
| `cd …` | 进入狗端导航工作区，确保下面的相对路径正确。 |
| 两个 `source` | 先加载 ROS 2 Humble，再加载导航工作区的安装环境。重定位分支由此提供 `localizer_interfaces` 等消息类型。 |
| `ROS_DOMAIN_ID=28` | 加入狗端建图或导航栈所在的 DDS 域。现场使用其他域时，填实际值。 |
| `RMW_IMPLEMENTATION=rmw_cyclonedds_cpp` | 让 Foxglove Bridge 与建图、导航和录包使用同一套 ROS 2 中间件 Cyclone DDS。 |
| `ros2 run … --ros-args --params-file …` | 启动 Bridge 并加载仓库的只读配置。它在狗端 `127.0.0.1:8765` 监听，按话题白名单提供数据，开放的能力为 `time`。 |

保持终端运行。Bridge 可以先于建图或导航节点启动，话题会在节点开始发布后出现。若在现场切换 RMW，先按现有流程退出旧建图或导航会话、Foxglove、RViz 和 TCP 桥，再用 Cyclone DDS 配置启动。记录现场 Bridge 版本与浏览器协商的 WebSocket 子协议。 [Foxglove Bridge 参数](https://github.com/foxglove/foxglove-sdk/blob/main/ros/src/foxglove_bridge/README.md#configuration)

### 控制台终端建立 SSH 隧道

```bash
ssh -N -T -o ExitOnForwardFailure=yes \
  -L 127.0.0.1:8765:127.0.0.1:8765 "$A2W_ROBOT_SSH"
```

- `-N` 只建立转发，`-T` 禁用伪终端。命令持续运行属于正常状态。
- `-L` 左半段是控制台监听的 `127.0.0.1:8765`，右半段是从机器狗访问的 `127.0.0.1:8765`。Caddy 连到左端，就能通过 SSH 到达狗端 Foxglove。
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
| `caddy run …` | 前台启动网关。它提供网页，将 `/api/a2w/ws` 代理到 `8765`，将地图 API 代理到 `8767`。 |

首次访问时，用 `caddy environ` 找到运行 Caddy 的用户所对应的 `caddy.AppDataDir`，将其中的 `pki/authorities/local/root.crt` 加入浏览器信任。打开 [https://localhost:8443/](https://localhost:8443/)，用 `viewer` 登录。在「连接管理」点击「连接 A2W 网关（只读）」后，网页会建立同源 WSS 连接。 [Caddy 本地 HTTPS](https://caddyserver.com/docs/automatic-https#local-https) · [Caddy Basic Auth](https://caddyserver.com/docs/caddyfile/directives/basic_auth)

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

成功时，控制台看到狗端「A2W 地图校验通过」以及导航脚本的启动输出。现场导航就绪并发布任务后，浏览器从实时通道收到 `/pct_path` 与 `/local_planner/optimal_path`，将 PCT 全局路径和 SCAN 局部路径叠加到地图上。机器狗负责导航和现场操作，网页负责只读监看。

换地图时，先结束当前导航，用新的文件名重启侧车，再通过配对入口启动导航并刷新网页地图。

## 七、SSH 地图转发

需要复用旧方式时，在**机器狗导航工作区**部署 `tools/a2w_map_sidecar.py` 和 `deploy/a2w/a2w_map_contract.py`，保持相对目录。狗端使用 NumPy 和工作区内的地图读取器来抽样。

```bash
A2W_WS=/home/unitree/legbot_3D_Nav_ros2
python3 -B tools/a2w_map_sidecar.py --ws "$A2W_WS" \
  --pcd indoor_scene9 --tomogram indoor_scene9_go2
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
| 网关已连接，点云或 TF 无数据 | 确认相应的建图或导航节点正在发布，Bridge 的 ROS Domain 和 RMW 与它们一致。在狗端加载 ROS 环境，设置 `RMW_IMPLEMENTATION=rmw_cyclonedds_cpp` 后运行 `ros2 topic list`。若 ROS CLI 守护进程仍用旧 RMW，先在相同 ROS Domain 下运行 `ros2 daemon stop` 再查询。 |
| 侧车报「地图校验未通过」 | 核对两端对应文件名、原始文件内容和狗端工作区路径，检查是否复制了 Git LFS 指针。文件名一致时也应检查内容摘要。 |
| 侧车正常但地图未出现 | 先从控制台读取 `/api/a2w/map`，确认清单两份地图都有点数。回到网页确认 A2W 已连接，导航预设的地图图层开启，再点「刷新离线地图」。 |
| 底图有了，实时路径缺失或提示缺 TF | 确认狗端已就绪并有导航任务，查看网页话题检查器的 `/pct_path`、`/local_planner/optimal_path`、`/tf` 和 `/tf_static`，核对 `camera_init` 到 `map` 的变换。重定位分支还需确认对齐有效。 |

联调可先使用隔离 ROS 域或现有 bag。检查晚加入时的 `/tf_static` 与锁存路径、导航地图配准和实际帧率。现有 RViz TCP 中继可另行运行。 [A2W 设计评审](./devel/2026-12-04-a2w-live-layers-design.md#九实施评审与联调门槛)

## 本地回放记录（2026-12-05）

- 用 Humble 消息序列化生成 TF、FAST-LIO 点云、建图路径、PCT 路径和 SCAN Marker 样本，经本地 Foxglove SDK 协议测试端点送到浏览器。地图请求由实际侧车处理，使用机器人仓库中的 `indoor_scene9.pcd` 与 `indoor_scene9_go2.pickle`。
- Edge WebGL2 在 `1920×1080` 和 `1440×900` 验证预设切换、2D/3D、5 个层析切片、TF 标签、弹窗层级及断开重连和返回演示。两档分辨率无横向溢出与控制台错误。
- 本地 Caddy 通过 HTTPS/WSS 鉴权检查。未携带凭证访问地图和 WebSocket 返回 `401`，授权 WebSocket 升级返回 `101`。地图写请求与异源 WebSocket 请求被网关拒绝。
- 真机 Foxglove Bridge 版本、DDS 晚加入重放以及机载负载与实际帧率仍需现场测量。

- 以真实地图副本和导航替身经本地 OpenSSH 验证两种地图模式。在本地模式，校验和启动各发送 372 字节契约。狗端层析图同名同大小但内容改动后，门禁拒绝启动。SSH 模式成功通过端口转发获取同一地图清单和二进制响应。
