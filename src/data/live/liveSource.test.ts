import { expect, it, vi } from 'vitest';
import { CdrReader } from './cdr';
import type { FoxgloveChannel, FoxgloveSocket } from './foxgloveClient';
import { LiveRobotDataSource } from './liveSource';

class ReplaySocket implements FoxgloveSocket {
  protocol = 'foxglove.sdk.v1';
  binaryType: BinaryType = 'arraybuffer';
  onopen: FoxgloveSocket['onopen'] = null;
  onclose: FoxgloveSocket['onclose'] = null;
  onerror: FoxgloveSocket['onerror'] = null;
  onmessage: FoxgloveSocket['onmessage'] = null;
  sent: Record<string, unknown>[] = [];
  published: Uint8Array[] = [];
  send(message: string | ArrayBuffer | ArrayBufferView) {
    if (typeof message === 'string') this.sent.push(JSON.parse(message));
    else if (message instanceof Uint8Array) this.published.push(message.slice());
    else throw new Error('Expected a Uint8Array client message');
  }
  close() {}
  server(data: unknown) {
    this.onmessage?.(new MessageEvent('message', {
      data: data instanceof ArrayBuffer ? data : JSON.stringify(data),
    }));
  }
  announce(channels: FoxgloveChannel[] = [
    { id: 7, topic: '/tf_static', schemaName: 'tf2_msgs/msg/TFMessage', encoding: 'cdr' },
    { id: 8, topic: '/pct_path', schemaName: 'nav_msgs/msg/Path', encoding: 'cdr' },
    { id: 9, topic: '/local_planner/optimal_path', schemaName: 'visualization_msgs/msg/Marker', encoding: 'cdr' },
  ], serverInfo: { capabilities: string[]; supportedEncodings?: string[] } = { capabilities: ['time'] }) {
    this.onopen?.(new Event('open'));
    this.server({ op: 'serverInfo', sessionId: 'one', ...serverInfo });
    this.server({ op: 'advertise', channels });
  }
  subscriptions() {
    return this.sent.filter(({ op }) => op === 'subscribe').flatMap(({ subscriptions }) =>
      subscriptions as { channelId: number; id: number }[]);
  }
}

function emptyPathFrame(subscription: number) {
  const payload = new ArrayBuffer(13 + 24);
  const wire = new DataView(payload);
  const body = new DataView(payload, 13);
  wire.setUint8(0, 1);
  wire.setUint32(1, subscription, true);
  body.setUint8(1, 1);
  body.setUint32(12, 1, true); // empty frame id with trailing NUL
  return payload;
}

it('accepts the gateway handshake before reporting connected and clears an empty global path', () => {
  const socket = new ReplaySocket();
  const source = new LiveRobotDataSource({ socketFactory: () => socket });
  try {
    source.setLayerTopics(['/pct_path']);
    expect(source.connect('unitree-a2w')).toBe(true);
    expect(source.getStatus()).toBe('disconnected');
    socket.announce();
    expect(source.getStatus()).toBe('connected');
    const command = socket.sent.find(({ op }) => op === 'subscribe');
    const ids = command?.subscriptions as { channelId: number; id: number }[];
    const path = ids.find(({ channelId }) => channelId === 8);
    if (!path) throw new Error('Expected the PCT path subscription');
    socket.server(emptyPathFrame(path.id));
    expect(source.getSceneSnapshot().paths['/pct_path']).toMatchObject({ points: [] });
    const oldCallback = socket.onmessage;
    source.disconnect();
    oldCallback?.(new MessageEvent('message', { data: emptyPathFrame(path.id) }));
    expect(source.getSceneSnapshot().paths).toEqual({});
  } finally {
    source.dispose();
  }
});

it('holds one subscription for a visible layer and a topic inspector consumer', () => {
  const socket = new ReplaySocket();
  const source = new LiveRobotDataSource({ socketFactory: () => socket });
  try {
    source.setLayerTopics(['/pct_path']);
    source.connect('unitree-a2w');
    socket.announce();
    const remove = source.subscribeTopicMessage('/pct_path', () => {});
    source.setLayerTopics([]);
    expect(socket.sent.filter(({ op }) => op === 'subscribe')).toHaveLength(1);
    expect(socket.sent.some(({ op }) => op === 'unsubscribe')).toBe(false);
    remove();
    expect(socket.sent.some(({ op }) => op === 'unsubscribe')).toBe(true);
  } finally {
    source.dispose();
  }
});

function tfFrame(subscription: number, cdr: string) {
  const data = Uint8Array.from(atob(cdr), (char) => char.charCodeAt(0));
  const wrapped = new ArrayBuffer(13 + data.length);
  const header = new DataView(wrapped);
  header.setUint8(0, 1);
  header.setUint32(1, subscription, true);
  new Uint8Array(wrapped, 13).set(data);
  return wrapped;
}

it('merges distinct /tf_static publishers and only re-notifies for structural changes', () => {
  const socket = new ReplaySocket();
  const source = new LiveRobotDataSource({ socketFactory: () => socket });
  const onTopics = vi.fn();
  const remove = source.subscribeTopics(onTopics);
  try {
    source.connect('unitree-a2w');
    socket.announce();
    const ids = socket.sent.find(({ op }) => op === 'subscribe')?.subscriptions as { channelId: number; id: number }[];
    const subscription = ids.find(({ channelId }) => channelId === 7);
    if (!subscription) throw new Error('Expected the static TF subscription');
    // ROS 2 Humble TFMessage CDR payloads from rclpy.serialization. Padding was zeroed.
    const bodyBase = 'AAEAAAEAAAAAAAAAAAAAAAUAAABib2R5AAAAAAUAAABiYXNlAAAAAAAAAAAAAAAAAADwPwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADwPw==';
    const cameraMap = 'AAEAAAEAAAAAAAAAAAAAAAwAAABjYW1lcmFfaW5pdAAEAAAAbWFwAAAAAAAAAAAAAADwPwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADwPw==';
    socket.server(tfFrame(subscription.id, bodyBase));
    expect(source.getLiveFrameStatus('body', 'base')).toBe('online');
    expect(source.getLiveFrameStatus('body', 'map')).toBe('unpublished');
    const first = source.getTopics();
    socket.server(tfFrame(subscription.id, cameraMap));
    expect(source.getLiveFrameStatus('body', 'map')).toBe('unavailable');
    expect(source.getLiveFrameStatus('camera_init', 'map')).toBe('online');
    expect(source.getSceneSnapshot().tfEdges).toHaveLength(2);
    expect(source.getTopics()).not.toBe(first);
    const called = onTopics.mock.calls.length;
    socket.server(tfFrame(subscription.id, bodyBase));
    expect(onTopics).toHaveBeenCalledTimes(called);
  } finally {
    remove();
    source.dispose();
  }
});

const simChannels: FoxgloveChannel[] = [
  { id: 1, topic: '/clock', schemaName: 'rosgraph_msgs/msg/Clock', encoding: 'cdr' },
  { id: 2, topic: '/tf', schemaName: 'tf2_msgs/msg/TFMessage', encoding: 'cdr' },
  { id: 3, topic: '/tf_static', schemaName: 'tf2_msgs/msg/TFMessage', encoding: 'cdr' },
  { id: 4, topic: '/fastlio2/world_cloud', schemaName: 'sensor_msgs/msg/PointCloud2', encoding: 'cdr' },
  { id: 5, topic: '/fastlio2/lio_path', schemaName: 'nav_msgs/msg/Path', encoding: 'cdr' },
  { id: 6, topic: '/fastlio2/body_cloud', schemaName: 'sensor_msgs/msg/PointCloud2', encoding: 'cdr' },
  { id: 7, topic: '/fastlio2/lio_odom', schemaName: 'nav_msgs/msg/Odometry', encoding: 'cdr' },
];
const simPath = '/fastlio2/lio_path';
const simWorldCloud = '/fastlio2/world_cloud';

