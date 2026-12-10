# ROS Console · 多场景分层遥控面板与 Unitree A2W 真机转接层设计方案

- 文档版本：v2.0（经 Codex `gpt-6.2-sol` 只读架构与安全评审修订定稿）
- 创建日期：2026-12-10
- 决策记录：[decisions-teleop-adapter.md](../decisions-teleop-adapter.md)
- 涉及仓库：
  - 前端与网关：`ros_dashboard`
  - A2W 狗端转接与仲裁：`unitree_A2w_nav`
- 参考接口文档：
  - Unitree A2W 轮足运动服务接口（`wheeled_sport_client_interface.md`）
  - Unitree DDS 通信接口（`dds_service.md`）
  - Unitree 底层服务接口（`basic_service_interface.md`）

---

## 一、设计目标与边界范围

### 1. 核心目标

在 `ros_dashboard` 网页工作台中落地面向真实机器人的**多场景分层遥控面板**，完成以下能力闭环：

1. **统一 9 键遥控与点按保持交互**：将默认键位升级为 `u i o / j k l / n m ,` 九宫格（分别对应左前进、前进、右前进、左转、停止、右转、左平移、后退、右平移），支持键盘与页面点击触发；键鼠统一采用「点按保持 + 互覆盖（Latch）」模型，并在设置弹窗中调节速度上限与键位绑定。
2. **能力驱动的「打开更多」扩展面板**：基础遥控区对所有机器人通用；当被控端声明扩展能力（如 Unitree A2W）时，展示「打开更多」按钮，展开完整动作控制（走路/跑步/攀爬步态、速度档位、锁定站高/解锁平衡站立/趴下/恢复站立、阻尼急停、自动翻身开关；站姿高低与倒立/直立按实机核验门禁受控启用）。
3. **严格分层与可插拔转接架构**：网页端只发出与具体机器人解耦的抽象控制指令，经由操作员专用 Foxglove Bridge `clientPublish` 发布到标准 ROS 2 抽象控制总线；机器人侧由对应场景的**转接层（Control Adapter）**翻译为底层协议（本期实现 A2W 真机 `SportClient` 转接与导航单入口仲裁，未来接入普通 ROS 2 差速/全向车或仿真器无需改动前端控制核心）。
4. **真机优先的硬安全门控**：针对 Latch 锁存速度、同步 SDK 阻塞、查看者与操作员权限隔离、分源急停锁存、重定位 `HOLD` 互锁、导航任务抢占不复活、以及背载传感器保护，全部在协议层与执行层强制兜底，不依赖前端 UI 善意。

### 2. 交付范围（In Scope / Out of Scope）

| 类别 | 本期范围 | 明确不在本期范围内 |
|---|---|---|
| 前端工作台 | 9 键遥控面板、Latch 状态机与 20Hz 心跳（含积压保护与运动代次）、速度与键位设置弹窗（含旧 7 键迁移提示）、能力驱动的「打开更多」A2W 扩展控制区、与现有 `A2wTelemetry` 整合、Mock/Live 共享契约 | 游戏手柄（Gamepad）接入、虚拟摇杆拖拽、底层关节 `rt/lowcmd` 调试界面 |
| 网关与通信 | Caddy 拆分只读与操作员控制路由、`deploy/a2w/foxglove-teleop.yaml` 最小白名单 + 版本启动门禁、标准 ROS 2 内置消息 CDR 编码器 | 新增独立 HTTP/WS 遥控侧车服务（已定 Q1=B，统一走 Foxglove Bridge） |
| A2W 狗端转接层 | 升级 `a2_sport_bridge` 为全机独占单实例运动与转接节点（支持纯遥控/建图独立启动 + 导航联合仲裁）、`MotionArbiter`、`A2wSportTranslator`、分源急停、重定位 `HOLD` 互锁、能力表与关联回执 | 自研底层步态控制（必须保持 Unitree 内置 `ai_sports` 高层运控运行） |
| 其他场景扩展 | 固化可命名空间化的通用总线契约与 `GenericRos2TwistAdapter`（含 Nav2 Goal 取消）接入规范 | 本期直接为 Go2 仿真或第三方小车落地完整部署脚本 |

---

## 二、总体分层架构与权限隔离数据流

### 1. 五层解耦架构（只读与控制通道硬隔离）

整个系统严格划分为 5 层，**单向依赖，严禁跨层耦合**；且在网关层把**只读查看通道**与**操作员控制通道**拆分为两个独立路由和上游 Bridge 实例，彻底杜绝查看者拿到写权限：

```mermaid
flowchart TB
    subgraph L1["Layer 1 · 前端交互与视图层 (ros_dashboard/src/features/teleop)"]
        UI["TeleopPanel<br/>9键九宫格 + 遥测摘要 + 打开更多扩展区"]
        Settings["TeleopSettingsModal<br/>9键自定义 + 速度上限"]
        Hook["useTeleop<br/>Latch状态机 + 运动代次 + 20Hz心跳 + 安全保护"]
    end

    subgraph L2["Layer 2 · 前端抽象契约与传输层 (ros_dashboard/src/data)"]
        Contract["contracts.ts<br/>TeleopCommand / Capability / AdapterState"]
        Codec["live/cdr.ts + liveSource.ts<br/>标准 ROS 2 CDR 编解码 + 租约与积压保护"]
        Mock["mockSource.ts<br/>本地演示适配器（同契约）"]
    end

    subgraph L3["Layer 3 · 网关角色与白名单硬隔离 (Caddy + 双 Foxglove Bridge)"]
        CaddyRO["Caddy 只读路由 /api/a2w/ws<br/>Viewer + Operator 均可认证"]
        CaddyCtrl["Caddy 控制路由 /api/a2w/control-ws<br/>仅 Operator 认证 + Origin 校验"]
        FGRO["Foxglove Bridge :8765<br/>foxglove-readonly.yaml（纯只读）"]
        FGCtrl["Foxglove Bridge :8766 (>=3.7.0 强制校验)<br/>foxglove-teleop.yaml（最小写白名单）"]
    end

    subgraph L4["Layer 4 · 抽象 ROS 2 控制总线 (可命名空间化，默认 /console/teleop/*)"]
        UpVel["<ns>/teleop/cmd_vel<br/>geometry_msgs/msg/TwistStamped"]
        UpAct["<ns>/teleop/action<br/>std_msgs/msg/String (JSON v1)"]
        UpEstop["<ns>/teleop/estop<br/>std_msgs/msg/Bool"]
        DownCap["<ns>/teleop/capabilities<br/>std_msgs/msg/String (TRANSIENT_LOCAL)"]
        DownState["<ns>/teleop/state<br/>std_msgs/msg/String (脱敏状态 + 关联 ACK)"]
    end

    subgraph L5["Layer 5 · 场景转接与执行层 (Robot Control Adapters)"]
        A2W["A2W 单实例转接执行器 (unitree_A2w_nav)<br/>flock 独占锁 + MotionArbiter + A2wSportTranslator"]
        Generic["未来: GenericRos2TwistAdapter<br/>限幅 + 看门狗 + Nav2 CancelGoal → twist_mux"]
    end

    UI --> Hook
    Settings --> Hook
    Hook --> Contract
    Contract --> Codec
    Contract --> Mock
    Codec -->|"只读模式"| CaddyRO --> FGRO
    Codec -->|"操作员模式"| CaddyCtrl --> FGCtrl
    FGCtrl -->|"clientPublish"| UpVel & UpAct & UpEstop
    DownCap & DownState -->|"subscribe"| FGRO & FGCtrl
    UpVel & UpAct & UpEstop --> A2W
    A2W --> DownCap & DownState
    UpVel -.->|"多场景复用同一总线"| Generic
```

