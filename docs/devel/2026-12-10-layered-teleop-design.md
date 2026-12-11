# ROS Console · 多场景分层遥控面板与 Unitree A2W 转接层设计方案（精简重构版）

- 文档版本：v3.0（局域网单通道精简重构版，按用户确认覆盖旧版双通道设计）
- 更新日期：2026-12-11
- 决策记录：[decisions-teleop-adapter.md](../decisions-teleop-adapter.md)
- 涉及仓库与基线：
  - 前端与网关：`ros_dashboard`（基于 `6de92e4` 做减法重构）
  - 狗端转接层：`unitree_A2w_nav`（基于干净基线 `f4766e1` 实现）
- 参考文档：
  - Unitree A2W 轮足运动服务接口（`wheeled_sport_client_interface.md`）
  - Unitree DDS 通信接口（`dds_service.md`）
  - Unitree 底层服务接口（`basic_service_interface.md`）

---

## 一、重构动机与取舍边界（砍什么 vs 留什么）

当前处于**局域网内部调试阶段，无外部闲杂人员**。此前围绕“防多人冒用、查看者只读隔离”引入的双 Bridge、三账号 Caddy 与令牌租约状态机显著抬高了部署与代码维护成本。本次重构遵循**「砍掉一切权限仪式感，守住全部真机物理安全与分层解耦」**原则：

| 维度 | 砍掉的复杂度（删减） | 保留的核心能力与安全底线 |
|---|---|---|
| **网关与端口** | 删除第二套 Foxglove Bridge（`8766`）、`/api/a2w/control-ws`、`start-control-bridge.sh`、`foxglove-readonly.yaml`、`foxglove-teleop.yaml`、版本强制脚本 | 单端口 `8765` + 单 SSH 隧道 + 单 WebSocket `/api/a2w/ws` + 单份 `deploy/a2w/foxglove.yaml`（开启 `clientPublish`，话题全放开 `[".*"]`） |
| **账号与权限** | 删除 `TELEOP_OPERATOR_*`、`MAP_SAVE_OPERATOR_*` 三角色分流与前端「连接操作员通道」手动步骤；去掉前端“遇到 `clientPublish` 断开”的只读门禁 | Caddy 保留**单一普通登录账号（全权限）**；登录一次即拥有查看、目标点、遥控、地图保存全部权限；`map-saver` 与 `go2-sim` 同步简化 |
| **控制协议** | 删除 `lease_acquire` / `lease_renew` / `lease_release` / `lease_grant` / `leaseToken` / `motionEpoch` 握手与 15s 单次定时打断 | **4 话题标准 ROS 2 抽象总线**（`cmd_vel` / `action` / `capabilities` / `state`），打开遥控总开关即直发，零握手 |
| **产品与分层** | — | 保留 9 键九宫格（`u i o / j k l / n m ,`）、键鼠统一点击保持覆盖（Latch）、调速与改键、「打开更多」A2W 扩展面板、网页抽象指令 → 机器人转接层分层架构 |
| **真机安全底线** | 去掉常规步态/档位的多余确认弹窗 | 1) 总开关默认关（绝不持久化）+ 失焦/切页/断连/设置弹窗归零；2) 20Hz 心跳 + 狗端 **0.4s 看门狗断流自停**；3) `K/Space/Esc` 软停 + 阻尼急停 + `/a2/estop` 兼容；4) 导航抢占旧任务不自动复活 + 重定位 `HOLD` 互锁；5) 三轴斜坡限幅 + 背载默认 `SetAutoRecovery(0)`；6) 仅「阻尼急停 / 趴下 / 开启自动翻身」保留二次确认 |

---

## 二、总体分层架构（单通道 4 层解耦）

网页端完全不感知 Unitree SDK、`SportClient` 或任何机型私有协议，所有控制指令经由单条 `/api/a2w/ws` 汇入标准 ROS 2 抽象总线，再由机器人侧对应适配器“翻译”执行：