class RosFrame {
  private readonly buffer: ArrayBuffer;
  private readonly wire: DataView;
  private readonly cdr: DataView;
  private offset = 4;

  constructor(subscriptionId: number, capacity = 256) {
    this.buffer = new ArrayBuffer(13 + capacity);
    this.wire = new DataView(this.buffer);
    this.cdr = new DataView(this.buffer, 13);
    this.wire.setUint8(0, 1);
    this.wire.setUint32(1, subscriptionId, true);
    this.cdr.setUint8(1, 1);
  }

  private take(size: number) {
    this.offset += (size - (this.offset - 4) % size) % size;
    const start = this.offset;
    this.offset += size;
    return start;
  }

  u8(value: number) { this.cdr.setUint8(this.take(1), value); }
  u32(value: number) { this.cdr.setUint32(this.take(4), value, true); }
  u64(value: bigint) { this.cdr.setBigUint64(this.take(8), value, true); }
  f32(value: number) { this.cdr.setFloat32(this.take(4), value, true); }
  f64(value: number) { this.cdr.setFloat64(this.take(8), value, true); }
  string(value: string) {
    this.u32(value.length + 1);
    for (const character of value) this.u8(character.charCodeAt(0));
    this.u8(0);
  }
  stamp(seconds: number) {
    const sec = Math.floor(seconds);
    this.u32(sec);
    this.u32(Math.round((seconds - sec) * 1e9));
  }
  header(frameId: string, seconds: number) { this.stamp(seconds); this.string(frameId); }
  pose(x: number, y: number, z: number) {
    for (const value of [x, y, z, 0, 0, 0, 1]) this.f64(value);
  }
  done(timestampNs = 0n) {
    this.wire.setBigUint64(5, timestampNs, true);
    return this.buffer.slice(0, 13 + this.offset);
  }
}

const goal = { frameId: 'map', x: 1.25, y: -2.5, z: 0.75 };
const goalGateway = { capabilities: ['time', 'clientPublish'], supportedEncodings: ['cdr'] };
const alignmentChannel: FoxgloveChannel = {
  id: 31, topic: '/localizer/alignment', encoding: 'cdr', schemaName: 'localizer_interfaces/msg/Alignment',
};
const goalChannels: FoxgloveChannel[] = [
  { id: 32, topic: '/tf_static', encoding: 'cdr', schemaName: 'tf2_msgs/msg/TFMessage' },
  { id: 33, topic: '/tf', encoding: 'cdr', schemaName: 'tf2_msgs/msg/TFMessage' },
  { id: 34, topic: '/pct_path', encoding: 'cdr', schemaName: 'nav_msgs/msg/Path' },
];

function a2wGoalReplay() {
  const socket = new ReplaySocket();
  const source = new LiveRobotDataSource({
    socketFactory: () => socket,
  });
  function frame(channelId: number) {
    const subscription = socket.subscriptions().reverse().find(({ channelId: id }) => id === channelId);
    if (!subscription) throw new Error(`No subscription for channel ${channelId}`);
    return new RosFrame(subscription.id);
  }
  return {
    source, socket,
    open(localizerMode = false, capabilities = goalGateway) {
      source.connect('unitree-a2w');
      socket.announce(localizerMode ? [...goalChannels, alignmentChannel] : goalChannels, capabilities);
    },
    alignment(seconds: number, state = 4, generation = 1n, sequence = 1n) {
      const message = frame(alignmentChannel.id);
      message.string('session'); message.string('map');
      message.u64(generation); message.u64(1n); message.u64(sequence); message.u8(state);
      message.stamp(seconds); message.stamp(0); message.stamp(8); message.stamp(8);
      message.header('camera_init', seconds); message.string('map'); message.pose(0, 0, 0);
      socket.server(message.done(30_000_000_000n));
    },
    tf(parent: string, child: string, timestampNs: bigint, isStatic = false) {
      const message = frame(isStatic ? 32 : 33);
      message.u32(1); message.header(parent, 3); message.string(child); message.pose(0, 0, 0);
      socket.server(message.done(timestampNs));
    },
    serverTime(timestampNs: bigint) {
      const packet = new ArrayBuffer(9);
      const view = new DataView(packet);
      view.setUint8(0, 2);
      view.setBigUint64(1, timestampNs, true);
      socket.server(packet);
    },
    path(timestampNs: bigint) {
      const message = frame(34);
      message.header('map', 3); message.u32(0);
      socket.server(message.done(timestampNs));
    },
  };
}

it('publishes exactly one framed PointStamped from the A2W alignment clock and notifies on cooldown', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
  const { source, socket, open, alignment } = a2wGoalReplay();
  try {
    open(true);
    expect(source.getConnectionMessage()).toBe('A2W · foxglove.sdk.v1');
    alignment(12.125);
    vi.advanceTimersByTime(250);
    expect(source.getGoalPublishAvailability()).toEqual({
      ready: true, gatewaySupported: true, topic: '/clicked_point', frameId: 'map',
    });
    const onGoalState = vi.fn(() => source.getGoalPublishAvailability().blockReason);
    source.subscribeTopics(onGoalState);
    expect(source.publishNavGoal(goal)).toMatchObject({
      ok: true, goal, topic: '/clicked_point', rosStampNs: 12_375_000_000n,
      message: '已下发 /clicked_point，等待导航栈规划',
    });
    const announce = socket.sent.find(({ op }) => op === 'advertise');
    expect(announce).toEqual({ op: 'advertise', channels: [
      { id: 1, topic: '/clicked_point', encoding: 'cdr', schemaName: 'geometry_msgs/msg/PointStamped' },
    ] });
    expect(socket.published).toHaveLength(1);
    const [frame] = socket.published;
    expect(frame.slice(0, 5)).toEqual(Uint8Array.of(1, 1, 0, 0, 0));
    const reader = new CdrReader(frame.subarray(5));
    expect(reader.header()).toEqual({ frame_id: 'map', stamp: { sec: 12, nanosec: 375_000_000 } });
    expect([reader.f64(), reader.f64(), reader.f64()]).toEqual([goal.x, goal.y, goal.z]);
    expect(reader.remaining).toBe(0);
    expect(onGoalState).toHaveLastReturnedWith('cooldown');
    expect(source.getGoalPublishAvailability()).toMatchObject({ blockReason: 'cooldown', cooldownRemainingMs: 500 });
    expect(source.publishNavGoal(goal)).toMatchObject({ ok: false, blockReason: 'cooldown' });
    expect(socket.published).toHaveLength(1);
    vi.advanceTimersByTime(500);
    expect(onGoalState).toHaveLastReturnedWith(undefined);
    expect(source.getGoalPublishAvailability().ready).toBe(true);
  } finally {
    source.dispose();
    vi.useRealTimers();
  }
});

it('requires valid localizer alignment even when map TF and server time are already available', () => {
  const { source, socket, open, alignment, tf, serverTime } = a2wGoalReplay();
  try {
    expect(source.publishNavGoal(goal)).toMatchObject({ ok: false, blockReason: 'disconnected' });
    open(true);
    tf('camera_init', 'map', 0n, true);
    serverTime(12_000_000_000n);
    expect(source.publishNavGoal(goal)).toMatchObject({ ok: false, blockReason: 'waiting_alignment' });
    alignment(12, 3);
    expect(source.publishNavGoal(goal)).toMatchObject({ ok: false, blockReason: 'waiting_alignment' });
    expect(socket.published).toEqual([]);
  } finally {
    source.dispose();
  }
});

