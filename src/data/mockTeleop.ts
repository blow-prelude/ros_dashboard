import { TELEOP_EXTENSION_ACTIONS } from '@/config/teleopGatewayConfig';
import type {
  DeviceProfile, RobotTeleopContract, TeleopAck, TeleopActionParams, TeleopAdapterState, TeleopCapabilities,
  TeleopEstopSource, TeleopExtensionAction, TeleopSnapshot, Twist2D,
} from './contracts';

const ZERO = { vx: 0, vy: 0, wz: 0 };
const actions: TeleopCapabilities['actions'] = {
  switch_gait: { supported: true, values: ['walk', 'run', 'climb'] },
  speed_level: { supported: true, values: [0, 1] },
  lock_stand: { supported: true }, balance_stand: { supported: true },
  stand_down: { supported: true }, recovery_stand: { supported: true }, damp: { supported: true },
  auto_recovery: { supported: true, payloadProtected: true },
  body_height: { supported: false, min: 0.3, max: 0.5, step: 0.02, unavailableReason: '等待真机固件核验' },
  handstand: { supported: false, unavailableReason: '等待真机 SDK 核验' },
  biped_stand: { supported: false, unavailableReason: '等待真机 SDK 核验' },
};
const postures: Partial<Record<TeleopExtensionAction, [number, string]>> = {
  lock_stand: [2, 'LOCK_STAND'], balance_stand: [3, 'DEFAULT_MODE'], stand_down: [1, 'STAND_DOWN'],
  recovery_stand: [3, 'DEFAULT_MODE'], damp: [0, 'DAMP'],
};
const stopped = ({ vx, vy, wz }: Twist2D) => vx === 0 && vy === 0 && wz === 0;

export class MockTeleop implements RobotTeleopContract {
  private snapshot: TeleopSnapshot = {
    operatorConnection: 'disconnected', capabilities: null, state: null, lease: 'none',
    canAcquire: false, motionReady: false, message: '离线演示',
  };
  private listeners = new Set<() => void>();
  private deadline: ReturnType<typeof setTimeout> | undefined;
  private latchTimer: ReturnType<typeof setTimeout> | undefined;
  private telemetry: ReturnType<typeof setInterval> | undefined;
  private latchEnd = 0;
  private requestId = 0;
  private currentTwist: Twist2D = ZERO;

  constructor(private readonly applyTwist: (twist: Twist2D) => void) {}

