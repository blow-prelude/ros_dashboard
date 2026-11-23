# ROS Console · ROS 2 网页机器人工作台（第一阶段前端原型）

基于 React + TypeScript + Vite + Three.js (React Three Fiber) 构建的 ROS 2 网页机器人工作台第一阶段可交互前端原型。

- **设计文档**：
  - 总体三阶段规划：[docs/devel/ros2-workbench-plan-v2.md](docs/devel/ros2-workbench-plan-v2.md)
  - 第一阶段详细设计：[docs/devel/2026-11-22-phase1-workbench-design.md](docs/devel/2026-11-22-phase1-workbench-design.md)
  - v2 界面原型预览：[docs/devel/prototypes-v2/index.html](docs/devel/prototypes-v2/index.html)
  - 进入第二阶段前的真机对接契约模板：[docs/backend-contract-template.md](docs/backend-contract-template.md)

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

## 第一阶段演示玩法

本阶段完全离线运行，不扫描局域网、不连接真实 ROS 2 节点或真实摄像头，所有数据均明确标注为演示示例：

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
- **数据源依赖注入**：所有页面组件通过 `useDataSource()` 消费 `RobotDataSource` 契约接口（`src/data/contracts.ts`）。第二阶段接入 `rosbridge_suite`（或备选 `foxglove_bridge` / Agent 二进制流）时，只需实现 `LiveRobotDataSource` 并在 `App` 根部替换注入即可，界面与三维渲染层无需重写。

---

## 第一阶段已实现 / 未实现边界

- **已实现（第一阶段）**：三断点自适应暗色工作台、3D/2D ROS Z-up 场景与 8 图层联动、U/I/O/J/K/L/M 键盘遥控 + 差速过滤 + 齿轮改键与限速 + 安全归零、地图双向选点、画中画模拟相机、标准 ROS 2 话题检查器、连接管理与二期主/备选通道草稿。
- **未实现（留待二/三阶段）**：真实局域网探测/mDNS 发现、机器人侧 Agent 硬件采集、真实 ROS 数据订阅与 URDF 加载、go2rtc WebRTC / ROS 压缩图像流、真实 Nav2 导航 / SLAM 建图 / 地图保存、`twist_mux` 真机遥控安全仲裁。