it('requires map TF in static mode and timestamps goals from the dynamic Foxglove envelope', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
  const { source, open, tf } = a2wGoalReplay();
  try {
    open();
    tf('camera_init', 'body', 11_500_000_000n);
    expect(source.publishNavGoal(goal)).toMatchObject({ ok: false, blockReason: 'missing_map_frame' });
    tf('camera_init', 'map', 0n, true);
    vi.advanceTimersByTime(100);
    expect(source.publishNavGoal(goal)).toMatchObject({ ok: true, rosStampNs: 11_600_000_000n });
  } finally {
    source.dispose();
    vi.useRealTimers();
  }
});

it('requires a recent ROS clock sample and ignores latched data and browser wall time', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] });
  const { source, socket, open, tf, path, serverTime } = a2wGoalReplay();
  try {
    vi.setSystemTime(new Date('2026-12-10T10:00:00Z'));
    source.setLayerTopics(['/pct_path']);
    open();
    tf('camera_init', 'map', 15_000_000_000n, true);
    path(15_000_000_000n);
    tf('camera_init', 'body', 0n);
    serverTime(0n);
    serverTime(0xffff_ffff_ffff_ffffn);
    expect(source.publishNavGoal(goal)).toMatchObject({ ok: false, blockReason: 'waiting_clock' });
    serverTime(15_000_000_000n);
    expect(source.getGoalPublishAvailability().ready).toBe(true);
    vi.advanceTimersByTime(2501);
    expect(source.publishNavGoal(goal)).toMatchObject({ ok: false, blockReason: 'waiting_clock' });
    expect(socket.published).toEqual([]);
  } finally {
    source.dispose();
    vi.useRealTimers();
  }
});

it.each([
  { x: 500.1 }, { y: -500.1 }, { z: 100.1 }, { x: NaN }, { y: Infinity }, { frameId: 'camera_init' },
])('rejects invalid A2W goal coordinates %#', (invalid) => {
  const { source, socket, open, alignment } = a2wGoalReplay();
  try {
    open(true);
    alignment(12);
    expect(source.publishNavGoal({ ...goal, ...invalid })).toMatchObject({ ok: false, blockReason: 'invalid_coordinates' });
    expect(socket.sent.some(({ op }) => op === 'advertise')).toBe(false);
  } finally {
    source.dispose();
  }
});

it('reanchors on a ROS rewind during localization and clears the goal clock and cooldown on reconnect', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
  const { source, open, alignment, serverTime } = a2wGoalReplay();
  try {
    open(true);
    alignment(12);
    vi.advanceTimersByTime(100);
    serverTime(12_050_000_000n);
    expect(source.publishNavGoal(goal)).toMatchObject({ ok: true, rosStampNs: 12_100_000_000n });
    vi.advanceTimersByTime(500);
    serverTime(2_000_000_000n);
    expect(source.publishNavGoal(goal)).toMatchObject({ ok: true, rosStampNs: 2_000_000_000n });
    open(true);
    expect(source.publishNavGoal(goal)).toMatchObject({ ok: false, blockReason: 'waiting_alignment' });
    alignment(3);
    expect(source.publishNavGoal(goal)).toMatchObject({ ok: true, rosStampNs: 3_000_000_000n });
  } finally {
    source.dispose();
    vi.useRealTimers();
  }
});

it('can retry an A2W goal immediately after a failed wire send', () => {
  const { source, socket, open, alignment } = a2wGoalReplay();
  try {
    open(true);
    alignment(12);
    const send = socket.send.bind(socket);
    vi.spyOn(socket, 'send').mockImplementation((message) => {
      if (typeof message !== 'string') throw new Error('socket send failed');
      send(message);
    });
    expect(source.publishNavGoal(goal)).toMatchObject({ ok: false, blockReason: 'send_failed' });
    expect(source.getGoalPublishAvailability().ready).toBe(true);
    vi.mocked(socket.send).mockRestore();
    expect(source.publishNavGoal(goal).ok).toBe(true);
    expect(socket.sent.filter(({ op }) => op === 'advertise')).toHaveLength(1);
    expect(socket.published).toHaveLength(1);
  } finally {
    source.dispose();
  }
});

it('keeps an older A2W gateway connected without clientPublish and blocks goal/teleop writes', () => {
  const { source, socket } = a2wGoalReplay();
  try {
    source.connect('unitree-a2w');
    socket.announce();
    expect(source.getStatus()).toBe('connected');
    expect(source.getConnectionMessage()).toBe('A2W · foxglove.sdk.v1');
    expect(source.teleop?.getSnapshot().available).toBe(false);
    expect(source.getGoalPublishAvailability()).toMatchObject({
      ready: false, gatewaySupported: false, blockReason: 'unsupported_gateway',
    });
    expect(source.publishNavGoal(goal)).toMatchObject({ ok: false, blockReason: 'unsupported_gateway' });
  } finally {
    source.dispose();
  }
});

it('accepts a write-enabled single bridge on the A2W endpoint directly', () => {
  const { source, socket } = a2wGoalReplay();
  try {
    source.connect('unitree-a2w');
    socket.announce([], goalGateway);
    expect(source.getStatus()).toBe('connected');
    expect(socket.published).toEqual([]);
  } finally {
    source.dispose();
  }
});

it('subscribes to actual A2W feedback on demand and clears the last value on silence', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
  const socket = new ReplaySocket();
  const source = new LiveRobotDataSource({ socketFactory: () => socket });
  try {
    source.connect('unitree-a2w');
    socket.announce([{ id: 70, topic: '/a2/telemetry/velocity', schemaName: 'geometry_msgs/msg/TwistStamped', encoding: 'cdr' }]);
    expect(socket.subscriptions()).toEqual([]);
    const onTelemetry = vi.fn();
    const stop = source.subscribeTelemetry(onTelemetry);
    const [sub] = socket.subscriptions();
    expect(sub.channelId).toBe(70);
    const frame = new RosFrame(sub.id);
    frame.header('base', 10);
    for (const value of [0.2, -0.1, 0, 0, 0, 0.3]) frame.f64(value);
    socket.server(frame.done());
    expect(onTelemetry).toHaveBeenLastCalledWith(expect.objectContaining({
      velocity: { status: 'active', frameId: 'base', twist: { vx: 0.2, vy: -0.1, wz: 0.3 } },
    }));
    vi.advanceTimersByTime(500);
    expect(onTelemetry).toHaveBeenLastCalledWith(expect.objectContaining({ velocity: { status: 'stale' } }));
    stop();
    expect(socket.sent.at(-1)).toEqual({ op: 'unsubscribe', subscriptionIds: [sub.id] });
  } finally {
    source.dispose();
    vi.useRealTimers();
  }
});