  getSnapshot = () => this.snapshot;
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => { this.listeners.delete(notify); };
  };
  connectOperator() { /* The offline simulator has no operator connection to establish. */ }

  connect(device: DeviceProfile) {
    this.disconnect();
    if (!device.capabilities.canTeleop) return;
    const { supportsStrafe, hardMaxVx, hardMaxVy, hardMaxWz } = device.capabilities;
    const hardMax = { maxVx: hardMaxVx, maxVy: hardMaxVy, maxWz: hardMaxWz };
    const capabilities: TeleopCapabilities = {
      v: 1, robotId: device.id, adapterId: 'mock', chassisType: supportsStrafe ? 'omnidirectional' : 'differential',
      supportsStrafe, commandTimeoutSec: 0.4, leaseTimeoutSec: 3, latchMaxDurationSec: 15, allowRemoteForceTakeover: false,
      speedCaps: { defaultLimits: { maxVx: 0.4, maxVy: supportsStrafe ? 0.25 : 0, maxWz: 0.6 }, hardMax },
      actions: supportsStrafe ? actions : {},
    };
    const state: TeleopAdapterState = {
      v: 1, stampMs: Date.now(), adapterOnline: true, controlOwner: 'idle', leaseEpoch: 0, minMotionEpoch: 1,
      holderTag: null, leaseRemainingMs: 0, latchRemainingMs: 0, relocalizeHoldActive: false, navPreempted: false,
      estop: { latched: false, epoch: 0, sources: [], stopRpcConfirmed: true, measuredStopped: true },
      effectiveCaps: hardMax, requestedCmdVel: ZERO,
      robotState: {
        fresh: true, fsmId: 3, fsmName: 'DEFAULT_MODE', speedLevel: 0, autoRecovery: false, processState: 'idle',
        bodyHeight: { status: 'unknown', requested: null, measured: null },
      },
      acks: [],
    };
    this.update({ operatorConnection: 'connected', capabilities, state });
  }

  disconnect() {
    this.clearMotion();
    this.update({ operatorConnection: 'disconnected', capabilities: null, state: null, lease: 'none' });
  }

  acquire() {
    const state = this.snapshot.state;
    if (!state || !this.snapshot.canAcquire) return;
    this.update({ lease: 'held', message: '已取得演示控制租约', state: {
      ...state, controlOwner: 'teleop', leaseEpoch: state.leaseEpoch + 1, holderTag: 'demo',
      leaseRemainingMs: 3000, navPreempted: true,
    } });
  }

  release() {
    this.clearMotion();
    const state = this.snapshot.state;
    if (!state || this.snapshot.lease !== 'held') return;
    this.update({ lease: 'none', message: '演示遥控已关闭', state: {
      ...this.stoppedState(state), holderTag: null, leaseRemainingMs: 0,
      controlOwner: state.estop.latched ? 'estop' : state.relocalizeHoldActive ? 'relocalize_hold' : 'idle',
    } });
  }

  stop(_scope: 'session' | 'global') {
    this.clearMotion();
    if (this.snapshot.state) this.update({ state: this.stoppedState(this.snapshot.state) });
  }

  sendVelocity(twist: Twist2D, newSegment: boolean) {
    const { state, capabilities, motionReady } = this.snapshot;
    if (!state || !capabilities || !motionReady || (!newSegment && this.latchEnd === 0) ||
      ![twist.vx, twist.vy, twist.wz].every(Number.isFinite)) return 'blocked';
    if (stopped(twist)) {
      this.stop('session');
      return 'sent';
    }
    if (newSegment) {
      const duration = capabilities.latchMaxDurationSec * 1000;
      this.latchEnd = Date.now() + duration;
      clearTimeout(this.latchTimer);
      this.latchTimer = setTimeout(() => {
        this.stop('session');
        this.update({ message: '已达单次持续上限，已自动停车' });
      }, duration);
      this.telemetry ??= setInterval(() => this.publishMotionState(), 200);
    }
    this.currentTwist = twist;
    this.applyTwist(twist);
    if (newSegment) this.publishMotionState();
    clearTimeout(this.deadline);
    this.deadline = setTimeout(() => this.stop('session'), capabilities.commandTimeoutSec * 1000);
    return 'sent';
  }

  async dispatchAction(action: TeleopExtensionAction, params?: TeleopActionParams) {
    const { state, capabilities, lease } = this.snapshot;
    if (!state || !capabilities || !TELEOP_EXTENSION_ACTIONS.includes(action)) throw new Error('演示转接器未连接');
    const ability = capabilities.actions[action];
    if (!ability?.supported || (lease !== 'held' && action !== 'damp')) return this.ack(action, false, '当前演示动作不可用');
    if (state.relocalizeHoldActive && action !== 'damp') return this.ack(action, false, '重定位 HOLD 已生效');
    if (action === 'auto_recovery' && params?.enabled !== false) return this.ack(action, false, '演示背载保护禁止开启自动翻身');

    const gait = params?.gait;
    const level = params?.level;
    const next = this.stoppedState(state);
    const robot = { ...next.robotState };
    switch (action) {
      case 'switch_gait':
        if (gait !== 'walk' && gait !== 'run' && gait !== 'climb') return this.ack(action, false, '步态参数无效');
        robot.fsmId = gait === 'walk' ? 3 : gait === 'run' ? 4 : 5;
        robot.fsmName = gait.toUpperCase();
        break;
      case 'speed_level':
        if (level !== 0 && level !== 1) return this.ack(action, false, '速度档位无效');
        robot.speedLevel = level;
        break;
      case 'auto_recovery':
        robot.autoRecovery = false;
        break;
      default: {
        const posture = postures[action];
        if (posture) [robot.fsmId, robot.fsmName] = posture;
      }
    }
    this.clearMotion();
    this.update({ state: { ...next, robotState: robot } });
    if (action === 'damp') this.setEstopSource('DAMP_LATCH', true);
    if (action === 'recovery_stand') this.setEstopSource('DAMP_LATCH', false);
    return this.ack(action, true, '演示动作已确认');
  }

  async resetEstop() {
    const state = this.snapshot.state;
    if (!state || state.estop.sources.length !== 1 || !state.estop.sources.includes('WEB_SOFT_ESTOP') ||
      !state.estop.measuredStopped) return this.ack('estop_reset', false, '当前演示急停无法复位');
    this.setEstopSource('WEB_SOFT_ESTOP', false);
    return this.ack('estop_reset', true, '演示网页急停已复位');
  }

  engageEstop() { this.setEstopSource('WEB_SOFT_ESTOP', true); }

  simulateInterlock(kind: 'relocalize_hold' | 'local_estop', active = true) {
    const state = this.snapshot.state;
    if (!state) return;
    if (kind === 'local_estop') {
      this.setEstopSource('LOCAL_ROS_ESTOP', active);
      return;
    }
    this.clearMotion();
    this.update({ state: {
      ...this.stoppedState(state), relocalizeHoldActive: active, navPreempted: true,
      controlOwner: state.estop.latched ? 'estop' : active ? 'relocalize_hold' :
        this.snapshot.lease === 'held' ? 'teleop' : 'idle',
    } });
  }

  private setEstopSource(source: TeleopEstopSource, active: boolean) {
    const state = this.snapshot.state;
    if (!state || state.estop.sources.includes(source) === active) return;
    this.clearMotion();
    const sources = active ? [...state.estop.sources, source] : state.estop.sources.filter((entry) => entry !== source);
    const latched = sources.length > 0;
    this.update({ state: {
      ...this.stoppedState(state),
      controlOwner: latched ? 'estop' : state.relocalizeHoldActive ? 'relocalize_hold' :
        this.snapshot.lease === 'held' ? 'teleop' : 'idle',
      estop: { ...state.estop, latched, sources, epoch: state.estop.epoch + 1, measuredStopped: true },
    } });
  }

  private ack(action: string, ok: boolean, message: string): TeleopAck {
    const state = this.snapshot.state;
    const ack: TeleopAck = {
      action, reqId: `demo-${++this.requestId}`, leaseEpoch: state?.leaseEpoch ?? 0,
      phase: ok ? 'succeeded' : 'failed', code: ok ? 0 : -1, message, atMs: Date.now(),
    };
    if (state) this.update({ state: { ...state, acks: [...state.acks.slice(-7), ack] } });
    return ack;
  }

  private stoppedState(state: TeleopAdapterState): TeleopAdapterState {
    return {
      ...state, minMotionEpoch: state.minMotionEpoch + 1, latchRemainingMs: 0, requestedCmdVel: ZERO,
      estop: { ...state.estop, measuredStopped: true },
    };
  }

  private clearMotion() {
    clearTimeout(this.deadline);
    clearTimeout(this.latchTimer);
    clearInterval(this.telemetry);
    this.telemetry = undefined;
    this.latchEnd = 0;
    this.currentTwist = ZERO;
    this.applyTwist(ZERO);
  }

  private publishMotionState() {
    const state = this.snapshot.state;
    if (state) this.update({ state: {
      ...state, stampMs: Date.now(), latchRemainingMs: Math.max(0, this.latchEnd - Date.now()),
      requestedCmdVel: this.currentTwist, estop: { ...state.estop, measuredStopped: stopped(this.currentTwist) },
    } });
  }

  private update(patch: Partial<TeleopSnapshot>) {
    const next = { ...this.snapshot, ...patch };
    const { state, lease } = next;
    next.canAcquire = Boolean(state && lease === 'none' && !state.relocalizeHoldActive);
    next.motionReady = Boolean(state && lease === 'held' && !state.relocalizeHoldActive && !state.estop.latched &&
      (state.robotState.fsmId === 3 || state.robotState.fsmId === 4 || state.robotState.fsmId === 5));
    this.snapshot = next;
    for (const notify of this.listeners) notify();
  }
}
