import { useState } from 'react';
import * as Switch from '@radix-ui/react-switch';
import type {
  TeleopActionCapability, TeleopAdapterState, TeleopCapabilities, TeleopExtensionAction,
} from '@/data/contracts';
import type { useTeleop } from './useTeleop';

type TeleopController = ReturnType<typeof useTeleop>;
type ExtensionRequest = Parameters<TeleopController['requestExtension']>[0];

const POSTURES: ReadonlyArray<{ label: string; request: ExtensionRequest }> = [
  { label: '解锁平衡站立', request: { action: 'balance_stand' } },
  { label: '锁定站高', request: { action: 'lock_stand' } },
  {
    label: '趴下',
    request: {
      action: 'stand_down',
      confirmation: { title: '确认趴下', description: '机器人将降低机身，请确认下方和周围无人或障碍物。' },
    },
  },
  {
    label: '恢复站立',
    request: {
      action: 'recovery_stand',
      confirmation: { title: '确认恢复站立', description: '机身和四肢会移动，请确认周围留有足够空间。' },
    },
  },
  {
    label: '倒立',
    request: {
      action: 'handstand',
      confirmation: { title: '确认倒立', description: '机器人将大幅改变姿态，请确认活动空间和载荷允许此动作。' },
    },
  },
  {
    label: '直立',
    request: {
      action: 'biped_stand',
      confirmation: { title: '确认直立', description: '机器人将大幅改变姿态，请确认活动空间和载荷允许此动作。' },
    },
  },
];

const GAITS = [
  { key: 'walk', label: '走路' },
  {
    key: 'run', label: '跑步',
    confirmation: { title: '切换到跑步步态', description: '跑步允许更高速度，请确认地面条件和周围的安全距离。' },
  },
  { key: 'climb', label: '攀爬' },
];

const ESTOP_SOURCE_LABELS = {
  LOCAL_ROS_ESTOP: '现场 ROS 急停',
  WEB_SOFT_ESTOP: '网页急停',
  DAMP_LATCH: '阻尼急停',
};

function RobotStatus({ state, moving }: { state: TeleopAdapterState | null; moving: boolean }) {
  const robot = state?.robotState;
  const fresh = state?.adapterOnline && robot?.fresh;
  const height = robot?.bodyHeight;
  const estop = state?.estop;
  return (
    <div className="wb-card wb-teleop-state" aria-label="运控状态">
      <div className="wb-kv-row">
        <strong>FSM</strong>
        <span className="wb-badge" data-tone={fresh ? 'accent' : 'warning'}>{fresh ? '在线' : robot ? '状态过期' : '等待设备状态'}</span>
      </div>
      <span className="wb-mono">{robot?.fsmName ?? robot?.fsmId ?? '未知'}</span>
      <div className="wb-kv-row"><span>速度档位</span><span>{robot?.speedLevel === 0 ? '低速' : robot?.speedLevel === 1 ? '高速' : '未知'}</span></div>
      <div className="wb-kv-row"><span>自动翻身</span><span>{robot?.autoRecovery == null ? '未知' : robot.autoRecovery ? '已开启' : '已关闭'}</span></div>
      <div className="wb-kv-row"><span>站高实测</span><span>{height?.measured != null ? `${height.measured.toFixed(2)} m` : '未知'}</span></div>
      {height?.requested != null && <div className="wb-kv-row"><span>站高请求</span><span>{height.requested.toFixed(2)} m</span></div>}
      <div className="wb-kv-row"><span>单次保持剩余</span><span>{moving && state ? `${Math.max(0, state.latchRemainingMs / 1_000).toFixed(1)} s` : '—'}</span></div>
      {state?.relocalizeHoldActive && <span className="wb-warning-text">重定位互锁中</span>}
      {state?.navPreempted && <span className="wb-hint">原导航任务已被遥控抢占</span>}
      {estop?.latched && (
        <div className="wb-teleop-state">
          <strong className="wb-warning-text">{estop.sources.map((source) => ESTOP_SOURCE_LABELS[source]).join('、')}已锁存</strong>
          <span className="wb-hint">停车 RPC {estop.stopRpcConfirmed ? '已确认' : '待确认'} · {estop.measuredStopped ? '实测静止' : '静止待核验'}</span>
        </div>
      )}
    </div>
  );
}