it('applies the original velocity deadline on reopening a panel while the inspector retains the stream', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
  const socket = new ReplaySocket();
  const source = new LiveRobotDataSource({ socketFactory: () => socket });
  try {
    source.connect('unitree-a2w');
    socket.announce([{ id: 70, topic: '/a2/telemetry/velocity', schemaName: 'geometry_msgs/msg/TwistStamped', encoding: 'cdr' }]);
    source.subscribeTopicMessage('/a2/telemetry/velocity', () => {});
    const closePanel = source.subscribeTelemetry(() => {});
    const frame = new RosFrame(socket.subscriptions()[0].id);
    frame.header('base', 10);
    for (const value of [0.2, 0, 0, 0, 0, 0]) frame.f64(value);
    socket.server(frame.done());
    closePanel();
    vi.advanceTimersByTime(490);
    const onTelemetry = vi.fn();
    source.subscribeTelemetry(onTelemetry);
    expect(onTelemetry).toHaveBeenLastCalledWith(expect.objectContaining({
      velocity: expect.objectContaining({ status: 'active' }),
    }));
    vi.advanceTimersByTime(10);
    expect(onTelemetry).toHaveBeenLastCalledWith(expect.objectContaining({ velocity: { status: 'stale' } }));
  } finally {
    source.dispose();
    vi.useRealTimers();
  }
});

it('uses the static map alignment inverse and expires the pose without new TF frames', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
  const socket = new ReplaySocket();
  const source = new LiveRobotDataSource({ socketFactory: () => socket });
  try {
    source.connect('unitree-a2w');
    socket.announce([
      { id: 71, topic: '/tf_static', schemaName: 'tf2_msgs/msg/TFMessage', encoding: 'cdr' },
      { id: 72, topic: '/tf', schemaName: 'tf2_msgs/msg/TFMessage', encoding: 'cdr' },
    ]);
    const sendTf = (channelId: number, parent: string, child: string, x: number) => {
      const sub = socket.subscriptions().find((item) => item.channelId === channelId)!;
      const frame = new RosFrame(sub.id);
      frame.u32(1); frame.header(parent, 10); frame.string(child); frame.pose(x, 0, 0);
      socket.server(frame.done());
    };
    const onTelemetry = vi.fn();
    source.subscribeTelemetry(onTelemetry);
    sendTf(71, 'camera_init', 'map', 1);
    sendTf(71, 'body', 'base', -0.3);
    sendTf(72, 'camera_init', 'body', 5);
    vi.advanceTimersByTime(100);
    expect(onTelemetry).toHaveBeenLastCalledWith(expect.objectContaining({
      mapPose: { status: 'ok', pose: { frameId: 'map', childFrameId: 'base', x: 3.7, y: 0, z: 0, yawRad: 0 } },
    }));
    vi.advanceTimersByTime(1000);
    expect(onTelemetry).toHaveBeenLastCalledWith(expect.objectContaining({
      mapPose: expect.objectContaining({ status: 'unavailable', fallbackPose: null }),
    }));
  } finally {
    source.dispose();
    vi.useRealTimers();
  }
});

it('queries and updates A2W planner parameters over Foxglove and cancels a pending request on disconnect', async () => {
  const socket = new ReplaySocket();
  const key = '/scan_planner_node.grid_map.double_cylinder_radius';
  const boolKey = '/scan_velocity_adapter.use_goal_z';
  const source = new LiveRobotDataSource({ socketFactory: () => socket });
  try {
    source.connect('unitree-a2w');
    socket.announce(undefined, { capabilities: ['time', 'clientPublish', 'parameters', 'parametersSubscribe'], supportedEncodings: ['cdr'] });

    const queryPromise = source.queryParameters('scan');
    const getFrame = socket.sent.find((frame): frame is { op: string; id: string } =>
      typeof frame === 'object' && frame !== null && 'op' in frame && frame.op === 'getParameters');
    expect(getFrame).toBeDefined();
    socket.server({
      op: 'parameterValues',
      id: getFrame!.id,
      parameters: [{ name: key, value: 0.22, type: 'float64' }],
    });
    await expect(queryPromise).resolves.toEqual({
      values: { [key]: 0.22 },
      unavailableNodes: { '/scan_velocity_adapter': 'not_ready' },
    });

    const setPromise = source.setParameters('scan', { [key]: 0.3, [boolKey]: true });
    const setFrame = socket.sent.find((frame): frame is { op: string; id: string; parameters: unknown[] } =>
      typeof frame === 'object' && frame !== null && 'op' in frame && frame.op === 'setParameters');
    expect(setFrame?.parameters).toEqual([
      { name: key, value: 0.3, type: 'float64' },
      { name: boolKey, value: true },
    ]);
    socket.server({
      op: 'parameterValues',
      id: setFrame!.id,
      parameters: [
        { name: key, value: 0.3, type: 'float64' },
        { name: boolKey, value: true },
      ],
    });
    await vi.waitFor(() => {
      const gets = socket.sent.filter((frame): frame is { op: string; id: string } =>
        typeof frame === 'object' && frame !== null && 'op' in frame && frame.op === 'getParameters');
      expect(gets.length).toBeGreaterThanOrEqual(2);
    });
    const refreshGet = socket.sent.filter((frame): frame is { op: string; id: string } =>
      typeof frame === 'object' && frame !== null && 'op' in frame && frame.op === 'getParameters').at(-1)!;
    socket.server({
      op: 'parameterValues',
      id: refreshGet.id,
      parameters: [
        { name: key, value: 0.3, type: 'float64' },
        { name: boolKey, value: true },
      ],
    });
    await expect(setPromise).resolves.toMatchObject({
      appliedKeys: [key, boolKey],
      rejectedKeys: [],
      values: { [key]: 0.3, [boolKey]: true },
    });

    const pending = source.queryParameters('pct');
    source.disconnect();
    await expect(pending).rejects.toThrow('参数通道已断开');
  } finally {
    source.dispose();
  }
});

function simulationReplay() {
  const socket = new ReplaySocket();
  const factory = vi.fn(() => socket);
  const fetcher = vi.fn<typeof fetch>();
  const source = new LiveRobotDataSource({ profile: 'go2_sim', socketFactory: factory, fetcher });
  function subscriptionId(channelId: number) {
    const subscription = socket.subscriptions().reverse().find((candidate) => candidate.channelId === channelId);
    if (!subscription) throw new Error(`No subscription for channel ${channelId}`);
    return subscription.id;
  }
  function frame(channelId: number, capacity?: number) {
    return new RosFrame(subscriptionId(channelId), capacity);
  }
  return {
    socket, source, factory, fetcher,
    oversizedPath() {
      const packet = new ArrayBuffer(49 * 1024 * 1024);
      const header = new DataView(packet);
      header.setUint8(0, 1);
      header.setUint32(1, subscriptionId(5), true);
      socket.server(packet);
    },
    clock(seconds: number) {
      const message = frame(1);
      message.stamp(seconds);
      socket.server(message.done());
    },
    grid(channelId: number, seconds: number) {
      const message = frame(channelId);
      message.header('map', seconds); message.stamp(seconds); message.f32(0.5);
      message.u32(2); message.u32(1); message.pose(1, 2, 0);
      message.u32(2); message.u8(0); message.u8(100);
      socket.server(message.done());
    },
    tf(parent: string, child: string, seconds: number, x: number, isStatic = false) {
      const message = frame(isStatic ? 3 : 2);
      message.u32(1); message.header(parent, seconds); message.string(child); message.pose(x, 0, 0);
      socket.server(message.done());
    },
    path(poses: readonly [seconds: number, x: number][], headerStamp = 0) {
      const message = frame(5, 32 + poses.length * 80);
      message.header('lidar', headerStamp);
      message.u32(poses.length);
      for (const [seconds, x] of poses) {
        message.header('lidar', seconds);
        message.pose(x, x + 1, x + 2);
      }
      socket.server(message.done());
    },
    cloud(seconds: number, x: number, body = false) {
      const message = frame(body ? 6 : 4);
      message.header(body ? 'body' : 'lidar', seconds);
      message.u32(1); message.u32(1); message.u32(3);
      for (const [index, field] of ['x', 'y', 'z'].entries()) {
        message.string(field); message.u32(index * 4); message.u8(7); message.u32(1);
      }
      message.u8(0);
      message.u32(12); message.u32(12); message.u32(12);
      message.f32(x); message.f32(2); message.f32(3);
      message.u8(1);
      socket.server(message.done());
    },
  };
}

