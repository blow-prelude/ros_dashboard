# 决策记录：分层遥控面板与 A2W 真机转接架构

- 主题：网关遥控面板（9 键映射 + 点击发速 + 调速 + A2W 扩展动作）与多场景分层转接层设计
- 拷打强度：1（浅问）
- 更新日期：2026-12-10（经 Codex `gpt-6.2-sol` 只读评审修订定稿）
- 对应设计文档：`docs/devel/2026-12-10-layered-teleop-design.md`

## 已确定

1. **9 键默认映射与动作语义**
   - 结论：默认键位采用 3×3 九宫格 `u / i / o / j / k / l / n / m / ,`，分别对应：左前进（弧线）、前进、右前进（弧线）、左转、停止、右转、左平移、后退、右平移；支持键盘与页面点击触发，并在设置中调节速度与键位。旧 7 键缓存升级至 `schemaVersion: 2` 并首次提示 `u/j/l` 语义变更。
   - 理由：满足用户需求，同时防止老用户肌肉记忆误操作。
2. **A2W 扩展控制入口形态**
   - 结论：基础遥控面板保持通用简洁；当后端能力声明包含扩展动作时，展示「打开更多」展开完整控制区（步态、档位、姿态模式、站姿高低、自动翻身、阻尼急停等），UI 布局与确认交互由受控前端实现，后端仅声明客观能力与参数范围。
   - 理由：保持多场景整洁并降低协议与 UI 耦合。
3. **整体分层与双通道角色硬隔离（Q1 = B + Codex P0-04 强化）**
   - 结论：采用 Foxglove Bridge `clientPublish` + ROS 2 标准内置消息总线（可命名空间化，默认 `/console/teleop/*`），机器人侧由机型转接节点翻译底层协议；Caddy 将只读路由 `/api/a2w/ws`（`8765`）与操作员控制路由 `/api/a2w/control-ws`（`8766`，`foxglove_bridge >= 3.7.0` 启动校验）硬隔离，查看者无法访问写通道。
   - 理由：兼顾单 WebSocket 运维简洁与真机最小权限隔离。
4. **键鼠统一 Latch 保持覆盖与防重放兜底（Q2 = A + Codex P0-03 强化）**
   - 结论：键鼠统一「点按保持 + 互覆盖」；配套强安全机制：`leaseEpoch + motionEpoch` 防迟到旧帧重新起步、WebSocket `bufferedAmount` 积压保护、20Hz 心跳 + 狗端 0.40s 看门狗 + 单次 Latch 最大持续时限（15s）、分事件完整状态矩阵（高危确认弹窗先停车但不误释租约，失焦/切页/输入获焦/设置弹窗/断连均归零并关总开关）。
   - 理由：按用户预期提供顺手交互，同时在传输与执行端彻底封死 Latch 失控路径。
5. **全场景单入口仲裁与安全收口（Q3 = A + Codex P0-01/02/05/06/07/08 强化）**
   - 结论：纯遥控/建图/导航全场景开放遥控；全机通过 `flock` 独占锁保证仅有一个 `a2_sport_bridge` 实例持有 `SportClient`。仲裁优先级严格为 `ESTOP(分源位图) > RELOCALIZE_HOLD > TELEOP_ACTIVE > NAV_ACTIVE > IDLE`；禁止跨源解除急停；导航被抢占后按 `(session, sequence)` 永久作废旧任务速度与完成回调，遥控期拒绝 `/clicked_point`；收编 `/a2/sport_command` 并移除通用失败自动解锁；首期默认单操作员互斥模式且状态流脱敏不广播 `leaseToken`；有背载时启动强制执行 `SetAutoRecovery(0)` 并读回核验。
   - 理由：避免双进程打架、重定位破坏、旧任务复活与背载翻身毁机。
6. **未核验 SDK 能力的门禁策略（Q4 = A + Codex P1-05 强化）**
   - 结论：文档已有明确 RPC 与语义的动作列为正式映射；`handstand`（倒立）、`biped_stand`（直立）预留槽位并默认 `supported: false`；`body_height`（站姿高低）首期默认通过 `enable_body_height:=false` 门禁关闭，待真机小步长核验目标固件参数语义（绝对值 vs 相对偏移）后经配置启用。
   - 理由：绝不把未经实机验证的固件参数语义直接放行到真机控制。

## 暂未确定（真机首测门禁清单，不阻塞代码实现，阻塞实机放行）

1. 机载 `unitree/robot/a2/sport/sport_client.hpp` 实际原型与是否暴露 `Handstand` / `BipedStand`。
2. `BodyHeight(float height)` 在目标 A2W 固件上的实际数值语义（相对偏移 vs 绝对离地高度）、默认值与适用 FSM（含 FSM `13` 是否允许 `Move`）。
3. 狗端实际高层状态 DDS 话题（`rt/sportmodestate` vs `rt/lf/sportmodestate`）与频率。
4. 狗端 `ros-humble-foxglove-bridge` 版本是否已升级至 `>= 3.7.0`。
5. 实机各档位下的制停时间、制停距离与慢 RPC 最大阻塞上界测量。