```mermaid
flowchart TB
    subgraph L1["Layer 1 · 前端遥控交互层 (ros_dashboard/src/features/teleop)"]
        UI["TeleopPanel + TeleopExtensions<br/>9键九宫格 + 遥测摘要 + 打开更多"]
        Settings["TeleopSettingsModal<br/>9键自定义 + 速度上限"]
        Hook["useTeleop<br/>Latch状态机 + 20Hz心跳 + 失焦/断连归零"]
    end

    subgraph L2["Layer 2 · 前端统一契约与单 WS 传输层 (ros_dashboard/src/data)"]
        Contract["contracts.ts<br/>精简 RobotTeleopContract"]
        Live["liveSource.ts + liveTeleop.ts (~120行)<br/>复用单 FoxgloveClient 直发/直订"]
        Mock["mockSource.ts + mockTeleop.ts<br/>本地离线演示适配器（同契约）"]
    end

    subgraph L3["Layer 3 · 单网关单通道 (Caddy 单账号 + Foxglove :8765)"]
        Caddy["Caddy HTTPS/WSS<br/>单一全权限账号 + 静态页 + 反向代理"]
        FG["唯一 Foxglove Bridge :8765<br/>deploy/a2w/foxglove.yaml (clientPublish + .*)"]
    end

    subgraph L4["Layer 4 · 抽象 ROS 2 控制总线 (可命名空间化，默认 /console/teleop/*)"]
        UpVel["<ns>/teleop/cmd_vel<br/>geometry_msgs/msg/Twist"]
        UpAct["<ns>/teleop/action<br/>std_msgs/msg/String (极简 JSON)"]
        DownCap["<ns>/teleop/capabilities<br/>std_msgs/msg/String (TRANSIENT_LOCAL)"]
        DownState["<ns>/teleop/state<br/>std_msgs/msg/String (状态 + 最近回执)"]
    end

    subgraph L5["Layer 5 · 场景转接层 (Robot Control Adapters)"]
        A2W["Unitree A2W 转接器 (unitree_A2w_nav)<br/>a2_sport_bridge (flock单实例)<br/>MotionArbiter + A2wSportTranslator"]
        Generic["未来: GenericRos2TwistAdapter<br/>限幅 + 看门狗 → /cmd_vel 或 twist_mux"]
    end

    UI --> Hook
    Settings --> Hook
    Hook --> Contract
    Contract --> Live & Mock
    Live -->|"唯一 WSS /api/a2w/ws"| Caddy --> FG
    FG -->|"clientPublish"| UpVel & UpAct
    DownCap & DownState -->|"subscribe"| FG
    UpVel & UpAct --> A2W
    A2W --> DownCap & DownState
    UpVel -.->|"未来多场景复用同一总线"| Generic
```

---

## 三、极简抽象控制总线契约（4 个标准 ROS 2 话题）

全部采用 ROS 2 Humble 标准内置消息类型，**零自定义 `.msg` 依赖、零租约握手、零时钟同步强依赖**：

### 1. 话题清单

| 话题名（默认 `<ns>=/console`） | 方向 | ROS 2 消息类型 | 频率 / 触发 | 职责 |
|---|---|---|---|---|
| `<ns>/teleop/cmd_vel` | Web → Robot | `geometry_msgs/msg/Twist` | 激活态 20 Hz；停机补发 3 帧零速 | 抽象速度心跳（REP-103：`linear.x` 前、`linear.y` 左、`angular.z` 逆时针） |
| `<ns>/teleop/action` | Web → Robot | `std_msgs/msg/String` | 事件触发 | 软停、急停/复位、模式切换、步态/档位/自动翻身/站高指令 |
| `<ns>/teleop/capabilities` | Robot → Web | `std_msgs/msg/String` | 启动及配置变化（`TRANSIENT_LOCAL`） | 设备能力声明（底盘、默认/硬限速、扩展动作支持表） |
| `<ns>/teleop/state` | Robot → Web | `std_msgs/msg/String` | 2–5 Hz + 状态/回执变化即时推 | 控制权、急停状态、A2W 当前 FSM/档位/自动翻身与最近回执 |

### 2. `<ns>/teleop/action` 极简 JSON 协议

```json
{
  "reqId": "act-0014",
  "action": "switch_gait",
  "params": { "gait": "climb" }
}
```

支持的 `action` 列表（固定枚举，狗端拒绝超长 `>4 KiB`、非法类型或越界参数）：
- 通用控制：`stop`（软停归零 + `StopMove`）、`estop`（软件急停锁存）、`estop_reset`（解除网页急停锁存，要求当前速度已归零且无硬件 `/a2/estop`）
- A2W 扩展：`switch_gait`（`walk` / `run` / `climb`）、`speed_level`（`0` / `1`）、`balance_stand`、`lock_stand`（`StandUp`）、`stand_down`、`recovery_stand`、`damp`、`auto_recovery`（`enabled: bool`）、`body_height`（`height: number`，首期门禁关闭）、`handstand` / `biped_stand`（预留槽位）

