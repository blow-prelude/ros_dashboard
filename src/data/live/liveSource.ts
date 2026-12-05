import { A2W_LIVE_CONFIG, A2W_TOPICS } from '@/config/unitreeA2wConfig';
import type {
  ConnectionStatus, DeviceProfile, HardwareMetrics, PathData, PointCloudData, Pose2D,
  RobotDataSource, SceneSnapshot, TopicMeta, Twist2D,
} from '@/data/contracts';
import { FoxgloveClient, type FoxgloveChannel, type FoxgloveSocketFactory } from './foxgloveClient';
import { loadMapAssets } from './mapAssetClient';
import { decodeAlignment, decodeMarker, decodeOdometry, decodePath, decodePointCloud, decodeTf, yawFromQuaternion, type CloudDecodeBuffers } from './rosDecoders';
import { TfBuffer } from './tfBuffer';

const TF = '/tf';
const STATIC_TF = '/tf_static';
const ALIGNMENT = '/localizer/alignment';
const SENSOR_ODOM = '/fast_lio/odometry_sensor';
const BASE_ODOM = '/fast_lio/odometry_base';
const TF_TYPE = 'tf2_msgs/msg/TFMessage';
const CLOUD_TYPE = 'sensor_msgs/msg/PointCloud2';
const PATH_TYPE = 'nav_msgs/msg/Path';
const MARKER_TYPE = 'visualization_msgs/msg/Marker';
const ODOM_TYPE = 'nav_msgs/msg/Odometry';
const ALIGNMENT_TYPE = 'localizer_interfaces/msg/Alignment';
const EXPECTED: Readonly<Record<string, string>> = {
  [TF]: TF_TYPE, [STATIC_TF]: TF_TYPE, [ALIGNMENT]: ALIGNMENT_TYPE,
  [SENSOR_ODOM]: ODOM_TYPE, [BASE_ODOM]: ODOM_TYPE,
  [A2W_TOPICS.lioCloud]: CLOUD_TYPE, [A2W_TOPICS.lioBodyCloud]: CLOUD_TYPE,
  [A2W_TOPICS.pcdRos]: CLOUD_TYPE, [A2W_TOPICS.tomogramRos]: CLOUD_TYPE,
  [A2W_TOPICS.trajectory]: PATH_TYPE, [A2W_TOPICS.pct]: PATH_TYPE, [A2W_TOPICS.pctRaw]: PATH_TYPE,
  [A2W_TOPICS.scan]: MARKER_TYPE,
};
const SUPPORTED = new Set(Object.values(EXPECTED));
const STATIC_TOPICS = new Set<string>([STATIC_TF, A2W_TOPICS.tomogramRos, A2W_TOPICS.pcdRos]);
const ASSETS = [A2W_TOPICS.pcd, A2W_TOPICS.tomogram];
const PATHS = new Set<string>([A2W_TOPICS.pct, A2W_TOPICS.pctRaw, A2W_TOPICS.scan]);

const READ_ONLY = 'A2W 真机只读接入';
const UNAVAILABLE: HardwareMetrics = {
  cpuPercent: 0, memoryUsedGb: 0, memoryTotalGb: 0, cpuTempC: null,
  updatedAt: 0, freshness: 'unavailable', sourceLabel: '硬件监控未接入',
};
const INITIAL_POSE: Pose2D = { x: 0, y: 0, yawRad: 0, frameId: '' };
const ZERO_TWIST: Twist2D = { vx: 0, vy: 0, wz: 0 };
const EMPTY_PATH: PathData = { frameId: '', points: [] };

interface Received {
  now: number;
  sinceUpdate: number;
  hz: number;
  frameId?: string;
  note?: string;
  summary: unknown;
}
interface LiveSourceOptions {
  socketFactory?: FoxgloveSocketFactory;
  fetcher?: typeof fetch;
  url?: string;
}

