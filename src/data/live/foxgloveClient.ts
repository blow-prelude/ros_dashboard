import { A2W_LIVE_CONFIG } from '@/config/unitreeA2wConfig';

export interface FoxgloveChannel {
  id: number;
  topic: string;
  encoding: string;
  schemaName: string;
  schemaEncoding?: string;
  schema?: string;
}
export interface FoxgloveSocket {
  binaryType: BinaryType;
  readonly protocol: string;
  readonly readyState?: number;
  readonly bufferedAmount?: number;
  onopen: ((event: Event) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  send(message: string | BufferSource): void;
  close(): void;
}
export type FoxgloveSocketFactory = (url: string, protocols: string[]) => FoxgloveSocket;

interface Events {
  opened(protocol: string, session: string | undefined): void;
  clientPublishChanged?(protocol: string): void;
  closed(reason: string, retry: boolean): void;
  catalog(channels: readonly FoxgloveChannel[]): void;
  message(channel: FoxgloveChannel, data: Uint8Array, timestamp: bigint): void;
  serverTime?(timestampNs: bigint): void;
  oversizedFrame?(channel: FoxgloveChannel, maxBytes: number): void;
  report?(reason: string): void;
}

interface FoxgloveOptions {
  gatewayName: string;
  handshakeMs: number;
  allowClientPublish?: boolean;
  acceptsChannel?: (channel: FoxgloveChannel) => boolean;
}

const a2wOptions: FoxgloveOptions = { gatewayName: 'A2W', handshakeMs: A2W_LIVE_CONFIG.websocketHandshakeMs };

const PROTOCOLS = ['foxglove.sdk.v1', 'foxglove.websocket.v1'];
const UNNEEDED_CAPABILITIES = new Set(['parameters', 'parametersSubscribe', 'services', 'assets']);
const MAX_FRAME_BYTES = A2W_LIVE_CONFIG.maxCloudBytes + 65_536;
const MAX_CHANNELS = 512;
const MAX_SCHEMA_LENGTH = 128 * 1024;
const ROS_TOPIC_NAME = /^(?:\/[A-Za-z_][A-Za-z0-9_]*)+$/;

function isChannel(value: unknown): value is FoxgloveChannel {
  if (!value || typeof value !== 'object') return false;
  const ch = value as Partial<FoxgloveChannel>;
  return typeof ch.id === 'number' && Number.isInteger(ch.id) && ch.id >= 0 && ch.id <= 0xffff_ffff &&
    typeof ch.topic === 'string' && ch.topic.length <= 256 && ROS_TOPIC_NAME.test(ch.topic) &&
    typeof ch.encoding === 'string' && ch.encoding.length <= 64 &&
    typeof ch.schemaName === 'string' && ch.schemaName.length <= 256;
}

export class FoxgloveClient {
  private socket: FoxgloveSocket | undefined;
  private handshakeTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly channels = new Map<number, FoxgloveChannel>();
  private readonly subscriptions = new Map<number, number>();
  private readonly subscriptionChannels = new Map<number, FoxgloveChannel>();
  private readonly clientChannels = new Map<string, number>();
  private clientPublishReady = false;
  private desired = new Set<string>();
  private nextId = 1;
  private opened = false;
  private session: string | undefined;

  constructor(
    url: string,
    private readonly events: Events,
    factory: FoxgloveSocketFactory = (address, protocols) => new WebSocket(address, protocols),
    private readonly options: FoxgloveOptions = a2wOptions,
  ) {
    const socket = factory(url, PROTOCOLS);
    this.socket = socket;
    socket.binaryType = 'arraybuffer';
    socket.onopen = () => {
      if (!PROTOCOLS.includes(socket.protocol)) this.stop('Foxglove WebSocket 子协议不匹配', false);
    };
    socket.onmessage = (event) => {
      if (typeof event.data === 'string') this.receiveJson(event.data);
      else if (event.data instanceof ArrayBuffer) this.receiveBinary(event.data);
    };
    socket.onerror = () => this.stop(`无法访问 ${options.gatewayName} 网关，请检查授权和连接配置`, true);
    socket.onclose = (event) => this.stop(
      event.code === 1008 ? `${options.gatewayName} 网关拒绝当前会话` : `${options.gatewayName} 实时连接已断开`,
      event.code !== 1008,
    );
    this.handshakeTimer = setTimeout(() => this.stop('等待 Foxglove 握手超时', true), options.handshakeMs);
  }