### 3. `<ns>/teleop/capabilities` 能力声明 JSON

后端只声明客观能力与参数范围，UI 布局与中文文案由前端受控组件维护：

```json
{
  "v": 1,
  "adapterId": "unitree_a2w_sport",
  "robotName": "Unitree A2W",
  "chassisType": "omnidirectional",
  "supportsStrafe": true,
  "commandTimeoutSec": 0.40,
  "speedCaps": {
    "defaultLimits": { "maxVx": 0.40, "maxVy": 0.25, "maxWz": 0.60 },
    "hardMax": { "maxVx": 1.50, "maxVy": 0.40, "maxWz": 1.20 }
  },
  "actions": {
    "switch_gait": { "supported": true, "values": ["walk", "run", "climb"] },
    "speed_level": { "supported": true, "values": [0, 1] },
    "balance_stand": { "supported": true },
    "lock_stand": { "supported": true },
    "stand_down": { "supported": true },
    "recovery_stand": { "supported": true },
    "damp": { "supported": true },
    "auto_recovery": { "supported": true, "payloadProtected": true },
    "body_height": {
      "supported": false,
      "min": 0.30,
      "max": 0.50,
      "step": 0.02,
      "unavailableReason": "首期默认关闭，待真机命令行小步长核验目标固件参数语义后经 YAML 启用"
    },
    "handstand": { "supported": false, "unavailableReason": "待核对机载 sport_client.hpp 接口后启用" },
    "biped_stand": { "supported": false, "unavailableReason": "待核对机载 sport_client.hpp 接口后启用" }
  }
}
```

### 4. `<ns>/teleop/state` 状态与回执 JSON

```json
{
  "v": 1,
  "adapterOnline": true,
  "controlOwner": "teleop",
  "relocalizeHoldActive": false,
  "navPreempted": false,
  "estopLatched": false,
  "estopSources": [],
  "effectiveCaps": { "maxVx": 0.60, "maxVy": 0.35, "maxWz": 1.00 },
  "robotState": {
    "fresh": true,
    "fsmId": 3,
    "fsmName": "DEFAULT_MODE",
    "speedLevel": 0,
    "autoRecovery": false,
    "processState": "idle"
  },
  "lastAck": {
    "reqId": "act-0014",
    "action": "switch_gait",
    "ok": true,
    "code": 0,
    "message": "已切换至攀爬模式",
    "atMs": 1733890000123
  }
}
```

---

## 四、前端交互与精简状态机（`ros_dashboard`）

### 1. 9 键默认映射（3×3 九宫格）

| 行\列 | Col 0 | Col 1 | Col 2 |
|---|---|---|---|
| **Row 0** | **`U` 左前进（弧线）**<br/>`+effVx, +effWz` | **`I` 前进**<br/>`+effVx` | **`O` 右前进（弧线）**<br/>`+effVx, -effWz` |
| **Row 1** | **`J` 左转**<br/>`+effWz` | **`K` 停止**<br/>`0, 0, 0` | **`L` 右转**<br/>`-effWz` |
| **Row 2** | **`N` 左平移**<br/>`+effVy`（差速车过滤） | **`M` 后退**<br/>`-effVx` | **`,` 右平移**<br/>`-effVy`（差速车过滤） |

- 每轴按 `eff = min(用户设定, state.effectiveCaps, capabilities.speedCaps.hardMax)` 做对称钳位 `clamp(v, -eff, +eff)`；差速底盘强制 `vy = 0`。

### 2. 键鼠统一 Latch 状态机（直连直发，无租约、无 15s 打断）

- **连接即就绪**：在顶部「连接管理」连上 A2W 网关（`/api/a2w/ws`）后，只要收到狗端发布的 `<ns>/teleop/capabilities` 且网关支持 `clientPublish`，左侧「键盘遥控」面板总开关即可直接开启，**不再需要点击「连接操作员通道」**。
- **点按保持 + 互覆盖**：点击九宫格按钮或按下对应按键，立即将当前激活方向切换为该键并启动 20 Hz 定时器持续下发速度；按/点其他方向立即覆盖；`keyup` 不停车；不设 15s 定时打断。
- **事件保护规则**：

