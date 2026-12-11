import { TELEOP_GATEWAY_CONFIG as config, TELEOP_TOPICS as topics } from '@/config/teleopGatewayConfig';
import type {
  RobotTeleopContract, TeleopAck, TeleopActionParams, TeleopAdapterState, TeleopCapabilities,
  TeleopExtensionAction, TeleopSnapshot, Twist2D,
} from '@/data/contracts';
import { encodeString, encodeTwist } from './cdr';
import type { FoxgloveClient } from './foxgloveClient';
import { readAdapterState, readCapabilities, readTeleopJson } from './teleopWire';

const STRING = 'std_msgs/msg/String';
const TWIST = 'geometry_msgs/msg/Twist';
const ZERO = { vx: 0, vy: 0, wz: 0 };
const clamp = (value: number, maximum: number) => Math.max(-maximum, Math.min(maximum, value));
const requestId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');

interface Pending {
  settle(ack?: TeleopAck, error?: string): void;
}

/**
 * Teleop over the single A2W gateway socket. Velocity is streamed by the hook's heartbeat and actions are
 * acknowledged through the adapter state; the robot-side watchdog stops motion whenever the stream ends.
 */
export class LiveTeleop implements RobotTeleopContract {
  private readonly listeners = new Set<() => void>();
  private readonly pending = new Map<string, Pending>();
  private snapshot: TeleopSnapshot = {
    available: false, capabilities: null, state: null, motionReady: false, message: '等待连接 A2W 网关',
  };
  private client: FoxgloveClient | undefined;
  private capabilities: TeleopCapabilities | null = null;
  private state: TeleopAdapterState | null = null;
  private stateAt = -Infinity;

  constructor(private readonly changed: () => void) {}