### 2. 为什么以标准 ROS 2 内置消息作为抽象总线

1. **跨场景零编译依赖**：任何 ROS 2 机器人无需引入 `a2_nav_msgs` 即可接入同一网页控制台。
2. **Foxglove Bridge 原生兼容**：`ros-humble-foxglove-bridge >= 3.7.0` 原生支持 `geometry_msgs/msg/TwistStamped`、`std_msgs/msg/String`、`std_msgs/msg/Bool` 的发布与订阅，前端 `src/data/live/cdr.ts` 仅需极简二进制编码器。
3. **多机命名空间可配**：默认命名空间 `<ns> = /console`（支持按部署覆盖为 `/robot_a/console`），路由端点（如 `/api/a2w/control-ws`）作为网关配置参数，不硬编码死在通用遥控组件中。

---

## 三、抽象控制总线协议契约（Layer 4）

### 1. 话题清单与 QoS 约定（兼容 Foxglove Bridge 实测行为）

> **Foxglove QoS 说明**：上游 `foxglove_bridge` 创建客户端发布者时采用 `SystemDefaultsQoS()`（或复制现有同话题发布者 QoS），YAML 白名单不强制覆盖发布者 QoS。因此，狗端订阅者对上行话题统一采用兼容 `SystemDefaultsQoS()` 的 `RELIABLE / VOLATILE / depth=10`（其中 `cmd_vel` 只保留最新有效目标），且不假设首条客户端消息在 DDS 发现完成前必达——**租约申请与动作请求全部按 `reqId` 幂等重试，一切状态变化以狗端关联 ACK 为准**。

| 话题名（默认 `<ns>=/console`） | 方向 | ROS 2 消息类型 | 频率 / 触发 | QoS 约定 | 职责 |
|---|---|---|---|---|---|
| `<ns>/teleop/cmd_vel` | Web → Robot | `geometry_msgs/msg/TwistStamped` | 20 Hz（激活态）；停机尽力发 3 帧 | `RELIABLE` / `VOLATILE` / depth=10 | 抽象速度心跳（机体系 REP-103：`+x` 前、`+y` 左、`+z` 逆时针） |
| `<ns>/teleop/action` | Web → Robot | `std_msgs/msg/String` | 事件触发（租约续期 1 Hz） | `RELIABLE` / `VOLATILE` / depth=10 | 租约申请/续期/释放、急停复位、模式/步态/档位/参数动作 |
| `<ns>/teleop/estop` | Web → Robot | `std_msgs/msg/Bool` | 事件触发 | `RELIABLE` / `VOLATILE` / depth=10 | 网页侧快速软件急停触发通道（`true` 立即锁存 `WEB_SOFT_ESTOP`；**不允许经此 Bool 解除急停**） |
| `<ns>/teleop/capabilities` | Robot → Web | `std_msgs/msg/String` | 启动及能力变化时 | `RELIABLE` / `TRANSIENT_LOCAL` / depth=1 | 精简设备能力与参数边界声明（不含 UI 布局与文案） |
| `<ns>/teleop/state` | Robot → Web | `std_msgs/msg/String` | 2–5 Hz + 状态/回执变化即时推 | `RELIABLE` / `VOLATILE` / depth=10 | 脱敏租约状态、控制权、急停位图、FSM 实测状态与关联 ACK |

### 2. `<ns>/teleop/cmd_vel` 字段与代次防重放约定

为彻底杜绝「WebSocket 队列积压或网络延迟导致旧速度帧在停止/失焦/重连后重新驱动机器人」，每帧速度强绑定**租约代次（`leaseEpoch`）+ 运动代次（`motionEpoch`）+ 短有效期**：

```text
header.stamp    : 机器人估算时钟（同步有效时填入，转接层做最大漂移校验；看门狗主体仍基于狗端 SteadyClock）
header.frame_id : "v1:<leaseEpoch>:<leaseTokenHash8>:<motionEpoch>:<seq>"
twist.linear.x  : 前后线速度 vx (m/s)
twist.linear.y  : 横向平移速度 vy (m/s)
twist.angular.z : 偏航角速度 wz (rad/s)
```

**转接层帧级过滤规则**：
1. 非有限值（`NaN` / `Inf`）或格式不匹配 → 立即拒绝并记告警（不刷新看门狗）。
2. `leaseEpoch` 或 `leaseTokenHash8` 与当前狗端签发租约不匹配 → 立即丢弃。
3. `motionEpoch < current_min_motion_epoch_`（一旦发生停止、失焦、切页、弹窗、断连、动作切换或抢占，前端递增 `motionEpoch` 且狗端在收到停机/动作后提升 `min_motion_epoch_`）→ **任何在途迟到的旧速度帧全部丢弃，绝不可能重新起步**。
4. `seq <= last_accepted_seq_`（同 `motionEpoch` 内乱序或重放）→ 丢弃。
5. **租约与速度解耦**：`cmd_vel` **绝不**续期租约（租约仅由显式 `lease_renew` 续期），也不刷新单次 Latch 最大时限。

### 3. `<ns>/teleop/action` JSON 协议与防滥用校验（v1）

**解析前硬约束（狗端在 JSON 解析前强制执行）**：
- 单帧长度上限：`<= 4096 bytes`；JSON 嵌套深度 `<= 4`；拒绝重复键、拒绝未知字段、拒绝非有限数值。
- 速率限制：非急停动作上限 `10 req/s`，待处理队列长度上限 `4`（满队列直接拒新保旧；**停机/急停走独立预留槽位，绝不被队列挤占**）。
- 幂等与有效期：每个请求带 `reqId`（UUID/单调串）与 `clientSeq`，狗端缓存最近 32 条 `reqId` 结果防止重放重复切换姿态。