function HeightControl({ capability, measured, disabled, request }: {
  capability: TeleopActionCapability;
  measured: number | null | undefined;
  disabled: boolean;
  request: TeleopController['requestExtension'];
}) {
  const { min, max, step, supported, unavailableReason } = capability;
  const hasRange = min !== undefined && max !== undefined && step !== undefined;
  const [height, setHeight] = useState<number | null>(null);
  const value = hasRange
    ? Number((min + Math.min(
      Math.floor((max - min) / step + 1e-9),
      Math.round((Math.max(min, height ?? measured ?? min) - min) / step),
    ) * step).toFixed(4))
    : undefined;
  const inactive = !supported || disabled || !hasRange;
  return (
    <fieldset className="wb-teleop-control-group">
      <legend>站姿高低</legend>
      {value !== undefined && (
        <label className="wb-kv-row">
          <span>目标高度</span>
          <span className="wb-mono">{value.toFixed(2)} m</span>
          <input aria-label="目标站高" type="range" className="wb-range" min={min} max={max} step={step}
            value={value} disabled={inactive} onChange={(event) => setHeight(Number(event.target.value))} />
        </label>
      )}
      <button type="button" className="wb-btn wb-btn-sm" disabled={inactive}
        onClick={() => { if (value !== undefined) request({ action: 'body_height', params: { height: value } }); }}>
        应用高度
      </button>
      {!supported && <small className="wb-hint">{unavailableReason ?? '待实机核验站高参数'}</small>}
    </fieldset>
  );
}

export function TeleopEstopControls({ teleop }: { teleop: TeleopController }) {
  const state = teleop.snapshot?.state;
  const estop = state?.estop;
  const connected = teleop.snapshot?.operatorConnection === 'connected';
  const canReset = connected && !teleop.actionPending && !teleop.confirmation &&
    state?.adapterOnline && state.robotState.fresh && estop?.latched && estop.sources.length === 1 &&
    estop.sources[0] === 'WEB_SOFT_ESTOP' && estop.measuredStopped && estop.stopRpcConfirmed;
  return (
    <>
      <button type="button" className="wb-btn wb-btn-danger wb-btn-sm" disabled={!connected}
        onClick={teleop.engageEstop}>网页急停</button>
      {estop?.latched && (
        <button type="button" className="wb-btn wb-btn-sm" disabled={!canReset}
          onClick={teleop.resetEstop}>复位网页急停</button>
      )}
    </>
  );
}

