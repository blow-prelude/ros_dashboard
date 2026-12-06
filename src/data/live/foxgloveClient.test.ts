import { expect, it, vi } from 'vitest';
import { FoxgloveClient, type FoxgloveSocket } from './foxgloveClient';

class TestSocket implements FoxgloveSocket {
  readonly sent: unknown[] = [];
  readonly close = vi.fn();
  binaryType: BinaryType = 'blob';
  protocol = 'foxglove.sdk.v1';
  onopen: FoxgloveSocket['onopen'] = null;
  onclose: FoxgloveSocket['onclose'] = null;
  onerror: FoxgloveSocket['onerror'] = null;
  onmessage: FoxgloveSocket['onmessage'] = null;
  send(message: string) { this.sent.push(JSON.parse(message)); }
  message(data: unknown) { this.onmessage?.(new MessageEvent('message', { data })); }
}

it.each(['foxglove.sdk.v1', 'foxglove.websocket.v1'])('subscribes over %s with bounded read-only wire messages', (protocol) => {
  const socket = new TestSocket();
  socket.protocol = protocol;
  const opened = vi.fn();
  const message = vi.fn();
  const catalog = vi.fn();
  const client = new FoxgloveClient('ws://localhost/api/a2w/ws',
    { opened, message, catalog, closed: vi.fn() }, () => socket);
  client.setTopics(['/tf']);
  socket.onopen?.(new Event('open'));
  expect(opened).not.toHaveBeenCalled();
  socket.message(JSON.stringify({ op: 'serverInfo', name: 'bridge', capabilities: [] }));
  socket.message(JSON.stringify({ op: 'advertise', channels: [
    { id: 1, topic: '/tf', encoding: 'cdr', schemaName: 'tf2_msgs/msg/TFMessage' },
    { id: 2, topic: '/path', encoding: 'cdr', schemaName: 'nav_msgs/msg/Path' },
  ] }));
  expect(opened).toHaveBeenCalledWith(protocol, undefined);
  expect(socket.sent).toEqual([{ op: 'subscribe', subscriptions: [{ id: 1, channelId: 1 }] }]);
  const buffer = new ArrayBuffer(16);
  const view = new DataView(buffer);
  view.setUint8(0, 1);
  view.setUint32(1, 1, true);
  view.setBigUint64(5, 41n, true);
  socket.message(buffer);
  expect(message).toHaveBeenCalledWith(expect.objectContaining({ topic: '/tf' }), new Uint8Array(3), 41n);
  client.setTopics([]);
  expect(socket.sent.at(-1)).toEqual({ op: 'unsubscribe', subscriptionIds: [1] });
  socket.message(buffer);
  expect(message).toHaveBeenCalledTimes(1);
  expect(catalog.mock.lastCall?.[0]).toHaveLength(2);
  client.dispose();
});

it('rejects a bridge advertising write capabilities', () => {
  const socket = new TestSocket();
  const closed = vi.fn();
  const opened = vi.fn();
  const client = new FoxgloveClient('ws://localhost/api/a2w/ws',
    { opened, message: vi.fn(), catalog: vi.fn(), closed }, () => socket);
  socket.onopen?.(new Event('open'));
  socket.message(JSON.stringify({ op: 'serverInfo', name: 'bridge', capabilities: ['clientPublish'] }));
  expect(socket.close).toHaveBeenCalled();
  expect(closed).toHaveBeenCalledWith(expect.stringContaining('只读'), false);
  expect(opened).not.toHaveBeenCalled();
  client.dispose();
});

it('accepts only fully qualified ROS topic names in the catalog', () => {
  const socket = new TestSocket();
  const catalog = vi.fn();
  const client = new FoxgloveClient('ws://localhost/api/a2w/ws',
    { opened: vi.fn(), message: vi.fn(), catalog, closed: vi.fn() }, () => socket);
  try {
    socket.message(JSON.stringify({ op: 'serverInfo', capabilities: [] }));
    const names = ['/sensor/front_scan2', '/navigate_to_pose/_action/status', '/bad topic', '/bad//topic', '/bad/2topic', '/bad/'];
    socket.message(JSON.stringify({ op: 'advertise', channels: names.map((topic, id) =>
      ({ id, topic, encoding: 'cdr', schemaName: 'std_msgs/msg/String' })) }));
    expect(catalog.mock.lastCall?.[0].map(({ topic }: { topic: string }) => topic)).toEqual(names.slice(0, 2));
  } finally {
    client.dispose();
  }
});