```json
{
  "v": 1,
  "reqId": "9f3a-0014",
  "kind": "extension",
  "leaseEpoch": 7,
  "leaseToken": "b8c4e190f2a7",
  "motionEpoch": 12,
  "action": "switch_gait",
  "params": { "gait": "climb" }
}
```

支持的 `kind` 类型：
- `lease_acquire`：申请控制租约。成功后狗端签发递增 `leaseEpoch` 与随机 `leaseToken`（见下方安全边界说明）。
- `lease_renew`：租约心跳（1 Hz，超时 `3.0 s` 自动回收）。
- `lease_release`：释放租约（校验 `leaseEpoch` + `leaseToken`；先确认停速再释放）。
- `stop_session`：**带代次的会话软停**（校验 `leaseEpoch`；作废当前 `motionEpoch` 并停车，绝不误伤其他已接管的新持有者）。
- `global_stop`：**全局显式停车**（操作员主动点击停止/急停时发送，不受 `leaseEpoch` 限制，立即停车并作废当前活动运动代次）。
- `estop_reset`：**受控急停复位**（携带 `expectedEstopEpoch`，仅允许复位 `WEB_SOFT_ESTOP`；需确认其他来源锁存已清空、设备状态新鲜且实测静止）。
- `extension`：执行能力表声明的扩展动作（校验 `leaseEpoch` + `leaseToken`；`damp` 为独立高危急停动作，允许已认证操作员直接触发）。

> **租约身份与多操作员安全边界（Q1=B 下的诚实约束）**：
> Foxglove Bridge 转发到 ROS 的消息不携带 Caddy 认证头。为防止同通道内租约冒用与误抢占：
> 1. 控制路由 `/api/a2w/control-ws` 仅限受信任操作员账号访问，查看者完全无法连通；
> 2. `/console/teleop/state` **绝不广播 `leaseToken` 或原始 `clientId`**，只广播脱敏 `holderTag` 与 `leaseEpoch`；
> 3. **首期默认单操作员互斥模式（`allow_remote_force_takeover:=false`）**：未落地上游认证会话注入前，禁止远端单方面 `force` 抢占正在活跃的另一操作员，必须等待原持有者主动释放或 3s 租约超时后方可接管（但任意已认证操作员随时可触发 `global_stop` 或 `estop` 兜底停车）。

### 4. `<ns>/teleop/capabilities` 精简能力声明 Schema（v1）

遵循「后端只声明客观能力与参数范围，UI 布局、确认文案与危险交互由前端受控组件维护」的原则，避免协议与界面紧耦合：

```json
{
  "v": 1,
  "robotId": "a2w-01",
  "adapterId": "unitree_a2w_sport",
  "chassisType": "omnidirectional",
  "supportsStrafe": true,
  "commandTimeoutSec": 0.40,
  "leaseTimeoutSec": 3.0,
  "latchMaxDurationSec": 15.0,
  "allowRemoteForceTakeover": false,
  "speedCaps": {
    "defaultLimits": { "maxVx": 0.40, "maxVy": 0.25, "maxWz": 0.60 },
    "hardMax": { "maxVx": 1.50, "maxVy": 0.40, "maxWz": 1.20 }
  },
  "actions": {
    "switch_gait": { "supported": true, "values": ["walk", "run", "climb"] },
    "speed_level": { "supported": true, "values": [0, 1] },
    "lock_stand": { "supported": true },
    "balance_stand": { "supported": true },
    "stand_down": { "supported": true },
    "recovery_stand": { "supported": true },
    "damp": { "supported": true },
    "auto_recovery": { "supported": true, "payloadProtected": true },
    "body_height": {
      "supported": false,
      "min": 0.30,
      "max": 0.50,
      "step": 0.02,
      "unavailableReason": "待实机小步长核验目标固件 BodyHeight 参数语义后经部署配置开启"
    },
    "handstand": { "supported": false, "unavailableReason": "待核对机载 sport_client.hpp 接口后启用" },
    "biped_stand": { "supported": false, "unavailableReason": "待核对机载 sport_client.hpp 接口后启用" }
  }
}
```

### 5. `<ns>/teleop/state` 状态与关联回执 Schema（v1）

明确区分**急停锁存状态、停车 RPC 结果、实测静止状态**，以及**请求值 vs 实测值 vs 未知**：

```json
{
  "v": 1,
  "stampMs": 1733845000123,
  "adapterOnline": true,
  "controlOwner": "teleop",
  "leaseEpoch": 7,
  "holderTag": "op-***3a",
  "leaseRemainingMs": 2650,
  "latchRemainingMs": 12400,
  "relocalizeHoldActive": false,
  "navPreempted": false,
  "estop": {
    "latched": false,
    "epoch": 0,
    "sources": [],
    "stopRpcConfirmed": true,
    "measuredStopped": true
  },
  "effectiveCaps": { "maxVx": 0.60, "maxVy": 0.35, "maxWz": 1.00 },
  "requestedCmdVel": { "vx": 0.30, "vy": 0.0, "wz": 0.40 },
  "robotState": {
    "fresh": true,
    "fsmId": 3,
    "fsmName": "DEFAULT_MODE",
    "speedLevel": 0,
    "autoRecovery": false,
    "processState": "idle",
    "bodyHeight": { "status": "unknown", "requested": null, "measured": null }
  },
  "acks": [
    {
      "reqId": "9f3a-0014",
      "leaseEpoch": 7,
      "action": "switch_gait",
      "phase": "succeeded",
      "code": 0,
      "message": "已切换至攀爬模式并读回确认",
      "atMs": 1733845000100
    }
  ]
}
```

> `acks` 保留最近若干条按 `reqId` 关联的回执（阶段含 `accepted` / `dispatched` / `succeeded` / `failed`）；申请租约成功时，该条 `lease_acquire` 回执单次携带签发的 `leaseToken`（或仅在 `lease_acquire` 确认帧返回、后续常规周期状态不重复广播），前端以收到匹配 `reqId` 的成功 ACK 作为总开关真正就绪的依据。

---

## 四、前端交互、9 键映射与状态机矩阵（`ros_dashboard`）

### 1. 9 键默认映射与对称速度钳位

`src/features/teleop/teleopConfig.ts` 升级为声明式 **3×3 九宫格 9 键注册表**：