export function TeleopExtensions({ capabilities, teleop }: {
  capabilities: TeleopCapabilities;
  teleop: TeleopController;
}) {
  const [expanded, setExpanded] = useState(false);
  const { actions } = capabilities;
  const state = teleop.snapshot?.state ?? null;
  const robot = state?.robotState;
  const fresh = Boolean(state?.adapterOnline && robot?.fresh);
  const estop = state?.estop;
  const connected = teleop.snapshot?.operatorConnection === 'connected';
  const available = connected && !teleop.actionPending && !teleop.confirmation;
  const leaseCanAct = available && teleop.enabled && fresh && !state?.relocalizeHoldActive;
  const canAct = leaseCanAct && !estop?.latched;
  const canRecover = leaseCanAct && estop?.sources.length === 1 && estop.sources[0] === 'DAMP_LATCH';

  const renderAction = (label: string, request: ExtensionRequest, enabled = canAct) => {
    const capability = actions[request.action];
    if (!capability) return null;
    return (
      <div className="wb-teleop-action" key={label}>
        <button type="button" className="wb-btn wb-btn-sm" disabled={!enabled || !capability.supported}
          onClick={() => teleop.requestExtension(request)}>{label}</button>
        {!capability.supported && (
          <small className="wb-hint">{capability.unavailableReason ?? '设备当前未开放此动作'}</small>
        )}
      </div>
    );
  };

  const selectedAction = (action: TeleopExtensionAction, value: string | number) =>
    actions[action]?.values?.includes(value) ?? false;

  return (
    <div className="wb-teleop-extensions">
      <button type="button" className="wb-btn wb-btn-sm" aria-expanded={expanded}
        onClick={() => setExpanded((previous) => !previous)}>{expanded ? '收起更多' : '打开更多'}</button>
      {expanded && (
        <>
          <RobotStatus state={state} moving={teleop.activeAction !== null} />
          {actions.switch_gait && (
            <fieldset className="wb-teleop-control-group">
              <legend>步态</legend>
              <div className="wb-teleop-action-grid">
                {GAITS.filter(({ key }) => selectedAction('switch_gait', key)).map(({ label, key, confirmation }) =>
                  renderAction(label, { action: 'switch_gait', params: { gait: key }, confirmation }))}
              </div>
              {!actions.switch_gait.supported && actions.switch_gait.unavailableReason && (
                <small className="wb-hint">{actions.switch_gait.unavailableReason}</small>
              )}
            </fieldset>
          )}
          {actions.speed_level && (
            <fieldset className="wb-teleop-control-group">
              <legend>速度档位</legend>
              <div className="wb-teleop-action-grid">
                {selectedAction('speed_level', 0) && renderAction('低速档', { action: 'speed_level', params: { level: 0 } })}
                {selectedAction('speed_level', 1) && renderAction('高速档', {
                  action: 'speed_level', params: { level: 1 },
                  confirmation: { title: '切换到高速档', description: '高速档会提高速度上限，请确认周围留有制停距离。' },
                })}
              </div>
            </fieldset>
          )}
          {POSTURES.some(({ request }) => actions[request.action]) && (
            <fieldset className="wb-teleop-control-group">
              <legend>姿态</legend>
              <div className="wb-teleop-action-grid">
                {POSTURES.map(({ label, request }) =>
                  renderAction(label, request, canAct || (request.action === 'recovery_stand' && canRecover)))}
              </div>
            </fieldset>
          )}
          {actions.body_height && (
            <HeightControl capability={actions.body_height} measured={robot?.bodyHeight.measured} disabled={!canAct}
              request={teleop.requestExtension} />
          )}
          <fieldset className="wb-teleop-control-group">
            <legend>安全</legend>
            {actions.auto_recovery && (
              <div className="wb-teleop-state">
                <div className="wb-kv-row">
                  <span>自动翻身</span>
                  <Switch.Root className="wb-switch" aria-label="自动翻身" checked={robot?.autoRecovery === true}
                    disabled={!canAct || !actions.auto_recovery.supported || robot?.autoRecovery == null ||
                      (actions.auto_recovery.payloadProtected === true && robot.autoRecovery !== true)}
                    onCheckedChange={(enabled) => teleop.requestExtension({
                      action: 'auto_recovery', params: { enabled },
                      confirmation: enabled
                        ? { title: '开启自动翻身', description: '请确认机身无雷达、云台等背载设备，且周围有足够翻身空间。' }
                        : undefined,
                    })}><Switch.Thumb className="wb-switch-thumb" /></Switch.Root>
                </div>
                {actions.auto_recovery.payloadProtected && (
                  <strong className="wb-warning-text">
                    {robot?.autoRecovery === false ? '背载保护已启用，禁止开启自动翻身。' : '背载保护要求关闭自动翻身，设备尚未确认关闭。'}
                  </strong>
                )}
                {!actions.auto_recovery.supported && actions.auto_recovery.unavailableReason && (
                  <small className="wb-hint">{actions.auto_recovery.unavailableReason}</small>
                )}
              </div>
            )}
            {actions.damp && (
              <button type="button" className="wb-btn wb-btn-danger wb-btn-sm" disabled={!connected || Boolean(teleop.confirmation) || !actions.damp.supported}
                title={actions.damp.unavailableReason} onClick={() => teleop.requestExtension({
                  action: 'damp',
                  confirmation: {
                    title: '确认阻尼急停',
                    description: '电机关节将进入阻尼状态并失去主动平衡力矩。机身可能下沉或倒地，仅在紧急情况使用。',
                  },
                })}>阻尼急停 (Damp)</button>
            )}
            <TeleopEstopControls teleop={teleop} />
          </fieldset>
        </>
      )}
    </div>
  );
}
