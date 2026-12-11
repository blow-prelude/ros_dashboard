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

/** Offline stand-in for the robot adapter: one velocity heartbeat stream, no handshake. */
export class MockTeleop implements RobotTeleopContract {
  private snapshot: TeleopSnapshot = {
    available: false, capabilities: null, state: null, motionReady: false, message: '',
  };
  private listeners = new Set<() => void>();
  private deadline: ReturnType<typeof setTimeout> | undefined;
  private requestId = 0;

  constructor(private readonly applyTwist: (twist: Twist2D) => void) {}

  getSnapshot = () => this.snapshot;
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => { this.listeners.delete(notify); };
  };

  connect(device: DeviceProfile) {
    this.disconnect();
    if (!device.capabilities.canTeleop) return;
    const { supportsStrafe, hardMaxVx, hardMaxVy, hardMaxWz } = device.capabilities;
    const hardMax = { maxVx: hardMaxVx, maxVy: hardMaxVy, maxWz: hardMaxWz };
    const capabilities: TeleopCapabilities = {
      v: 1, robotName: device.name, adapterId: 'mock',
      chassisType: supportsStrafe ? 'omnidirectional' : 'differential', supportsStrafe,
      commandTimeoutSec: 0.4,
      speedCaps: { defaultLimits: { maxVx: 0.4, maxVy: supportsStrafe ? 0.25 : 0, maxWz: 0.6 }, hardMax },
      actions: supportsStrafe ? actions : {},
    };
    const state: TeleopAdapterState = {
      v: 1, adapterOnline: true, controlOwner: 'idle', relocalizeHoldActive: false, navPreempted: false,
      estopLatched: false, estopSources: [], effectiveCaps: hardMax,
      robotState: {
        fresh: true, fsmId: 3, fsmName: 'DEFAULT_MODE', speedLevel: 0, autoRecovery: false, processState: 'idle',
      },
      lastAck: null,
    };
    this.update({ available: true, capabilities, state });
  }

  disconnect() {
    this.clearMotion();
    this.update({ available: false, capabilities: null, state: null });
  }

  stop() {
    this.clearMotion();
    const state = this.snapshot.state;
    if (state && state.controlOwner !== 'idle') {
      this.setState({ controlOwner: state.relocalizeHoldActive ? 'relocalize_hold' : 'idle' });
    }
  }

  sendVelocity(twist: Twist2D) {
    const { capabilities, motionReady, state } = this.snapshot;
    if (!capabilities || !motionReady || !state || ![twist.vx, twist.vy, twist.wz].every(Number.isFinite)) {
      return 'blocked';
    }
    if (stopped(twist)) {
      this.stop();
      return 'sent';
    }
    if (state.controlOwner !== 'teleop') this.setState({ controlOwner: 'teleop', navPreempted: true });
    this.applyTwist(twist);
    clearTimeout(this.deadline);
    this.deadline = setTimeout(() => this.stop(), capabilities.commandTimeoutSec * 1000);
    return 'sent';
  }

  async dispatchAction(action: TeleopExtensionAction, params?: TeleopActionParams) {
    const { state, capabilities } = this.snapshot;
    if (!state || !capabilities || !TELEOP_EXTENSION_ACTIONS.includes(action)) throw new Error('演示转接器未连接');
    if (!capabilities.actions[action]?.supported || (state.relocalizeHoldActive && action !== 'damp')) {
      return this.ack(action, false, state.relocalizeHoldActive ? '重定位 HOLD 已生效' : '当前演示动作不可用');
    }
    if (action === 'auto_recovery' && params?.enabled !== false) {
      return this.ack(action, false, '演示背载保护禁止开启自动翻身');
    }

    const gait = params?.gait;
    const level = params?.level;
    const robot = { ...state.robotState };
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
    this.setState({ robotState: robot, controlOwner: 'idle' });
    if (action === 'damp') this.setEstopSource('DAMP_LATCH', true);
    if (action === 'recovery_stand') this.setEstopSource('DAMP_LATCH', false);
    return this.ack(action, true, '演示动作已确认');
  }

  async resetEstop() {
    const state = this.snapshot.state;
    if (!state || state.estopSources.length !== 1 || !state.estopSources.includes('WEB_ESTOP')) {
      return this.ack('estop_reset', false, '当前演示急停无法复位');
    }
    this.setEstopSource('WEB_ESTOP', false);
    return this.ack('estop_reset', true, '演示网页急停已复位');
  }

  engageEstop() { this.setEstopSource('WEB_ESTOP', true); }

  simulateInterlock(kind: 'relocalize_hold' | 'local_estop', active = true) {
    if (kind === 'local_estop') {
      this.setEstopSource('LOCAL_ROS_ESTOP', active);
      return;
    }
    const estop = this.snapshot.state?.estopLatched;
    this.clearMotion();
    this.setState({ relocalizeHoldActive: active, navPreempted: true,
      controlOwner: estop ? 'estop' : active ? 'relocalize_hold' : 'idle' });
  }

  private setState(patch: Partial<TeleopAdapterState>) {
    const state = this.snapshot.state;
    if (state) this.update({ state: { ...state, ...patch } });
  }

  private setEstopSource(source: TeleopEstopSource, active: boolean) {
    const state = this.snapshot.state;
    if (!state || state.estopSources.includes(source) === active) return;
    const sources = active ? [...state.estopSources, source] : state.estopSources.filter((entry) => entry !== source);
    this.clearMotion();
    this.setState({ estopSources: sources, estopLatched: sources.length > 0,
      controlOwner: sources.length ? 'estop' : state.relocalizeHoldActive ? 'relocalize_hold' : 'idle' });
  }

  private ack(action: string, ok: boolean, message: string): TeleopAck {
    const ack: TeleopAck = {
      action, reqId: `demo-${++this.requestId}`, ok, code: ok ? 0 : -1, message, atMs: Date.now(),
    };
    this.setState({ lastAck: ack });
    return ack;
  }

  private clearMotion() {
    clearTimeout(this.deadline);
    this.applyTwist(ZERO);
  }

  private update(patch: Partial<TeleopSnapshot>) {
    const next = { ...this.snapshot, ...patch };
    const { state } = next;
    const fsm = state?.robotState.fsmId;
    next.motionReady = next.available && !!state && !state.relocalizeHoldActive && !state.estopLatched &&
      (fsm === 3 || fsm === 4 || fsm === 5);
    this.snapshot = next;
    for (const notify of this.listeners) notify();
  }
}
