# ROS Console · ROS 2 网页机器人工作台

基于 React、TypeScript、Vite 和 Three.js 的 ROS 2 网页工作台，支持离线演示、Unitree A2W 只读图层、Go2 / Go2w 仿真实时建图和浏览器本地地图查看。

- **设计文档**：
  - 总体三阶段规划：[docs/devel/ros2-workbench-plan-v2.md](docs/devel/ros2-workbench-plan-v2.md)
  - 第一阶段详细设计：[docs/devel/2026-11-22-phase1-workbench-design.md](docs/devel/2026-11-22-phase1-workbench-design.md)
  - v2 界面原型预览：[docs/devel/prototypes-v2/index.html](docs/devel/prototypes-v2/index.html)
  - 进入第二阶段前的真机对接契约模板：[docs/backend-contract-template.md](docs/backend-contract-template.md)
  - Go2 / Go2w 仿真与文件地图：[接入设计](docs/devel/2026-12-05-go2-sim-mapping-design.md)

---

## 快速启动

环境要求：Node.js `>= 20`（本机验证版本 `v22.22.1` / npm `10.9.4`）。

```bash
# 1. 安装依赖（仓库已锁 package-lock.json）
npm ci

# 2. 启动本地开发服务器
npm run dev -- --host 127.0.0.1

# 3. 运行全套质量检查（ESLint + TypeScript + Vitest 单元测试 + 生产构建）
npm run check

# 4. 本地预览生产构建产物
npm run preview -- --host 127.0.0.1
```

---

## Go2 / Go2w 仿真建图与本地地图

[详细使用指南](docs/go2-sim-guide.md)包含 Gazebo 与 FAST-LIO2 启动、只读桥接、浏览器预设、PCD / PCT pickle 导入、与 A2W 同站部署及故障排查。

## Unitree A2W 真机图层

**[Unitree A2W 详细操作指南](docs/a2w-live-deploy.md)** 按机器狗、控制台和浏览器说明每一步命令，并展示实时数据、本地离线地图和地图校验如何经过各个端口。

### 公共准备

以下步骤假定 Caddy 和浏览器运行在同一台控制台电脑，机器狗运行已构建的 ROS 2 Humble 导航工作区并已安装 Foxglove Bridge 和 Cyclone DDS（`ros-humble-rmw-cyclonedds-cpp`）。控制台需要 Node.js 20 或以上及 Caddy 2.10 或以上。示例中的 SSH 目标和狗端目录按现场修改。

1. **控制台终端，复制部署文件。** 在本项目根目录执行。SSH 需可免交互登录，且已核对主机密钥。后续在控制台新开终端时，复用这两个环境变量。

   ```bash
   export A2W_ROBOT_SSH=unitree@192.168.123.164
   export A2W_ROBOT_WS=/home/unitree/legbot_3D_Nav_ros2

   ssh "$A2W_ROBOT_SSH" "mkdir -p -- '$A2W_ROBOT_WS/deploy/a2w'"
   scp deploy/a2w/foxglove.yaml deploy/a2w/a2w_map_contract.py \
     "$A2W_ROBOT_SSH:$A2W_ROBOT_WS/deploy/a2w/"
   ```

2. **机器狗终端，启动 Foxglove Bridge（单通道 `8765`）。** 保持该终端运行，ROS Domain 要与狗端建图或导航栈一致，示例使用 `28`。

   ```bash
   cd /home/unitree/legbot_3D_Nav_ros2
   source /opt/ros/humble/setup.bash
   source install/setup.bash
   export ROS_DOMAIN_ID=28
   export RMW_IMPLEMENTATION=rmw_cyclonedds_cpp
   ros2 run foxglove_bridge foxglove_bridge --ros-args \
     -r __node:=a2w_bridge \
     --params-file deploy/a2w/foxglove.yaml
   ```

3. **控制台终端，转发实时数据。** 使用windows原生的ssh转发。两套流程均使用这条转发，只占用控制台 `127.0.0.1:8765` 与 `8768`。

   ```bash
   /mnt/c/Windows/System32/OpenSSH/ssh.exe -N -T -o ExitOnForwardFailure=yes \
     -L 127.0.0.1:8765:127.0.0.1:8765 \
     -L 127.0.0.1:8768:127.0.0.1:8768 "$A2W_ROBOT_SSH"
   ```