it('discovers new Go2 ROS channels and prefers the configured type for duplicate topic names', () => {
  const { source, socket, factory, fetcher } = simulationReplay();
  try {
    source.setLayerTopics([simWorldCloud, simPath, 'asset://pcd']);
    expect(source.connect('unitree-a2w')).toBe(false);
    expect(source.connect('go2-sim')).toBe(true);
    expect(factory).toHaveBeenCalledWith(expect.stringMatching(/\/api\/go2-sim\/ws$/), expect.any(Array));
    socket.announce([
      { id: 10, topic: '/pct_path', schemaName: 'nav_msgs/msg/Path', encoding: 'cdr' },
      { id: 11, topic: simWorldCloud, schemaName: 'nav_msgs/msg/Path', encoding: 'cdr' },
      ...simChannels,
    ]);
    expect(source.getActiveDevice()?.name).toBe('Go2 / Go2w 仿真');
    expect(source.getConnectionMessage()).toContain('仿真');
    expect(socket.subscriptions().map(({ channelId }) => channelId)).toEqual([1, 2, 3, 4, 5]);
    expect(source.getTopics().find(({ name }) => name === simWorldCloud)).toMatchObject({ note: '等待仿真数据' });
    expect(source.getTopics().find(({ name }) => name === '/pct_path')).toMatchObject({ messageType: 'nav_msgs/msg/Path' });
    const remove = source.subscribeTopicMessage('/pct_path', () => {});
    expect(socket.subscriptions().at(-1)?.channelId).toBe(10);
    remove();
    expect(socket.sent.at(-1)?.op).toBe('unsubscribe');
    source.reloadMap();
    expect(fetcher).not.toHaveBeenCalled();
  } finally {
    source.dispose();
  }
});

it('allows inspecting a mismatched preset topic while keeping the scene layer empty', () => {
  const { source, socket } = simulationReplay();
  try {
    source.setLayerTopics([simWorldCloud]);
    source.connect('go2-sim');
    socket.announce([{
      id: 12, topic: simWorldCloud, schemaName: 'std_msgs/msg/String', encoding: 'cdr',
      schemaEncoding: 'ros2msg', schema: 'string data',
    }]);
    expect(source.getTopics().find(({ name }) => name === simWorldCloud)).toMatchObject({
      status: 'type_mismatch', advertised: true,
    });
    expect(socket.subscriptions()).toEqual([]);
    source.subscribeTopicMessage(simWorldCloud, () => {});
    const message = new RosFrame(socket.subscriptions()[0].id);
    message.string('unexpected publisher type');
    socket.server(message.done());
    expect(source.getLatestTopicMessage(simWorldCloud)).toEqual({ data: 'unexpected publisher type' });
    expect(source.getSceneSnapshot().pointClouds[simWorldCloud]).toBeUndefined();
  } finally {
    source.dispose();
  }
});

it('keeps the A2W marker inspector readable for Marker types outside its local path display', () => {
  const socket = new ReplaySocket();
  const source = new LiveRobotDataSource({ socketFactory: () => socket });
  const topic = '/local_planner/optimal_path';
  try {
    source.connect('unitree-a2w');
    socket.announce();
    source.subscribeTopicMessage(topic, () => {});
    const id = socket.subscriptions().find(({ channelId }) => channelId === 9)?.id;
    expect(id).toBeDefined();
    const message = new RosFrame(id!);
    message.header('camera_init', 12);
    message.string('planner'); message.u32(3); message.u32(7); message.u32(0);
    socket.server(message.done());
    expect(source.getLatestTopicMessage(topic)).toMatchObject({ namespace: 'planner', id: 3, type: 7 });
    expect(source.getSceneSnapshot().paths[topic]).toBeUndefined();
  } finally {
    source.dispose();
  }
});

it('opens an explicit generic gateway and decodes discovered ROS 2 schemas on demand', () => {
  const socket = new ReplaySocket();
  const factory = vi.fn(() => socket);
  const source = new LiveRobotDataSource({
    profile: 'generic', url: 'wss://robot.example/ros', deviceName: 'Test robot', domainId: 42, socketFactory: factory,
  });
  try {
    expect(source.connect(source.listDevices()[0].id)).toBe(true);
    expect(factory).toHaveBeenCalledWith('wss://robot.example/ros', expect.any(Array));
    socket.announce([{
      id: 14, topic: '/diagnostic_sample', schemaName: 'robot_msgs/msg/DiagnosticSample',
      encoding: 'cdr', schemaEncoding: 'ros2msg', schema: [
        'robot_msgs/Stats stats', 'uint8[] data', 'bool healthy', '===', 'MSG: robot_msgs/Stats',
        'uint64 total_count', 'string label',
      ].join('\n'),
    }, {
      id: 15, topic: '/opaque', schemaName: 'robot_msgs/msg/Opaque', encoding: 'cdr', schemaEncoding: 'ros2idl',
      schema: 'module robot_msgs {};',
    }]);
    expect(source.getActiveDevice()).toMatchObject({ name: 'Test robot', domainId: 42, capabilities: { canTeleop: false } });
    expect(source.getTopics().map(({ name }) => name)).toEqual(['/diagnostic_sample', '/opaque']);
    expect(socket.subscriptions()).toEqual([]);
    const remove = source.subscribeTopicMessage('/diagnostic_sample', () => {});
    const message = new RosFrame(socket.subscriptions()[0].id);
    message.u64(9_007_199_254_740_993n);
    message.string('front lidar');
    message.u32(64);
    for (let i = 0; i < 64; i++) message.u8(i);
    message.u8(1);
    socket.server(message.done());
    expect(source.getLatestTopicMessage('/diagnostic_sample')).toMatchObject({
      stats: { total_count: '9007199254740993', label: 'front lidar' },
      data: { count: 64 }, healthy: true,
    });
    remove();
    expect(socket.sent.at(-1)?.op).toBe('unsubscribe');
    source.subscribeTopicMessage('/opaque', () => {});
    const opaque = new RosFrame(socket.subscriptions().at(-1)!.id);
    opaque.u32(12);
    socket.server(opaque.done());
    expect(source.getLatestTopicMessage('/opaque')).toMatchObject({
      message_type: 'robot_msgs/msg/Opaque', encoding: 'cdr', payload_bytes: 8,
    });
    expect(source.getTopics().find(({ name }) => name === '/opaque')).toMatchObject({
      status: 'active', note: expect.stringContaining('ros2idl'),
    });
  } finally {
    source.dispose();
  }
});