| 行\列 | Col 0 | Col 1 | Col 2 |
|---|---|---|---|
| **Row 0** | **`U` 左前进（弧线）** (`forwardLeft`)<br/>`vx = +effVx, wz = +effWz` | **`I` 前进** (`forward`)<br/>`vx = +effVx` | **`O` 右前进（弧线）** (`forwardRight`)<br/>`vx = +effVx, wz = -effWz` |
| **Row 1** | **`J` 左转** (`turnLeft`)<br/>`wz = +effWz` | **`K` 停止** (`stop`)<br/>`vx = 0, vy = 0, wz = 0` | **`L` 右转** (`turnRight`)<br/>`wz = -effWz` |
| **Row 2** | **`N` 左平移** (`strafeLeft`)<br/>`vy = +effVy`（差速车过滤） | **`M` 后退** (`backward`)<br/>`vx = -effVx` | **`,` 右平移** (`strafeRight`)<br/>`vy = -effVy`（差速车过滤） |

- **对称钳位公式**：每个分量均取 `clamp(val, -effMax, +effMax)`，其中 `effMax = min(userLimit, state.effectiveCaps, capabilities.speedCaps.hardMax)`；差速底盘下 `effVy = 0`。
- **组合运动约束**：左前进/右前进为弧线前进，转接层在执行侧支持可选组合角速度/线速度联合缩放，避免满线速叠满角速引发侧滑。

### 2. 统一事件 → 状态机矩阵（消除弹窗与焦点歧义）

针对 Latch 保持模式，明确定义**每一个触发事件**对「运动意图 / `motionEpoch` / 遥控总开关 / 租约」的影响，避免打开扩展动作确认弹窗时误释租约导致确认后被拒：

| 触发事件 | 运动意图 (`activeAction`) | `motionEpoch` | 遥控总开关 | 租约状态 | 下发动作 |
|---|---|---|---|---|---|
| 按/点方向键 (`u i o j l n m ,`) | 切换为新方向（覆盖旧方向） | 递增 +1（开启新段运动） | 保持开 | 保持 | 立即发新速度，启动 20Hz 心跳（受狗端单次 Latch 时限约束） |
| 按/点 `K` 或 `Space` 或 `Esc` | 立即清空为 `null` | 递增 +1（作废旧帧） | 保持开（可随时再按方向启动） | 保持 | 发 `global_stop` + 尽力补发 3 帧零速 |
| 输入框获焦（`focusin` 到可编辑元素） | 立即清空为 `null` | 递增 +1 | **关闭总开关** | 发送 `stop_session` 并释放租约 | 彻底防打字误触发 |
| 打开设置弹窗 / 连接弹窗 | 立即清空为 `null` | 递增 +1 | **关闭总开关** | 发送 `stop_session` 并释放租约 | 改限速/键位后需重新开启总开关 |
| 打开「打开更多」内**高危动作确认弹窗**（如趴下/跑步/阻尼） | **立即清空为 `null`（先停车）** | 递增 +1 | 保持开（锁住方向键不可触发） | **保持租约**（以便用户点确认后正常派发该单次动作） | 弹出前已归零停车；确认仅授权该次动作，取消返回静止待命 |
| 窗口失焦 (`blur`) / 切标签页 (`visibilitychange`) | 立即清空为 `null` | 递增 +1 | **关闭总开关** | 发送 `stop_session` 并释放租约 | 复焦后绝不自动恢复，需手动重新开总开关 |
| WebSocket 断连 / 收到租约失效 / `bufferedAmount > 4 KiB` 持续超时 | 立即清空为 `null` | 递增 +1 | **关闭总开关** | 标记失效 | 重连后绝不自动恢复，狗端看门狗兜底停机 |
| 到达狗端单次 Latch 时限（如 15s） | 清空为 `null` | 递增 +1 | 保持开（提示「已达单次持续上限，已自动停车」） | 保持 | 需操作员再次显式点击/按键才开始下一段运动 |

### 3. 发送侧防积压与前端 UI 规范

1. **WebSocket 积压检查**：`foxgloveClient.ts` 暴露 `getBufferedAmount()`；20 Hz 心跳发送速度前若 `bufferedAmount > 4096 bytes`，跳过本帧非零速度（避免队列堆积后“补发旧速度”）；连续积压超 `300 ms` 则本地自动停机并提示网络拥塞。
2. **明确区分 3 种停止语义**：
   - **停止（`K`）**：软停当前速度（保持站立与总开关）；
   - **阻尼急停（`Damp`）**：调用 `SportClient::Damp()`，文档语义为「所有电机关节停止运动并进入阻尼状态，失去主动平衡保持力矩，存在机身下沉/失稳倒地风险，仅突发紧急情况使用」；
   - **现场物理遥控器**：底部常驻提示「网页停止与软件急停受网络和进程状态影响，真机作业必须保留物理遥控器作为独立安全兜底」。
3. **「打开更多」扩展面板渲染**：
   - 前端按 `capabilities.actions` 渲染固定受控组件（而非把 UI 文案塞进后端 JSON）：
     - 运控状态条：`FSM`（带新鲜度指示，过期标黄禁止发速）、`速度档位`、`自动翻身`、`站高（区分请求/实测/未知）`、`单次保持剩余时间`；
     - 步态区：走路 / 跑步（确认）/ 攀爬；
     - 档位区：低速档 / 高速档（确认）；
     - 姿态区：解锁平衡站立 / 锁定站高 / 趴下（确认）/ 恢复站立（确认）/ 倒立（`supported: false` 置灰）/ 直立（`supported: false` 置灰）；
     - 站姿高低区：滑块 `0.30~0.50 m`（松手后需点「应用高度」发送；首期默认 `supported: false` 置灰显示核验说明，核验开启后生效）；
     - 安全区：自动翻身开关（若 `payloadProtected: true` 显示背载禁止开启强警示，开启需二次确认并核验回读状态）+ 红色「阻尼急停 (Damp)」按钮 + 急停锁存时的「复位网页急停」按钮（仅当急停来源仅含 `WEB_SOFT_ESTOP` 且实测静止时可点）。
4. **旧版 7 键缓存迁移与首次提示**：
   - `persistence.ts` 将 `teleopSettings` 升级至 `schemaVersion: 2`；读取旧 7 键缓存时保留合法限速、重置键位为 9 键默认 `u i o / j k l / n m ,`，并在用户首次打开遥控面板时展示一次性变更横幅提示：**「键位已升级为 9 键布局：U/O 现为左/右弧线前进，J/L 现为左/右转，N/, 为左/右平移」**，防肌肉记忆误操作。