| 事件 | 行为 |
|---|---|
| `K` / `Space` / `Esc` | 立即清空当前方向、发 `action: stop` 并补发 3 帧零速；保持总开关开启 |
| 窗口失焦 / 切标签页 / 断连 / 打开设置或连接弹窗 / 输入框获焦 | 立即清空方向、发零速 + `stop`，**同时关闭遥控总开关**（复焦/重连不自动恢复） |
| 点击「打开更多」内需确认的高危动作（**仅阻尼急停 / 趴下 / 开启自动翻身**） | 弹窗打开瞬间先归零停车，保持总开关开启；点确认执行该动作，点取消停留在静止待命态 |
| 点击常规扩展动作（走路 / 跑步 / 攀爬 / 低高速档 / 解锁平衡站立 / 锁定站高 / 恢复站立） | 无需弹窗确认，直接下发（狗端自动先清零速度再切模式） |
| WebSocket 发送积压（`bufferedAmount > 4 KiB`） | 跳过本帧非零速度，防旧帧堆积补发 |

- **扩展面板未核验项展示**：`body_height`（首期默认 `supported: false`）、`handstand`、`biped_stand` 在「打开更多」中保留可见槽位并置灰，展示 `unavailableReason`，后端启用后前端零代码自动激活。
- **旧 7 键缓存迁移**：保留 `persistence.ts` `schemaVersion: 2` 升级逻辑与首次提示条（提醒 `u/j/l` 键位语义变更）。

---

## 五、Unitree A2W 狗端单入口转接与仲裁（`unitree_A2w_nav`）

基于干净基线 `f4766e1` 的 `A2SportBridge.cpp` 进行清晰模块化升级，**全机单进程独占 `SportClient`**，彻底避免双进程抢占：

### 1. 运行模式与单实例锁

- 节点启动时获取独占文件锁 `/run/lock/a2_sport_bridge.lock`（`flock` 非阻塞，冲突即报错退出），确保全机绝对只有一个进程调用 `SportClient`。
- 两套独立启动配置，共用同一二进制：
  - **纯遥控 / 建图模式**：新增 `src/legbot_bringup/launch/a2_teleop.launch.py` + `teleop_start.sh`（参数 `enable_teleop:=true`, `require_navigation_data:=false`, `auto_stand:=false`, `publish_ready:=false`），**不依赖 FAST-LIO / Localizer / PCT / SCAN**，开箱即可边建图边遥控。
  - **导航联合模式**：`a2_pct_nav.launch.py` 与 `nav_start.sh` 增加 `--enable-teleop` 参数（`require_navigation_data:=true`），启动前若发现独立 `a2_teleop` 进程在跑，先安全停机等待锁释放再启动导航。

### 2. 简洁清晰的 5 级仲裁优先级

**`ESTOP` > `RELOCALIZE_HOLD` > `TELEOP` > `NAV` > `IDLE`**

1. **`ESTOP`（分源急停）**：区分 `LOCAL_ROS_ESTOP`（`/a2/estop=true`）、`WEB_ESTOP`（`action: estop`）、`DAMP_LATCH`（`action: damp`）。网页 `estop_reset` 只能解除 `WEB_ESTOP`，不能绕过现场 `/a2/estop`；`DAMP_LATCH` 在执行 `RecoveryStand` 后解除；解除后回到 `IDLE`，绝不自动续跑旧速度或旧导航。
2. **`RELOCALIZE_HOLD`（重定位互锁）**：导航模式下完整保留 `serviceLocalizationHold()` 与 `/a2_nav/relocalize_hold_ack`（带 `session / generation`），HOLD 生效期间拦截一切运动源（含遥控），不破坏 `check_localizer_motion.py`。
3. **`TELEOP`（0.4s 看门狗 + 导航抢占不复活）**：
   - 收到非过期 `/console/teleop/cmd_vel`（按 `SteadyClock` 距上次接收 `< 0.40s`）即进入遥控活跃态；断流超时立刻发 `Move(0,0,0)` + `StopMove()`。
   - 若正在导航，立刻记录被抢占的 `(mission_session, preempted_sequence)`，**拒绝所有 `sequence <= preempted_sequence` 的导航速度与 `onMissionComplete()` 副作用**（防止旧任务完成回调突然 `StandDown()`）；同时发布 `/console/teleop/preempt` 通知 `pct_path_mission` 取消当前任务；遥控停止后**绝不自动恢复旧导航**，必须重新发新目标点才恢复 `NAV`（无任务代次的静态 `/cmd_vel` 模式被抢占后保持锁定，需重启或显式重置）。
