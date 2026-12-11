import { TELEOP_GATEWAY_CONFIG as config, TELEOP_TOPICS as topics } from '@/config/teleopGatewayConfig';
import type {
  RobotTeleopContract, TeleopAck, TeleopActionParams, TeleopAdapterState, TeleopCapabilities,
  TeleopExtensionAction, TeleopSnapshot, Twist2D,
} from '@/data/contracts';
import { A2W_LIVE_CONFIG } from '@/config/unitreeA2wConfig';
import { encodeBool, encodeString, encodeTwistStamped, MAX_ROS_STAMP_NS } from './cdr';
import { FoxgloveClient, type FoxgloveChannel, type FoxgloveSocketFactory } from './foxgloveClient';
import { readAdapterState, readCapabilities, readLeaseGrant, readTeleopJson } from './teleopWire';

const STRING = 'std_msgs/msg/String';
const TWIST = 'geometry_msgs/msg/TwistStamped';
const ZERO = { vx: 0, vy: 0, wz: 0 };
const OPERATOR_TOPICS = [topics.capabilities, topics.state, topics.grant];
type LeaseGrant = NonNullable<ReturnType<typeof readLeaseGrant>>;
type RequestKind = 'lease_acquire' | 'lease_renew' | 'lease_release' | 'stop_session' | 'global_stop' | 'estop_reset' | 'extension';
type Fields = { leaseEpoch?: number; leaseToken?: string; motionEpoch?: number; expectedEstopEpoch?: number;
  action?: TeleopExtensionAction; params?: TeleopActionParams };
interface Pending {
  action: string;
  leaseEpoch?: number;
  receive(ack: TeleopAck): void;
  pauseRetries(): void;
  cancel(message: string): void;
}
interface Options {
  url(): string;
  socketFactory?: FoxgloveSocketFactory;
  connected(): boolean;
  changed(): void;
}

function requestId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
const clamp = (value: number, maximum: number) => Math.max(-maximum, Math.min(maximum, value));

export class LiveTeleop implements RobotTeleopContract {
  private readonly listeners = new Set<() => void>();
  private readonly pending = new Map<string, Pending>();
  private snapshot: TeleopSnapshot = {
    operatorConnection: 'disconnected', capabilities: null, state: null, lease: 'none', canAcquire: false,
    motionReady: false, message: '使用操作员账号连接控制网关',
  };
  private client?: FoxgloveClient;
  private caps: TeleopCapabilities | null = null;
  private observedCaps: TeleopCapabilities | null = null;
  private state: TeleopAdapterState | null = null;
  private observedState: TeleopAdapterState | null = null;
  private observedAt = -Infinity;
  private stateAt = -Infinity;
  private clock?: { ns: bigint; at: number };
  private lease?: LeaseGrant;
  private acquisition?: { reqId: string; ack?: TeleopAck; grant?: LeaseGrant; cancelled: boolean };
  private releasing?: Promise<void>;
  private stopBarrier?: { scope: 'session' | 'global'; done: Promise<void> };
  private pendingAction?: { kind: TeleopExtensionAction; reqId: string };
  private clientSeq = 0;
  private motionEpoch = 0;
  private seq = 0;
  private segmentAt?: number;
  private congestionAt?: number;
  private timer?: ReturnType<typeof setInterval>;
  private renewal?: ReturnType<typeof setInterval>;
  private estopRetry?: ReturnType<typeof setTimeout>;

  constructor(private readonly options: Options) {}