---

## 五、Unitree A2W 转接层与单入口仲裁详细设计（`unitree_A2w_nav`）

### 1. 全机单实例写入权保障（消除双进程竞态）

- 将 `a2_sport_bridge` 作为全机唯一持有 `unitree::robot::a2::SportClient` 的进程，并在启动阶段获取操作系统级**独占文件锁**（`flock` `/run/lock/a2_sport_bridge.lock`，不可阻塞获取，冲突直接报错退出）。
- 切换纯遥控/建图模式与导航模式时，启动脚本（`teleop_start.sh` / `nav_start.sh`）必须先向旧实例发 `SIGTERM` 并等待其安全停机且释放锁后再启动新实例，消除检查进程的竞态窗口。
- 独立 `a2_teleop.launch.py` 与联合 `a2_pct_nav.launch.py` 使用**独立的安全参数 YAML**（例如纯遥控/建图阶段配置更保守限速与背载保护标志，导航阶段保留现有 `[0.30, 0.12, 0.60]` 导航上限及 `require_navigation_data:=true`）。

### 2. 完整仲裁优先级与重定位 HOLD 互锁

优先级严格定义为：**`ESTOP` > `RELOCALIZE_HOLD` > `TELEOP_ACTIVE` > `NAV_ACTIVE` > `IDLE`**。

```mermaid
flowchart TB
    P1["1. ESTOP（分源锁存位图非空）<br/>LOCAL_ROS_ESTOP / WEB_SOFT_ESTOP / DAMP_LATCH"]
    P2["2. RELOCALIZE_HOLD（导航重定位互锁）<br/>覆盖一切运动源；在途调用收敛后发 ACK"]
    P3["3. TELEOP_ACTIVE（有效租约 + 未超看门狗/Latch时限）<br/>抢占并永久作废当前导航任务代次"]
    P4["4. NAV_ACTIVE（无抢占 + 定位/里程计/点云/任务代次门控通过）"]
    P5["5. IDLE（安全零速 / 静止保持）"]

    P1 --> P2 --> P3 --> P4 --> P5
```

#### (1) 分源急停锁存与复位（修复 P0-02）
- 维护三源锁存集合：`LOCAL_ROS_ESTOP`（`/a2/estop=true`）、`WEB_SOFT_ESTOP`（`/console/teleop/estop=true`）、`DAMP_LATCH`（执行 `Damp()`）。
- **严格隔离复位权**：
  - `/console/teleop/estop=false` 直接忽略（不支持裸 Bool 解除急停）；
  - 网页 `estop_reset` 仅能清除 `WEB_SOFT_ESTOP`，且要求校验 `expectedEstopEpoch` + 状态新鲜 + 实测静止；**绝对不能清除 `LOCAL_ROS_ESTOP`**；
  - `/a2/estop=false` 仅清除 `LOCAL_ROS_ESTOP`；
  - `DAMP_LATCH` 仅在成功执行 `RecoveryStand` + `BalanceStand` 后解除；
  - 全部来源清空后进入 `IDLE`（零速、未授权运动），绝不自动恢复旧速度或旧导航。

#### (2) 重定位 `RELOCALIZE_HOLD` 互锁（修复 P0-06）
- 导航模式下，当 `alignment_gate_` 进入 `HOLD` 时，优先级高于 `TELEOP_ACTIVE` 与 `NAV_ACTIVE`：
  - 立即作废遥控当前 `motionEpoch` 与导航目标，进入静止拦截；
  - 等待最后一个已在途的 `SportClient` 调用返回并执行 `StopMove()` 停车后，再发布带 `(session, generation)` 的 `/a2_nav/relocalize_hold_ack`（完全保持与现有 `check_localizer_motion.py` 回归测试契约兼容）；
  - 若存在新鲜速度遥测，可配置要求实测速度低于静止阈值后再放行 ACK；
  - 普通导航 `TRACK`、里程计/点云新鲜度门控仅作用于 `NAV_ACTIVE`，不会阻断非 HOLD 状态下的人工遥控接管。

#### (3) 导航任务抢占与旧任务彻底作废（修复 P0-07）
- 遥控进入活跃态并抢占导航时：
  1. 执行端立即记录 `preempted_mission_session_` 与 `preempted_mission_sequence_`（锁存）；
  2. 执行端直接拒绝所有 `sequence <= preempted_mission_sequence_` 的导航速度，并**屏蔽旧任务的 `onMissionComplete()` 副作用（防止旧任务完成回调突然触发停车或 `StandDown()`）**；
  3. 发布结构化抢占消息 `/console/teleop/preempt`（`std_msgs/msg/String` JSON，含 `session / preemptedSequence / preemptEpoch`），`pct_path_mission` 幂等取消该任务，并在遥控租约有效期间直接拒绝新到达的 `/clicked_point`；
  4. 遥控停止或释放租约后，仅当用户重新提交新目标点（`mission.sequence > preempted_mission_sequence_` 且通过当前 `session` 验证）时才恢复 `NAV_ACTIVE`；
  5. 若运行于无任务代次的静态 `/cmd_vel` 联合模式，一旦被遥控抢占即锁存 `static_nav_preempted_ = true`，**禁止自动切回 `/cmd_vel`**，需人工显式复位或重启导航。

#### (4) 收编历史旁路入口与移除不安全自动行为（修复 P0-08）
- **`/a2/sport_command` 收编**：不再绕过仲裁直接调 SDK，全部改经 `MotionArbiter` 与严格解析器（使用安全数值解析替代无异常保护的 `std::stoi`）；旧名 `stand_up` 保留历史兼容映射（`RecoveryStand`），新协议明确区分 `lock_stand`（`StandUp()`）与 `recovery_stand`（`RecoveryStand()`）。
- **禁用通用失败自动解锁**：移除 `A2SportBridge.cpp` 中基于通用 `Move` 失败次数自动补发 `BalanceStand()` 的逻辑（防止将主动 `StandUp()` 锁站或 `StandDown()` 误解锁）。
- **启动/任务完成/退出统一收口**：`auto_stand`、`stand_down_on_finish`、`damp_on_exit` 全部经由仲裁器状态机执行；纯遥控模式默认 `auto_stand:=false`。
- **背载自动翻身强制护栏**：将桥端旧参数 `auto_recover` 彻底废除，仅保留明确的固件接口 `SetAutoRecovery`。启动时若参数 `payload_mounted:=true`（默认 `true`，适配激光雷达/云台背载），转接层主动调用 `SetAutoRecovery(0)` 并经 `GetState` 读回核验 `auto_recovery_switch == "0"`，否则在状态中标警告并禁止网页端开启。