function websocketUrl(): string {
  const url = new URL(A2W_LIVE_CONFIG.websocketPath, window.location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.href;
}
function isCompatible(channel: FoxgloveChannel): boolean {
  return channel.encoding === 'cdr' && SUPPORTED.has(channel.schemaName) &&
    (!EXPECTED[channel.topic] || EXPECTED[channel.topic] === channel.schemaName);
}

export class LiveRobotDataSource implements RobotDataSource {
  readonly mode = 'live' as const;
  readonly demoControls = { setTwist() {}, applyInitialPose() {} };

  private readonly device: DeviceProfile = {
    id: 'unitree-a2w', name: 'Unitree A2W', ip: '', chassisType: 'omnidirectional', chassisLabel: '四足轮腿',
    domainId: A2W_LIVE_CONFIG.robotDomainId, agentReady: true, description: '通过当前站点的 A2W 网关读取 ROS 2 图层',
    capabilities: {
      canTeleop: false, supportsStrafe: false, canNavigate: false, canMapping: false, canSaveMap: false,
      hardMaxVx: 0, hardMaxVy: 0, hardMaxWz: 0,
      disabledReasons: { navigate: READ_ONLY, mapping: READ_ONLY, saveMap: READ_ONLY },
    },
  };
  private readonly devices = [this.device] as const;
  private readonly knownFrames = new Set<string>();
  private lastFrameSignature = '';
  private readonly cloudBuffers = new Map<string, CloudDecodeBuffers>();
  private readonly statusSubscribers = new Set<(status: ConnectionStatus, device: DeviceProfile | null) => void>();
  private readonly poseSubscribers = new Set<(pose: Pose2D, twist: Twist2D) => void>();
  private readonly topicSubscribers = new Map<string, Set<(payload: unknown) => void>>();
  private readonly topicListeners = new Set<() => void>();
  private readonly frames = new TfBuffer();
  private readonly received = new Map<string, Received>();
  private readonly decoderErrors = new Map<string, string>();
  private clouds: Record<string, PointCloudData> = {};
  private paths: Record<string, PathData> = {};
  private catalog: readonly FoxgloveChannel[] = [];
  private topics: readonly TopicMeta[] = [];
  private mapTopics: readonly TopicMeta[] = [];
  private mapClouds: Readonly<Record<string, PointCloudData>> = {};
  private mapRequest: AbortController | undefined;
  private mapLoaded = false;
  private layerTopics = new Set<string>();
  private client: FoxgloveClient | undefined;
  private status: ConnectionStatus = 'disconnected';
  private desired = false;
  private generation = 0;
  private retry = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private healthTimer: ReturnType<typeof setInterval> | undefined;
  private note = 'A2W 只读网关未连接';
  private pose = INITIAL_POSE;
  private twist = ZERO_TWIST;
  private localKey: string | undefined;
  private localExpiresAt = 0;
  private pathClearStamp = 0n;
  private bodyStamp: bigint | undefined;
  private alignment: ReturnType<typeof decodeAlignment> | undefined;
  private alignmentExpiry = 0;

  constructor(private readonly options: LiveSourceOptions = {}) {
    this.refreshTopics();
  }

  listDevices() { return this.devices; }
  getStatus() { return this.status; }
  getConnectionMessage() { return this.note; }
  getActiveDevice() { return this.desired || this.status === 'connected' ? this.device : null; }
  getCurrentPose() { return this.pose; }
  getCurrentTwist() { return this.twist; }
  getHardwareSnapshot() { return UNAVAILABLE; }
  getTopics() { return this.topics; }

  connect(deviceId: string): boolean {
    if (deviceId !== this.device.id) return false;
    this.disconnect();
    this.desired = true;
    this.retry = 0;
    this.startSocket();
    return true;
  }

  disconnect() {
    this.desired = false;
    this.generation++;
    clearTimeout(this.retryTimer);
    clearInterval(this.healthTimer);
    this.client?.dispose();
    this.client = undefined;
    this.catalog = [];
    this.resetScene();
    this.abortMaps();
    this.setStatus('disconnected', 'A2W 只读网关未连接');
    this.refreshTopics();
  }

  dispose() { this.disconnect(); }

  setLayerTopics(topics: readonly string[]) {
    this.layerTopics = new Set(topics);
    this.syncTopics();
    this.ensureMaps();
  }

  reloadMap() {
    if (this.status !== 'connected') return;
    this.abortMaps();
    this.ensureMaps();
  }

  getLiveTransform(target: string, source: string, stamp?: bigint) {
    const now = performance.now();
    return this.frames.getTransform(target, source, stamp, now, this.isAligned(now));
  }

  getLiveFrameStatus(target: string, frame: string) {
    if (this.getLiveTransform(target, frame)) return 'online';
    return this.knownFrames.has(frame) ? 'unavailable' : 'unpublished';
  }

  getSceneSnapshot(): SceneSnapshot {
    const now = performance.now();
    const aligned = this.isAligned(now);
    const clouds = { ...this.mapClouds };
    for (const [topic, cloud] of Object.entries(this.clouds)) {
      if (STATIC_TOPICS.has(topic) || now - (this.received.get(topic)?.now ?? 0) <= A2W_LIVE_CONFIG.streamTimeoutMs) clouds[topic] = cloud;
    }
    const paths = { ...this.paths };
    if (now >= this.localExpiresAt) delete paths[A2W_TOPICS.scan];
    if (!aligned) for (const topic of PATHS) delete paths[topic];
    return {
      sceneName: 'Unitree A2W', bounds: { width: 48, height: 48 }, obstacles: [],
      tfEdges: this.frames.getEdges(now, aligned), occupancyGrids: {}, pointClouds: clouds, paths,
      localPath: paths[A2W_TOPICS.scan] ?? EMPTY_PATH,
    };
  }

  subscribeStatus(cb: (status: ConnectionStatus, device: DeviceProfile | null) => void) {
    this.statusSubscribers.add(cb);
    cb(this.status, this.getActiveDevice());
    return () => { this.statusSubscribers.delete(cb); };
  }

  subscribeHardware(cb: (metrics: HardwareMetrics) => void) {
    cb(UNAVAILABLE);
    return () => {};
  }

  subscribePose(cb: (pose: Pose2D, twist: Twist2D) => void) {
    this.poseSubscribers.add(cb);
    cb(this.pose, this.twist);
    this.syncTopics();
    return () => { this.poseSubscribers.delete(cb); this.syncTopics(); };
  }

  subscribeTopics(notify: () => void) {
    this.topicListeners.add(notify);
    return () => { this.topicListeners.delete(notify); };
  }

  getLatestTopicMessage(topicName: string) {
    return this.received.get(topicName)?.summary ?? null;
  }

  subscribeTopicMessage(topicName: string, cb: (payload: unknown) => void) {
    let subscribers = this.topicSubscribers.get(topicName);
    if (!subscribers) {
      subscribers = new Set();
      this.topicSubscribers.set(topicName, subscribers);
    }
    subscribers.add(cb);
    cb(this.getLatestTopicMessage(topicName));
    this.syncTopics();
    return () => {
      subscribers.delete(cb);
      if (subscribers.size === 0) this.topicSubscribers.delete(topicName);
      this.syncTopics();
    };
  }

  private startSocket() {
    if (!this.desired) return;
    const generation = ++this.generation;
    this.setStatus('disconnected', '正在连接 A2W 只读网关…');
    try {
      const events = {
        opened: (protocol: string) => {
          if (generation !== this.generation) return;
          this.retry = 0;
          this.setStatus('connected', `A2W 只读 · ${protocol}`);
          this.healthTimer = setInterval(() => {
            if (!this.isAligned(performance.now())) this.clearNavigation();
            this.refreshTopics();
          }, A2W_LIVE_CONFIG.healthIntervalMs);
          this.ensureMaps();
        },
        closed: (reason: string, retry: boolean) => {
          if (generation === this.generation) this.onSocketClosed(reason, retry);
        },
        catalog: (channels: readonly FoxgloveChannel[]) => {
          if (generation === this.generation) this.updateCatalog(channels);
        },
        message: (ch: FoxgloveChannel, payload: Uint8Array) => {
          if (generation === this.generation) this.onMessage(ch, payload);
        },
      };
      this.client = new FoxgloveClient(this.options.url ?? websocketUrl(), events, this.options.socketFactory);
      this.syncTopics();
    } catch {
      this.onSocketClosed('无法建立 A2W WebSocket', true);
    }
  }

  private onSocketClosed(reason: string, retry: boolean) {
    this.generation++;
    this.client = undefined;
    clearInterval(this.healthTimer);
    this.catalog = [];
    this.resetScene();
    this.abortMaps();
    this.setStatus('disconnected', reason);
    this.refreshTopics();
    if (this.desired && retry) {
      const delay = Math.min(A2W_LIVE_CONFIG.retryStartMs * 2 ** this.retry, A2W_LIVE_CONFIG.retryMaxMs);
      this.retry++;
      this.retryTimer = setTimeout(() => this.startSocket(), delay);
    }
  }

  private setStatus(status: ConnectionStatus, note: string) {
    this.status = status;
    this.note = note;
    for (const listener of this.statusSubscribers) listener(status, this.getActiveDevice());
  }

  private updateCatalog(channels: readonly FoxgloveChannel[]) {
    const removed = this.catalog.filter((old) => !channels.some((item) => item.id === old.id && item.topic === old.topic));
    this.catalog = channels;
    if (removed.some(({ topic }) => topic === TF || topic === STATIC_TF)) {
      this.resetScene();
      // Replay static TF if it remains advertised while the dynamic publisher is replaced.
      this.syncTopics(STATIC_TF);
    }
    for (const { topic } of removed) this.dropTopic(topic);
    if (removed.some(({ topic }) => topic === A2W_TOPICS.pct)) this.clearLocal();
    if (removed.some(({ topic }) => topic === ALIGNMENT)) {
      this.alignmentExpiry = 0;
      this.clearNavigation();
    }
    this.syncTopics();
    this.refreshTopics();
  }

  private syncTopics(exclude?: string) {
    const desired = new Set([...this.layerTopics, ...this.topicSubscribers.keys()]);
    if (desired.has(A2W_TOPICS.scan)) desired.add(A2W_TOPICS.pct);
    desired.add(TF);
    desired.add(STATIC_TF);
    desired.add(ALIGNMENT);
    if (this.poseSubscribers.size > 0) {
      const hasBase = this.catalog.some((channel) => channel.topic === BASE_ODOM && isCompatible(channel));
      desired.add(hasBase ? BASE_ODOM : SENSOR_ODOM);
    }
    for (const channel of this.catalog) {
      if (!desired.has(channel.topic)) this.dropTopic(channel.topic);
    }
    this.client?.setTopics(this.catalog.filter((channel) => channel.topic !== exclude && desired.has(channel.topic) && isCompatible(channel)).map(({ topic }) => topic));
  }

  private onMessage(channel: FoxgloveChannel, payload: Uint8Array) {
    if (!isCompatible(channel)) return;
    const now = performance.now();
    const topic = channel.topic;
    let summary: unknown;
    let frameId: string | undefined;
    let note: string | undefined;
    try {
      switch (channel.schemaName) {
        case TF_TYPE: {
          const edges = decodeTf(payload, topic === STATIC_TF);
          for (const edge of edges) {
            if (edge.parentFrame !== 'camera_init' || edge.childFrame !== 'body' || edge.stampNs === undefined) continue;
            if (this.bodyStamp !== undefined && this.bodyStamp - edge.stampNs > A2W_LIVE_CONFIG.clockRewindNs) {
              this.resetScene();
              this.syncTopics(STATIC_TF);
              this.syncTopics();
            }
            if (this.bodyStamp === undefined || edge.stampNs > this.bodyStamp) this.bodyStamp = edge.stampNs;
          }
          this.frames.ingest(edges, now);
          for (const edge of edges) {
            this.knownFrames.add(edge.parentFrame);
            this.knownFrames.add(edge.childFrame);
          }
          summary = { transforms: edges.slice(0, 12).map(({ stampNs, ...edge }) => ({ ...edge, stampNs: stampNs?.toString() })), count: edges.length };
          if (edges.length === 0) note = '当前 TF 消息无有效变换';
          break;
        }
        case ALIGNMENT_TYPE: {
          const value = decodeAlignment(payload);
          const current = this.alignment;
          if (current && current.session === value.session && current.sequence >= value.sequence) return;
          if (current && current.session !== value.session) {
            this.resetScene();
            this.syncTopics(STATIC_TF);
            this.syncTopics();
          }
          if (current && (current.generation !== value.generation || value.state !== 4)) this.clearNavigation();
          this.alignment = value;
          this.alignmentExpiry = now + Math.min(value.heartbeatMs, value.validityMs);
          summary = { state: value.state, session: value.session, map_id: value.mapId,
            generation: value.generation.toString(), revision: value.revision.toString() };
          break;
        }
        case CLOUD_TYPE: {
          // Decode into a staging buffer, and recycle the previous cloud only after publishing the new reference.
          const staging = this.cloudBuffers.get(topic) ?? { positions: new Float32Array(), scalars: new Float32Array() };
          const { cloud, summary: decoded } = decodePointCloud(payload, topic === A2W_TOPICS.tomogramRos ? 'cost' : 'intensity', staging);
          const previous = this.clouds[topic];
          this.clouds[topic] = cloud;
          if (previous) {
            this.cloudBuffers.set(topic, {
              positions: new Float32Array(previous.positions.buffer),
              scalars: previous.scalars ? new Float32Array(previous.scalars.buffer) : new Float32Array(),
            });
          } else {
            this.cloudBuffers.delete(topic);
          }
          frameId = cloud.frameId;
          summary = decoded;
          if (cloud.pointCount === 0) note = '当前点云没有有效点';
          break;
        }
        case PATH_TYPE: {
          const { path, summary: decoded } = decodePath(payload);
          const stamp = path.stampNs ?? 0n;
          const previousStamp = this.paths[topic]?.stampNs ?? 0n;
          if (topic !== A2W_TOPICS.trajectory && stamp > 0n && previousStamp > stamp) return;
          if (path.points.length === 0) {
            note = '当前路径为空';
            if (topic === A2W_TOPICS.pct) {
              this.pathClearStamp = stamp;
              this.dropTopic(A2W_TOPICS.pctRaw);
              this.clearLocal();
            }
          } else if ((topic === A2W_TOPICS.pct || topic === A2W_TOPICS.pctRaw) &&
            (!this.isAligned(now) || (stamp > 0n && stamp <= this.pathClearStamp))) {
            return;
          }
          this.paths[topic] = path;
          frameId = path.frameId || undefined;
          summary = decoded;
          break;
        }
        case MARKER_TYPE: {
          const marker = decodeMarker(payload);
          if (marker.clear && (marker.key === undefined || marker.key === this.localKey)) {
            this.clearLocal();
            this.refreshTopics();
            return;
          }
          if (!marker.path || !this.isAligned(now)) return;
          const stamp = marker.path.stampNs ?? 0n;
          if ((this.pathClearStamp > 0n && stamp <= this.pathClearStamp) ||
              (this.paths[topic]?.stampNs ?? 0n) > stamp) return;
          this.paths[topic] = marker.path;
          this.localKey = marker.key;
          this.localExpiresAt = now + (marker.lifetimeMs && marker.lifetimeMs > 0 ? marker.lifetimeMs : A2W_LIVE_CONFIG.localPathTimeoutMs);
          summary = marker.summary;
          frameId = marker.path.frameId;
          break;
        }
        case ODOM_TYPE: {
          const odom = decodeOdometry(payload);
          const { position, orientation } = odom.pose.pose;
          const { linear, angular } = odom.twist.twist;
          if (topic === BASE_ODOM || !this.catalog.some((item) => item.topic === BASE_ODOM && isCompatible(item))) {
            this.pose = { x: position.x, y: position.y, yawRad: yawFromQuaternion(orientation), frameId: odom.header.frame_id };
            this.twist = { vx: linear.x, vy: linear.y, wz: angular.z };
            for (const cb of this.poseSubscribers) cb(this.pose, this.twist);
          }
          frameId = odom.header.frame_id;
          summary = odom;
          break;
        }
      }
    } catch (error) {
      this.decoderErrors.set(topic, error instanceof Error ? error.message : 'ROS 2 消息无效');
      return;
    }
    this.decoderErrors.delete(topic);
    const previous = this.received.get(topic);
    const publish = !previous || now - previous.sinceUpdate >= A2W_LIVE_CONFIG.inspectorIntervalMs;
    const hz = previous ? (previous.hz * 0.8 + 0.2 * (1000 / Math.max(1, now - previous.now))) : 0;
    this.received.set(topic, { now, sinceUpdate: publish ? now : previous.sinceUpdate, hz, frameId, note, summary });
    if (publish) for (const listener of this.topicSubscribers.get(topic) ?? []) listener(summary);
    const isTransformUpdate = channel.schemaName === TF_TYPE || channel.schemaName === ALIGNMENT_TYPE;
    if (!previous || previous.note !== note ||
        (isTransformUpdate && this.frameSignature(now) !== this.lastFrameSignature)) this.refreshTopics();
  }

  private isAligned(now: number) {
    const expectsLocalizer = this.catalog.some((channel) => channel.topic === ALIGNMENT) || this.alignment !== undefined;
    return !expectsLocalizer || (this.alignment?.state === 4 && now < this.alignmentExpiry);
  }

  private dropTopic(topic: string) {
    const hadMessage = this.received.delete(topic);
    this.decoderErrors.delete(topic);
    delete this.paths[topic];
    delete this.clouds[topic];
    this.cloudBuffers.delete(topic);
    if (hadMessage) for (const cb of this.topicSubscribers.get(topic) ?? []) cb(null);
  }

  private clearLocal() {
    this.localKey = undefined;
    this.localExpiresAt = 0;
    this.dropTopic(A2W_TOPICS.scan);
  }

  private clearNavigation() {
    for (const topic of PATHS) this.dropTopic(topic);
    this.clearLocal();
  }

  private resetScene() {
    this.clouds = {};
    this.paths = {};
    this.received.clear();
    this.decoderErrors.clear();
    this.frames.clear();
    this.knownFrames.clear();
    this.cloudBuffers.clear();
    this.bodyStamp = undefined;
    this.alignment = undefined;
    this.alignmentExpiry = 0;
    this.pathClearStamp = 0n;
    this.localKey = undefined;
    this.localExpiresAt = 0;
    this.pose = INITIAL_POSE;
    this.twist = ZERO_TWIST;
    for (const cb of this.poseSubscribers) cb(this.pose, this.twist);
    for (const listeners of this.topicSubscribers.values()) for (const cb of listeners) cb(null);
  }

  private abortMaps() {
    this.mapRequest?.abort();
    this.mapRequest = undefined;
    this.mapLoaded = false;
    this.mapClouds = {};
    this.mapTopics = [];
  }

  private ensureMaps() {
    if (this.status !== 'connected' || this.mapLoaded || this.mapRequest ||
      !ASSETS.some((topic) => this.layerTopics.has(topic))) return;
    const controller = new AbortController();
    this.mapRequest = controller;
    const generation = this.generation;
    this.mapTopics = ASSETS.map((name) => ({ name, messageType: CLOUD_TYPE, status: 'no_data', hz: 0, note: '正在读取侧车地图' }));
    this.refreshTopics();
    void loadMapAssets(controller.signal, this.options.fetcher).then((maps) => {
      if (generation !== this.generation || this.mapRequest !== controller) return;
      this.mapLoaded = true;
      this.mapRequest = undefined;
      this.mapClouds = maps.clouds;
      this.mapTopics = maps.topics;
      this.refreshTopics();
    }).catch((error: unknown) => {
      if (generation !== this.generation || this.mapRequest !== controller) return;
      this.mapLoaded = true;
      this.mapRequest = undefined;
      this.mapTopics = ASSETS.map((name) => ({ name, messageType: CLOUD_TYPE, status: 'no_data', hz: 0,
        note: error instanceof Error ? error.message : '地图服务未连接' }));
      this.refreshTopics();
    });
  }

  private frameSignature(now: number): string {
    const aligned = this.isAligned(now);
    const active = this.frames.getEdges(now, aligned)
      .map(({ parentFrame, childFrame, isStatic }) => [parentFrame, childFrame, isStatic]);
    return JSON.stringify([active, aligned, [...this.knownFrames]]);
  }

  private refreshTopics() {
    const now = performance.now();
    const named = new Map(this.catalog.map((channel) => [channel.topic, channel]));
    const topics = [...new Set([...Object.keys(EXPECTED), ...named.keys()])];
    const next: TopicMeta[] = topics.map((name) => {
      const channel = named.get(name);
      const sample = this.received.get(name);
      const messageType = channel?.schemaName ?? EXPECTED[name];
      const decoderError = this.decoderErrors.get(name);
      const elapsed = now - (sample?.now ?? 0);
      const expired = name === A2W_TOPICS.scan ? now >= this.localExpiresAt : !STATIC_TOPICS.has(name) &&
        messageType !== PATH_TYPE && elapsed > A2W_LIVE_CONFIG.streamTimeoutMs;
      if (channel && !isCompatible(channel)) {
        return { name, messageType, status: 'type_mismatch', hz: 0, note: '频道编码或 ROS 消息类型不兼容' };
      }
      return {
        name, messageType, frameId: sample?.frameId,
        hz: !expired && sample && elapsed <= A2W_LIVE_CONFIG.streamTimeoutMs ? Math.round(sample.hz * 10) / 10 : 0,
        status: sample && !expired && !decoderError ? 'active' : 'no_data',
        note: decoderError ?? (!channel ? '网关未发现该话题' : sample && expired ? '数据已过期' : sample?.note ?? (sample ? undefined : '等待消息')),
      };
    });
    next.push(...this.mapTopics);
    const frameSignature = this.frameSignature(now);
    if (frameSignature === this.lastFrameSignature && JSON.stringify(next) === JSON.stringify(this.topics)) return;
    this.lastFrameSignature = frameSignature;
    this.topics = next;
    for (const listener of this.topicListeners) listener();
  }
}