it('decodes PGO MarkerArray using ROS marker IDs, actions, frame and simulation lifetime', () => {
  const { source, socket, clock } = simulationReplay();
  const topic = '/pgo/loop_markers';
  const now = vi.spyOn(performance, 'now').mockReturnValue(100);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  function replayMarkers(markers: {
    ns: string; id: number; shape: number; action?: number; lifetime?: number; frameLocked?: boolean;
  }[]) {
    const id = socket.subscriptions().find(({ channelId }) => channelId === 20)?.id;
    expect(id).toBeDefined();
    const frame = new RosFrame(id!, 2_048);
    frame.u32(markers.length);
    for (const { ns, id, shape, action = 0, lifetime = 0, frameLocked = false } of markers) {
      frame.header(action === 0 ? 'map' : '', 12);
      frame.string(ns); frame.u32(id); frame.u32(shape); frame.u32(action);
      frame.pose(1, 2, 3);
      for (const scale of [0.5, 0.75, 1]) frame.f64(scale);
      for (const channel of [0.25, 0.5, 0.75, 1]) frame.f32(channel);
      frame.stamp(lifetime); frame.u8(frameLocked ? 1 : 0);
      frame.u32(action === 0 ? 2 : 0);
      if (action === 0) for (const coordinate of [0, 0, 0, 4, 5, 6]) frame.f64(coordinate);
      frame.u32(0); // per-vertex colors
      frame.string(''); frame.string(''); frame.u8(0);
    }
    socket.server(frame.done());
  }
  try {
    source.setLayerTopics([topic]);
    source.connect('go2-sim');
    socket.announce([...simChannels, { id: 20, topic, encoding: 'cdr', schemaName: 'visualization_msgs/msg/MarkerArray' }]);
    clock(12);
    replayMarkers([
      { ns: 'pgo_nodes', id: 0, shape: 7, lifetime: 1 },
      { ns: 'pgo_edges', id: 1, shape: 5, frameLocked: true },
    ]);
    const first = source.getSceneSnapshot().markers?.[topic];
    expect(first).toEqual([
      {
        id: 'pgo_nodes/0', frameId: 'map', stampNs: 12_000_000_000n, shape: 'sphere_list',
        points: [[1, 2, 3], [5, 7, 9]], color: [0.25, 0.5, 0.75, 1], scale: [0.5, 0.75, 1],
      },
      expect.objectContaining({
        id: 'pgo_edges/1', frameId: 'map', stampNs: 12_000_000_000n, shape: 'line_list',
        points: [[1, 2, 3], [5, 7, 9]], frameLocked: true,
      }),
    ]);
    expect(source.getSceneSnapshot().markers?.[topic]).toBe(first);
    clock(13);
    expect(source.getSceneSnapshot().markers?.[topic]).toHaveLength(1);
    now.mockReturnValue(10_000);
    vi.advanceTimersByTime(10_000);
    expect(source.getTopics().find(({ name }) => name === topic)?.status).toBe('active');
    clock(12);
    replayMarkers([{ ns: 'pgo_nodes', id: 0, shape: 7 }, { ns: 'pgo_edges', id: 1, shape: 5 }]);
    replayMarkers([{ ns: 'pgo_edges', id: 1, shape: 5, action: 2 }]);
    expect(source.getSceneSnapshot().markers?.[topic]?.map(({ id }) => id)).toEqual(['pgo_nodes/0']);
    replayMarkers([{ ns: '', id: 0, shape: 0, action: 3 }]);
    expect(source.getSceneSnapshot().markers?.[topic]).toEqual([]);
  } finally {
    source.dispose();
    vi.useRealTimers();
    now.mockRestore();
  }
});

it('replays an rclpy MarkerArray containing the extended texture and mesh fields', () => {
  const { source, socket, clock } = simulationReplay();
  const topic = '/pgo/loop_markers';
  try {
    source.setLayerTopics([topic]);
    source.connect('go2-sim');
    socket.announce([...simChannels, {
      id: 20, topic, encoding: 'cdr', schemaName: 'visualization_msgs/msg/MarkerArray', schemaEncoding: 'ros2msg',
      schema: 'Marker[] markers\n===\nMSG: visualization_msgs/Marker\nstring texture_resource\nMeshFile mesh_file\n',
    }]);
    clock(12);
    const id = socket.subscriptions().find(({ channelId }) => channelId === 20)?.id;
    expect(id).toBeDefined();
    // rclpy.serialization.serialize_message with the installed ROS 2 visualization_msgs interfaces.
    const cdr =
      'AAEAAAIAAAAMAAAAAAAAAAQAAABtYXAACgAAAHBnb19ub2RlcwAAAAAAAAAHAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
      'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAPA/MzMzMzMz0z8zMzMzMzPTPzMzMzMzM9M/AACAP83MTD8AAAAAAACAPwAAAAAAAAAAAHsAAAIAAAAAAAAA' +
      'AADwPwAAAAAAAABAAAAAAAAACEAAAAAAAAAQQAAAAAAAABRAAAAAAAAAGEAAAAAAAQAAAAB7AAAAAAAAAAAAAAEAAAAAewAAAQAAAAB7AAAAAAAA' +
      'AAAAAAEAAAAAewAAAQAAAAB7AAABAAAAAHsAAAAAAAAAewAADAAAAAAAAAAEAAAAbWFwAAoAAABwZ29fZWRnZXMAAAABAAAABQAAAAAAAAAAAAAA' +
      'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADwP5qZmZmZmbk/AAAAAAAAAAAAAAAAAAAAAAAAAADNzEw/' +
      'AAAAAAAAgD8AAAAAAAAAAAB7AAACAAAAAAAAAAAA8D8AAAAAAAAAQAAAAAAAAAhAAAAAAAAAEEAAAAAAAAAUQAAAAAAAABhAAAAAAAEAAAAAewAA' +
      'AAAAAAAAAAABAAAAAHsAAAEAAAAAewAAAAAAAAAAAAABAAAAAHsAAAEAAAAAewAAAQAAAAB7AAAAAAAAAA==';
    socket.server(tfFrame(id!, cdr));
    expect(source.getSceneSnapshot().markers?.[topic]).toMatchObject([
      { id: 'pgo_nodes/0', shape: 'sphere_list', points: [[1, 2, 3], [4, 5, 6]] },
      { id: 'pgo_edges/1', shape: 'line_list', points: [[1, 2, 3], [4, 5, 6]] },
    ]);
  } finally {
    source.dispose();
  }
});

it('populates editable LaserScan and OccupancyGrid layers from discovered CDR channels', () => {
  const { source, socket, clock } = simulationReplay();
  try {
    source.setLayerTopics(['/laser_scan', '/world_map']);
    source.connect('go2-sim');
    socket.announce([...simChannels,
      { id: 21, topic: '/laser_scan', encoding: 'cdr', schemaName: 'sensor_msgs/msg/LaserScan' },
      { id: 22, topic: '/world_map', encoding: 'cdr', schemaName: 'nav_msgs/msg/OccupancyGrid' },
    ]);
    clock(12);
    const scanId = socket.subscriptions().find(({ channelId }) => channelId === 21)?.id;
    const gridId = socket.subscriptions().find(({ channelId }) => channelId === 22)?.id;
    expect([scanId, gridId]).not.toContain(undefined);
    const scan = new RosFrame(scanId!);
    scan.header('lidar', 12);
    for (const value of [0, Math.PI, Math.PI / 2, 0, 0.1, 0.25, 10]) scan.f32(value);
    scan.u32(3);
    for (const value of [2, 1, Infinity]) scan.f32(value);
    scan.u32(0);
    socket.server(scan.done());
    const grid = new RosFrame(gridId!);
    grid.header('map', 12); grid.stamp(12); grid.f32(0.5);
    grid.u32(2); grid.u32(2); grid.pose(1, 2, 0);
    grid.u32(4);
    for (const cell of [255, 0, 50, 100]) grid.u8(cell);
    socket.server(grid.done());
    const scene = source.getSceneSnapshot();
    expect(scene.pointClouds['/laser_scan']).toMatchObject({ frameId: 'lidar', stampNs: 12_000_000_000n, pointCount: 2 });
    const positions = Array.from(scene.pointClouds['/laser_scan'].positions);
    expect(positions[0]).toBeCloseTo(2);
    expect(positions[4]).toBeCloseTo(1);
    expect(scene.occupancyGrids['/world_map']).toMatchObject({
      frameId: 'map', resolution: 0.5, width: 2, height: 2, origin: { x: 1, y: 2, yawRad: 0 },
      data: new Int8Array([-1, 0, 50, 100]),
    });
  } finally {
    source.dispose();
  }
});