### 3. 同步 SDK 阻塞隔离与停车预算（修复 P0-01）

- **关键路径瘦身**：
  - 将高速状态采集优先改为非阻塞 DDS 订阅（实机核验 `rt/sportmodestate` / `rt/lf/sportmodestate` 消息类型与频率），仅在无 DDS 订阅数据时以低频、短超时（如 `<= 150 ms`）回退 `GetState`，绝不让状态轮询长时间占住 SDK 通道；
  - 将 `SportClient::SetTimeout` 设为实机可接受的紧边界（如 `0.25 s`），与看门狗 `command_timeout = 0.40 s` 匹配；
  - 所有 SDK 派发前必做**二次代次复检**：若此时已发生急停、HOLD 或 `motionEpoch` 变更，立即放弃待发 `Move` 或普通动作，转而直接派发 `StopMove()` / `Damp()`；
  - 执行耗时异步姿态动作（`RecoveryStand` / `StandDown` / `StandUp` / `SwitchGait`）期间，清零速度并拒绝新速度，待 `GetState` 读回目标 FSM 且 `process_state` 空闲后才重新开放运动。
- **诚实声明硬件兜底前提**：若实机测试发现某一同步 SDK 调用在异常条件下阻塞上界超出场地制停预算，则该动作禁止在移动/开放场景使用，且真机放行必须配备独立于浏览器与 SDK RPC 通道的物理遥控器/硬件急停路径。

### 4. 三轴对称限幅与加速度斜坡策略（修复 P1-03）

- 后端单一函数计算有效三轴上限：
  `eff = min(固件文档步态档位上限, 部署 YAML 硬上限, 节点全局上限)`，对 `vx / vy / wz` 做对称钳位 `clamp(v, -eff, +eff)`。
- **步态档位保守硬上限（YAML 可配，低于文档标称值）**：

| 模式 | 档位 | 文档标称上限 `[vx, vy, vyaw]` | 控制台转接层初始保守上限（`effectiveCaps`） |
|---|---|---|---|
| 走路 (`SwitchGait(0)`) | 低速 (`0`) | `[±0.8, ±0.5, ±2.0]` | `[±0.60, ±0.35, ±1.00]` |
| 走路 (`SwitchGait(0)`) | 高速 (`1`) | `[±1.5, ±0.5, ±2.5]` | `[±1.00, ±0.40, ±1.20]` |
| 跑步 (`SwitchGait(1)`) | 低速 (`0`) | `[±2.5, ±0.3, ±1.5]` | `[±1.20, ±0.30, ±1.00]` |
| 跑步 (`SwitchGait(1)`) | 高速 (`1`) | `[±4.0, ±0.3, ±1.0]` | `[±1.50, ±0.30, ±0.80]` |
| 攀爬 (`SwitchGait(2)`) | / | `[±0.6, ±0.3, ±1.0]` | `[±0.50, ±0.25, ±0.80]` |

- **差异化斜坡策略（按实际单调时钟 `dt` 计算，钳位最大 `dt <= 0.1s` 防卡顿跳变）**：
  - **正常方向切换 / 加速**：三轴均受加速度斜坡限制（如 `acc_vx <= 1.5 m/s²`, `acc_vy <= 1.0 m/s²`, `acc_wz <= 2.5 rad/s²`），防止 Latch 下全速前进突切全速后退导致倾覆；
  - **软停 / 看门狗超时 / HOLD / 急停**：跳过缓加速斜坡，直接向零速快速制停（`Move(0,0,0)` + `StopMove()`），并在实机测试中按速度、载荷、地面附着条件实测制停时间与距离。

### 5. Unitree A2W SDK 映射与前置校验（修复 P1-04、P1-05）

| 抽象动作 (`action` + `params`) | A2W SDK2 `SportClient` 调用 | 前置条件与读回确认 | 首期状态 |
|---|---|---|---|
| `<ns>/teleop/cmd_vel` | `Move(vx, vy, vyaw)` (20 Hz) | 非急停、非 HOLD、租约与 `motionEpoch` 有效、未超时、FSM 状态新鲜且属于可移动态（`3/4/5`；FSM `13` 需实机单独核验后再放行） | 正式支持 |
| `stop_session` / `global_stop` | `Move(0,0,0)` + `StopMove()` | 立即清空目标；因文档注 `StopMove()` 可能恢复默认参数，停车后主动重读 `GetState` 同步最新档位与步态 | 正式支持 |
| `damp` | `Damp()` | 锁存 `DAMP_LATCH`，独立于租约（需操作员通道） | 正式支持 |
| `balance_stand` | `BalanceStand()` | 非阻尼态（阻尼/趴下先要求 `recovery_stand`）；执行前停速并读回确认 | 正式支持 |
| `lock_stand`（锁定站高） | `StandUp()` | 执行前停速；关节锁定站高，不接受 `Move` | 正式支持 |
| `stand_down`（趴下） | `StandDown()` | 执行前停速；前端二次确认 | 正式支持 |
| `recovery_stand` | `RecoveryStand()` | 仅阻尼(`0`)/趴下(`1`)态允许；前端二次确认 | 正式支持 |
| `switch_gait` (`walk`/`run`/`climb`) | 先静止 + `BalanceStand()` + `SwitchGait(0\|1\|2)` | 严格按文档先调用 `BalanceStand()` 再切步态，读回 `GetState` 确认目标 FSM 后才重新放行速度 | 正式支持 |
| `speed_level` (`0` / `1`) | `SpeedLevel(0 \| 1)` | 越界值显式拒绝（不静默钳位）；成功后重读确认并更新 `effectiveCaps` | 正式支持 |
| `auto_recovery` (`bool`) | `SetAutoRecovery(0 \| 1)` | 若 `payload_mounted:=true` 默认拒绝开启（需显式部署放开）；执行后读回核验 | 正式支持 |
| `body_height` (`height`) | `BodyHeight(height)` | 越界参数显式拒绝；**首期默认关闭（`enable_body_height:=false`）**，实机小步长核验文档「相对值 `[0.3~0.5] m`」真实语义与默认值后启用 | 首期门禁关闭，核验后启用 |
| `handstand` / `biped_stand` | 预留（未绑定） | 文档状态机有 `8/9`，但 RPC 表无原型，待核对机载 `sport_client.hpp` | 预留 (`supported: false`) |

#### 错误码来源与翻译表（严禁臆造含义）

