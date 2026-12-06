import { useEffect, useState } from 'react';
import * as Switch from '@radix-ui/react-switch';
import { Ban, Keyboard, PanelLeftClose, Settings, Shield, SlidersHorizontal, Square } from 'lucide-react';
import { useUiStore } from '@/app/uiStore';
import { PHASE_NOTICES } from '@/config/workbenchConfig';
import type { Pose2D, Twist2D } from '@/data/contracts';
import { useDataSource } from '@/data/useDataSource';
import { useDeviceStatus } from '@/features/connection/useDeviceStatus';
import { TELEOP_ACTION_SPECS } from '@/features/teleop/teleopConfig';
import { useTeleop } from '@/features/teleop/useTeleop';
import { A2wTelemetry } from './A2wTelemetry';
import { radToDeg } from '@/features/viewport/rosMath';

interface TeleopPanelProps {
  /** When true (1440px laptop mode), renders inside the merged left column without outer panel border */
  embeddedInTab?: boolean;
}

export function TeleopPanel(props: TeleopPanelProps) {
  const source = useDataSource();
  const presetId = useUiStore((s) => s.presetId);
  const sceneView = useUiStore((s) => s.sceneView);
  if (source.liveProfile === 'a2w') {
    const telemetry = <A2wTelemetry />;
    return props.embeddedInTab ? telemetry : (
      <section className="wb-panel" aria-label="键盘遥控栏">
        <div className="wb-panel-header">
          <span className="wb-panel-title"><Keyboard size={16} />键盘遥控</span>
          <CollapseTeleopButton />
        </div>
        {telemetry}
      </section>
    );
  }
  if (source.mode === 'live' || presetId !== 'default' || sceneView === 'local_map') {
    return (
      <section className="wb-panel" aria-label="键盘遥控栏">
        <div className="wb-panel-header">
          <span className="wb-panel-title">键盘遥控</span>
          {!props.embeddedInTab && <CollapseTeleopButton />}
        </div>
        <div className="wb-panel-body"><p className="wb-hint">当前视图仅供查看，键盘遥控不可用。</p></div>
      </section>
    );
  }
  return <DemoTeleopPanel {...props} />;
}

function CollapseTeleopButton() {
  const tier = useUiStore((state) => state.layoutTier);
  const setDrawer = useUiStore((state) => state.setActiveDrawer);
  const setOpen = useUiStore((state) => state.setTeleopPanelOpen);
  return (
    <button type="button" className="wb-icon-btn" aria-label="收起键盘遥控栏" title="收起键盘遥控栏"
      onClick={() => tier === 'narrow' ? setDrawer('none') : setOpen(false)}>
      <PanelLeftClose size={15} />
    </button>
  );
}

