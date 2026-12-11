import { afterEach, expect, it, vi } from 'vitest';
import { TELEOP_TOPICS } from '@/config/teleopGatewayConfig';
import { CdrReader, encodeString } from './cdr';
import { FoxgloveClient, type FoxgloveSocket } from './foxgloveClient';
import { LiveTeleop } from './liveTeleop';

class GatewaySocket implements FoxgloveSocket {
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
  /** Deliver an adapter message the way a bridge does: a binary frame on an existing subscription. */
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
  actions(): Array<{ reqId: string; action: string; params?: object }> {
    return this.framesFor(TELEOP_TOPICS.action).map((frame) => JSON.parse(frame.string()));
  }
  velocities() {
    return this.framesFor(TELEOP_TOPICS.velocity).map((frame) =>
      Array.from({ length: 6 }, () => frame.f64()));
  }
}

const CAPABILITIES = 12;
const STATE = 13;
const limits = { maxVx: 0.6, maxVy: 0.35, maxWz: 1.0 };
const capabilities = {
  v: 1, robotName: 'Unitree A2W', adapterId: 'unitree_a2w_sport', chassisType: 'omnidirectional', supportsStrafe: true,
  commandTimeoutSec: 0.4, speedCaps: { defaultLimits: limits, hardMax: limits },
  actions: { stand_down: { supported: true }, body_height: { supported: false, min: 0.3, max: 0.5, step: 0.02 } },
};
const adapterState = {
  v: 1, adapterOnline: true, controlOwner: 'idle', relocalizeHoldActive: false, navPreempted: false,
  estopLatched: false, estopSources: [], effectiveCaps: limits,
  robotState: {
    fresh: true, fsmId: 3, fsmName: 'DEFAULT_MODE', speedLevel: 0, autoRecovery: false, processState: 'idle',
  },
  lastAck: null,
};
const zero = [0, 0, 0, 0, 0, 0];

/** One shared gateway socket, as LiveRobotDataSource owns it: no second connection, no handshake. */
function setup(serverCapabilities: string[] = ['time', 'clientPublish']) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
  const socket = new GatewaySocket();
  const changed = vi.fn();
  const teleop = new LiveTeleop(changed);
  const client = new FoxgloveClient('ws://localhost/api/a2w/ws',
    { opened: vi.fn(), message: (ch, data) => teleop.observe(ch.topic, data), catalog: vi.fn(), closed: vi.fn() }, () => socket);
  teleop.attach(client);
  socket.receive({ op: 'serverInfo', capabilities: serverCapabilities, supportedEncodings: ['cdr'] });
  socket.receive({ op: 'advertise', channels: [
    { id: CAPABILITIES, topic: TELEOP_TOPICS.capabilities, schemaName: 'std_msgs/msg/String', encoding: 'cdr' },
    { id: STATE, topic: TELEOP_TOPICS.state, schemaName: 'std_msgs/msg/String', encoding: 'cdr' },
  ] });
  client.setTopics([TELEOP_TOPICS.capabilities, TELEOP_TOPICS.state]);
  socket.publish(CAPABILITIES, capabilities);
  socket.publish(STATE, adapterState);
  return { socket, teleop, client, changed };
}

afterEach(() => vi.useRealTimers());

it('streams clamped velocity over the shared socket once the adapter is online', () => {
  const { socket, teleop, changed } = setup();
  try {
    expect(teleop.getSnapshot()).toMatchObject({ available: true, motionReady: true, message: '' });
    expect(changed).toHaveBeenCalled();
    expect(teleop.sendVelocity({ vx: 1, vy: -1, wz: -1.2 })).toBe('sent');
    expect(teleop.sendVelocity({ vx: 1, vy: -1, wz: -1.2 })).toBe('sent');
    expect(socket.velocities()).toEqual([[0.6, -0.35, 0, 0, 0, -1], [0.6, -0.35, 0, 0, 0, -1]]);
    expect(socket.sent.filter(({ op }) => op === 'advertise')).toEqual([
      { op: 'advertise', channels: [
        { id: 1, topic: TELEOP_TOPICS.velocity, encoding: 'cdr', schemaName: 'geometry_msgs/msg/Twist' },
      ] },
    ]);
    expect(socket.sent.filter(({ op }) => op === 'subscribe')).toHaveLength(1);
    teleop.detach();
    expect(teleop.getSnapshot()).toMatchObject({
      available: false, motionReady: false, capabilities: null, state: null, message: '等待连接 A2W 网关',
    });
    expect(teleop.sendVelocity({ vx: 0.1, vy: 0, wz: 0 })).toBe('blocked');
  } finally { teleop.detach(); }
});

it('skips queued motion under congestion while stops always go out', () => {
  const { socket, teleop } = setup();
  try {
    socket.bufferedAmount = 4097;
    expect(teleop.sendVelocity({ vx: 0.2, vy: 0, wz: 0 })).toBe('backpressure');
    expect(teleop.sendVelocity({ vx: 0, vy: 0, wz: 0 })).toBe('sent');
    socket.bufferedAmount = 0;
    teleop.stop();
    expect(socket.actions()).toEqual([expect.objectContaining({ action: 'stop' })]);
    expect(socket.velocities()).toEqual([zero, zero, zero, zero]);
  } finally { teleop.detach(); }
});