| 返回码 | 文档出处 | 转接层中文提示 |
|---|---|---|
| `0` | `wheeled_sport_client_interface.md` | 成功 |
| `3104` | `wheeled_sport_client_interface.md` / `dds_service.md` | DDS 请求超时（3104） |
| `4201` | `wheeled_sport_client_interface.md` | 动作超时，未在期望时间内完成（4201）；已发停车指令（确认静止后另行上报） |
| `4205` | `wheeled_sport_client_interface.md` | 状态机未初始化结束（4205） |
| `3204` / `3205` / `3102`~`3207` | `dds_service.md`（通用 RPC 错误表） | 按通用 RPC 释义展示并保留原始错误码（如 `参数错误 (3204)`、`请求被拒绝 (3205)`） |
| 其他未知非零码 | — | 保留原始错误码：`运控返回未定义错误码 (<ret>)` |

---

## 六、网关部署与权限硬隔离配置（`deploy/a2w/`）

### 1. Caddy 角色隔离路由（修复 P0-04）

修改 `deploy/a2w/Caddyfile`，将只读通道与控制通道拆分为独立路由与上游端口：

```caddyfile
# 1) 只读实时数据：查看者与操作员均可访问，指向纯只读 Bridge (8765)
@live_ro {
    method GET
    path /api/a2w/ws
    header Origin https://{$A2W_SITE}
    header Upgrade websocket
}
reverse_proxy @live_ro 127.0.0.1:8765 {
    header_up -Authorization
    header_up -Cookie
    rewrite /
}

# 2) 操作员控制通道：仅 TELEOP_OPERATOR_USER 可通过二次鉴权，指向控制 Bridge (8766)
handle /api/a2w/control-ws {
    basic_auth bcrypt {
        {$TELEOP_OPERATOR_USER} {$TELEOP_OPERATOR_PASSWORD_HASH}
    }
    @live_ctrl {
        method GET
        header Origin https://{$A2W_SITE}
        header Upgrade websocket
    }
    reverse_proxy @live_ctrl 127.0.0.1:8766 {
        header_up -Authorization
        header_up -Cookie
        rewrite /
    }
    respond 403
}
```

### 2. 控制端 Foxglove 配置（`deploy/a2w/foxglove-teleop.yaml`）与版本门禁

- 监听 `127.0.0.1:8766`（与只读 `8765` 分离）；
- 启动脚本在拉起 `8766` 前强制校验：`dpkg-query -W -f='${Version}' ros-humble-foxglove-bridge` 满足 `>= 3.7.0`，否则直接拒绝启动控制实例（仅保留 `8765` 只读服务）；
- `client_topic_whitelist` 仅精确白名单：`^/clicked_point$`、`^/console/teleop/cmd_vel$`、`^/console/teleop/action$`、`^/console/teleop/estop$`；
- `topic_whitelist` 仅追加：`^/console/teleop/capabilities$`、`^/console/teleop/state$`；
- 并在部署文档明确：本地 ROS/DDS 域使用独立隔离策略，防止同网段未授权节点直接向 `<ns>/teleop/*` 注入消息。

---

## 七、多场景扩展接入规范（验证分层有效性）

所有场景共享同一套**会话/租约/看门狗/停止状态机协议**与前端面板，机器人侧仅替换机型适配器：

| 目标场景 | 后端适配器职责 | 导航取消契约 | 前端改动 |
|---|---|---|---|
| **Unitree A2W 真机（纯遥控 / 建图 / 导航）** | `a2_sport_bridge`（`MotionArbiter` + `A2wSportTranslator`），3 套独立部署参数 | 拒绝已抢占任务代次 + 广播 `/console/teleop/preempt` 通知 `pct_path_mission` | 0 行（按能力表自动渲染扩展区） |
| **普通 ROS 2 / Nav2 差速小车** | `GenericRos2TwistAdapter`（共用租约/看门狗/分源急停库 → 输出高优先级 `/cmd_vel_teleop` 至 `twist_mux`） | 抢占时显式调用 Nav2 `CancelGoal` Action，且释放遥控后禁止自动恢复旧目标 | 0 行（`supportsStrafe: false`, `actions: {}`，自动隐藏「打开更多」） |
| **Go2 / Go2w 仿真** | 挂载仿真速度与步态适配器，按命名空间与路由参数独立部署 | 同上 | 0 行 |

---

## 八、代码模块变更规划

### 1. `ros_dashboard` 仓库

| 文件路径 | 变更 | 核心职责 |
|---|---|---|
| `src/data/contracts.ts` | 修改 | 9 键 `TeleopActionId`；统一 `RobotTeleopContract`、能力声明、脱敏状态与关联 `acks` 类型 |
| `src/config/teleopGatewayConfig.ts` | 新增 | 可配置命名空间（默认 `/console`）、控制 WS 路由与心跳/积压阈值（消除 A2W 路径硬编码） |
| `src/data/live/cdr.ts` & `cdr.test.ts` | 修改 | 新增 `encodeTwistStamped`、`encodeString`、`encodeBool` 及二进制单测 |
| `src/data/live/foxgloveClient.ts` | 修改 | 暴露 `getBufferedAmount()`；按连接入口显式配置 `allowClientPublish` 策略 |
| `src/data/live/liveSource.ts` | 修改 | 按账号/模式接入只读或控制路由；实现租约申请幂等重试、关联 ACK、`motionEpoch` 追踪与只读降级 |
| `src/data/mockSource.ts` | 修改 | 实现同一 `RobotTeleopContract`，提供模拟 A2W 能力表与故障/抢占测试桩 |
| `src/features/teleop/teleopConfig.ts` | 修改 | 9 键 3×3 注册表、对称限幅与斜向合成 |
| `src/features/teleop/useTeleop.ts` | 修改 | 严格按第四节事件状态矩阵实现 Latch 状态机、20Hz 心跳、积压保护与焦点/弹窗联动 |
| `src/features/teleop/TeleopPanel.tsx` & `TeleopExtensions.tsx` | 修改/新增 | 融合遥测摘要、9 键九宫格、状态与剩余时限显示、受控前端实现的「打开更多」扩展面板与首次升级横幅 |
| `src/features/teleop/TeleopSettingsModal.tsx` & `src/app/persistence.ts` | 修改 | 9 键自定义绑定、速度上限与 `schemaVersion: 2` 迁移 |
| `deploy/a2w/Caddyfile` & `deploy/a2w/foxglove-teleop.yaml` | 修改/新增 | 角色硬隔离双路由与 `>= 3.7.0` 最小写白名单配置 |
| `docs/a2w-live-deploy.md` | 修改 | 补充双 Bridge 端口、操作员账号分离、版本门禁与现场物理遥控器安全规程 |