function DemoTeleopPanel({ embeddedInTab = false }: TeleopPanelProps) {
  const source = useDataSource();
  const { status, device } = useDeviceStatus();
  const teleopEnabled = useUiStore((s) => s.teleopEnabled);
  const teleopSettings = useUiStore((s) => s.teleopSettings);
  const settingsModalOpen = useUiStore((s) => s.teleopSettingsModalOpen);
  const setTeleopEnabled = useUiStore((s) => s.setTeleopEnabled);
  const setTeleopSettingsModalOpen = useUiStore((s) => s.setTeleopSettingsModalOpen);

  const {
    pressedActions,
    filteredStrafeActive,
    pressVirtualAction,
    releaseVirtualAction,
    stopAll,
  } = useTeleop();

  const [pose, setPose] = useState<Pose2D>(() => source.getCurrentPose());
  const [twist, setTwist] = useState<Twist2D>(() => source.getCurrentTwist());

  useEffect(() => {
    let lastRenderMs = 0;
    return source.subscribePose((nextPose, nextTwist) => {
      const now = Date.now();
      const stopped = nextTwist.vx === 0 && nextTwist.vy === 0 && nextTwist.wz === 0;
      if (stopped || now - lastRenderMs >= 60) {
        lastRenderMs = now;
        setPose(nextPose);
        setTwist(nextTwist);
      }
    });
  }, [source]);

  const supportsStrafe = device?.capabilities.supportsStrafe ?? false;
  const canOperate = status === 'connected' && Boolean(device?.capabilities.canTeleop);

  // Build 3x3 visual grid from declarative TELEOP_ACTION_SPECS
  const gridSlots: Array<(typeof TELEOP_ACTION_SPECS)[number] | null> = Array(9).fill(null);
  for (const spec of TELEOP_ACTION_SPECS) {
    gridSlots[spec.gridRow * 3 + spec.gridCol] = spec;
  }

  const headerControls = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <Switch.Root
        className="wb-switch"
        aria-label="启用键盘遥控总开关"
        checked={teleopEnabled}
        disabled={!canOperate}
        onCheckedChange={(checked) => {
          if (!checked) {
            stopAll(true);
          } else {
            setTeleopEnabled(true);
          }
        }}
      >
        <Switch.Thumb className="wb-switch-thumb" />
      </Switch.Root>
      <button
        type="button"
        className="wb-icon-btn"
        aria-label="打开遥控键位与速度上限设置"
        title="修改按键绑定与速度上限"
        data-active={settingsModalOpen}
        onClick={() => setTeleopSettingsModalOpen(true)}
      >
        <Settings size={15} />
      </button>
    </div>
  );

  const body = (
    <div className="wb-panel-body">
      {embeddedInTab && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span className="wb-panel-title" style={{ fontSize: 12.5 }}>
            <Keyboard size={15} color="var(--color-accent)" />
            遥控总开关
          </span>
          {headerControls}
        </div>
      )}

      {/* Status badges */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <span className="wb-badge" data-tone={teleopEnabled ? 'accent' : 'neutral'}>
          {teleopEnabled ? '已启用 · 演示' : '未使能'}
        </span>
        <span className="wb-badge">
          {supportsStrafe ? '全向底盘 · 支持平移' : '差速底盘 · 过滤平移'}
        </span>
      </div>

      {/* Live Pose */}
      <div>
        <div className="wb-kv-row" style={{ marginBottom: 5 }}>
          <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--color-secondary)' }}>当前位姿</span>
          <span className="wb-mono wb-hint">frame: {pose.frameId}</span>
        </div>
        <div className="wb-pose-grid">
          <div className="wb-pose-cell">
            <div className="wb-pose-cell-label">X / m</div>
            <div className="wb-pose-cell-val">{pose.x.toFixed(2)}</div>
          </div>
          <div className="wb-pose-cell">
            <div className="wb-pose-cell-label">Y / m</div>
            <div className="wb-pose-cell-val">{pose.y.toFixed(2)}</div>
          </div>
          <div className="wb-pose-cell">
            <div className="wb-pose-cell-label">Yaw / °</div>
            <div className="wb-pose-cell-val">{radToDeg(pose.yawRad).toFixed(1)}</div>
          </div>
        </div>
      </div>

      {/* 7-key declarative keypad */}
      <div>
        <div className="wb-kv-row" style={{ marginBottom: 6 }}>
          <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--color-secondary)' }}>
            按键控制（可点击按住）
          </span>
          <button
            type="button"
            onClick={() => setTeleopSettingsModalOpen(true)}
            style={{
              background: 'none',
              border: 'none',
              padding: 0,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 10,
              color: 'var(--color-accent)',
            }}
          >
            <Settings size={11} />
            可改键
          </button>
        </div>

        <div className="wb-keypad" role="group" aria-label="机器人方向控制按键">
          {gridSlots.map((spec, slotIdx) => {
            if (!spec) return <div key={`empty-${slotIdx}`} aria-hidden="true" />;
            const boundKey = teleopSettings.keyMap[spec.id].toUpperCase();
            const isFiltered = spec.requiresStrafe && !supportsStrafe;
            const isPressed = pressedActions.has(spec.id);
            const isStop = spec.id === 'stop';

            return (
              <button
                key={spec.id}
                type="button"
                className="wb-keycap"
                data-kind={isStop ? 'stop' : 'move'}
                data-filtered={isFiltered}
                data-pressed={isPressed}
                disabled={!teleopEnabled || !canOperate}
                title={
                  isFiltered
                    ? `${spec.label} (${boundKey})：差速底盘自动过滤`
                    : `${spec.label} (${boundKey}) · ${spec.commandDesc}`
                }
                onPointerDown={() => pressVirtualAction(spec.id)}
                onPointerUp={() => releaseVirtualAction(spec.id)}
                onPointerLeave={() => releaseVirtualAction(spec.id)}
                onPointerCancel={() => releaseVirtualAction(spec.id)}
              >
                <span className="wb-keycap-letter">{boundKey}</span>
                <span className="wb-keycap-sub">
                  {isFiltered ? '已过滤' : `${spec.label} ${spec.shortArrow}`}
                </span>
              </button>
            );
          })}
        </div>

        <div
          className="wb-card"
          style={{
            marginTop: 8,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            borderColor: filteredStrafeActive ? 'var(--color-warning)' : undefined,
          }}
        >
          <Ban
            size={14}
            color={filteredStrafeActive ? 'var(--color-warning)' : 'var(--color-muted)'}
            style={{ flexShrink: 0 }}
          />
          <div className="wb-hint">
            {supportsStrafe
              ? `当前为全向底盘：${teleopSettings.keyMap.strafeLeft.toUpperCase()} / ${teleopSettings.keyMap.strafeRight.toUpperCase()} 左右平移已开放`
              : `${teleopSettings.keyMap.strafeLeft.toUpperCase()} / ${teleopSettings.keyMap.strafeRight.toUpperCase()} 左右平移指令已自动过滤（切至全向车 Rover-02 自动生效）`}
          </div>
        </div>
      </div>

      {/* Speed limits summary */}
      <div>
        <div className="wb-kv-row" style={{ marginBottom: 5 }}>
          <span style={{ fontSize: 10.5, fontWeight: 500, color: 'var(--color-secondary)' }}>
            当前速度上限
          </span>
          <button
            type="button"
            onClick={() => setTeleopSettingsModalOpen(true)}
            style={{
              background: 'none',
              border: 'none',
              padding: 0,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 10,
              color: 'var(--color-accent)',
            }}
          >
            <Settings size={11} />
            齿轮可调
          </button>
        </div>
        <div className="wb-card" style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div className="wb-kv-row">
            <span className="wb-hint">线速度 max_vx</span>
            <span className="wb-mono" style={{ color: 'var(--color-accent)', fontWeight: 600 }}>
              {teleopSettings.limits.maxVx.toFixed(2)} m/s
            </span>
          </div>
          <hr className="wb-divider" />
          <div className="wb-kv-row">
            <span className="wb-hint">平移限速 max_vy</span>
            <span
              className="wb-mono"
              style={{
                color: supportsStrafe ? 'var(--color-accent)' : 'var(--color-dim)',
                fontWeight: 600,
              }}
            >
              {supportsStrafe ? `${teleopSettings.limits.maxVy.toFixed(2)} m/s` : '已过滤 (0)'}
            </span>
          </div>
          <hr className="wb-divider" />
          <div className="wb-kv-row">
            <span className="wb-hint">角速度 max_ωz</span>
            <span className="wb-mono" style={{ color: 'var(--color-accent)', fontWeight: 600 }}>
              {teleopSettings.limits.maxWz.toFixed(2)} rad/s
            </span>
          </div>
        </div>
      </div>

      {/* Live twist output */}
      <div>
        <div className="wb-kv-row" style={{ marginBottom: 5 }}>
          <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--color-secondary)' }}>实时速度指令</span>
          <span className="wb-mono wb-hint">m/s · rad/s</span>
        </div>
        <div className="wb-card wb-mono" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
          <span>vx {twist.vx.toFixed(2)}</span>
          <span style={{ color: supportsStrafe ? 'var(--color-text)' : 'var(--color-dim)' }}>
            vy {twist.vy.toFixed(2)}
          </span>
          <span>ω {twist.wz.toFixed(2)}</span>
        </div>
      </div>

      {/* Stop teleop button */}
      <button
        type="button"
        className="wb-btn wb-btn-danger"
        style={{ height: 36, fontSize: 12 }}
        onClick={() => stopAll(true)}
      >
        <Square size={14} />
        停止遥控 ({teleopSettings.keyMap.stop.toUpperCase()})
      </button>

      {/* Chassis session metadata */}
      <div className="wb-card" style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 11 }}>
          <SlidersHorizontal size={13} color="var(--color-secondary)" />
          底盘与控制会话
        </div>
        <div className="wb-kv-row">
          <span className="wb-hint">运动学模型</span>
          <span>{device?.chassisLabel ?? '已断开'}</span>
        </div>
        <div className="wb-kv-row">
          <span className="wb-hint">横向平移</span>
          <span>{supportsStrafe ? '已开放' : '前端已过滤'}</span>
        </div>
        <div className="wb-kv-row">
          <span className="wb-hint">模拟频率</span>
          <span className="wb-mono">20 Hz · 本地</span>
        </div>
      </div>

      {/* Safety boundary card */}
      <div className="wb-card" style={{ marginTop: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 11 }}>
          <Shield size={14} color="var(--color-accent)" />
          安全边界提示
        </div>
        <div className="wb-hint">失焦 / 切页 / 断连自动归零并关闭开关</div>
        <div className="wb-hint">{PHASE_NOTICES.safetyDisclaimer}</div>
      </div>
    </div>
  );

  if (embeddedInTab) return body;

  return (
    <section className="wb-panel" aria-label="键盘遥控栏">
      <div className="wb-panel-header">
        <span className="wb-panel-title">
          <Keyboard size={16} color="var(--color-accent)" />
          键盘遥控
        </span>
        <div className="wb-panel-actions">
          {headerControls}
          <CollapseTeleopButton />
        </div>
      </div>
      {body}
    </section>
  );
}