4. **控制台另一终端，构建并启动网页网关。** 在本项目根目录执行。运行 `caddy hash-password` 时输入网页登录账号的密码（单账号即拥有查看、导航目标点、遥控与地图保存全部权限）。

   ```bash
   npm ci
   npm run build
   export A2W_SITE=localhost:8443
   export A2W_WEB_ROOT="$PWD/dist"
   export A2W_USER=operator
   A2W_PASSWORD_HASH="$(caddy hash-password)"
   export A2W_PASSWORD_HASH
   caddy run --config deploy/a2w/Caddyfile --adapter caddyfile
   ```

   首次访问时，把该 Caddy 实例数据目录下的 `pki/authorities/local/root.crt` 加入浏览器信任。用 `caddy environ` 查看 `caddy.AppDataDir`。然后打开 [https://localhost:8443/](https://localhost:8443/)，使用刚设置的账号密码登录。跨电脑查看时，用浏览器能解析的控制台主机名替换 `A2W_SITE`，并用相同的主机名和端口访问。真机预设通过这个单通道网关接入 ROS、目标点发布、遥控与地图。 [Caddy 本地 HTTPS](https://caddyserver.com/docs/automatic-https#local-https)

遥控、导航目标点与狗端转接启动详见：[A2W 真机部署与遥控指南](docs/a2w-live-deploy.md#九网页遥控与导航目标)。

### 查看实时建图

1. **机器狗另开终端，启动建图。** 已有建图会话时直接使用该会话。示例使用默认 PGO 模式，`a2w_live_preview` 是本次地图名。

   ```bash
   cd /home/unitree/legbot_3D_Nav_ros2
   source /opt/ros/humble/setup.bash
   source install/setup.bash
   export ROS_DOMAIN_ID=28
   export RMW_IMPLEMENTATION=rmw_cyclonedds_cpp
   ./map_start.sh a2w_live_preview
   ```

2. 在控制台网页打开「显示图层 → 配置预设」，选择 **Unitree A2W · 建图**。打开「连接管理」，点击「连接 A2W 网关（只读）」，看到已连接后关闭弹窗。
3. 固定坐标系使用 `camera_init`，勾选「FAST-LIO 去畸变点云」和「关键 TF 坐标系」。在点云属性中把「建图预览」从「实时单帧」切到「最近 60 秒」，可以观察点云随建图累积。建图轨迹在狗端发布 `/path` 时出现。建图阶段只需实时通道。

### 加载本地离线地图并查看 2.5D 导航

1. **准备同一场景的 PCD 与层析图。** 控制台和机器狗各保留一份原始文件。以 `indoor_scene9` 为例，文件位置如下。

   | 文件 | 控制台项目下 | 狗端导航工作区下 |
   |---|---|---|
   | PCD | `data/a2w/maps/indoor_scene9.pcd` | `maps/indoor_scene9.pcd` |
   | PCT 层析图 | `data/a2w/tomogram/indoor_scene9_go2.pickle` | `data/tomogram/indoor_scene9_go2.pickle` |

   本机有同级 `unitree_A2w_nav` 仓库和地图原件时，可从控制台项目根目录复制。下面的命令会保留目录中已有的副本。

   ```bash
   mkdir -p data/a2w/maps data/a2w/tomogram
   cp -n ../unitree_A2w_nav/maps/indoor_scene9.pcd data/a2w/maps/
   cp -n ../unitree_A2w_nav/data/tomogram/indoor_scene9_go2.pickle data/a2w/tomogram/
   ```

2. **在控制台启动本地地图服务。** 控制台需要 Python 3.10 或以上、NumPy 和上游地图读取器。默认在同级 `unitree_A2w_nav` 中查找。仓库在其他位置时加 `--reader-ws /path/to/unitree_A2w_nav`。

   ```bash
   python3 -B deploy/a2w/console_maps.py serve --source local \
     --pcd indoor_scene9 --tomogram indoor_scene9_go2
   ```

   脚本通过 SSH 和狗端核对原始文件的 SHA-256。通过后，终端会显示地图服务正在监听 `127.0.0.1:8767`。保留该终端运行，原始地图及抽样文件都由控制台本机读取。

3. **在网页查看地图。** 确认已连接 A2W 网关后，选择 **Unitree A2W · 导航**，固定坐标系使用 `map`。打开「离线 PCD 点云地图」与「层析地图」，在后者的「层析切片」里选全部或单层。用 `3D` 视角观察台阶、坡道和楼层高差，也可以切到 `2D` 俯视。侧车刚启动或换图后，点「刷新离线地图」。地图源与文件名由部署命令指定。只看静态地形时，到这里即可。
4. **需要实时导航路径时，走配对启动入口。** 从建图切到导航时，先在狗端用 `./map_finish.sh a2w_live_preview` 保存并结束建图，地图名按本次会话修改。然后重启只读 Foxglove Bridge 并在网页重连，以清理旧会话的 TF 和路径。随后在控制台另一个终端启动导航。

   ```bash
   python3 -B deploy/a2w/console_maps.py nav -- --wait-click --no-ready
   ```

   狗端复核当前清单中的文件后才会启动 `nav_start.sh`。上面的写法等待 RViz 点击目标，并保留手动就绪。现场导航流程就绪并发布任务后，网页会叠加 PCT 全局路径和 SCAN 局部路径。网页提供只读监看。

原地图 SSH 转发仍可通过 `A2W_MAP_SOURCE=ssh` 启用。 [SSH 地图转发步骤](docs/a2w-live-deploy.md#七ssh-地图转发)

## 第一阶段演示玩法

演示模式使用明确标注的离线模拟数据。

1. **切换演示设备**：顶栏下拉或点击“连接管理”可在 `Rover-01`（差速底盘）与 `Rover-02`（全向底盘，模拟温度不可用显示 `—`）之间切换，`DepthCam-01`（未装 Agent）不可建立会话。
2. **操作 3D / 2D 场景与图层**：
   - 切换 `2D` 正交俯视与 `3D` 透视（与右侧 `2D/3D 建图模式` 完全独立）；
   - 左侧图层栏开关与调整点云尺寸/颜色、话题（如切 `/points` vs `/points_sparse` vs 缺 TF 的 `/points_unlinked`）、地图透明度、路径线宽、TF 轴长及固定坐标系（切 `base_link` 体验本体视角）。
3. **键盘遥控 + 差速过滤 + 齿轮自定义设置**：
   - 打开“键盘遥控”总开关，默认按键 `U / I / O / J / K / L / M` 对应 `左转 / 前进 / 右转 / 左平移 / 停止 / 右平移 / 后退`，也可鼠标按住虚拟按键；
   - `Rover-01`（差速车）自动过滤 `J / L` 左右平移指令（`vy = 0`）；切到 `Rover-02`（全向车）后左右平移立即生效；
   - 点击总开关旁的 **齿轮按钮（⚙️）** 可重绑 7 个按键（带冲突检测与恢复默认）并调节线速度/角速度上限。
4. **地图选点与应用初始位姿**：
   - 点击工具栏“设置初始位姿”或“导航目标点”，在场景中单击定位置、拖动拉出朝向箭头，`Esc` 取消；右侧任务栏数值双向同步，可点击“应用到演示机器人”立即瞬移虚拟车。
5. **画中画模拟相机与话题检查器**：
   - 场景右下角悬浮**视频画中画**实时渲染随虚拟车移动的前/后视走廊模拟画面，支持暂停、切源、放大、收起为药丸；
   - 底部折叠栏展开后可搜索 ROS 话题、查看标准 ROS 2 `nav_msgs/msg/Odometry` JSON 与大数组摘要、暂停与复制。

---

## 架构可维护性与二期接入说明

- **统一配置，无散落硬编码**：布局断点、Z 轴防闪烁分层偏移、仿真频率、校验边界、二期主选/备选协议目录集中在 `src/config/workbenchConfig.ts` 与 `src/config/themeConfig.ts`；遥控动作与图层兼容关系采用声明式配置（`teleopConfig.ts`、`layerConfig.ts`）。
- **数据源依赖注入**：所有页面组件通过 `useDataSource()` 消费 `RobotDataSource` 契约接口（`src/data/contracts.ts`）。A2W 使用 `LiveRobotDataSource` 封装 Foxglove 和地图接口，建图及导航图层在 `src/config/unitreeA2wConfig.ts` 独立配置。

---

## 第一阶段已实现 / 未实现边界

- **已实现（第一阶段）**：三断点自适应暗色工作台、3D/2D ROS Z-up 场景与 8 图层联动、U/I/O/J/K/L/M 键盘遥控 + 差速过滤 + 齿轮改键与限速 + 安全归零、地图双向选点、画中画模拟相机、标准 ROS 2 话题检查器、连接管理与二期主/备选通道草稿。
- **未实现（留待二/三阶段）**：真实局域网探测/mDNS 发现、机器人侧 Agent 硬件采集、通用真机 ROS 数据适配与 URDF 加载、go2rtc WebRTC / ROS 压缩图像流、真实 Nav2 导航 / SLAM 建图 / 地图保存、`twist_mux` 真机遥控安全仲裁。