### 2. `unitree_A2w_nav` 仓库

| 文件路径 | 变更 | 核心职责 |
|---|---|---|
| `src/hardware_unitree_sdk2/src/MotionArbiter.hpp/.cpp` | 新增 | `ESTOP(分源) > RELOCALIZE_HOLD > TELEOP > NAV > IDLE` 仲裁、租约与 `motionEpoch`、看门狗、单次 Latch 时限、三轴加速度斜坡、任务代次作废 |
| `src/hardware_unitree_sdk2/src/A2wSportTranslator.hpp/.cpp` | 新增 | 限长限深 JSON 严格校验、速率与队列限流、前置 FSM 校验与读回、`BodyHeight` 门禁开关、背载 `SetAutoRecovery(0)` 强制核验、错误码映射 |
| `src/hardware_unitree_sdk2/src/A2SportBridge.cpp` | 修改 | 加 `flock` 单实例锁、收编 `/a2/sport_command`、移除通用失败自动解锁、接入仲裁器与非阻塞状态采集 |
| `src/legbot_bringup/scripts/pct_path_mission` | 修改 | 消费结构化 `/console/teleop/preempt` 幂等取消任务，并在遥控占权期间拒绝 `/clicked_point` |
| `src/legbot_bringup/launch/a2_teleop.launch.py` & `config/teleop_a2w.yaml` | 新增 | 纯遥控 / 建图独立启动与专用保守安全参数 |
| `src/legbot_bringup/launch/a2_pct_nav.launch.py` & `nav_start.sh` | 修改 | 透传遥控开关参数；启动前安全交接并验证无双实例冲突 |
| `tests/check_a2_teleop_adapter.py` | 新增 | 离线隔离回归测试（假 SDK），完整覆盖下列放行验收矩阵 |

---

## 九、测试验证与真机放行验收门禁

### 1. 前端与网关自动化测试（`ros_dashboard`）
- `npm run check` 全绿（0 warning、0 TS error、单测通过、build 成功）。
- 单测必覆盖：9 键映射与旧 7 键迁移提示、Latch 覆盖与事件状态矩阵（特别测“高危确认弹窗不误释租约但先停车”）、`motionEpoch` 防迟到帧重放、WS `bufferedAmount` 积压保护、CDR 编码正确性、能力表受控渲染（`body_height`/`handstand`/`biped_stand` 默认置灰）、只读网关降级。
- 真实浏览器检查 `1920×1080` 与 `1440×900` 展开「打开更多」后无横向溢出与弹窗层级正常。

### 2. 狗端离线隔离回归（`unitree_A2w_nav`）
在 `ROS_LOCALHOST_ONLY=1` 下运行 `check_a2_teleop_adapter.py`、`check_localizer_motion.py` 与 `tools/check_offline.sh`。

### 3. 真机放行验收矩阵（全部通过方可上机放行）

| 验收维度 | 必测场景 | 通过条件 |
|---|---|---|
| **制停与防重放** | 慢 RPC 阻塞、断网、浏览器失焦、WS 发送积压、单次 Latch 超时、Bridge/狗端进程退出 | 在场地批准时限与距离内达到**实测静止**；迟到旧帧、页面复焦、WS 重连均无法重新起步 |
| **权限与租约隔离** | 查看者账号直连控制路由、双操作员并发、租约交接、失权后旧端清理、跨来源急停复位 | 查看者对 `/api/a2w/control-ws` 返回 401/403；失效会话/旧代次无法驱动；网页复位绝不解除 `/a2/estop` 锁存 |
| **导航与 HOLD 联锁** | 重定位 `HOLD` 与遥控交错、遥控抢占后延迟旧速度与旧 `mission_complete`、节点重启、遥控期点击 `/clicked_point` | `HOLD` 期间全运动源静止且 ACK 与 `(session, generation)` 严格匹配；已抢占任务的速度与完成动作均被拒绝；释放后仅新提交目标可启动导航 |
| **实机固件与背载核验** | 核查 `foxglove-bridge >= 3.7.0`、`flock` 唯一写入锁、机载 `sport_client.hpp`、实机 `rt/sportmodestate`、背载 `SetAutoRecovery(0)` 读回、小步长实测 `BodyHeight` | 全部配置与读回一致；`BodyHeight` / `Handstand` / `BipedStand` 在未通过目标固件实测前保持关闭；现场全程配备独立物理遥控器安全员 |

---

## 十、Codex（`gpt-6.2-sol`）只读评审修订记录

v1.0-draft 经 Codex 只读审查后，本次 v2.0 已闭环吸收全部 **8 项 P0、6 项 P1、2 项 P2** 核心意见：

1. **权限硬隔离（P0-04）**：Caddy 拆分只读路由 `/api/a2w/ws`（`8765`）与操作员专属路由 `/api/a2w/control-ws`（`8766`），补齐 `foxglove-bridge >= 3.7.0` 启动门禁。
2. **防旧帧重放与 Latch 失控（P0-03）**：引入 `leaseEpoch + motionEpoch` 强校验、WebSocket `bufferedAmount` 积压保护、狗端单次 Latch 最大持续时限（15s），解除速度帧续租能力。
3. **分源急停与同步阻塞隔离（P0-01、P0-02）**：急停改为三源位图（`LOCAL_ROS_ESTOP / WEB_SOFT_ESTOP / DAMP_LATCH`）并禁止跨源解除；独立观测锁存/RPC/实测静止三态，状态采集移出同步 RPC 关键路径。
4. **租约防冒用与单操作员收敛（P0-05）**：状态流脱敏不广播 `leaseToken`；区分会话软停与全局停车；首期默认单操作员互斥模式。
5. **重定位 HOLD 与导航任务彻底作废（P0-06、P0-07）**：仲裁优先级补入 `RELOCALIZE_HOLD` 并维持 ACK 代次语义；执行层按任务 `(session, sequence)` 拒绝旧速度与旧 `onMissionComplete()`，遥控期间拒绝 `/clicked_point`。
6. **旧旁路与背载安全收口（P0-08）**：`/a2/sport_command` 收编进仲裁器，移除无保护 `std::stoi` 与盲目 `auto_recover` 自动解锁；加 `flock` 单实例锁；背载默认主动执行 `SetAutoRecovery(0)` 并读回核验。
7. **SDK 与协议收敛（P1-01~P1-06、P2-01~P2-02）**：`BodyHeight` 首期默认门禁关闭待实机核验；越界参数显式拒绝；三轴斜坡与统一对称钳位；精简能力表将高危交互文案留在前端；补齐完整前端事件状态矩阵与旧 7 键升级提示。