4. **安全收口与斜坡限幅**：
   - 三轴（`vx / vy / wz`）按步态档位保守硬上限做对称钳位，正常切向/加速走单调时钟 `dt` 斜坡限幅（防全速前进突切全速后退摔狗），停机/急停直接零速制停；
   - 收编旧 `/a2/sport_command` 走同一仲裁器与安全数值解析（替换无保护 `std::stoi`）；移除基于 `Move` 失败次数的盲目 `auto_recover` 自动 `BalanceStand()`；
   - 有背载默认参数 `payload_mounted:=true`：启动时主动调用 `SetAutoRecovery(0)` 并读回核验。

### 3. A2W SDK 映射表（对照 `wheeled_sport_client_interface.md`）

| 抽象动作 | `SportClient` 调用 | 前置/安全约束 | 首期状态 |
|---|---|---|---|
| `cmd_vel` | `Move(vx, vy, vyaw)` (20 Hz) | 非急停、非 HOLD、未超时、FSM 在可移动态（`3/4/5`），按步态档位保守限幅 | 正式启用 |
| `stop` | `Move(0,0,0)` + `StopMove()` | 清空目标速度，重读状态同步档位/步态 | 正式启用 |
| `damp` | `Damp()` | 置 `DAMP_LATCH`，前端二次确认（提示关节进入阻尼无主动保持力矩，存在失稳风险） | 正式启用 |
| `balance_stand` | `BalanceStand()` | 非阻尼态；先停速 | 正式启用 |
| `lock_stand` | `StandUp()` | 先停速；关节锁定站高，不响应 `Move` | 正式启用 |
| `stand_down` | `StandDown()` | 先停速；前端二次确认 | 正式启用 |
| `recovery_stand` | `RecoveryStand()` | 仅阻尼(`0`)/趴下(`1`)态允许 | 正式启用 |
| `switch_gait` (`walk`/`run`/`climb`) | 先停速 + `BalanceStand()` + `SwitchGait(0\|1\|2)` | 按文档先 `BalanceStand()` 再切步态并读回确认 | 正式启用 |
| `speed_level` (`0`/`1`) | `SpeedLevel(0\|1)` | 越界显式拒绝；联动更新 `effectiveCaps` | 正式启用 |
| `auto_recovery` (`bool`) | `SetAutoRecovery(0\|1)` | 开启需前端背载强警告确认；默认关闭 | 正式启用 |
| `body_height` (`height`) | `BodyHeight(height)` | YAML 参数 `enable_body_height` 控制（**首期默认 `false`**）；开启后越界拒绝 | 首期门禁关闭，核验后开启 |
| `handstand` / `biped_stand` | 预留（未绑定） | 文档无 RPC 原型，待核对机载 `sport_client.hpp` | 预留 (`supported: false`) |

> 控制台步态档位默认保守硬上限（YAML 可配）：走路低速 `[±0.60, ±0.35, ±1.00]`、走路高速 `[±1.00, ±0.40, ±1.20]`、跑步低速 `[±1.20, ±0.30, ±1.00]`、跑步高速 `[±1.50, ±0.30, ±0.80]`、攀爬 `[±0.50, ±0.25, ±0.80]`；导航模式继续沿用原有更保守限速 `[±0.30, ±0.12, ±0.60]`。

---

## 六、网关与部署极致简化（`deploy/` 全家桶同步收口）

### 1. `deploy/a2w/foxglove.yaml`（唯一 Bridge 配置，监听 `8765`）

```yaml
/**:
  ros__parameters:
    address: 127.0.0.1
    port: 8765
    tls: false
    remote_access: false
    sysinfo: false
    include_hidden: false
    publish_client_count: false
    capabilities: ["time", "clientPublish"]
    topic_whitelist: [".*"]
    client_topic_whitelist: [".*"]
    param_whitelist: ["(?!)"]
    service_whitelist: ["(?!)"]
    asset_uri_allowlist: ["(?!)"]
```