  setTopics(topics: readonly string[]) {
    this.desired = new Set(topics);
    this.sync();
  }

  getBufferedAmount(): number {
    return this.socket?.bufferedAmount ?? 0;
  }

  canClientPublish(): boolean {
    const socket = this.socket;
    return this.opened && this.clientPublishReady && socket !== undefined &&
      (socket.readyState === undefined || socket.readyState === 1);
  }

  publishClientMessage(topic: string, schemaName: string, payload: Uint8Array, encoding = 'cdr'): boolean {
    const socket = this.socket;
    if (!socket || !this.canClientPublish() || encoding !== 'cdr' || !ROS_TOPIC_NAME.test(topic) || !schemaName.length) return false;
    const key = JSON.stringify([topic, schemaName, encoding]);
    let channelId = this.clientChannels.get(key);
    try {
      if (channelId === undefined) {
        channelId = this.clientChannels.size + 1;
        socket.send(JSON.stringify({ op: 'advertise', channels: [{ id: channelId, topic, encoding, schemaName }] }));
        this.clientChannels.set(key, channelId);
      }
      const frame = new Uint8Array(5 + payload.byteLength);
      frame[0] = 1;
      new DataView(frame.buffer).setUint32(1, channelId, true);
      frame.set(payload, 5);
      socket.send(frame);
      return true;
    } catch {
      return false;
    }
  }

  dispose() {
    const socket = this.socket;
    this.socket = undefined;
    this.opened = false;
    this.session = undefined;
    this.clientPublishReady = false;
    clearTimeout(this.handshakeTimer);
    this.channels.clear();
    this.subscriptions.clear();
    this.subscriptionChannels.clear();
    const channelIds = [...this.clientChannels.values()];
    this.clientChannels.clear();
    if (!socket) return;
    socket.onopen = null;
    socket.onclose = null;
    socket.onmessage = null;
    socket.onerror = null;
    if (channelIds.length > 0 && (socket.readyState === undefined || socket.readyState === 1)) {
      try { socket.send(JSON.stringify({ op: 'unadvertise', channelIds })); }
      catch { /* The socket can close before the cleanup frame is queued. */ }
    }
    socket.close();
  }

  private stop(reason: string, retry: boolean) {
    this.dispose();
    this.events.closed(reason, retry);
  }