it('uses the latest PGO correction and timestamps the body cloud in the LIO frame', () => {
  const { source, socket, cloud, tf } = simulationReplay();
  try {
    source.setLayerTopics(['/fastlio2/body_cloud']);
    source.connect('go2-sim');
    socket.announce(simChannels);
    expect(source.getLiveFrameStatus('lidar', 'map')).toBe('unpublished');
    tf('lidar', 'body', 10, 1);
    tf('lidar', 'body', 10.2, 3);
    tf('map', 'lidar', 10.5, 5);
    cloud(10.1, 4, true);
    const frame = source.getSceneSnapshot().pointClouds['/fastlio2/body_cloud'];
    expect(frame).toMatchObject({ frameId: 'body', stampNs: 10_100_000_000n });
    expect(source.getLiveTransform('map', frame.frameId, frame.stampNs)?.translation).toEqual([7, 0, 0]);
    tf('map', 'lidar', 11, 8);
    expect(source.getLiveTransform('map', 'lidar')?.translation).toEqual([8, 0, 0]);
    expect(source.getLiveFrameStatus('lidar', 'map')).toBe('online');
  } finally {
    source.dispose();
  }
});

it('uses the last pose timestamp for zero-stamped Go2 paths and applies valid empty clears', () => {
  const { source, socket, path } = simulationReplay();
  try {
    source.setLayerTopics([simPath]);
    source.connect('go2-sim');
    socket.announce(simChannels);
    path([[10, 1], [11, 5]]);
    expect(source.getSceneSnapshot().paths[simPath]).toEqual({
      frameId: 'lidar', points: [[1, 2, 3], [5, 6, 7]], stampNs: 11_000_000_000n,
    });
    path([]);
    expect(source.getSceneSnapshot().paths[simPath].points).toEqual([]);
  } finally {
    source.dispose();
  }
});

it('retains the endpoints when the Go2 trajectory reaches its render budget', () => {
  const { source, socket, path } = simulationReplay();
  try {
    source.setLayerTopics([simPath]);
    source.connect('go2-sim');
    socket.announce(simChannels);
    path(Array.from({ length: 18_001 }, (_, index) => [index / 10, index]));
    const { points } = source.getSceneSnapshot().paths[simPath];
    expect(points).toHaveLength(9_001);
    expect(points.at(0)).toEqual([0, 1, 2]);
    expect(points.at(-1)).toEqual([18_000, 18_001, 18_002]);
  } finally {
    source.dispose();
  }
});

it('reports oversized Go2 packets on the affected topic and clears the notice on recovery', () => {
  const { source, socket, cloud, path, oversizedPath } = simulationReplay();
  try {
    source.setLayerTopics([simPath, simWorldCloud]);
    source.connect('go2-sim');
    socket.announce(simChannels);
    path([[10, 1]]);
    oversizedPath();
    expect(source.getTopics().find(({ name }) => name === simPath)).toMatchObject({
      status: 'no_data', note: expect.stringContaining('WebSocket 帧大小超过上限'),
    });
    cloud(10, 2);
    expect(source.getTopics().find(({ name }) => name === simWorldCloud)?.status).toBe('active');
    path([[11, 2]]);
    expect(source.getTopics().find(({ name }) => name === simPath)).toMatchObject({ status: 'active', note: undefined });
    expect(source.getSceneSnapshot().paths[simPath].points).toEqual([[2, 3, 4]]);
  } finally {
    source.dispose();
  }
});

it('clears the old Go2 epoch and rejects late scans, dynamic TF and path frames after /clock rewinds', () => {
  const { source, socket, cloud, path, tf, clock } = simulationReplay();
  try {
    source.setLayerTopics([simWorldCloud, simPath]);
    source.connect('go2-sim');
    socket.announce(simChannels);
    tf('body', 'sensor', 0, 2, true);
    clock(10);
    tf('lidar', 'body', 9.9, 1);
    cloud(9.9, 1);
    path([[9.8, 1], [9.9, 2]]);
    expect(source.getSceneSnapshot().pointClouds[simWorldCloud].positions[0]).toBe(1);
    expect(source.getSceneSnapshot().paths[simPath].points).toHaveLength(2);
    const oldEpoch = source.getLiveSceneEpoch();

    clock(1);
    expect(source.getLiveSceneEpoch()).toBeGreaterThan(oldEpoch);
    expect(source.getSceneSnapshot()).toMatchObject({ paths: {}, pointClouds: {} });
    expect(source.getLiveTransform('body', 'sensor')?.translation).toEqual([2, 0, 0]);
    tf('lidar', 'body', 9.9, 1);
    cloud(9.9, 1);
    path([[9.8, 1], [9.9, 2]]);
    expect(source.getSceneSnapshot()).toMatchObject({ paths: {}, pointClouds: {} });
    expect(source.getLiveTransform('lidar', 'body')).toBeUndefined();

    clock(1.2);
    tf('lidar', 'body', 1.2, 6);
    cloud(1.2, 6);
    path([[9.8, 1], [9.9, 2], [1.1, 3], [1.2, 4]]);
    expect(source.getSceneSnapshot().pointClouds[simWorldCloud].positions[0]).toBe(6);
    expect(source.getSceneSnapshot().paths[simPath]).toMatchObject({
      stampNs: 1_200_000_000n, points: [[3, 4, 5], [4, 5, 6]],
    });
  } finally {
    source.dispose();
  }
});

it('keeps a once-published occupancy grid and its inspector sample across a ROS clock rewind', () => {
  const { source, socket, clock, grid } = simulationReplay();
  const now = vi.spyOn(performance, 'now').mockReturnValue(100);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    source.setLayerTopics(['/map']);
    source.connect('go2-sim');
    socket.announce([...simChannels, { id: 22, topic: '/map', encoding: 'cdr', schemaName: 'nav_msgs/msg/OccupancyGrid' }]);
    clock(12);
    grid(22, 12);
    const map = source.getSceneSnapshot().occupancyGrids['/map'];
    const sample = source.getLatestTopicMessage('/map');
    expect(map).toBeDefined();
    expect(sample).toBeTruthy();
    clock(1);
    expect(source.getSceneSnapshot().occupancyGrids['/map']).toBe(map);
    expect(source.getLatestTopicMessage('/map')).toBe(sample);
    expect(socket.subscriptions().filter(({ channelId }) => channelId === 22)).toHaveLength(1);
    now.mockReturnValue(10_000);
    vi.advanceTimersByTime(10_000);
    expect(source.getTopics().find(({ name }) => name === '/map')?.status).toBe('active');
  } finally {
    source.dispose();
    vi.useRealTimers();
    now.mockRestore();
  }
});