### 2. `deploy/a2w/Caddyfile`（单一全权限账号，无管理员路由）

```caddyfile
{
	admin off
	auto_https disable_redirects
	skip_install_trust
}

https://{$A2W_SITE} {
	tls internal

	route {
		basic_auth * bcrypt {
			{$A2W_USER} {$A2W_PASSWORD_HASH}
		}

		@live {
			method GET
			path /api/a2w/ws
			header Origin https://{$A2W_SITE}
			header Upgrade websocket
		}
		reverse_proxy @live 127.0.0.1:8765 {
			header_up -Authorization
			header_up -Cookie
			rewrite /
		}
		respond /api/a2w/ws 403

		@maps {
			method GET HEAD
			path /api/a2w/map /api/a2w/map/pcd /api/a2w/map/tomogram
		}
		reverse_proxy @maps 127.0.0.1:8767 {
			header_up -Authorization
			header_up -Cookie
		}

		@planner_params {
			method GET
			path /api/a2w/planner-params/pct /api/a2w/planner-params/scan
		}
		reverse_proxy @planner_params 127.0.0.1:8768 {
			header_up -Authorization
			header_up -Cookie
		}
		import ../map-saver/routes.caddy /api/a2w/map-save https://{$A2W_SITE} 127.0.0.1:8769
		respond /api/a2w/* 404

		root * {$A2W_WEB_ROOT}
		file_server
	}
}
```

### 3. `deploy/map-saver/routes.caddy` 与 `deploy/go2-sim/` 同步简化

- `deploy/map-saver/routes.caddy`：**移除 `MAP_SAVE_OPERATOR_USER` 角色校验**，只要通过外层站点登录即可调用保存地图（仍保留 `X-Map-Save-Token` 透传防止绕过 Caddy 直连回环 `8769`）。
- `deploy/go2-sim/Caddyfile` & `routes.caddy`：同步收口为单一账号 `GO2_SIM_USER` / `GO2_SIM_PASSWORD_HASH` 与单份 `foxglove.yaml`，不再需要为了避让已删除的 `8766` 而迁端口。

### 4. 日常启动极简体验（对比旧版直接砍半）

- **狗端**：只起 **1 个** `foxglove_bridge`（`8765`，加载 `foxglove.yaml`）+ `./teleop_start.sh`（或带 `--enable-teleop` 的导航）。
- **控制台**：只开 **1 条** `8765` SSH 隧道 + 只配 **1 套** `A2W_USER` / `A2W_PASSWORD_HASH` 启动 Caddy。
- **浏览器**：登录一次 → 连上 A2W → 直接查看、点目标点、保存地图、打开遥控开关就走！

---

## 七、两仓库代码改动清单

### 1. `ros_dashboard`（减法重构，预计净删 600+ 行复杂度）

| 文件路径 | 操作 | 改动说明 |
|---|---|---|
| `deploy/a2w/foxglove-readonly.yaml`、`foxglove-teleop.yaml`、`start-control-bridge.sh` | **删除** | 移除双 Bridge 与版本阻断脚本 |
| `deploy/a2w/foxglove.yaml` | **新增** | 唯一 `8765` 全能力配置（`clientPublish` + `[".*"]`） |
| `deploy/a2w/Caddyfile` | 修改 | 删除 `/api/a2w/control-ws`、`TELEOP_OPERATOR_*`、`MAP_SAVE_OPERATOR_*`，收口为单一 `A2W_USER` |
| `deploy/map-saver/routes.caddy`、`deploy/go2-sim/*` | 修改 | 去掉地图保存独立角色判断，同步单账号规范 |
| `src/config/teleopGatewayConfig.ts` | 精简 | 删掉 `operatorPath`、`grant`、`lease*`、`latchMaxDuration` 等字段，只保留命名空间、4 个话题名与 20Hz 心跳/积压阈值 |
| `src/data/contracts.ts` | 精简 | 删掉 `operatorConnection`、`connectOperator`、`lease`、`canAcquire`、多条 `acks` 等租约概念 |
| `src/data/live/foxgloveClient.ts` | 精简 | 去掉“检测到 `clientPublish` 报错断开”的只读门禁，单连接默认允许发布 |
| `src/data/live/cdr.ts` | 精简 | 补充/保留简洁的 `encodeTwist`、`encodeString`（及单测） |
| `src/data/live/teleopWire.ts` & `src/data/live/liveTeleop.ts` | **大幅瘦身** | 从 672 行砍至 ~150 行：不再建第二条 WS，不再管租约/令牌/代次，直接复用主 `FoxgloveClient` 发布与解析 `capabilities`/`state` |
| `src/data/live/liveSource.ts` & `src/data/mockTeleop.ts` | 精简 | 单 WS 直接发布 `/clicked_point` 与 `/console/teleop/*`；同步精简 Mock 适配器 |
| `src/features/teleop/useTeleop.ts` | 精简 | 去掉租约申请/续期/15s 定时打断；保留 9 键 Latch、20Hz 心跳、失焦/切页/断连/设置弹窗归零与 3 项高危确认 |
| `src/features/teleop/TeleopPanel.tsx` & `TeleopExtensions.tsx` & `A2wTaskPanel.tsx` | 精简 | 删掉「连接操作员通道」按钮与租约状态提示；常规步态/档位直点生效；`body_height`/`handstand`/`biped_stand` 保持置灰槽位 |
| `tools/test_a2w_teleop_gateway.py` & 前端单测 | 重写/更新 | 对齐单账号 Caddy、单 `foxglove.yaml` 与极简直发协议 |
| `docs/a2w-live-deploy.md`、`docs/go2-sim-guide.md`、`README.md`、`AGENTS.md` | 更新 | 同步极简单通道部署步骤 |