  getSnapshot = () => this.snapshot;
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => { this.listeners.delete(notify); };
  };

  availableForGoal() { return this.client?.canClientPublish() === true; }
  navBlocked() {
    const state = this.state ?? this.observedState;
    return this.acquisition !== undefined || this.lease !== undefined || this.releasing !== undefined ||
      !!state && (state.leaseRemainingMs > 0 || state.estop.latched);
  }

  publishGoal(topic: string, schema: string, payload: Uint8Array) {
    return this.client?.publishClientMessage(topic, schema, payload) === true;
  }

  connectOperator() {
    if (this.client || !this.options.connected()) return;
    this.update('正在连接操作员网关…', 'connecting');
    const compatible = (channel: FoxgloveChannel) => channel.encoding === 'cdr' && channel.schemaName === STRING &&
      OPERATOR_TOPICS.some((topic) => topic === channel.topic);
    const checkPublishing = () => {
      if (this.client?.canClientPublish()) this.update('等待转接器能力与实时状态', 'connected');
      else this.closeOperator('操作员网关未提供 CDR 发布权限', 'unavailable');
    };
    try {
      this.client = new FoxgloveClient(this.options.url(), {
        opened: checkPublishing,
        clientPublishChanged: checkPublishing,
        closed: (message) => this.closeOperator(message, 'unavailable'),
        catalog: () => {},
        message: ({ topic }, payload) => this.receive(topic, readTeleopJson(payload)),
        serverTime: (ns) => {
          if (ns <= 0n || ns > MAX_ROS_STAMP_NS) return;
          if (this.clock && ns < this.clock.ns) {
            this.releaseWithMessage('机器人时钟重置，遥控已关闭');
            this.state = null;
          }
          this.clock = { ns, at: performance.now() };
          this.update();
        },
      }, this.options.socketFactory, {
        gatewayName: '操作员控制', handshakeMs: A2W_LIVE_CONFIG.websocketHandshakeMs,
        allowClientPublish: true, acceptsChannel: compatible,
      });
      this.client.setTopics(OPERATOR_TOPICS);
      this.timer = setInterval(() => this.checkHealth(), config.heartbeatMs);
    } catch {
      this.closeOperator('无法连接操作员网关', 'unavailable');
    }
  }

  disconnect() {
    this.release();
    this.observedCaps = null;
    this.observedState = null;
    this.closeOperator('使用操作员账号连接控制网关', 'disconnected');
  }

  observe(topic: string, wire: Uint8Array) {
    if (topic === topics.capabilities) this.observedCaps = readCapabilities(readTeleopJson(wire)) ?? this.observedCaps;
    if (topic === topics.state) {
      const state = readAdapterState(readTeleopJson(wire));
      if (state) {
        this.observedState = state;
        this.observedAt = performance.now();
      }
    }
    this.update();
  }

  expireObserved() {
    if (this.observedState && performance.now() - this.observedAt > config.stateTimeoutMs) this.removeObserved(topics.state);
  }

  removeObserved(topic: string) {
    if (topic === topics.capabilities) this.observedCaps = null;
    if (topic === topics.state) this.observedState = null;
    this.update();
  }

  acquire() {
    if (!this.snapshot.canAcquire || !this.freshState()) return;
    const reqId = requestId();
    const acquisition = { reqId, cancelled: false };
    this.acquisition = acquisition;
    this.update('正在申请控制租约…');
    void this.request('lease_acquire', {}, reqId).then((result) => {
      if (this.acquisition !== acquisition) return;
      if (result.phase === 'failed') {
        this.acquisition = undefined;
        this.update(result.message);
      }
    }).catch((error: Error) => {
      if (this.acquisition !== acquisition) return;
      this.acquisition = undefined;
      this.update(error.message);
    });
  }

  release() { this.releaseWithMessage('遥控已关闭'); }

  stop(scope: 'session' | 'global') {
    void this.queueStop(scope);
  }

  sendVelocity(twist: Twist2D, newSegment: boolean): 'sent' | 'backpressure' | 'blocked' {
    const now = performance.now();
    this.checkHealth(now);
    const lease = this.lease;
    const caps = this.caps;
    const state = this.state;
    const stamp = this.robotStamp(now);
    if (!this.snapshot.motionReady || !lease || !caps || !state || stamp === undefined ||
      ![twist.vx, twist.vy, twist.wz].every(Number.isFinite)) return 'blocked';
    if (!newSegment && (this.segmentAt === undefined || this.motionEpoch < state.minMotionEpoch)) return 'blocked';
    if ((this.client?.getBufferedAmount() ?? Infinity) > config.maxBufferedBytes) {
      this.congestionAt ??= now;
      return 'backpressure';
    }
    this.congestionAt = undefined;
    const epoch = newSegment ? Math.max(this.motionEpoch + 1, state.minMotionEpoch) : this.motionEpoch;
    const seq = newSegment ? 1 : this.seq + 1;
    const cap = state.effectiveCaps;
    const hard = caps.speedCaps.hardMax;
    const command = {
      vx: clamp(twist.vx, Math.min(cap.maxVx, hard.maxVx)),
      vy: caps.supportsStrafe ? clamp(twist.vy, Math.min(cap.maxVy, hard.maxVy)) : 0,
      wz: clamp(twist.wz, Math.min(cap.maxWz, hard.maxWz)),
    };
    const ok = this.publishVelocity(lease, epoch, seq, stamp, command);
    if (!ok) {
      this.releaseWithMessage('速度心跳发送失败，遥控已关闭');
      return 'blocked';
    }
    this.motionEpoch = epoch;
    this.seq = seq;
    if (newSegment) this.segmentAt = now;
    return 'sent';
  }

  async dispatchAction(action: TeleopExtensionAction, params?: TeleopActionParams) {
    const lease = this.lease;
    const emergency = action === 'damp';
    if (!this.client?.canClientPublish() || !this.caps?.actions[action]?.supported ||
      (!emergency && (!this.freshState() || !lease || this.pendingAction))) {
      throw new Error('当前无法执行该动作');
    }
    if (emergency) this.cancelPendingAction('常规动作被阻尼急停中止');
    const actionRequest = { kind: action, reqId: requestId() };
    this.pendingAction = actionRequest;
    this.segmentAt = undefined;
    this.update();
    try {
      if (!emergency) {
        await this.stopBarrier?.done;
        if (this.pendingAction !== actionRequest) throw new Error('停车或失权已取消等待派发的动作');
        if (lease !== this.lease || !this.freshState()) throw new Error('控制租约或实时状态已失效');
      }
      this.motionEpoch = Math.max(this.motionEpoch + 1, this.state?.minMotionEpoch ?? 1);
      return await this.request('extension', {
        ...(lease && this.authorization(lease)), motionEpoch: this.motionEpoch, action, ...(params && { params }),
      }, actionRequest.reqId, config.actionTimeoutMs);
    } finally {
      if (this.pendingAction === actionRequest) this.pendingAction = undefined;
      this.update();
    }
  }

  async resetEstop() {
    const state = this.state;
    if (!this.freshState() || !state?.robotState.fresh || !state.estop.measuredStopped ||
      state.estop.sources.length !== 1 || state.estop.sources[0] !== 'WEB_SOFT_ESTOP' || this.estopRetry) {
      throw new Error('网页急停复位需要状态新鲜、实测静止且无其他急停来源');
    }
    return this.request('estop_reset', { expectedEstopEpoch: state.estop.epoch });
  }

  engageEstop() {
    if (!this.client?.canClientPublish()) return;
    this.segmentAt = undefined;
    this.motionEpoch++;
    const client = this.client;
    const send = () => client.publishClientMessage(topics.estop, 'std_msgs/msg/Bool', encodeBool(true));
    send();
    clearTimeout(this.estopRetry);
    this.estopRetry = setTimeout(() => {
      this.estopRetry = undefined;
      if (this.client === client && !this.state?.estop.sources.includes('WEB_SOFT_ESTOP')) send();
    }, config.retryMs);
    this.releaseWithMessage('已请求网页急停，等待机器人回报');
  }

  private receive(topic: string, decoded: unknown) {
    if (topic === topics.capabilities) {
      const caps = readCapabilities(decoded);
      if (!caps) return;
      if (this.caps && (caps.robotId !== this.caps.robotId || caps.adapterId !== this.caps.adapterId)) {
        this.releaseWithMessage('转接器已切换，遥控已关闭');
      }
      this.caps = caps;
      this.update();
    } else if (topic === topics.state) {
      const state = readAdapterState(decoded);
      if (!state) return;
      const stamp = this.robotStamp();
      if (stamp !== undefined && Math.abs(Number(stamp / 1_000_000n) - state.stampMs) > config.stateTimeoutMs) return;
      if (this.state && state.stampMs < this.state.stampMs) return;
      this.state = state;
      this.stateAt = performance.now();
      if (this.lease && (state.leaseEpoch !== this.lease.leaseEpoch || state.leaseRemainingMs === 0)) {
        this.dropLocalLease('控制租约已失效');
      }
      if (state.minMotionEpoch > this.motionEpoch || state.estop.latched || state.relocalizeHoldActive) {
        this.segmentAt = undefined;
      }
      for (const ack of state.acks) this.receiveAck(ack);
      this.completeAcquire();
      this.update();
    } else if (topic === topics.grant) {
      const grant = readLeaseGrant(decoded);
      if (grant && this.acquisition?.reqId === grant.reqId) {
        this.acquisition.grant = grant;
        this.completeAcquire();
      }
    }
  }

  private receiveAck(ack: TeleopAck) {
    const pending = this.pending.get(ack.reqId);
    if (!pending || pending.action !== ack.action ||
      (pending.leaseEpoch !== undefined && pending.leaseEpoch !== ack.leaseEpoch)) return;
    if (this.acquisition?.reqId === ack.reqId && ack.phase === 'succeeded' && ack.code === 0) {
      this.acquisition.ack = ack;
      return; // Keep retrying the same request until the private grant arrives.
    }
    pending.receive(ack);
  }

  private completeAcquire() {
    const acquisition = this.acquisition;
    const state = this.state;
    const grant = acquisition?.grant;
    const ack = acquisition?.ack;
    if (!acquisition || !grant || !ack || grant.leaseEpoch !== ack.leaseEpoch ||
      state?.leaseEpoch !== grant.leaseEpoch || state.leaseRemainingMs <= 0 || !this.freshState()) return;
    this.pending.get(acquisition.reqId)?.receive(ack);
    this.acquisition = undefined;
    this.lease = grant;
    this.motionEpoch = Math.max(0, state.minMotionEpoch - 1);
    if (acquisition.cancelled) {
      this.release();
      return;
    }
    this.renewal = setInterval(() => this.renew(grant), config.renewMs);
    this.update('已取得控制租约');
  }

  private renew(lease: LeaseGrant) {
    if (!this.freshState() || (this.client?.getBufferedAmount() ?? Infinity) > config.maxBufferedBytes) {
      this.releaseWithMessage('无法安全续租，遥控已关闭');
      return;
    }
    void this.request('lease_renew', this.authorization(lease), undefined, config.renewMs)
      .then((ack) => {
        if (this.lease === lease && ack.phase === 'failed') this.releaseWithMessage(ack.message);
      }).catch(() => {
        if (this.lease === lease) this.releaseWithMessage('控制续租未确认，遥控已关闭');
      });
  }

  private queueStop(scope: 'session' | 'global'): Promise<void> {
    const lease = this.lease;
    this.segmentAt = undefined;
    this.cancelPendingAction('停车已中止未完成的动作');
    if (this.stopBarrier && (scope === 'session' || this.stopBarrier.scope === 'global')) return this.stopBarrier.done;
    if (scope === 'session' && !lease) return Promise.resolve();
    const epoch = this.motionEpoch = Math.max(this.motionEpoch + 1, this.state?.minMotionEpoch ?? 1);
    const canSend = this.client?.canClientPublish() === true &&
      this.client.getBufferedAmount() <= config.maxBufferedBytes;
    if (!canSend) {
      if (lease) this.releaseWithMessage('控制连接拥塞，遥控已关闭', false);
      return Promise.resolve();
    }
    const stop = this.request(scope === 'global' ? 'global_stop' : 'stop_session', {
      ...(lease && this.authorization(lease)), motionEpoch: epoch,
    }).then((ack) => {
      if (ack.phase === 'failed' && this.lease === lease && lease) {
        this.releaseWithMessage(ack.message, false);
      }
    }).catch(() => {
      if (this.lease === lease && lease) this.releaseWithMessage('停车未收到确认，遥控已关闭', false);
    }).finally(() => {
      if (this.stopBarrier?.done === stop) this.stopBarrier = undefined;
      this.update();
    });
    this.stopBarrier = { scope, done: stop };
    const stamp = this.robotStamp();
    if (lease && stamp !== undefined) {
      for (let seq = 1; seq <= 3; seq++) this.publishVelocity(lease, epoch, seq, stamp, ZERO);
    }
    this.update();
    return stop;
  }

  private releaseWithMessage(message: string, sendStop = true) {
    if (this.acquisition) {
      this.acquisition.cancelled = true;
      this.pending.get(this.acquisition.reqId)?.pauseRetries();
    }
    const lease = this.lease;
    const canSend = this.client?.canClientPublish() === true &&
      this.client.getBufferedAmount() <= config.maxBufferedBytes;
    if (lease && canSend && sendStop) void this.queueStop('session');
    this.dropLocalLease(message);
    if (!lease || !canSend) return;
    const release = this.request('lease_release', { ...this.authorization(lease), motionEpoch: this.motionEpoch })
      .then((ack) => {
        if (this.releasing === release && ack.phase === 'failed') this.update(ack.message);
      }).catch(() => {
        if (this.releasing === release) this.update('租约释放未收到确认，等待机器人租约到期');
      }).finally(() => {
        if (this.releasing === release) this.releasing = undefined;
        this.update();
      });
    this.releasing = release;
    this.update();
  }

  private cancelPendingAction(message: string) {
    const action = this.pendingAction;
    if (!action || action.kind === 'damp') return;
    this.pendingAction = undefined;
    this.pending.get(action.reqId)?.cancel(message);
  }

  private dropLocalLease(message: string) {
    const lease = this.lease;
    this.lease = undefined;
    this.segmentAt = undefined;
    this.congestionAt = undefined;
    clearInterval(this.renewal);
    this.cancelPendingAction(message);
    for (const entry of this.pending.values()) {
      if (entry.action === 'lease_renew' && entry.leaseEpoch === lease?.leaseEpoch) entry.cancel(message);
    }
    this.update(message);
  }

  private closeOperator(message: string, connection: TeleopSnapshot['operatorConnection']) {
    this.client?.dispose();
    this.client = undefined;
    this.lease = undefined;
    this.acquisition = undefined;
    this.releasing = undefined;
    this.stopBarrier = undefined;
    this.segmentAt = undefined;
    this.congestionAt = undefined;
    this.pendingAction = undefined;
    this.caps = null;
    this.state = null;
    this.clock = undefined;
    this.stateAt = -Infinity;
    clearInterval(this.timer);
    clearInterval(this.renewal);
    clearTimeout(this.estopRetry);
    this.estopRetry = undefined;
    for (const entry of this.pending.values()) entry.cancel(message);
    this.update(message, connection);
  }

  private checkHealth(now = performance.now()) {
    if (this.state && now - this.stateAt > config.stateTimeoutMs) this.state = null;
    if (this.lease && !this.freshState(now)) {
      this.releaseWithMessage('转接器状态已过期，遥控已关闭');
    } else if (this.congestionAt !== undefined && now - this.congestionAt >= config.congestionTimeoutMs) {
      this.releaseWithMessage('控制连接拥塞，遥控已关闭');
    } else if (this.segmentAt !== undefined && this.caps &&
      now - this.segmentAt >= this.caps.latchMaxDurationSec * 1000) {
      this.stop('session');
      this.update('已达单次持续上限，已自动停车');
    } else {
      this.update();
    }
  }

  private freshState(now = performance.now()) {
    return this.state?.adapterOnline === true && now - this.stateAt <= config.stateTimeoutMs;
  }

  private robotStamp(now = performance.now()) {
    const clock = this.clock;
    if (!clock || now - clock.at > config.clockTimeoutMs) return;
    const projected = clock.ns + BigInt(Math.round(Math.max(0, now - clock.at) * 1e6));
    if (projected <= MAX_ROS_STAMP_NS) return projected;
  }

  private update(message = this.snapshot.message, operatorConnection = this.snapshot.operatorConnection) {
    const fresh = this.freshState();
    const state = this.state ?? this.observedState;
    const capabilities = this.caps ?? this.observedCaps;
    const lease = this.lease ? 'held' : this.acquisition && !this.acquisition.cancelled ? 'acquiring' : 'none';
    const motionReady = lease === 'held' && fresh && !!this.caps && !!state && this.robotStamp() !== undefined &&
      !state.estop.latched && !state.relocalizeHoldActive && state.robotState.fresh &&
      state.robotState.processState === 'idle' && !this.stopBarrier && !this.pendingAction &&
      (!this.caps.actions.auto_recovery?.payloadProtected || state.robotState.autoRecovery === false) &&
      (this.caps.adapterId !== 'unitree_a2w_sport' || (
        (state.robotState.fsmId === 3 || state.robotState.fsmId === 4 || state.robotState.fsmId === 5) &&
        (state.robotState.speedLevel === 0 || state.robotState.speedLevel === 1)
      ));
    const canAcquire = operatorConnection === 'connected' && lease === 'none' && !this.acquisition && !this.releasing &&
      !!this.caps && fresh && !!state && !state.relocalizeHoldActive && state.leaseRemainingMs === 0;
    if (message === '等待转接器能力与实时状态' && this.caps && fresh && state) {
      message = state.leaseRemainingMs > 0 ? '已有操作员持有控制租约' : '控制通道已连接';
    }
    const next: TeleopSnapshot = { operatorConnection, canAcquire, capabilities, state, lease, motionReady, message };
    if (Object.keys(next).every((key) => next[key as keyof TeleopSnapshot] === this.snapshot[key as keyof TeleopSnapshot])) return;
    this.snapshot = next;
    for (const notify of this.listeners) notify();
    this.options.changed();
  }

  private authorization(lease: LeaseGrant) {
    return { leaseEpoch: lease.leaseEpoch, leaseToken: lease.leaseToken };
  }

  private publishVelocity(lease: LeaseGrant, epoch: number, seq: number, ns: bigint, twist: Twist2D) {
    const frameId = `v1:${lease.leaseEpoch}:${lease.leaseTokenHash8}:${epoch}:${seq}`;
    return this.client?.publishClientMessage(topics.velocity, TWIST, encodeTwistStamped(frameId, ns, twist)) === true;
  }

  private request(kind: RequestKind, fields: Fields, reqId = requestId(), timeoutMs: number = config.requestTimeoutMs) {
    const client = this.client;
    const payload = encodeString(JSON.stringify({ v: 1, reqId, clientSeq: ++this.clientSeq, kind, ...fields }));
    if (!client?.canClientPublish() || payload.byteLength > config.maxRequestBytes + 9) {
      return Promise.reject(new Error('控制请求无法发送'));
    }
    return new Promise<TeleopAck>((resolve, reject) => {
      const cleanup = () => {
        clearInterval(retry);
        clearTimeout(deadline);
        this.pending.delete(reqId);
      };
      const cancel = (message: string) => { cleanup(); reject(new Error(message)); };
      const send = () => {
        if (client.getBufferedAmount() <= config.maxBufferedBytes) client.publishClientMessage(topics.action, STRING, payload);
      };
      const retry = setInterval(send, config.retryMs);
      const deadline = setTimeout(() => cancel('控制请求超时，未收到机器人回执'), timeoutMs);
      this.pending.set(reqId, {
        action: fields.action ?? kind, leaseEpoch: fields.leaseEpoch, cancel,
        pauseRetries: () => clearInterval(retry),
        receive: (ack) => {
          if (ack.phase === 'accepted' || ack.phase === 'dispatched') {
            clearInterval(retry);
          } else {
            cleanup();
            resolve(ack);
          }
        },
      });
      send();
    });
  }
}