it('replays unchanged latched channels after replacing TF without restarting cloud subscriptions', () => {
  const { source, socket, grid } = simulationReplay();
  try {
    source.setLayerTopics(['/map', '/pgo/loop_markers', simWorldCloud]);
    source.connect('go2-sim');
    socket.announce([...simChannels,
      { id: 20, topic: '/pgo/loop_markers', encoding: 'cdr', schemaName: 'visualization_msgs/msg/MarkerArray' },
      { id: 22, topic: '/map', encoding: 'cdr', schemaName: 'nav_msgs/msg/OccupancyGrid' },
    ]);
    grid(22, 12);
    expect(source.getSceneSnapshot().occupancyGrids['/map']?.data).toEqual(new Int8Array([0, 100]));
    socket.server({ op: 'unadvertise', channelIds: [2] });
    socket.server({ op: 'advertise', channels: [
      { id: 23, topic: '/tf', encoding: 'cdr', schemaName: 'tf2_msgs/msg/TFMessage' },
    ] });

    const after = socket.subscriptions().map(({ channelId }) => channelId);
    expect(after.filter((id) => id === 4)).toHaveLength(1);
    expect(after.filter((id) => id === 3)).toHaveLength(2);
    expect(after.filter((id) => id === 22)).toHaveLength(2);
    expect(after.filter((id) => id === 20)).toHaveLength(2);
    expect(after).toContain(23);
    grid(22, 12);
    expect(source.getSceneSnapshot().occupancyGrids['/map']?.data).toEqual(new Int8Array([0, 100]));
  } finally {
    source.dispose();
  }
});

it('isolates bridge sessions and trims cumulative paths even when reconnect missed the rewind', () => {
  const { source, socket, clock, path, tf } = simulationReplay();
  vi.useFakeTimers();
  try {
    source.setLayerTopics([simPath]);
    source.connect('go2-sim');
    socket.announce(simChannels);
    clock(10);
    path([[10, 1]]);
    tf('body', 'sensor', 0, 2, true);
    const previousEpoch = source.getLiveSceneEpoch();
    socket.onclose?.(new CloseEvent('close', { code: 1006 }));
    expect(source.getStatus()).toBe('disconnected');
    expect(source.getLiveSceneEpoch()).toBeGreaterThan(previousEpoch);
    expect(source.getSceneSnapshot().paths).toEqual({});
    expect(source.getLiveTransform('body', 'sensor')).toBeUndefined();

    vi.advanceTimersByTime(1_000);
    socket.announce(simChannels);
    expect(source.getStatus()).toBe('connected');
    tf('body', 'sensor', 0, 2, true);
    expect(source.getLiveTransform('body', 'sensor')?.translation).toEqual([2, 0, 0]);
    clock(1);
    path([[10, 1]]);
    path([[10, 1], [1, 5]]);
    expect(source.getSceneSnapshot().paths[simPath].points).toEqual([[5, 6, 7]]);
  } finally {
    source.dispose();
    vi.useRealTimers();
  }
});

it('uses elapsed browser time to expire Go2 stream health while the ROS clock is paused', () => {
  const { source, socket, clock, path } = simulationReplay();
  const now = vi.spyOn(performance, 'now').mockReturnValue(100);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    source.setLayerTopics([simPath]);
    source.connect('go2-sim');
    socket.announce(simChannels);
    clock(10);
    path([[10, 1]]);
    expect(source.getTopics().find(({ name }) => name === simPath)?.status).toBe('active');
    now.mockReturnValue(10_000);
    vi.advanceTimersByTime(10_000);
    expect(source.getTopics().find(({ name }) => name === simPath)).toMatchObject({ status: 'no_data', note: '数据已过期' });
  } finally {
    source.dispose();
    vi.useRealTimers();
    now.mockRestore();
  }
});

it('supports Go2 simulation goal publishing and SCAN Planner parameter read/write via Foxglove', async () => {
  const { source, socket, clock, tf } = simulationReplay();
  try {
    source.connect('go2-sim');
    socket.announce(simChannels, { capabilities: ['time', 'clientPublish', 'parameters'], supportedEncodings: ['cdr'] });

    expect(source.getGoalPublishAvailability()).toMatchObject({
      ready: false,
      gatewaySupported: true,
      blockReason: 'missing_map_frame',
    });

    tf('map', 'body', 1, 2);
    expect(source.getGoalPublishAvailability()).toMatchObject({
      ready: false,
      blockReason: 'waiting_clock',
    });

    clock(12);
    expect(source.getGoalPublishAvailability()).toMatchObject({
      ready: true,
      frameId: 'map',
      topic: '/clicked_point',
    });
    expect(source.getTelemetrySnapshot().mapPose).toMatchObject({
      status: 'ok',
      pose: { x: 2, y: 0, z: 0, frameId: 'map', childFrameId: 'body' },
    });

    const receipt = source.publishNavGoal({ x: 3.5, y: -1.2, z: 0.1, frameId: 'map' });
    expect(receipt).toMatchObject({ ok: true, topic: '/clicked_point' });

    const queryPromise = source.queryParameters('scan');
    const getFrame = socket.sent.find((frame): frame is { op: string; id: string } =>
      typeof frame === 'object' && frame !== null && 'op' in frame && frame.op === 'getParameters');
    expect(getFrame).toBeDefined();
    socket.server({
      op: 'parameterValues',
      id: getFrame!.id,
      parameters: [
        { name: '/scan_planner_interactive_node.map.inflate_radius', value: 0.4, type: 'float64' },
        { name: '/scan_planner_interactive_node.planner.max_vel', value: 1.0, type: 'float64' },
      ],
    });
    await expect(queryPromise).resolves.toEqual({
      values: {
        '/scan_planner_interactive_node.map.inflate_radius': 0.4,
        '/scan_planner_interactive_node.planner.max_vel': 1.0,
      },
      unavailableNodes: {},
    });

    await expect(source.setParameters('scan', { '/scan_planner_interactive_node.frames.planning': 'odom' }))
      .rejects.toThrow('不允许在线修改');

    const setPromise = source.setParameters('scan', { '/scan_planner_interactive_node.map.inflate_radius': 0.55 });
    const setFrame = socket.sent.find((frame): frame is { op: string; id: string; parameters: unknown[] } =>
      typeof frame === 'object' && frame !== null && 'op' in frame && frame.op === 'setParameters');
    expect(setFrame?.parameters).toEqual([
      { name: '/scan_planner_interactive_node.map.inflate_radius', value: 0.55, type: 'float64' },
    ]);
    socket.server({
      op: 'parameterValues',
      id: setFrame!.id,
      parameters: [{ name: '/scan_planner_interactive_node.map.inflate_radius', value: 0.55, type: 'float64' }],
    });
    await vi.waitFor(() => {
      const followUp = socket.sent.filter((frame): frame is { op: string; id: string } =>
        typeof frame === 'object' && frame !== null && 'op' in frame && frame.op === 'getParameters');
      expect(followUp.length).toBeGreaterThanOrEqual(2);
    });
    const followUpGet = socket.sent.filter((frame): frame is { op: string; id: string } =>
      typeof frame === 'object' && frame !== null && 'op' in frame && frame.op === 'getParameters').at(-1)!;
    socket.server({
      op: 'parameterValues',
      id: followUpGet.id,
      parameters: [
        { name: '/scan_planner_interactive_node.map.inflate_radius', value: 0.55, type: 'float64' },
        { name: '/scan_planner_interactive_node.planner.max_vel', value: 1.0, type: 'float64' },
      ],
    });
    await expect(setPromise).resolves.toMatchObject({
      appliedKeys: ['/scan_planner_interactive_node.map.inflate_radius'],
      rejectedKeys: [],
      values: { '/scan_planner_interactive_node.map.inflate_radius': 0.55 },
    });
  } finally {
    source.dispose();
  }
});

