import { expect, it, vi } from 'vitest';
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
  send(json: string) { this.sent.push(JSON.parse(json)); }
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
  ]) {
    this.onopen?.(new Event('open'));
    this.server({ op: 'serverInfo', capabilities: ['time'], sessionId: 'one' });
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
  done() { return this.buffer.slice(0, 13 + this.offset); }
}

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

it('uses the Go2 gateway identity and only subscribes to its configured CDR channels', () => {
  const { source, socket, factory, fetcher } = simulationReplay();
  try {
    source.setLayerTopics([simWorldCloud, simPath, '/pct_path', 'asset://pcd']);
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
    expect(source.getTopics().some(({ name }) => name === '/pct_path')).toBe(false);
    source.reloadMap();
    expect(fetcher).not.toHaveBeenCalled();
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