### 2. `unitree_A2w_nav`（从干净基线 `f4766e1` 实现）

| 文件路径 | 操作 | 改动说明 |
|---|---|---|
| `src/hardware_unitree_sdk2/src/MotionArbiter.hpp/.cpp` | 新增 | `ESTOP(分源) > RELOCALIZE_HOLD > TELEOP > NAV > IDLE` 仲裁、0.4s 看门狗、三轴斜坡、导航任务代次作废 |
| `src/hardware_unitree_sdk2/src/A2wSportTranslator.hpp/.cpp` | 新增 | 极简 JSON 校验、能力表与状态发布、步态/姿态/档位/自动翻身映射、`enable_body_height` 门禁（默认关）、错误码中文翻译 |
| `src/hardware_unitree_sdk2/src/A2SportBridge.cpp` | 修改 | `flock` 单实例锁、独立回调组、收编 `/a2/sport_command`、移除通用失败自动解锁、启动背载 `SetAutoRecovery(0)` 核验 |
| `src/legbot_bringup/scripts/pct_path_mission` | 修改 | 订阅 `/console/teleop/preempt` 取消当前任务，遥控活跃期拒绝旧任务复活 |
| `src/legbot_bringup/launch/a2_teleop.launch.py`、`config/teleop_a2w.yaml`、`teleop_start.sh` | 新增 | 纯遥控 / 建图独立启动入口与保守限速 YAML |
| `src/legbot_bringup/launch/a2_pct_nav.launch.py`、`nav_start.sh` | 修改 | 支持 `--enable-teleop` 参数及启动前安全停机交接 |
| `tests/check_a2_teleop_adapter.py` | 新增 | 离线假 SDK 回归测试（9 键速度、0.4s 看门狗、三轴斜坡、急停分源、导航抢占不复活、重定位 HOLD、非法参数拒绝与 `body_height` 门禁） |

---

## 八、验证与真机首测门禁

1. **前端与网关验证（`ros_dashboard`）**：`npm run check` 全绿 + `python3 -B -m unittest tools.test_a2w_teleop_gateway -v` 验证单账号登录即可同时访问 `/api/a2w/ws` 与 `/api/a2w/map-save` + 浏览器实测 `1920×1080` 与 `1440×900` 展开「打开更多」无溢出。
2. **狗端离线回归（`unitree_A2w_nav`）**：`ROS_LOCALHOST_ONLY=1` 下通过 `check_a2_teleop_adapter.py`、`check_localizer_motion.py` 与 `tools/check_offline.sh`。
3. **真机首测核对（上机前）**：
   - 空旷场地 + 实体遥控器安全员兜底，先测 `K` 停、断流 0.4s 自动停、导航接管不复活；
   - 核对机载 `sport_client.hpp`（确认是否支持 `Handstand` / `BipedStand`）、命令行小步长验证 `BodyHeight` 语义后再按需改 YAML 开启 `enable_body_height: true`。
