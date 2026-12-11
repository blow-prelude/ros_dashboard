import * as Dialog from '@radix-ui/react-dialog';
import * as Switch from '@radix-ui/react-switch';
import { Keyboard, PanelLeftClose, Settings } from 'lucide-react';
import { useUiStore } from '@/app/uiStore';
import { useDataSource } from '@/data/useDataSource';
import { A2wTelemetry } from './A2wTelemetry';
import { effectiveTeleopLimits, TELEOP_ACTION_SPECS } from './teleopConfig';
import { TeleopEstopControls, TeleopExtensions } from './TeleopExtensions';
import { useTeleop } from './useTeleop';

interface TeleopPanelProps {
  embeddedInTab?: boolean;
}

export function TeleopPanel({ embeddedInTab = false }: TeleopPanelProps) {
  const source = useDataSource();
  const presetId = useUiStore((state) => state.presetId);
  const sceneView = useUiStore((state) => state.sceneView);
  const controlsVisible = sceneView !== 'local_map' && Boolean(source.teleop) &&
    (source.mode !== 'mock' || presetId === 'default');

  const content = controlsVisible
    ? <MotionControls />
    : <><p className="wb-hint">当前视图仅供查看，键盘遥控不可用。</p>
      {source.liveProfile === 'a2w' && <A2wTelemetry />}
    </>;
  const body = <div className="wb-panel-body wb-teleop-body">{content}</div>;

  if (embeddedInTab) return body;
  return (
    <section className="wb-panel" aria-label="键盘遥控栏">
      <div className="wb-panel-header">
        <span className="wb-panel-title"><Keyboard size={16} />键盘遥控</span>
        <CollapseTeleopButton />
      </div>
      {body}
    </section>
  );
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

function MotionControls() {
  const source = useDataSource();
  const settings = useUiStore((state) => state.teleopSettings);
  const showUpgrade = useUiStore((state) => state.teleopKeyUpgradePending);
  const dismissUpgrade = useUiStore((state) => state.dismissTeleopKeyUpgrade);
  const openSettings = useUiStore((state) => state.setTeleopSettingsModalOpen);
  const teleop = useTeleop();
  const { snapshot, enabled, acquiring, activeAction, notice } = teleop;
  const capabilities = snapshot?.capabilities;
  const adapter = snapshot?.state;
  const demo = source.mode === 'mock';
  const operatorConnected = snapshot?.operatorConnection === 'connected';
  const movementAvailable = enabled && snapshot?.motionReady && !teleop.confirmation && !teleop.actionPending;
  const limits = capabilities && adapter
    ? effectiveTeleopLimits(settings.limits, capabilities, adapter.effectiveCaps)
    : settings.limits;

  return (
    <>
      {showUpgrade && (
        <div className="wb-card wb-teleop-notice">
          <p>键位已升级为 9 键布局：U/O 现为左/右弧线前进，J/L 现为左/右转，N/, 为左/右平移</p>
          <button type="button" className="wb-btn wb-btn-sm" onClick={dismissUpgrade}>确认新版键位</button>
        </div>
      )}

      <div className="wb-kv-row">
        <span className="wb-panel-title">遥控总开关</span>
        <div className="wb-panel-actions">
          <Switch.Root className="wb-switch" aria-label="启用键盘遥控总开关"
            checked={enabled} disabled={!enabled && (acquiring || !snapshot?.canAcquire)}
            onCheckedChange={(on) => on ? teleop.enable() : teleop.disable()}>
            <Switch.Thumb className="wb-switch-thumb" />
          </Switch.Root>
          <button type="button" className="wb-icon-btn"
            aria-label="打开遥控键位与速度上限设置" title="修改键位绑定与速度上限" onClick={() => openSettings(true)}>
            <Settings size={15} />
          </button>
        </div>
      </div>

      {!demo && !operatorConnected && (
        <button type="button" className="wb-btn wb-btn-sm" disabled={snapshot?.operatorConnection === 'connecting'}
          onClick={teleop.connectOperator}>
          {snapshot?.operatorConnection === 'connecting' ? '正在连接操作员通道' : '连接操作员通道'}
        </button>
      )}
      <div className="wb-teleop-badges">
        <span className="wb-badge" data-tone={enabled ? 'accent' : 'neutral'}>
          {enabled ? (demo ? '已启用 · 演示' : '已取得控制租约') : acquiring ? '等待租约确认' : '未使能'}
        </span>
        {acquiring && <button type="button" className="wb-btn wb-btn-sm" onClick={teleop.disable}>取消申请</button>}
        {enabled && !snapshot?.motionReady && <span className="wb-badge" data-tone="warning">运动暂不可用</span>}
        {capabilities && (
          <span className="wb-badge">{capabilities.supportsStrafe ? '全向底盘' : '差速底盘 · 过滤平移'}</span>
        )}
      </div>
      {!demo && snapshot?.message && <p className="wb-hint" role="status">{snapshot.message}</p>}

      <div>
        <p className="wb-hint wb-teleop-key-hint">点按后持续运动，新方向覆盖旧方向。{settings.keyMap.stop.toUpperCase()} / 空格 / Esc 停车。</p>
        <div className="wb-keypad" role="group" aria-label="机器人方向控制按键">
          {TELEOP_ACTION_SPECS.map((spec) => {
            const key = settings.keyMap[spec.id].toUpperCase();
            const isStop = spec.id === 'stop';
            const filtered = spec.requiresStrafe && capabilities?.supportsStrafe === false;
            const active = activeAction === spec.id;
            return (
              <button key={spec.id} type="button" className="wb-keycap"
                aria-label={`${key} ${spec.label}`} aria-pressed={isStop ? undefined : active}
                data-kind={isStop ? 'stop' : 'move'} data-filtered={filtered} data-pressed={active}
                disabled={isStop ? !operatorConnected : !movementAvailable}
                title={filtered ? '差速底盘自动过滤' : spec.commandDesc} onClick={() => teleop.activate(spec.id)}>
                <span className="wb-keycap-letter">{key}</span>
                <span className="wb-keycap-sub">{spec.label} {filtered ? '· 已过滤' : spec.shortArrow}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="wb-card wb-teleop-limits" aria-label={adapter ? '当前有效限速' : '设置限速'}>
        <span className="wb-hint">{adapter ? '当前有效限速' : '设置限速'}</span>
        <span className="wb-mono">前后 {limits.maxVx.toFixed(2)} m/s</span>
        <span className="wb-mono">平移 {limits.maxVy.toFixed(2)} m/s</span>
        <span className="wb-mono">转向 {limits.maxWz.toFixed(2)} rad/s</span>
      </div>

      {capabilities && (Object.keys(capabilities.actions).length > 0
        ? <TeleopExtensions capabilities={capabilities} teleop={teleop} />
        : operatorConnected && (
          <fieldset className="wb-teleop-control-group">
            <legend>安全</legend>
            <TeleopEstopControls teleop={teleop} />
          </fieldset>
        ))}

      {teleop.actionPending && <p className="wb-hint" role="status">等待设备动作回执…</p>}
      {notice && <p className="wb-hint" role="status">{notice}</p>}
      {(demo || source.liveProfile === 'a2w') && <A2wTelemetry />}
      {!demo && <p className="wb-hint">网页停止与软件急停受网络和进程状态影响，真机作业必须保留物理遥控器作为独立安全兜底。</p>}

      <Dialog.Root open={Boolean(teleop.confirmation)} onOpenChange={(open) => { if (!open) teleop.cancelConfirmation(); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="wb-modal-overlay" />
          {teleop.confirmation?.confirmation && (
            <Dialog.Content className="wb-modal-content wb-teleop-confirm">
              <div className="wb-modal-header">
                <Dialog.Title>{teleop.confirmation.confirmation.title}</Dialog.Title>
              </div>
              <div className="wb-modal-body">
                <Dialog.Description>{teleop.confirmation.confirmation.description}</Dialog.Description>
              </div>
              <div className="wb-modal-footer">
                <Dialog.Close asChild><button type="button" className="wb-btn">取消</button></Dialog.Close>
                <button type="button" className="wb-btn wb-btn-danger" onClick={teleop.confirm}>确认执行</button>
              </div>
            </Dialog.Content>
          )}
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
