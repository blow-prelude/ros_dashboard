import { afterEach, expect, it, vi } from 'vitest';
import { TELEOP_TOPICS } from '@/config/teleopGatewayConfig';
import { CdrReader, encodeString } from './cdr';
import type { FoxgloveSocket } from './foxgloveClient';
import { LiveTeleop } from './liveTeleop';

class OperatorSocket implements FoxgloveSocket {
  protocol = 'foxglove.sdk.v1';
  binaryType: BinaryType = 'arraybuffer';
  bufferedAmount = 0;
  onopen: FoxgloveSocket['onopen'] = null;
  onclose: FoxgloveSocket['onclose'] = null;
  onerror: FoxgloveSocket['onerror'] = null;
  onmessage: FoxgloveSocket['onmessage'] = null;
  sent: Record<string, unknown>[] = [];
  frames: Uint8Array[] = [];

  send(message: string | BufferSource) {
    if (typeof message === 'string') this.sent.push(JSON.parse(message));
    else if (message instanceof Uint8Array) this.frames.push(message.slice());
  }
  close() {}
  receive(value: object) {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(value) }));
  }
  publish(channelId: number, value: object) {
    const subscriptions = this.sent.flatMap(({ op, subscriptions }) => op === 'subscribe'
      ? subscriptions as { channelId: number; id: number }[] : []);
    const subscription = subscriptions.find((item) => item.channelId === channelId);
    const body = encodeString(JSON.stringify(value));
    const frame = new Uint8Array(13 + body.length);
    frame[0] = 1;
    new DataView(frame.buffer).setUint32(1, subscription!.id, true);
    frame.set(body, 13);
    this.onmessage?.(new MessageEvent('message', { data: frame.buffer }));
  }
  framesFor(topic: string) {
    const channels = this.sent.flatMap(({ op, channels }) => op === 'advertise'
      ? channels as { id: number; topic: string }[] : []);
    const id = channels.find((item) => item.topic === topic)?.id;
    return this.frames.filter((frame) => new DataView(frame.buffer).getUint32(1, true) === id)
      .map((frame) => new CdrReader(frame.subarray(5)));
  }
  actions(): Array<{ reqId: string; kind: string; clientSeq: number; motionEpoch: number }> {
    return this.framesFor(TELEOP_TOPICS.action).map((frame) => JSON.parse(frame.string()));
  }
}

const caps = { maxVx: 0.6, maxVy: 0.35, maxWz: 1.0 };
const velocity = { vx: 1, vy: -1, wz: -1.2 };
const adapterState = {
  v: 1, stampMs: 10_000, adapterOnline: true, controlOwner: 'idle',
  leaseEpoch: 0, minMotionEpoch: 1, holderTag: null, leaseRemainingMs: 0, latchRemainingMs: 0,
  relocalizeHoldActive: false, navPreempted: false, effectiveCaps: caps, requestedCmdVel: { vx: 0, vy: 0, wz: 0 },
  estop: { latched: false, epoch: 0, sources: [], stopRpcConfirmed: true, measuredStopped: true },
  robotState: { fresh: true, fsmId: 3, fsmName: 'DEFAULT_MODE', speedLevel: 0, autoRecovery: false, processState: 'idle',
    bodyHeight: { status: 'unknown', requested: null, measured: null } },
  acks: [],
};

const ack = (reqId: string, action: string) => ({ reqId, leaseEpoch: 7, action, phase: 'succeeded', message: 'OK', atMs: 10_000, code: 0 });

function setup() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
  const socket = new OperatorSocket();
  const teleop = new LiveTeleop({ url: () => 'ws://localhost/api/a2w/control-ws', socketFactory: () => socket,
    connected: () => true, changed: () => {} });
  teleop.connectOperator();
  socket.receive({ op: 'serverInfo', capabilities: ['clientPublish', 'time'], supportedEncodings: ['cdr'] });
  socket.receive({ op: 'advertise', channels: [
    { id: 12, topic: TELEOP_TOPICS.capabilities, schemaName: 'std_msgs/msg/String', encoding: 'cdr' },
    { id: 13, topic: TELEOP_TOPICS.state, schemaName: 'std_msgs/msg/String', encoding: 'cdr' },
    { id: 14, topic: TELEOP_TOPICS.grant, schemaName: 'std_msgs/msg/String', encoding: 'cdr' },
  ] });
  const time = new Uint8Array(9);
  time[0] = 2;
  new DataView(time.buffer).setBigUint64(1, 10_000_000_000n, true);
  socket.onmessage?.(new MessageEvent('message', { data: time.buffer }));
  socket.publish(12, {
    v: 1, robotId: 'a2w', adapterId: 'unitree_a2w_sport', chassisType: 'omnidirectional', supportsStrafe: true,
    commandTimeoutSec: 0.4, leaseTimeoutSec: 3, latchMaxDurationSec: 15, allowRemoteForceTakeover: false,
    speedCaps: { defaultLimits: caps, hardMax: caps }, actions: { stand_down: { supported: true } },
  });
  socket.publish(13, adapterState);
  const held = { ...adapterState, controlOwner: 'teleop', leaseEpoch: 7, holderTag: 'op-***', leaseRemainingMs: 2900 };
  return { socket, teleop, held, grant(arm = true) {
    const request = socket.actions().find(({ kind }) => kind === 'lease_acquire')!;
    const state = { ...held, acks: [ack(request.reqId, request.kind)] };
    socket.publish(13, state);
    expect(teleop.getSnapshot().lease).toBe(arm ? 'acquiring' : 'none');
    socket.publish(14, { v: 1, reqId: request.reqId, leaseEpoch: 7,
      leaseToken: '9'.repeat(32), leaseTokenHash8: '0123abcd' });
    expect(teleop.getSnapshot().lease).toBe(arm ? 'held' : 'none');
  } };
}