  private receiveJson(text: string) {
    if (text.length > MAX_FRAME_BYTES) return;
    let decoded: unknown;
    try { decoded = JSON.parse(text); }
    catch { this.events.report?.('Foxglove 控制帧格式无效'); return; }
    if (!decoded || typeof decoded !== 'object') return;
    const data = decoded as Record<string, unknown>;
    switch (data.op) {
      case 'serverInfo': {
        if (!Array.isArray(data.capabilities) || data.capabilities.some((value: unknown) => typeof value !== 'string')) {
          this.stop('Foxglove 握手缺少有效能力清单', false);
          return;
        }
        const hasClientPublish = data.capabilities.includes('clientPublish');
        if ((hasClientPublish && this.options.allowClientPublish !== true) ||
          data.capabilities.some((value) => UNNEEDED_CAPABILITIES.has(value))) {
          this.stop('Foxglove 网关未配置为只读', false);
          return;
        }
        if (!this.socket || !PROTOCOLS.includes(this.socket.protocol)) return;
        clearTimeout(this.handshakeTimer);
        const session = typeof data.sessionId === 'string' ? data.sessionId : undefined;
        if (this.opened && session !== this.session) {
          this.stop('Foxglove 上游会话已切换，重新连接', true);
          return;
        }
        const canClientPublish = this.options.allowClientPublish === true && hasClientPublish &&
          Array.isArray(data.supportedEncodings) && data.supportedEncodings.includes('cdr');
        const clientPublishChanged = canClientPublish !== this.clientPublishReady;
        this.clientPublishReady = canClientPublish;
        if (!this.opened) {
          this.session = session;
          this.opened = true;
          this.events.opened(this.socket.protocol, session);
          if (this.channels.size > 0) this.events.catalog([...this.channels.values()]);
          this.sync();
        } else if (clientPublishChanged) {
          this.events.clientPublishChanged?.(this.socket.protocol);
        }
        break;
      }
      case 'advertise':
        if (!Array.isArray(data.channels)) return;
        for (const channel of data.channels) {
          if (!isChannel(channel) || (this.channels.size >= MAX_CHANNELS && !this.channels.has(channel.id))) continue;
          const { id, topic, encoding, schemaName, schemaEncoding, schema } = channel;
          this.channels.set(id, {
            id, topic, encoding, schemaName,
            ...(typeof schemaEncoding === 'string' && schemaEncoding.length <= 64 && { schemaEncoding }),
            ...(typeof schema === 'string' && schema.length <= MAX_SCHEMA_LENGTH && { schema }),
          });
        }
        if (this.opened) this.events.catalog([...this.channels.values()]);
        this.sync();
        break;
      case 'unadvertise':
        if (!Array.isArray(data.channelIds)) return;
        for (const id of data.channelIds) {
          if (typeof id !== 'number') continue;
          this.channels.delete(id);
          const subscription = this.subscriptions.get(id);
          if (subscription !== undefined) this.subscriptionChannels.delete(subscription);
          this.subscriptions.delete(id);
        }
        if (this.opened) this.events.catalog([...this.channels.values()]);
        this.sync();
        break;
      case 'status':
        if (typeof data.message === 'string') this.events.report?.(data.message.slice(0, 160));
        break;
    }
  }

  private receiveBinary(data: ArrayBuffer) {
    if (!this.opened) return;
    const view = new DataView(data);
    if (data.byteLength === 9 && view.getUint8(0) === 2) {
      this.events.serverTime?.(view.getBigUint64(1, true));
      return;
    }
    if (data.byteLength < 13 || view.getUint8(0) !== 1) return;
    const channel = this.subscriptionChannels.get(view.getUint32(1, true));
    if (!channel) return;
    if (data.byteLength > MAX_FRAME_BYTES) {
      this.events.oversizedFrame?.(channel, MAX_FRAME_BYTES);
      return;
    }
    this.events.message(channel, new Uint8Array(data, 13), view.getBigUint64(5, true));
  }

  private sync() {
    const socket = this.socket;
    if (!this.opened || !socket) return;
    const subscriptionIds: number[] = [];
    const subscriptions: { id: number; channelId: number }[] = [];
    const chosen = new Set<string>();
    for (const channel of this.channels.values()) {
      const oldId = this.subscriptions.get(channel.id);
      const wanted = this.desired.has(channel.topic) && !chosen.has(channel.topic) &&
        (this.options.acceptsChannel?.(channel) ?? true);
      if (!wanted && oldId !== undefined) {
        subscriptionIds.push(oldId);
        this.subscriptionChannels.delete(oldId);
        this.subscriptions.delete(channel.id);
      }
      if (!wanted) continue;
      chosen.add(channel.topic);
      if (oldId !== undefined) {
        this.subscriptionChannels.set(oldId, channel);
        continue;
      }
      const id = this.nextId++;
      this.subscriptions.set(channel.id, id);
      this.subscriptionChannels.set(id, channel);
      subscriptions.push({ id, channelId: channel.id });
    }
    try {
      if (subscriptionIds.length > 0) socket.send(JSON.stringify({ op: 'unsubscribe', subscriptionIds }));
      if (subscriptions.length > 0) socket.send(JSON.stringify({ op: 'subscribe', subscriptions }));
    } catch {
      this.stop(`${this.options.gatewayName} 订阅连接已断开`, true);
    }
  }
}

