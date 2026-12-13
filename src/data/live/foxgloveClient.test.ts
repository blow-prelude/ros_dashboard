import { expect, it, vi } from 'vitest';
import { FoxgloveClient, type FoxgloveSocket } from './foxgloveClient';

class TestSocket implements FoxgloveSocket {
  readonly sent: unknown[] = [];
  readonly close = vi.fn();
  binaryType: BinaryType = 'blob';
  protocol = 'foxglove.sdk.v1';
  readyState = 1;
  onopen: FoxgloveSocket['onopen'] = null;
  onclose: FoxgloveSocket['onclose'] = null;
  onerror: FoxgloveSocket['onerror'] = null;
  onmessage: FoxgloveSocket['onmessage'] = null;
  send(message: string | ArrayBuffer | ArrayBufferView) {
    this.sent.push(typeof message === 'string' ? JSON.parse(message) : message);
  }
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

it('accepts a bridge advertising clientPublish by default', () => {
  const socket = new TestSocket();
  const closed = vi.fn();
  const opened = vi.fn();
  const client = new FoxgloveClient('ws://localhost/api/a2w/ws',
    { opened, message: vi.fn(), catalog: vi.fn(), closed }, () => socket);
  socket.onopen?.(new Event('open'));
  socket.message(JSON.stringify({
    op: 'serverInfo', name: 'bridge', capabilities: ['clientPublish'], supportedEncodings: ['cdr'],
  }));
  expect(socket.close).not.toHaveBeenCalled();
  expect(closed).not.toHaveBeenCalled();
  expect(opened).toHaveBeenCalledOnce();
  expect(client.canClientPublish()).toBe(true);
  client.dispose();
});

const publishOptions = { gatewayName: 'A2W', handshakeMs: 7000, allowClientPublish: true };
const pointSchema = 'geometry_msgs/msg/PointStamped';

it.each(['foxglove.sdk.v1', 'foxglove.websocket.v1'])('advertises lazily and publishes CDR over %s', (protocol) => {
  const socket = new TestSocket();
  socket.protocol = protocol;
  const client = new FoxgloveClient('ws://localhost/api/a2w/ws',
    { opened: vi.fn(), message: vi.fn(), catalog: vi.fn(), closed: vi.fn() }, () => socket, publishOptions);
  try {
    const payload = Uint8Array.of(7, 8, 9);
    expect(client.canClientPublish()).toBe(false);
    socket.onopen?.(new Event('open'));
    socket.message(JSON.stringify({ op: 'serverInfo', capabilities: ['clientPublish'], supportedEncodings: ['cdr'] }));
    expect(client.canClientPublish()).toBe(true);
    expect(socket.sent).toEqual([]);
    expect(client.publishClientMessage('clicked_point', pointSchema, payload)).toBe(false);
    expect(client.publishClientMessage('/clicked_point', '', payload)).toBe(false);
    expect(client.publishClientMessage('/clicked_point', pointSchema, payload, 'json')).toBe(false);
    expect(client.publishClientMessage('/clicked_point', pointSchema, payload)).toBe(true);
    expect(client.publishClientMessage('/clicked_point', pointSchema, payload)).toBe(true);
    expect(client.publishClientMessage('/other_point', pointSchema, payload)).toBe(true);
    const frame = Uint8Array.of(1, 1, 0, 0, 0, 7, 8, 9);
    expect(socket.sent).toEqual([
      { op: 'advertise', channels: [{ id: 1, topic: '/clicked_point', encoding: 'cdr', schemaName: pointSchema }] },
      frame, frame,
      { op: 'advertise', channels: [{ id: 2, topic: '/other_point', encoding: 'cdr', schemaName: pointSchema }] },
      Uint8Array.of(1, 2, 0, 0, 0, 7, 8, 9),
    ]);
  } finally {
    client.dispose();
  }
  expect(socket.sent.at(-1)).toEqual({ op: 'unadvertise', channelIds: [1, 2] });
  expect(client.canClientPublish()).toBe(false);
});

it.each([
  { capabilities: ['time'], supportedEncodings: ['cdr'] },
  { capabilities: ['clientPublish'], supportedEncodings: ['json'] },
  { capabilities: ['clientPublish'] },
])('opens read-only when the gateway lacks CDR client publishing %#', (serverInfo) => {
  const socket = new TestSocket();
  const opened = vi.fn();
  const client = new FoxgloveClient('ws://localhost/api/a2w/ws',
    { opened, message: vi.fn(), catalog: vi.fn(), closed: vi.fn() }, () => socket, publishOptions);
  try {
    socket.message(JSON.stringify({ op: 'serverInfo', ...serverInfo }));
    expect(opened).toHaveBeenCalledOnce();
    expect(socket.close).not.toHaveBeenCalled();
    expect(client.canClientPublish()).toBe(false);
    expect(client.publishClientMessage('/clicked_point', pointSchema, new Uint8Array())).toBe(false);
    expect(socket.sent).toEqual([]);
  } finally {
    client.dispose();
  }
});

it.each(['services', 'assets'])('still rejects the %s capability', (capability) => {
  const socket = new TestSocket();
  const opened = vi.fn();
  const closed = vi.fn();
  const client = new FoxgloveClient('ws://localhost/api/a2w/ws',
    { opened, message: vi.fn(), catalog: vi.fn(), closed }, () => socket, publishOptions);
  try {
    socket.message(JSON.stringify({ op: 'serverInfo', capabilities: ['clientPublish', capability], supportedEncodings: ['cdr'] }));
    expect(opened).not.toHaveBeenCalled();
    expect(closed).toHaveBeenCalledWith(expect.stringContaining('不需要的服务或资产能力'), false);
    expect(client.canClientPublish()).toBe(false);
  } finally {
    client.dispose();
  }
});

it('retains an advertised channel when its binary send fails and skips writes on a closing socket', () => {
  const socket = new TestSocket();
  const client = new FoxgloveClient('ws://localhost/api/a2w/ws',
    { opened: vi.fn(), message: vi.fn(), catalog: vi.fn(), closed: vi.fn() }, () => socket, publishOptions);
  try {
    socket.message(JSON.stringify({ op: 'serverInfo', capabilities: ['clientPublish'], supportedEncodings: ['cdr'] }));
    const send = vi.spyOn(socket, 'send');
    const payload = Uint8Array.of(7);
    send.mockImplementationOnce(() => { throw new Error('advertise failed'); });
    expect(client.publishClientMessage('/clicked_point', pointSchema, payload)).toBe(false);
    expect(socket.sent).toEqual([]);
    const sendOriginal = TestSocket.prototype.send.bind(socket);
    send.mockImplementationOnce(sendOriginal).mockImplementationOnce(() => { throw new Error('send failed'); });
    expect(client.publishClientMessage('/clicked_point', pointSchema, payload)).toBe(false);
    expect(client.publishClientMessage('/clicked_point', pointSchema, payload)).toBe(true);
    expect(socket.sent).toEqual([
      { op: 'advertise', channels: [{ id: 1, topic: '/clicked_point', encoding: 'cdr', schemaName: pointSchema }] },
      Uint8Array.of(1, 1, 0, 0, 0, 7),
    ]);
    socket.readyState = 2;
    expect(client.canClientPublish()).toBe(false);
    expect(client.publishClientMessage('/clicked_point', pointSchema, payload)).toBe(false);
  } finally {
    client.dispose();
  }
  expect(socket.sent).toHaveLength(2);
});

it('decodes exact server Time frames as little-endian nanoseconds', () => {
  const socket = new TestSocket();
  const serverTime = vi.fn();
  const client = new FoxgloveClient('ws://localhost/api/a2w/ws',
    { opened: vi.fn(), message: vi.fn(), catalog: vi.fn(), closed: vi.fn(), serverTime }, () => socket);
  try {
    const frame = new ArrayBuffer(9);
    const view = new DataView(frame);
    view.setUint8(0, 2);
    view.setBigUint64(1, 9_007_199_254_740_993n, true);
    socket.message(frame);
    socket.message(JSON.stringify({ op: 'serverInfo', capabilities: ['time'] }));
    socket.message(frame.slice(0, 8));
    socket.message(frame);
    expect(serverTime).toHaveBeenCalledTimes(1);
    expect(serverTime).toHaveBeenCalledWith(9_007_199_254_740_993n);
  } finally {
    client.dispose();
  }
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

it('supports parameters capability uniformly and correlates parameterValues', async () => {
  const socket = new TestSocket();
  const opened = vi.fn();
  const closed = vi.fn();
  const client = new FoxgloveClient('ws://localhost/api/a2w/ws',
    { opened, message: vi.fn(), catalog: vi.fn(), closed },
    () => socket,
    { gatewayName: 'A2W', handshakeMs: 7000 });
  try {
    socket.message(JSON.stringify({
      op: 'serverInfo',
      capabilities: ['clientPublish', 'parameters', 'parametersSubscribe', 'time'],
      supportedEncodings: ['cdr'],
    }));
    expect(opened).toHaveBeenCalledOnce();
    expect(client.canQueryParameters()).toBe(true);

    const getPromise = client.getParameters(['/scan_planner_interactive_node.map.inflate_radius']);
    expect(socket.sent[0]).toMatchObject({
      op: 'getParameters',
      parameterNames: ['/scan_planner_interactive_node.map.inflate_radius'],
    });
    const getId = (socket.sent[0] as { id: string }).id;
    socket.message(JSON.stringify({
      op: 'parameterValues',
      id: getId,
      parameters: [{ name: '/scan_planner_interactive_node.map.inflate_radius', value: 0.4, type: 'float64' }],
    }));
    await expect(getPromise).resolves.toEqual([
      { name: '/scan_planner_interactive_node.map.inflate_radius', value: 0.4, type: 'float64' },
    ]);

    const setPromise = client.setParameters([
      { name: '/scan_planner_interactive_node.map.inflate_radius', value: 0.5, type: 'float64' },
    ]);
    const setId = (socket.sent[1] as { id: string }).id;
    expect(socket.sent[1]).toEqual({
      op: 'setParameters',
      id: setId,
      parameters: [{ name: '/scan_planner_interactive_node.map.inflate_radius', value: 0.5, type: 'float64' }],
    });
    socket.message(JSON.stringify({
      op: 'parameterValues',
      id: setId,
      parameters: [{ name: '/scan_planner_interactive_node.map.inflate_radius', value: 0.5, type: 'float64' }],
    }));
    await expect(setPromise).resolves.toEqual([
      { name: '/scan_planner_interactive_node.map.inflate_radius', value: 0.5, type: 'float64' },
    ]);

    const abortController = new AbortController();
    const aborted = client.getParameters(['/scan_planner_interactive_node.planner.max_vel'], abortController.signal);
    abortController.abort(new Error('cancelled'));
    await expect(aborted).rejects.toThrow('cancelled');

    const pendingDispose = client.getParameters(['/scan_planner_interactive_node.planner.max_vel']);
    client.dispose();
    await expect(pendingDispose).rejects.toThrow('参数通道已断开');
  } finally {
    client.dispose();
  }
});

