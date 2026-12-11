# 决策记录：分层遥控与网关架构精简重构

- 主题：取消只读限制与管理员通道，面向局域网调试阶段大幅简化 `ros_dashboard` 网关/前端与 `unitree_A2w_nav` 狗端遥控转接架构
- 拷打强度：3（细问）
- 更新日期：2026-12-11（覆盖旧版双通道决策记录）
- 对应设计文档：`docs/devel/2026-12-10-layered-teleop-design.md`（v3.0 精简重构版）

## 已确定

1. **取消只读限制与管理员通道**
   - 结论：Foxglove Bridge 与 Caddy 不再要求只读隔离，删除独立管理员/操作员通道（`8766`、`/api/a2w/control-ws`、前端手动「连接操作员通道」步骤）；局域网调试阶段普通用户拥有全部权限。
   - 理由：当前处于局域网内部调试阶段、无外部闲杂人员，双 Bridge + 三角色鉴权带来过高的运维与代码复杂度。
2. **保留的核心产品功能与分层方向**
   - 结论：保留 9 键九宫格映射（`u i o / j k l / n m ,`，键鼠统一点击发速 + 互覆盖，可调速）、A2W「打开更多」扩展控制面板，以及「网页通用抽象控制指令 → 机器人侧转接层翻译」的分层架构。
   - 理由：简化的是鉴权/通道/仪式感复杂度，不放弃多场景分层与遥控功能完整性。
3. **代码库起点**
   - 结论：`ros_dashboard` 基于当前 `6de92e4` 做减法重构；`unitree_A2w_nav` 已回退至干净基线 `f4766e1`（原始 `A2SportBridge.cpp`），按精简架构重新实现狗端转接。
   - 理由：避免把过度设计的协议强行搬回狗端。
4. **Caddy 鉴权收口为单一全权限账号（Q1 = A）**
   - 结论：Caddy 仅保留一套普通登录账号密码；登录一次即拥有查看、发目标点、遥控、保存地图全部权限，删除 `TELEOP_OPERATOR_*` 与 `MAP_SAVE_OPERATOR_*` 角色分流。
   - 理由：兼顾基础访问门禁与单次登录便捷，无多账号切换成本。
5. **单 Foxglove Bridge `8765` 全放开配置（Q2 = A）**
   - 结论：删除 `8766` 控制 Bridge、`foxglove-readonly.yaml`、`foxglove-teleop.yaml` 与 `start-control-bridge.sh`，统一合并为单份 `deploy/a2w/foxglove.yaml`（开启 `clientPublish`，`topic_whitelist` 与 `client_topic_whitelist` 均设为 `[".*"]`）；前端去掉“遇到 `clientPublish` 断开”的只读门禁。
   - 理由：大幅减少运维进程、SSH 隧道和白名单排障摩擦，贴合局域网调试效率。
6. **彻底移除租约、令牌与代次握手协议（Q3 = A）**
   - 结论：删除 `lease_acquire` / `lease_renew` / `lease_release` / `lease_grant` / `leaseToken` / `motionEpoch` 握手逻辑；连上 `/api/a2w/ws` 且检测到狗端能力在线，打开遥控总开关即可直发 `/console/teleop/cmd_vel` 与 `/console/teleop/action`。
   - 理由：大幅精简前后端状态机（`liveTeleop.ts` 从 534 行压缩至 ~120 行），真机调试安全依赖看门狗、急停与导航抢占不复活，不依赖多操作员令牌。
7. **先文档后实现（Q4 = A）**
   - 结论：先产出精简版设计文档并由用户确认，再动手重构 `ros_dashboard` 与实现 `unitree_A2w_nav`。
   - 理由：确保精简边界与代码改动清单提前对齐，避免返工。
8. **真机调试「安全最小集合」与交互护栏（Q5 = A）**
   - 结论：保留 5 条核心低成本安全底线（总开关默认关+失焦/切页/断连/设置弹窗归零；20Hz 心跳 + 狗端 0.4s 看门狗断流自停；`K`/`Space`/`Esc` 软停 + 阻尼急停 + `/a2/estop` 兼容；导航抢占后旧任务不自动复活 + 保留重定位 `HOLD` 互锁；三轴斜坡限幅 + 背载默认 `SetAutoRecovery(0)`）。**取消 15s 单次 Latch 自动停车打断**；**仅对「阻尼急停 (Damp)、趴下 (StandDown)、开启自动翻身」保留二次确认**，走路/跑步/攀爬/高低速档直点生效。
   - 理由：调试跑长走廊不被定时打断、常规切换不啰嗦，同时守住最易摔狗和损坏背载传感器的操作。
9. **未核验 SDK 动作门禁策略（Q6 = B）**
   - 结论：`BodyHeight`（站姿高低）首期保持门禁关闭（`enable_body_height:=false`，前端置灰），待真机命令行小步长确认目标固件语义后再经 YAML 配置放开；`handstand`（倒立）、`biped_stand`（直立）继续预留槽位置灰，待核对机载 `sport_client.hpp` 后启用。
   - 理由：未经实机核验数值语义或 RPC 原型的动作不直接开放网页写入。
10. **周边部署配置同步简化（Q7 = A）**
    - 结论：`deploy/map-saver/routes.caddy` 去掉角色判断（登录后单账号直接可用），`deploy/go2-sim/` 同步精简并恢复统一规范，消除多套账号环境变量。
    - 理由：防止 `Caddyfile` 删掉 `MAP_SAVE_OPERATOR_USER` 后导致地图保存报 `403`，统一整套部署心智。
11. **设计文档直接覆盖更新（Q8 = B）**
    - 结论：按用户明确指令，直接覆盖更新 `docs/devel/2026-12-10-layered-teleop-design.md` 为 v3.0 精简版。
    - 理由：保持单一最新实施基准，避免旧版双通道文档误导后续开发。

## 暂未确定（真机首测核对项，不阻塞编码）

1. 机载 `unitree/robot/a2/sport/sport_client.hpp` 实际头文件原型（是否暴露 `Handstand` / `BipedStand`）。
2. `BodyHeight(float height)` 在目标 A2W 固件上的实际数值语义（相对偏移 vs 绝对离地高度）与默认值。
3. 狗端实际高层状态 DDS 话题（`rt/sportmodestate` vs `rt/lf/sportmodestate`）与频率。
