# ROS 2 网页机器人工作台 · 第二/三阶段真机对接契约模板

> 本模板供第一阶段前端原型验收后、启动第二阶段开发前，由前端与机器人软件/嵌入式负责人共同填写签字，以冻结真实接口与部署选型。

---

## 一、基础环境与部署模式

| 项目 | 选项 / 待填内容 | 最终确认 |
|---|---|---|
| **部署模式** | `[ ] 模式 A：单机直连（每台车自带网页 + Agent）` / `[ ] 模式 B：局域网中控网关管理多车` |模式B |
| **ROS 2 发行版** | `[ ] Humble` / `[ ] Jazzy` / `[ ] 其他：___` |humble |
| **DDS 实现与网络** | `[ ] Fast DDS` / `[x] Cyclone DDS`。是否跨 Wi-Fi：`[ ] 是 / [ ] 否` | A2W 使用 `rmw_cyclonedds_cpp` |
| **ROS_DOMAIN_ID 策略** | `[ ] Agent 自动读取上报（推荐）` / `[ ] 网关按需切换`；现场常用 Domain：`___` |按需切换，常用41 |
| **设备发现方案** | `[ ] 主选：受控子网探测 + 手动 IP` / `[ ] 备选：mDNS (ZeroConf) 广播发现` | 受控子网探测 + 手动 IP|

---

## 二、第二阶段（只读数据与视频）通道拍板

| 通道 | 主选方案 | 备选方案 | 最终确认与备注 |
|---|---|---|---|
| **ROS 实时数据桥** | `rosbridge_suite` + `roslibjs` | A. `foxglove_bridge` (C++ 二进制)<br>B. Agent 体素降采样二进制流 | foxglove_bridge|
| **视频监控通道** | `go2rtc`（RTSP → WebRTC，支持 MSE/HLS 降级） | ROS 图像话题转流 / 降频 `CompressedImage` | |
| **整机硬件采集** | 机器人侧 Python Agent + `psutil` / sysfs 温度 | 若无温度传感器明确返回 `null`（界面显示 `—`） | |
| **URDF 与 Mesh 资源** | Agent 受控静态路径白名单映射 `package://` | 资源大小上限：`___ MB` | |
| **访问安全** | 鉴权方式（Token / Session）：`___`；是否强制 HTTPS/WSS：`___`；后端只读白名单确认：`[ ]` | |

### 真实话题与 QoS 清单

| 用途 | 话题名 | ROS 2 消息类型 | 坐标系 (`frame_id`) | 频率 / 降采样目标 | QoS 备注（如 Transient Local） |
|---|---|---|---|---|---|
| 里程计 | `/odom` | `nav_msgs/msg/Odometry` | | | |
| 激光点云 / 扫描 | | `sensor_msgs/msg/PointCloud2` | | | |
| 占据栅格地图 | `/map` | `nav_msgs/msg/OccupancyGrid` | `map` | | Transient Local |
| 全局代价地图 | | `nav_msgs/msg/OccupancyGrid` | `map` | | |
| 局部代价地图 | | `nav_msgs/msg/OccupancyGrid` | | | |
| 规划路径 | `/plan` | `nav_msgs/msg/Path` | `map` | | |
| 相机画面 / 标定 | | `sensor_msgs/msg/CompressedImage` / RTSP URL | | | 若做 3D 投影需填 `CameraInfo` |

---

## 三、第三阶段（控制、建图与导航）能力与安全契约

| 项目 | 待确认内容 |
|---|---|
| **底盘运动学** | `[ ] 差速 (vx, ωz，过滤 vy)` / `[ ] 全向 (vx, vy, ωz)` / `[ ] 阿克曼` |
| **速度消息类型** | `[ ] geometry_msgs/msg/Twist` / `[ ] geometry_msgs/msg/TwistStamped`（Jazzy Nav2 默认） |
| **遥控硬件安全上限** | `hardMaxVx = ___ m/s`，`hardMaxVy = ___ m/s`，`hardMaxWz = ___ rad/s` |
| **机器人侧安全兜底** | 是否部署 `twist_mux`：`[ ] 是`；看门狗超时自动刹停：`___ ms`（建议 300–500 ms）；物理急停接入方式：`___` |
| **初始位姿接口** | 话题名（如 `/initialpose`）及默认协方差矩阵策略：`___` |
| **导航 Action 接口** | Nav2 `NavigateToPose` Action 名称：`___`；支持反馈与中途取消：`[ ] 是` |
| **建图算法与地图保存** | 2D SLAM：`___`（产物 `.pgm/.yaml` / 位姿图）；3D SLAM：`___`（产物 `.pcd/.db`）；服务端允许保存目录：`___` |