  getSnapshot = () => this.snapshot;
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => { this.listeners.delete(notify); };
  };

  /** Share the single gateway socket; always call detach() before that socket is disposed. */
  attach(client: FoxgloveClient) {
    this.client = client;
    this.update();
  }

  detach() {
    this.client = undefined;
    this.capabilities = null;
    this.state = null;
    this.stateAt = -Infinity;
    for (const entry of this.pending.values()) entry.settle(undefined, 'A2W 网关已断开，动作未执行');
    this.pending.clear();
    this.update();
  }

  /** Feed a capabilities or state message that arrived on the shared socket. */
  observe(topic: string, payload: Uint8Array) {
    if (topic === topics.capabilities) {
      this.capabilities = readCapabilities(readTeleopJson(payload)) ?? this.capabilities;
    } else if (topic === topics.state) {
      const state = readAdapterState(readTeleopJson(payload));
      if (!state) return;
      this.state = state;
      this.stateAt = performance.now();
      const ack = state.lastAck;
      const pending = ack && this.pending.get(ack.reqId);
      if (ack && pending) {
        this.pending.delete(ack.reqId);
        pending.settle(ack);
      }
    } else return;
    this.update();
  }

  /** Called by the data source health timer when an adapter state has stopped arriving. */
  expire() {
    if (this.state && performance.now() - this.stateAt > config.stateTimeoutMs) {
      this.state = null;
      this.update();
    }
  }

  /** Forget an adapter message whose topic disappeared from the gateway. */
  forget(topic: string) {
    if (topic === topics.capabilities) this.capabilities = null;
    if (topic === topics.state) this.state = null;
    this.update();
  }

  /** Navigation goals wait while teleop owns the robot or an emergency stop is latched. */
  navBlocked() {
    const state = this.state;
    return !!state && (state.controlOwner === 'teleop' || state.estopLatched);
  }

  /** A stop must go out even on a congested socket; three zero frames make it robust. */
  stop() {
    this.sendAction({ action: 'stop' }).catch(() => undefined);
    for (let frame = 0; frame < 3; frame++) this.publish(topics.velocity, TWIST, encodeTwist(ZERO));
  }

  sendVelocity(twist: Twist2D): 'sent' | 'backpressure' | 'blocked' {
    const caps = this.capabilities;
    const state = this.freshState();
    if (!this.ready() || !caps || !state || !this.snapshot.motionReady ||
      ![twist.vx, twist.vy, twist.wz].every(Number.isFinite)) {
      return 'blocked';
    }
    const moving = twist.vx !== 0 || twist.vy !== 0 || twist.wz !== 0;
    // Non-zero motion queued behind a congested socket would arrive late as an unexpected lurch.
    if (moving && (this.client?.getBufferedAmount() ?? 0) > config.maxBufferedBytes) return 'backpressure';
    const { hardMax } = caps.speedCaps;
    const sent = this.publish(topics.velocity, TWIST, encodeTwist({
      vx: clamp(twist.vx, Math.min(state.effectiveCaps.maxVx, hardMax.maxVx)),
      vy: caps.supportsStrafe ? clamp(twist.vy, Math.min(state.effectiveCaps.maxVy, hardMax.maxVy)) : 0,
      wz: clamp(twist.wz, Math.min(state.effectiveCaps.maxWz, hardMax.maxWz)),
    }));
    return sent ? 'sent' : 'blocked';
  }

  async dispatchAction(action: TeleopExtensionAction, params?: TeleopActionParams) {
    if (!this.client?.canClientPublish() || !this.capabilities?.actions[action]?.supported) {
      throw new Error('当前无法执行该动作');
    }
    return this.sendAction(params ? { action, params } : { action });
  }

  resetEstop() {
    return this.sendAction({ action: 'estop_reset' });
  }

  engageEstop() {
    if (!this.client?.canClientPublish()) return;
    for (let frame = 0; frame < 3; frame++) this.publish(topics.velocity, TWIST, encodeTwist(ZERO));
    this.sendAction({ action: 'estop' }).catch(() => undefined);
  }

  private freshState(now = performance.now()) {
    return this.state?.adapterOnline === true && now - this.stateAt <= config.stateTimeoutMs ? this.state : null;
  }

  private ready() {
    return this.client?.canClientPublish() === true && this.capabilities !== null;
  }

  private sendAction(fields: object): Promise<TeleopAck> {
    const reqId = requestId();
    if (!this.publish(topics.action, STRING, encodeString(JSON.stringify({ reqId, ...fields })))) {
      return Promise.reject(new Error('控制指令发送失败，请检查 A2W 网关连接'));
    }
    return new Promise<TeleopAck>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error('控制指令超时，未收到机器人回执'));
      }, config.actionTimeoutMs);
      this.pending.set(reqId, { settle(ack, error) {
        clearTimeout(timer);
        if (ack) resolve(ack);
        else reject(new Error(error));
      } });
    });
  }

  private publish(topic: string, schema: string, payload: Uint8Array) {
    return this.client?.publishClientMessage(topic, schema, payload) === true;
  }

  private update() {
    const available = this.ready();
    const caps = this.capabilities;
    const state = this.freshState();
    const robot = state?.robotState;
    // A2W only drives from its walking states; other adapters only need a fresh and idle robot state.
    const driveState = caps?.adapterId !== 'unitree_a2w_sport' || !!robot && robot.fsmId != null &&
      [3, 4, 5].includes(robot.fsmId) && robot.speedLevel != null && robot.speedLevel <= 1;
    const motionReady = available && !!state && driveState && !state.estopLatched && !state.relocalizeHoldActive &&
      robot?.fresh === true && robot.processState === 'idle' &&
      (!caps?.actions.auto_recovery?.payloadProtected || robot.autoRecovery === false);
    let message = '';
    if (!this.client) message = '等待连接 A2W 网关';
    else if (!this.client.canClientPublish()) message = '网关不支持指令发布，请使用 deploy/a2w/foxglove.yaml 启动 Bridge';
    else if (!caps) message = '等待转接器能力声明';
    else if (!state) message = '等待转接器实时状态';
    const next = { available, capabilities: caps, state: this.state, motionReady, message };
    type Snapshot = typeof next;
    if ((Object.keys(next) as (keyof Snapshot)[]).every((key) => next[key] === this.snapshot[key])) return;
    this.snapshot = next;
    for (const notify of this.listeners) notify();
    this.changed();
  }
}