afterEach(() => vi.useRealTimers());

it('retries a single correlated lease request and fences queued velocity on stop', async () => {
  const { teleop, socket, held, grant } = setup();
  try {
    teleop.acquire();
    expect(teleop.sendVelocity(velocity, true)).toBe('blocked');
    vi.advanceTimersByTime(250);
    expect(socket.actions()).toHaveLength(2);
    expect(socket.actions()[1]).toEqual(socket.actions()[0]);
    grant();
    expect(teleop.sendVelocity(velocity, true)).toBe('sent');
    const sent = socket.framesFor(TELEOP_TOPICS.velocity)[0];
    expect(sent.header().frame_id).toBe('v1:7:0123abcd:1:1');
    expect([sent.f64(), sent.f64(), sent.f64(), sent.f64(), sent.f64(), sent.f64()]).toEqual([0.6, -0.35, 0, 0, 0, -1]);
    teleop.stop('global');
    const stop = socket.actions().find(({ kind }) => kind === 'global_stop')!;
    expect(stop.motionEpoch).toBeGreaterThan(1);
    expect(socket.framesFor(TELEOP_TOPICS.velocity)).toHaveLength(4);
    expect(teleop.sendVelocity(velocity, true)).toBe('blocked');
    socket.publish(13, { ...held, minMotionEpoch: stop.motionEpoch + 1, acks: [ack(stop.reqId, stop.kind)] });
    await vi.advanceTimersByTimeAsync(0);
    expect(teleop.sendVelocity(velocity, false)).toBe('blocked');
    expect(teleop.sendVelocity(velocity, true)).toBe('sent');
    expect(socket.framesFor(TELEOP_TOPICS.velocity).at(-1)?.header().frame_id)
      .toBe(`v1:7:0123abcd:${stop.motionEpoch + 1}:1`);
  } finally { teleop.disconnect(); }
});

it('drops nonzero frames under sustained congestion and clears the lease', () => {
  const { teleop, socket, grant } = setup();
  try {
    teleop.acquire();
    grant();
    expect(teleop.sendVelocity(velocity, true)).toBe('sent');
    socket.bufferedAmount = 4097;
    expect(teleop.sendVelocity(velocity, false)).toBe('backpressure');
    vi.advanceTimersByTime(300);
    expect(teleop.sendVelocity(velocity, false)).toBe('blocked');
    expect(teleop.getSnapshot().lease).toBe('none');
    expect(teleop.getSnapshot().message).toContain('拥塞');
    expect(socket.framesFor(TELEOP_TOPICS.velocity)).toHaveLength(1);
  } finally { teleop.disconnect(); }
});

it('cancels a pending hazardous action when a newer global stop is requested', async () => {
  const { teleop, socket, held, grant } = setup();
  try {
    teleop.acquire();
    grant();
    teleop.stop('session');
    const sessionStop = socket.actions().find(({ kind }) => kind === 'stop_session')!;
    const outcome = teleop.dispatchAction('stand_down').catch((error: Error) => error.message);
    teleop.stop('global');
    const globalStop = socket.actions().find(({ kind }) => kind === 'global_stop')!;
    socket.publish(13, { ...held, minMotionEpoch: globalStop.motionEpoch + 1,
      acks: [ack(sessionStop.reqId, sessionStop.kind), ack(globalStop.reqId, globalStop.kind)] });
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.actions().filter(({ kind }) => kind === 'extension')).toEqual([]);
    expect(await outcome).toContain('停车');
  } finally { teleop.disconnect(); }
});

it('does not retry lease renewal when a congested browser has disarmed', () => {
  const { teleop, socket, grant } = setup();
  try {
    teleop.acquire();
    grant();
    vi.advanceTimersByTime(1000);
    const renewals = () => socket.actions().filter(({ kind }) => kind === 'lease_renew');
    expect(renewals()).toHaveLength(1);
    socket.bufferedAmount = 4097;
    teleop.release();
    socket.bufferedAmount = 0;
    vi.advanceTimersByTime(250);
    expect(renewals()).toHaveLength(1);
    expect(teleop.getSnapshot().lease).toBe('none');
  } finally { teleop.disconnect(); }
});

it('stops retrying acquisition when the operator cancels while waiting for a grant', () => {
  const { teleop, socket, grant } = setup();
  try {
    teleop.acquire();
    teleop.release();
    vi.advanceTimersByTime(250);
    expect(socket.actions().filter(({ kind }) => kind === 'lease_acquire')).toHaveLength(1);
    // A grant for the initial in-flight acquire must be released without arming.
    grant(false);
    expect(socket.actions().filter(({ kind }) => kind === 'lease_release')).toHaveLength(1);
    expect(teleop.getSnapshot().lease).toBe('none');
  } finally { teleop.disconnect(); }
});