it('blocks motion on a stale state and on every robot interlock', () => {
  const { socket, teleop } = setup();
  try {
    const blocked = (patch: object) => {
      socket.publish(STATE, { ...adapterState, ...patch });
      expect(teleop.getSnapshot().motionReady).toBe(false);
      expect(teleop.sendVelocity({ vx: 0.2, vy: 0, wz: 0 })).toBe('blocked');
    };
    blocked({ estopLatched: true, estopSources: ['WEB_ESTOP'] });
    expect(teleop.navBlocked()).toBe(true);
    blocked({ relocalizeHoldActive: true });
    blocked({ robotState: { ...adapterState.robotState, processState: 'switching_gait' } });
    blocked({ robotState: { ...adapterState.robotState, fsmId: 1, fsmName: 'STAND_DOWN' } });
    blocked({ adapterOnline: false });
    socket.publish(STATE, { ...adapterState, controlOwner: 'teleop' });
    expect(teleop.navBlocked()).toBe(true);
    socket.publish(STATE, adapterState);
    expect(teleop.navBlocked()).toBe(false);
    vi.advanceTimersByTime(1201);
    expect(teleop.sendVelocity({ vx: 0.2, vy: 0, wz: 0 })).toBe('blocked');
    teleop.expire();
    expect(teleop.getSnapshot()).toMatchObject({ state: null, motionReady: false, message: '等待转接器实时状态' });
    expect(socket.velocities()).toHaveLength(0);
  } finally { teleop.detach(); }
});

it('settles an action on the acknowledgement that carries its request id', async () => {
  const { socket, teleop } = setup();
  try {
    const outcome = teleop.dispatchAction('stand_down');
    const [request] = socket.actions();
    expect(request).toMatchObject({ action: 'stand_down' });
    expect(request.params).toBeUndefined();
    expect(request.reqId).toMatch(/^[a-f0-9]{32}$/);
    socket.publish(STATE, { ...adapterState, lastAck: {
      reqId: 'unrelated', action: 'stand_down', ok: true, code: 0, message: '别的请求', atMs: 1,
    } });
    socket.publish(STATE, { ...adapterState, lastAck: {
      reqId: request.reqId, action: 'stand_down', ok: false, code: 4001, message: '机器人正在运动', atMs: 2,
    } });
    await expect(outcome).resolves.toMatchObject({ ok: false, code: 4001, message: '机器人正在运动' });
    expect(teleop.getSnapshot().state?.lastAck?.reqId).toBe(request.reqId);
  } finally { teleop.detach(); }
});

it('rejects unsupported actions and drops unacknowledged ones on timeout or disconnect', async () => {
  const { socket, teleop } = setup();
  try {
    await expect(teleop.dispatchAction('body_height', { height: 0.4 })).rejects.toThrow('当前无法执行该动作');
    expect(socket.framesFor(TELEOP_TOPICS.action)).toHaveLength(0);
    const acknowledged = teleop.dispatchAction('stand_down').then((ack) => ack.message, (error: Error) => error.message);
    const timeout = teleop.dispatchAction('stand_down').catch((error: Error) => error.message);
    vi.advanceTimersByTime(9999);
    socket.publish(STATE, { ...adapterState, lastAck: {
      reqId: socket.actions()[0].reqId, action: 'stand_down', ok: true, code: 0, message: 'OK', atMs: 3,
    } });
    expect(await acknowledged).toBe('OK');
    vi.advanceTimersByTime(1);
    expect(await timeout).toBe('控制指令超时，未收到机器人回执');
    const dropped = teleop.dispatchAction('stand_down').catch((error: Error) => error.message);
    teleop.detach();
    expect(await dropped).toBe('A2W 网关已断开，动作未执行');
  } finally { teleop.detach(); }
});

it('sends the emergency stop without waiting for the adapter and requests its reset', async () => {
  const { socket, teleop } = setup();
  try {
    teleop.engageEstop();
    expect(socket.velocities()).toEqual([zero, zero, zero]);
    expect(socket.actions()).toEqual([expect.objectContaining({ action: 'estop' })]);
    const reset = teleop.resetEstop();
    const [, request] = socket.actions();
    expect(request).toMatchObject({ action: 'estop_reset' });
    socket.publish(STATE, { ...adapterState, lastAck: {
      reqId: request.reqId, action: 'estop_reset', ok: true, code: 0, message: '已复位', atMs: 3,
    } });
    await expect(reset).resolves.toMatchObject({ ok: true, message: '已复位' });
  } finally { teleop.detach(); }
});

it('stays unavailable on a gateway without client publishing or before capabilities arrive', () => {
  const denied = setup(['time']);
  try {
    expect(denied.teleop.getSnapshot()).toMatchObject({ available: false, motionReady: false });
    expect(denied.teleop.getSnapshot().message).toContain('网关不支持指令发布');
    expect(denied.teleop.sendVelocity({ vx: 0.2, vy: 0, wz: 0 })).toBe('blocked');
    expect(denied.socket.frames).toHaveLength(0);
  } finally { denied.teleop.detach(); }
  const { teleop } = setup();
  try {
    teleop.forget(TELEOP_TOPICS.capabilities);
    expect(teleop.getSnapshot()).toMatchObject({
      available: false, motionReady: false, message: '等待转接器能力声明',
    });
  } finally { teleop.detach(); }
});

it('ignores malformed adapter messages and latches on either emergency signal', () => {
  const { socket, teleop } = setup();
  try {
    socket.publish(CAPABILITIES, { v: 2 });
    socket.publish(STATE, { v: 1, adapterOnline: true, estopSources: 'WEB_ESTOP' });
    expect(teleop.getSnapshot()).toMatchObject({ available: true, motionReady: true });
    expect(teleop.getSnapshot().capabilities).toMatchObject({ adapterId: 'unitree_a2w_sport', robotName: 'Unitree A2W' });
    socket.publish(STATE, { ...adapterState, estopSources: ['WEB_ESTOP'] });
    expect(teleop.getSnapshot()).toMatchObject({ motionReady: false, state: { estopLatched: true } });
  } finally { teleop.detach(); }
});
