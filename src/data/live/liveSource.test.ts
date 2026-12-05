import { expect, it, vi } from 'vitest';
import type { FoxgloveSocket } from './foxgloveClient';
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
  announce() {
    this.onopen?.(new Event('open'));
    this.server({ op: 'serverInfo', capabilities: ['time'], sessionId: 'one' });
    this.server({ op: 'advertise', channels: [
      { id: 7, topic: '/tf_static', schemaName: 'tf2_msgs/msg/TFMessage', encoding: 'cdr' },
      { id: 8, topic: '/pct_path', schemaName: 'nav_msgs/msg/Path', encoding: 'cdr' },
      { id: 9, topic: '/local_planner/optimal_path', schemaName: 'visualization_msgs/msg/Marker', encoding: 'cdr' },
    ] });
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
