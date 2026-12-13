import {
  A2W_PLANNER_PARAM_KEYS, A2W_PLANNER_SERVERS, A2W_PLANNER_WRITABLE_SPECS,
} from '@/config/a2wPlannerConfig';
import { A2W_SCENE } from '@/config/a2wViewportConfig';
import { GO2_SIM_DEVICE_ID, GO2_SIM_LIVE_CONFIG, GO2_SIM_SCENE, GO2_SIM_TOPICS, GO2_SIM_TOPIC_TYPES } from '@/config/go2SimConfig';
import {
  GO2_SIM_SCAN_NODE, GO2_SIM_SCAN_PARAM_KEYS, GO2_SIM_SCAN_WRITABLE_SPECS, type Go2SimPlannerParamSpec,
} from '@/config/go2SimPlannerConfig';
import { MAP_SAVE_CONFIG, MAP_SAVE_PREFIXES, MAP_SAVE_UNAVAILABLE } from '@/config/mapSaveConfig';
import { TELEOP_TOPICS } from '@/config/teleopGatewayConfig';
import { A2W_LIVE_CONFIG, A2W_TOPICS } from '@/config/unitreeA2wConfig';
import { NETWORK_VALIDATION } from '@/config/workbenchConfig';
import type {
  ConnectionStatus, DeviceProfile, GoalPoint3D, GoalPublishAvailability, GoalPublishBlockReason, GoalPublishReceipt,
  HardwareMetrics, LiveProfileId, MapPoseState, MapSaveRequest, OccupancyGridData, PathData,
  PlannerParameterResult, PlannerParameterUpdateResult, PointCloudData, Pose2D, Pose3D,
  RobotDataSource, RobotTelemetrySnapshot, RosParamMap, RosParamScalar, SceneMarker, SceneSnapshot, TopicMeta, Twist2D,
} from '@/data/contracts';
import { encodePointStamped, MAX_ROS_STAMP_NS } from './cdr';
import {
  FoxgloveClient, type FoxgloveChannel, type FoxgloveParameter, type FoxgloveParameterWrite, type FoxgloveSocketFactory,
} from './foxgloveClient';
import { LiveTeleop } from './liveTeleop';
import { loadMapAssets } from './mapAssetClient';
import { MapSaveClient } from './mapSaveClient';
import {
  decodeAlignment, decodeClock, decodeLaserScan, decodeMarker, decodeOccupancyGrid, decodeOdometry, decodePath,
  decodePointCloud, decodeSceneMarkers, decodeTf, decodeTwistStamped, stampNs, yawFromQuaternion, type CloudDecodeBuffers,
} from './rosDecoders';
import { summarizeRosMessage } from './rosSummary';
import { TfBuffer } from './tfBuffer';

const TF = '/tf';
const STATIC_TF = '/tf_static';
const ALIGNMENT = '/localizer/alignment';
const SENSOR_ODOM = '/fast_lio/odometry_sensor';
const BASE_ODOM = '/fast_lio/odometry_base';
const TF_TYPE = 'tf2_msgs/msg/TFMessage';
const CLOUD_TYPE = 'sensor_msgs/msg/PointCloud2';
const PATH_TYPE = 'nav_msgs/msg/Path';
const CLOCK_TYPE = GO2_SIM_TOPIC_TYPES[GO2_SIM_TOPICS.clock];
const MARKER_TYPE = 'visualization_msgs/msg/Marker';
const MARKER_ARRAY_TYPE = 'visualization_msgs/msg/MarkerArray';
const LASER_SCAN_TYPE = 'sensor_msgs/msg/LaserScan';
const GRID_TYPE = 'nav_msgs/msg/OccupancyGrid';
const ODOM_TYPE = 'nav_msgs/msg/Odometry';
const VELOCITY_TYPE = 'geometry_msgs/msg/TwistStamped';
const ALIGNMENT_TYPE = 'localizer_interfaces/msg/Alignment';
const TELEOP_READ_TOPICS = new Set<string>([TELEOP_TOPICS.capabilities, TELEOP_TOPICS.state]);
const STRING = 'std_msgs/msg/String';
const A2W_TOPIC_TYPES: Readonly<Record<string, string>> = {
  [TF]: TF_TYPE, [STATIC_TF]: TF_TYPE, [ALIGNMENT]: ALIGNMENT_TYPE,
  [SENSOR_ODOM]: ODOM_TYPE, [BASE_ODOM]: ODOM_TYPE,
  [A2W_TOPICS.lioCloud]: CLOUD_TYPE, [A2W_TOPICS.lioBodyCloud]: CLOUD_TYPE,
  [A2W_TOPICS.pcdRos]: CLOUD_TYPE, [A2W_TOPICS.tomogramRos]: CLOUD_TYPE,
  [A2W_TOPICS.trajectory]: PATH_TYPE, [A2W_TOPICS.pct]: PATH_TYPE, [A2W_TOPICS.pctRaw]: PATH_TYPE,
  [A2W_TOPICS.loopMarkers]: MARKER_ARRAY_TYPE,
  [A2W_TOPICS.scan]: MARKER_TYPE,
  [A2W_TOPICS.velocity]: VELOCITY_TYPE,
  [TELEOP_TOPICS.capabilities]: STRING, [TELEOP_TOPICS.state]: STRING,
};
const A2W_STATIC_TOPICS = new Set<string>([STATIC_TF, A2W_TOPICS.tomogramRos, A2W_TOPICS.pcdRos]);
const A2W_CLOCK_TOPICS = new Set<string>([
  TF, SENSOR_ODOM, BASE_ODOM, A2W_TOPICS.lioCloud, A2W_TOPICS.lioBodyCloud, A2W_TOPICS.velocity,
]);
const GO2_SIM_STATIC_TOPICS = new Set<string>([GO2_SIM_TOPICS.tfStatic]);
const MAX_ACTIVE_MARKERS = 512;
const MAX_ACTIVE_MARKER_POINTS = 100_000;
const ASSETS = [A2W_TOPICS.pcd, A2W_TOPICS.tomogram];
const PATHS = new Set<string>([
  A2W_TOPICS.pct, A2W_TOPICS.pctRaw, A2W_TOPICS.scan,
  GO2_SIM_TOPICS.pctPath, GO2_SIM_TOPICS.scanPath,
]);

function isScalarParam(value: unknown): value is RosParamScalar {
  return typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) || typeof value === 'string';
}

function toRosParamMap(parameters: readonly FoxgloveParameter[]): RosParamMap {
  const values: Record<string, RosParamScalar> = {};
  for (const param of parameters) {
    if (isScalarParam(param.value)) values[param.name] = param.value;
  }
  return values;
}

function validateGo2ScanParam(spec: Go2SimPlannerParamSpec, value: RosParamScalar): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${spec.label} 必须为有效数值`);
  }
  if (spec.min !== undefined && value < spec.min) {
    throw new Error(`${spec.label} 不能小于 ${spec.min}`);
  }
  if (spec.exclusiveMin !== undefined && value <= spec.exclusiveMin) {
    throw new Error(`${spec.label} 必须大于 ${spec.exclusiveMin}`);
  }
  if (spec.max !== undefined && value > spec.max) {
    throw new Error(`${spec.label} 不能大于 ${spec.max}`);
  }
  if (spec.exclusiveMax !== undefined && value >= spec.exclusiveMax) {
    throw new Error(`${spec.label} 必须小于 ${spec.exclusiveMax}`);
  }
  return value;
}

const A2W_LIVE = 'A2W 网关接入';
const WAITING_ROBOT_CLOCK = '等待机器人 ROS 时钟同步';
const CLOCK_SOURCE_PRIORITY = { alignment: 3, server_time: 2, message: 1 } as const;
const UNAVAILABLE: HardwareMetrics = {
  cpuPercent: 0, memoryUsedGb: 0, memoryTotalGb: 0, cpuTempC: null,
  updatedAt: 0, freshness: 'unavailable', sourceLabel: '硬件监控未接入',
};
const INITIAL_POSE: Pose2D = { x: 0, y: 0, yawRad: 0, frameId: '' };
const ZERO_TWIST: Twist2D = { vx: 0, vy: 0, wz: 0 };
const EMPTY_PATH: PathData = { frameId: '', points: [] };
const stopped = ({ vx, vy, wz }: Twist2D) => vx === 0 && vy === 0 && wz === 0;

interface Received {
  now: number;
  sinceUpdate: number;
  hz: number;
  frameId?: string;
  note?: string;
  summary: unknown;
}
interface LiveSourceOptions {
  profile?: LiveProfileId;
  socketFactory?: FoxgloveSocketFactory;
  fetcher?: typeof fetch;
  url?: string;
  deviceName?: string;
  domainId?: number;
}

interface StoredMarker {
  namespace: string;
  marker: SceneMarker;
  expiresAtMs: number;
  expiresAtNs?: bigint;
}

interface MarkerTopic {
  entries: Map<string, StoredMarker>;
  snapshot: readonly SceneMarker[];
}

interface RobotClockAnchor {
  robotNs: bigint;
  localMs: number;
  source: keyof typeof CLOCK_SOURCE_PRIORITY;
}

function websocketUrl(path: string): string {
  const url = new URL(path, window.location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.href;
}

function manualEndpoint(value: string | undefined) {
  if (!value) return;
  try {
    const url = new URL(value);
    if ((url.protocol === 'ws:' || url.protocol === 'wss:') && !url.username && !url.password && !url.hash) return url;
  } catch {
    return;
  }
}

export class LiveRobotDataSource implements RobotDataSource {
  readonly mode = 'live' as const;
  readonly liveProfile: LiveProfileId;
  readonly teleop?: LiveTeleop;
  readonly demoControls = { setTwist() {}, applyInitialPose() {} };

  private readonly simulation: boolean;
  private readonly a2w: boolean;
  private readonly config: typeof A2W_LIVE_CONFIG | typeof GO2_SIM_LIVE_CONFIG;
  private readonly gatewayName: string;
  private readonly topicTypes: Readonly<Record<string, string>>;
  private readonly staticTopics: ReadonlySet<string>;
  private readonly device: DeviceProfile;
  private readonly devices: readonly DeviceProfile[];
  private readonly endpoint: URL | undefined;
  private readonly mapSaver: MapSaveClient | null;
  private readonly mapSaveRequests = new Set<AbortController>();
  private lastFrameSignature = '';
  private readonly cloudBuffers = new Map<string, CloudDecodeBuffers>();
  private readonly statusSubscribers = new Set<(status: ConnectionStatus, device: DeviceProfile | null) => void>();
  private readonly poseSubscribers = new Set<(pose: Pose2D, twist: Twist2D) => void>();
  private readonly telemetrySubscribers = new Set<(snapshot: RobotTelemetrySnapshot) => void>();
  private readonly topicSubscribers = new Map<string, Set<(payload: unknown) => void>>();
  private readonly topicListeners = new Set<() => void>();
  private readonly frames: TfBuffer;
  private readonly received = new Map<string, Received>();
  private readonly decoderErrors = new Map<string, string>();
  private clouds: Record<string, PointCloudData> = {};
  private paths: Record<string, PathData> = {};
  private grids: Record<string, OccupancyGridData> = {};
  private readonly markers = new Map<string, MarkerTopic>();
  private catalog = new Map<string, FoxgloveChannel>();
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
  private note: string;
  private pose = INITIAL_POSE;
  private twist = ZERO_TWIST;
  private measuredVelocity: { twist: Twist2D; receivedAt: number; stamp: bigint } | undefined;
  private telemetryTimer: ReturnType<typeof setInterval> | undefined;
  private velocityDeadline: ReturnType<typeof setTimeout> | undefined;
  private parameterSession = new AbortController();
  private localKey: string | undefined;
  private localExpiresAt = 0;
  private pathClearStamp = 0n;
  private bodyStamp: bigint | undefined;
  private alignment: ReturnType<typeof decodeAlignment> | undefined;
  private alignmentExpiry = 0;
  private clockAnchor: RobotClockAnchor | undefined;
  private alignmentValidSinceRobotNs: bigint | undefined;
  private lastGoalSentAtMs: number | undefined;
  private goalCooldownTimer: ReturnType<typeof setTimeout> | undefined;
  private lastGoalBlockReason: GoalPublishBlockReason | undefined;
  private sceneEpoch = 0;
  private simClockStamp: bigint | undefined;

  constructor(private readonly options: LiveSourceOptions = {}) {
    this.liveProfile = options.profile ?? 'a2w';
    const mapSavePrefix = MAP_SAVE_PREFIXES[this.liveProfile];
    this.mapSaver = mapSavePrefix ? new MapSaveClient(mapSavePrefix, options.fetcher) : null;
    this.simulation = this.liveProfile === 'go2_sim';
    this.a2w = this.liveProfile === 'a2w';
    const generic = this.liveProfile === 'generic';
    this.endpoint = generic ? manualEndpoint(options.url) : undefined;
    this.config = this.simulation ? GO2_SIM_LIVE_CONFIG : A2W_LIVE_CONFIG;
    this.gatewayName = this.simulation ? GO2_SIM_LIVE_CONFIG.gatewayName : this.a2w ? 'A2W' : 'ROS 2';
    this.topicTypes = this.simulation ? GO2_SIM_TOPIC_TYPES : this.a2w ? A2W_TOPIC_TYPES : {};
    this.staticTopics = this.a2w ? A2W_STATIC_TOPICS : GO2_SIM_STATIC_TOPICS;
    this.frames = this.simulation ? new TfBuffer({ ...GO2_SIM_LIVE_CONFIG, worldFrame: GO2_SIM_SCENE.worldFrame }) :
      generic ? new TfBuffer({ ...GO2_SIM_LIVE_CONFIG, worldFrame: 'odom' }) : new TfBuffer();
    const remoteOnly = this.simulation ? '仿真只读接入' : this.a2w ? A2W_LIVE : 'ROS 2 只读接入';
    this.device = {
      id: this.simulation ? GO2_SIM_DEVICE_ID : this.a2w ? 'unitree-a2w' : 'generic-ros',
      name: this.simulation ? GO2_SIM_LIVE_CONFIG.gatewayName :
        this.a2w ? 'Unitree A2W' : options.deviceName?.trim() || 'ROS 2 网关',
      ip: this.endpoint?.hostname ?? '', chassisType: 'omnidirectional',
      chassisLabel: this.simulation ? GO2_SIM_LIVE_CONFIG.chassisLabel : this.a2w ? '四足轮腿' : '未检测',
      domainId: generic ? options.domainId ?? NETWORK_VALIDATION.domainId.defaultValue : this.config.robotDomainId,
      agentReady: true,
      description: this.simulation ? GO2_SIM_LIVE_CONFIG.deviceDescription :
        this.a2w ? '通过当前站点的 A2W 网关查看 ROS 2 图层，并下发导航目标与遥控指令' : '通过手动配置的 Foxglove 网关读取 ROS 2 话题',
      capabilities: {
        canTeleop: false, supportsStrafe: false, canNavigate: false, canMapping: false, canSaveMap: false,
        hardMaxVx: 0, hardMaxVy: 0, hardMaxWz: 0,
        disabledReasons: { navigate: remoteOnly, mapping: remoteOnly, saveMap: remoteOnly },
      },
    };
    this.devices = [this.device];
    if (this.a2w) this.teleop = new LiveTeleop(() => this.refreshTopics());
    this.note = `${this.gatewayName} 网关未连接`;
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
  getLiveSceneEpoch() { return this.sceneEpoch; }

  getGoalPublishAvailability(): GoalPublishAvailability {
    const goalConfig = this.simulation ? GO2_SIM_LIVE_CONFIG : A2W_LIVE_CONFIG;
    const { goalFrameId: frameId, goalTopic: topic, goalCooldownMs } = goalConfig;
    const unavailable = { ready: false, gatewaySupported: false, frameId, topic };
    if (!this.a2w && !this.simulation) {
      return { ...unavailable, blockReason: 'unsupported_gateway', reason: '当前连接不支持目标点下发' };
    }
    if (this.status !== 'connected') {
      return { ...unavailable, blockReason: 'disconnected', reason: `请先连接 ${this.gatewayName} 网关` };
    }
    if (!this.client?.canClientPublish() || (this.a2w && !this.teleop)) {
      const yamlHint = this.simulation ? 'deploy/go2-sim/foxglove.yaml' : 'deploy/a2w/foxglove.yaml';
      return { ...unavailable, blockReason: 'unsupported_gateway',
        reason: `当前网关不支持指令发布，请使用 ${yamlHint} 启动 Foxglove Bridge` };
    }

    const blocked = { ...unavailable, gatewaySupported: true };
    if (this.a2w && this.teleop) {
      if (this.teleop.getSnapshot().state?.staticNavPreempted) {
        return { ...blocked, blockReason: 'static_nav_preempted', reason: '静态导航已被遥控抢占，重新启动导航后可发送目标' };
      }
      if (this.teleop.navBlocked()) {
        return { ...blocked, blockReason: 'teleop_active', reason: '遥控持有控制权或急停已锁存，暂不能发送导航目标' };
      }
    }
    const now = performance.now();
    const localizerMode = this.a2w && this.isLocalizerMode();
    if (localizerMode && !this.isAligned(now)) {
      return { ...blocked, blockReason: 'waiting_alignment', reason: '等待重定位对齐有效' };
    }
    if (this.simulation) {
      if (!this.frames.getKnownFrames().has(frameId) || !this.frames.getTransform(frameId, 'body', undefined, now, true)) {
        return { ...blocked, blockReason: 'missing_map_frame', reason: '未检测到 map → body 坐标系，请确认仿真导航栈已启动' };
      }
    } else if (!localizerMode && !this.frames.getKnownFrames().has(frameId)) {
      return { ...blocked, blockReason: 'missing_map_frame', reason: '未检测到 map 坐标系，请确认导航栈已启动' };
    }
    if (this.estimateRobotStampNs(now) === undefined) {
      return { ...blocked, blockReason: 'waiting_clock', reason: WAITING_ROBOT_CLOCK };
    }
    if (this.lastGoalSentAtMs !== undefined) {
      const cooldownRemainingMs = goalCooldownMs - (now - this.lastGoalSentAtMs);
      if (cooldownRemainingMs > 0) {
        return { ...blocked, blockReason: 'cooldown', cooldownRemainingMs, reason: '发送过于频繁，请稍候' };
      }
    }
    return { ready: true, gatewaySupported: true, frameId, topic };
  }

  publishNavGoal(goal: GoalPoint3D): GoalPublishReceipt {
    const goalConfig = this.simulation ? GO2_SIM_LIVE_CONFIG : A2W_LIVE_CONFIG;
    const { goalTopic: topic, goalFrameId, goalMaxHorizontalM, goalMaxVerticalM, goalSchemaName, goalCooldownMs } = goalConfig;
    const { frameId, x, y, z } = goal;
    const receipt = { topic, sentAtMs: Date.now() };
    if (frameId !== goalFrameId || ![x, y, z].every(Number.isFinite) ||
      Math.abs(x) > goalMaxHorizontalM || Math.abs(y) > goalMaxHorizontalM || Math.abs(z) > goalMaxVerticalM) {
      return { ...receipt, ok: false, blockReason: 'invalid_coordinates', message: '目标点坐标系或坐标范围无效' };
    }
    const availability = this.getGoalPublishAvailability();
    if (!availability.ready) {
      return { ...receipt, ok: false, blockReason: availability.blockReason, message: availability.reason ?? '目标点暂不可发送' };
    }
    const now = performance.now();
    const rosStampNs = this.estimateRobotStampNs(now);
    if (rosStampNs === undefined) {
      return { ...receipt, ok: false, blockReason: 'waiting_clock', message: WAITING_ROBOT_CLOCK };
    }
    let payload: Uint8Array;
    try {
      payload = encodePointStamped({ frameId, stampNs: rosStampNs, x, y, z });
    } catch (error) {
      return { ...receipt, ok: false, blockReason: 'send_failed',
        message: error instanceof Error ? error.message : '目标点编码失败' };
    }
    if (!this.client?.publishClientMessage(topic, goalSchemaName, payload)) {
      return { ...receipt, ok: false, blockReason: 'send_failed', message: `目标点发送失败，请检查 ${this.gatewayName} 网关连接` };
    }

    this.lastGoalSentAtMs = now;
    clearTimeout(this.goalCooldownTimer);
    this.goalCooldownTimer = setTimeout(() => {
      this.goalCooldownTimer = undefined;
      this.refreshTopics();
      this.publishTelemetry();
    }, goalCooldownMs);
    this.refreshTopics();
    this.publishTelemetry();
    return { ok: true, goal, topic, sentAtMs: Date.now(), rosStampNs, message: '已下发 /clicked_point，等待导航栈规划' };
  }

  private async runWithParameterTimeout<T>(
    timeoutMs: number,
    timeoutMessage: string,
    signal: AbortSignal | undefined,
    task: (requestSignal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const connection = this.parameterSession.signal;
    const request = new AbortController();
    const abort = () => request.abort(signal?.reason);
    const timeout = setTimeout(() => request.abort(new Error(timeoutMessage)), timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    connection.addEventListener('abort', abort, { once: true });
    if (signal?.aborted || connection.aborted) abort();
    try {
      request.signal.throwIfAborted();
      const result = await task(request.signal);
      request.signal.throwIfAborted();
      return result;
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      connection.removeEventListener('abort', abort);
    }
  }

  private parameterTarget(serverId: 'pct' | 'scan') {
    if (this.a2w) {
      return {
        keys: A2W_PLANNER_PARAM_KEYS[serverId],
        nodes: A2W_PLANNER_SERVERS[serverId].nodes,
        writable: A2W_PLANNER_WRITABLE_SPECS[serverId],
        timeoutMs: A2W_LIVE_CONFIG.plannerParamsTimeoutMs,
        yamlPath: 'deploy/a2w/foxglove.yaml',
      };
    }
    if (this.simulation && serverId === 'scan') {
      return {
        keys: GO2_SIM_SCAN_PARAM_KEYS,
        nodes: [GO2_SIM_SCAN_NODE] as const,
        writable: GO2_SIM_SCAN_WRITABLE_SPECS,
        timeoutMs: GO2_SIM_LIVE_CONFIG.parameterTimeoutMs,
        yamlPath: 'deploy/go2-sim/foxglove.yaml',
      };
    }
    return null;
  }

  async queryParameters(serverId: 'pct' | 'scan', signal?: AbortSignal): Promise<PlannerParameterResult> {
    const target = this.parameterTarget(serverId);
    if (!target) throw new Error('当前连接不支持查询该规划器参数');
    if (this.status !== 'connected') throw new Error(`请先连接 ${this.gatewayName} 网关`);
    const client = this.client;
    if (!client?.canQueryParameters()) {
      throw new Error(`当前网关未开启参数协议，请使用最新 ${target.yamlPath} 重启 Foxglove Bridge`);
    }
    const raw = await this.runWithParameterTimeout(
      target.timeoutMs,
      `查询 ${serverId.toUpperCase()} Planner 参数超时`,
      signal,
      (requestSignal) => client.getParameters(target.keys, requestSignal),
    );
    const values = toRosParamMap(raw);
    const unavailableNodes: Record<string, 'not_ready'> = {};
    for (const node of target.nodes) {
      const prefix = `${node}.`;
      if (!Object.keys(values).some((key) => key.startsWith(prefix))) {
        unavailableNodes[node] = 'not_ready';
      }
    }
    return { values, unavailableNodes };
  }

  async setParameters(
    serverId: 'pct' | 'scan',
    updates: Readonly<Record<string, RosParamScalar>>,
    signal?: AbortSignal,
  ): Promise<PlannerParameterUpdateResult> {
    const target = this.parameterTarget(serverId);
    if (!target) throw new Error('当前连接不支持在线修改规划器参数');
    if (this.status !== 'connected') throw new Error(`请先连接 ${this.gatewayName} 网关`);
    const client = this.client;
    if (!client?.canQueryParameters()) {
      throw new Error(`当前网关未开启参数协议，请使用最新 ${target.yamlPath} 重启 Foxglove Bridge`);
    }
    const entries = Object.entries(updates);
    if (entries.length === 0) {
      return { values: {}, appliedKeys: [], rejectedKeys: [] };
    }
    const writes: FoxgloveParameterWrite[] = entries.map(([key, rawValue]) => {
      const spec = target.writable[key];
      if (!spec) throw new Error(`参数 ${key} 不允许在线修改`);
      if ('valueType' in spec && spec.valueType === 'boolean') {
        if (typeof rawValue !== 'boolean') throw new Error(`${spec.label} 必须为布尔值`);
        return { name: key, value: rawValue };
      }
      return { name: key, value: validateGo2ScanParam(spec as Go2SimPlannerParamSpec, rawValue), type: 'float64' };
    });
    return this.runWithParameterTimeout(
      target.timeoutMs,
      `下发 ${serverId.toUpperCase()} Planner 参数超时`,
      signal,
      async (requestSignal) => {
        const ack = await client.setParameters(writes, requestSignal);
        const ackValues = toRosParamMap(ack);
        const appliedKeys: string[] = [];
        const rejectedKeys: string[] = [];
        for (const write of writes) {
          const actual = ackValues[write.name];
          const matched = typeof write.value === 'boolean'
            ? actual === write.value
            : typeof actual === 'number' && typeof write.value === 'number' && Math.abs(actual - write.value) <= 1e-6;
          if (matched) appliedKeys.push(write.name);
          else rejectedKeys.push(write.name);
        }
        const full = await client.getParameters(target.keys, requestSignal);
        const values = { ...ackValues, ...toRosParamMap(full) };
        const message = rejectedKeys.length === 0
          ? `已应用 ${appliedKeys.length} 项参数`
          : appliedKeys.length > 0
            ? `已应用 ${appliedKeys.length} 项，${rejectedKeys.length} 项被节点拒绝`
            : '参数修改被规划器节点拒绝，请检查约束条件';
        return { values, appliedKeys, rejectedKeys, message };
      },
    );
  }

  getMapSaveStatus(signal?: AbortSignal) {
    return this.runMapSaveRequest(MAP_SAVE_CONFIG.statusTimeoutMs, signal, (client, request) => client.status(request));
  }

  startMapSave(input: MapSaveRequest, signal?: AbortSignal) {
    return this.runMapSaveRequest(MAP_SAVE_CONFIG.requestTimeoutMs, signal, (client, request) => client.startJob(input, request));
  }

  getMapSaveJob(jobId: string, signal?: AbortSignal) {
    return this.runMapSaveRequest(MAP_SAVE_CONFIG.requestTimeoutMs, signal, (client, request) => client.getJob(jobId, request));
  }

  cancelMapSaveJob(jobId: string, signal?: AbortSignal) {
    return this.runMapSaveRequest(MAP_SAVE_CONFIG.requestTimeoutMs, signal, (client, request) => client.cancelJob(jobId, request));
  }

  private async runMapSaveRequest<T>(
    timeoutMs: number, signal: AbortSignal | undefined, run: (client: MapSaveClient, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (!this.mapSaver) throw new Error(MAP_SAVE_UNAVAILABLE.unsupported);
    if (this.status !== 'connected') throw new Error(MAP_SAVE_UNAVAILABLE.disconnected);
    signal?.throwIfAborted();
    const generation = this.generation;
    const request = new AbortController();
    const abort = () => request.abort(signal?.reason);
    const timeout = setTimeout(() => request.abort(new Error('地图保存请求超时')), timeoutMs);
    this.mapSaveRequests.add(request);
    signal?.addEventListener('abort', abort, { once: true });
    try {
      const result = await run(this.mapSaver, request.signal);
      if (generation !== this.generation) request.abort();
      request.signal.throwIfAborted();
      return result;
    } catch (error) {
      request.signal.throwIfAborted();
      throw error;
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      this.mapSaveRequests.delete(request);
    }
  }

  getTelemetrySnapshot(): RobotTelemetrySnapshot {
    if ((!this.a2w && !this.simulation) || this.status !== 'connected') {
      return {
        velocity: { status: 'disconnected' },
        mapPose: { status: 'unavailable', note: `等待 ${this.gatewayName} 网关连接`, fallbackPose: null },
      };
    }
    const now = performance.now();
    const sample = this.measuredVelocity;
    return {
      velocity: !sample ? { status: 'unpublished' }
        : now - sample.receivedAt >= A2W_LIVE_CONFIG.velocityTimeoutMs ? { status: 'stale' }
          : { status: 'active', frameId: 'base', twist: sample.twist },
      mapPose: this.getMapPose(now),
    };
  }

  subscribeTelemetry(cb: (snapshot: RobotTelemetrySnapshot) => void) {
    this.telemetrySubscribers.add(cb);
    cb(this.getTelemetrySnapshot());
    this.syncTelemetryTimer();
    this.syncTopics();
    return () => {
      this.telemetrySubscribers.delete(cb);
      this.syncTelemetryTimer();
      this.syncTopics();
    };
  }

  private getMapPose(now: number): MapPoseState {
    const aligned = this.isAligned(now);
    const poseIn = (frameId: string, childFrameId: string): Pose3D | null => {
      const transform = this.frames.getTransform(frameId, childFrameId, undefined, now, aligned);
      if (!transform) return null;
      const [x, y, z] = transform.translation;
      return { x, y, z, yawRad: yawFromQuaternion(transform.rotation), frameId, childFrameId };
    };
    const mapPose = this.simulation ? poseIn('map', 'body') : (poseIn('map', 'base') ?? poseIn('map', 'body'));
    if (aligned && mapPose) return { status: 'ok', pose: mapPose };
    const worldFrame = this.simulation ? GO2_SIM_SCENE.worldFrame : 'camera_init';
    const fallbackPose = this.simulation ? poseIn(worldFrame, 'body') : (poseIn(worldFrame, 'base') ?? poseIn(worldFrame, 'body'));
    if (!aligned) return { status: 'waiting_alignment', note: '等待重定位对齐', fallbackPose };
    return {
      status: 'unavailable',
      note: this.frames.getKnownFrames().has('map') ? '地图位姿不可用' : 'map 未发布',
      fallbackPose,
    };
  }

  private syncTelemetryTimer() {
    if (this.telemetrySubscribers.size === 0 || this.status !== 'connected' || (!this.a2w && !this.simulation)) {
      clearInterval(this.telemetryTimer);
      this.telemetryTimer = undefined;
      clearTimeout(this.velocityDeadline);
      return;
    }
    this.telemetryTimer ??= setInterval(() => this.publishTelemetry(), A2W_LIVE_CONFIG.telemetryIntervalMs);
    this.scheduleVelocityExpiry();
  }

  private scheduleVelocityExpiry() {
    clearTimeout(this.velocityDeadline);
    if (this.measuredVelocity) {
      const remainingMs = this.measuredVelocity.receivedAt + A2W_LIVE_CONFIG.velocityTimeoutMs - performance.now();
      if (remainingMs > 0) this.velocityDeadline = setTimeout(() => this.publishTelemetry(), Math.ceil(remainingMs));
    }
  }

  private publishTelemetry() {
    if (this.telemetrySubscribers.size === 0) return;
    const snapshot = this.getTelemetrySnapshot();
    for (const cb of this.telemetrySubscribers) cb(snapshot);
  }

  private ingestMeasuredVelocity(decoded: ReturnType<typeof decodeTwistStamped>, now: number) {
    const stamp = stampNs(decoded.header.stamp);
    if (decoded.header.frame_id !== 'base' || stamp <= 0n) throw new Error('速度反馈需要 base 坐标系和有效时间戳');
    const previous = this.measuredVelocity;
    if (previous?.stamp === stamp) return;
    const { linear, angular } = decoded.twist;
    const twist = { vx: linear.x, vy: linear.y, wz: angular.z };
    this.measuredVelocity = { twist, stamp, receivedAt: now };
    if (!this.telemetrySubscribers.size) return;
    this.scheduleVelocityExpiry();
    if (!previous || now - previous.receivedAt >= A2W_LIVE_CONFIG.velocityTimeoutMs || (stopped(twist) && !stopped(previous.twist))) {
      this.publishTelemetry();
    }
  }

  connect(deviceId: string): boolean {
    if (deviceId !== this.device.id) return false;
    if (this.liveProfile === 'generic' && !this.endpoint) {
      this.setStatus('disconnected', '请输入有效的 Foxglove WebSocket 地址');
      return false;
    }
    this.disconnect();
    this.desired = true;
    this.retry = 0;
    this.startSocket();
    return true;
  }

  disconnect() {
    this.desired = false;
    this.teleop?.detach();
    this.generation++;
    clearTimeout(this.retryTimer);
    clearInterval(this.healthTimer);
    this.client?.dispose();
    this.client = undefined;
    this.catalog.clear();
    this.simClockStamp = undefined;
    this.resetScene();
    this.abortMaps();
    this.setStatus('disconnected', `${this.gatewayName} 网关未连接`);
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

  getLiveTfFrames() {
    return this.frames.getKnownFrames();
  }

  getLiveFrameStatus(target: string, frame: string) {
    if (this.getLiveTransform(target, frame)) return 'online';
    return this.frames.getKnownFrames().has(frame) ? 'unavailable' : 'unpublished';
  }

  getSceneSnapshot(): SceneSnapshot {
    const now = performance.now();
    const aligned = this.isAligned(now);
    const clouds = { ...this.mapClouds };
    for (const [topic, cloud] of Object.entries(this.clouds)) {
      if (this.staticTopics.has(topic) || now - (this.received.get(topic)?.now ?? 0) <= this.config.streamTimeoutMs) clouds[topic] = cloud;
    }
    const paths = { ...this.paths };
    if (this.a2w && now >= this.localExpiresAt) delete paths[A2W_TOPICS.scan];
    if (!aligned) for (const topic of PATHS) delete paths[topic];
    const markers: Record<string, readonly SceneMarker[]> = {};
    for (const [topic, state] of this.markers) {
      markers[topic] = this.activeMarkers(state, now);
    }
    const gridSize = this.simulation ? GO2_SIM_SCENE.gridSize : A2W_SCENE.gridSize;
    return {
      sceneName: this.device.name, bounds: { width: gridSize, height: gridSize }, obstacles: [],
      tfEdges: this.frames.getEdges(now, aligned), occupancyGrids: this.grids, pointClouds: clouds, paths, markers,
      localPath: this.a2w ? paths[A2W_TOPICS.scan] ?? EMPTY_PATH
        : this.simulation ? paths[GO2_SIM_TOPICS.scanPath] ?? EMPTY_PATH : EMPTY_PATH,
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
    this.setStatus('disconnected', `正在连接 ${this.gatewayName} 网关…`);
    try {
      const events = {
        opened: (protocol: string) => {
          if (generation !== this.generation) return;
          this.retry = 0;
          this.healthTimer = setInterval(() => {
            this.teleop?.expire();
            if (!this.isAligned(performance.now())) this.clearNavigation();
            this.refreshTopics();
          }, this.config.healthIntervalMs);
          const client = this.client;
          if (client) this.teleop?.attach(client);
          this.setStatus('connected', `${this.gatewayName} · ${protocol}`);
          if (this.a2w || this.simulation) this.refreshTopics();
          this.ensureMaps();
        },
        closed: (reason: string, retry: boolean) => {
          if (generation === this.generation) this.onSocketClosed(reason, retry);
        },
        catalog: (channels: readonly FoxgloveChannel[]) => {
          if (generation === this.generation) this.updateCatalog(channels);
        },
        message: (ch: FoxgloveChannel, payload: Uint8Array, timestamp: bigint) => {
          if (generation === this.generation) this.onMessage(ch, payload, timestamp);
        },
        serverTime: (timestampNs: bigint) => {
          if (generation !== this.generation || (!this.a2w && !this.simulation) || timestampNs <= 0n) return;
          this.updateRobotClock(timestampNs, performance.now(), 'server_time');
          if (this.lastGoalBlockReason === 'waiting_clock') this.refreshTopics();
        },
        oversizedFrame: (channel: FoxgloveChannel, maxBytes: number) => {
          if (generation === this.generation) {
            this.recordDecoderError(channel.topic, `WebSocket 帧大小超过上限（${maxBytes / 1024 ** 2} MiB）`);
          }
        },
      };
      this.client = new FoxgloveClient(
        this.endpoint?.href ?? this.options.url ?? websocketUrl(this.config.websocketPath), events, this.options.socketFactory, {
          gatewayName: this.gatewayName,
          handshakeMs: this.config.websocketHandshakeMs,
          acceptsChannel: ({ topic, id }) => this.catalog.get(topic)?.id === id,
        },
      );
      this.syncTopics();
    } catch {
      this.onSocketClosed(`无法建立 ${this.gatewayName} WebSocket`, true);
    }
  }

  private onSocketClosed(reason: string, retry: boolean) {
    this.teleop?.detach();
    this.generation++;
    this.client = undefined;
    clearInterval(this.healthTimer);
    this.catalog.clear();
    this.simClockStamp = undefined;
    this.resetScene();
    this.abortMaps();
    this.setStatus('disconnected', reason);
    this.refreshTopics();
    if (this.desired && retry) {
      const delay = Math.min(this.config.retryStartMs * 2 ** this.retry, this.config.retryMaxMs);
      this.retry++;
      this.retryTimer = setTimeout(() => this.startSocket(), delay);
    }
  }

  private setStatus(status: ConnectionStatus, note: string) {
    this.status = status;
    this.note = note;
    if (status === 'disconnected') {
      this.parameterSession.abort();
      for (const request of this.mapSaveRequests) request.abort();
      this.mapSaveRequests.clear();
    } else if (this.parameterSession.signal.aborted) {
      this.parameterSession = new AbortController();
    }
    this.syncTelemetryTimer();
    this.publishTelemetry();
    for (const listener of this.statusSubscribers) listener(status, this.getActiveDevice());
  }

  private updateCatalog(channels: readonly FoxgloveChannel[]) {
    const previous = this.catalog;
    this.catalog = new Map();
    for (const channel of channels) {
      const current = this.catalog.get(channel.topic);
      if (!current || this.channelPriority(channel) > this.channelPriority(current)) this.catalog.set(channel.topic, channel);
    }
    const removed = [...previous.values()].filter(({ topic, id, schemaName, encoding }) => {
      const current = this.catalog.get(topic);
      return current?.id !== id || current.schemaName !== schemaName || current.encoding !== encoding;
    });
    const clockRemoved = !this.a2w && removed.some(({ topic, schemaName }) => topic === GO2_SIM_TOPICS.clock && schemaName === CLOCK_TYPE);
    if (clockRemoved) this.simClockStamp = undefined;
    if (removed.some(({ topic }) => topic === TF || topic === STATIC_TF)) {
      this.resetScene();
      // Read transient-local data again after replacing the TF topology.
      const replayTopics = new Set(this.staticTopics);
      for (const { topic, schemaName } of this.catalog.values()) {
        if (schemaName === GRID_TYPE || schemaName === MARKER_TYPE || schemaName === MARKER_ARRAY_TYPE) replayTopics.add(topic);
      }
      this.syncTopics(replayTopics);
    } else if (clockRemoved) {
      this.resetScene({ preserveStaticTf: true, preserveGrids: true });
    }
    for (const { topic } of removed) {
      this.dropTopic(topic);
      if (TELEOP_READ_TOPICS.has(topic)) this.teleop?.forget(topic);
    }
    if (this.a2w && removed.some(({ topic }) => topic === A2W_TOPICS.pct)) this.clearLocal();
    if (this.a2w && removed.some(({ topic }) => topic === ALIGNMENT)) {
      this.alignmentExpiry = 0;
      this.clearNavigation();
    }
    this.syncTopics();
    this.refreshTopics();
  }

  private syncTopics(exclude?: ReadonlySet<string>) {
    const desired = new Set([...this.layerTopics, ...this.topicSubscribers.keys()]);
    desired.add(TF);
    desired.add(STATIC_TF);
    if (this.a2w) {
      if (desired.has(A2W_TOPICS.scan)) desired.add(A2W_TOPICS.pct);
      desired.add(ALIGNMENT);
      for (const topic of TELEOP_READ_TOPICS) desired.add(topic);
      if (this.telemetrySubscribers.size > 0) desired.add(A2W_TOPICS.velocity);
    } else {
      desired.add(GO2_SIM_TOPICS.clock);
    }
    const odometry = this.poseSubscribers.size > 0 ? this.preferredOdometry() : undefined;
    if (odometry) desired.add(odometry);
    const subscriptions: string[] = [];
    for (const channel of this.catalog.values()) {
      const topic = channel.topic;
      if (!exclude?.has(topic) && desired.has(topic) && (this.isSceneCompatible(channel) || this.topicSubscribers.has(topic))) {
        subscriptions.push(topic);
      } else if (!desired.has(topic)) {
        this.dropTopic(topic);
      }
    }
    this.client?.setTopics(subscriptions);
  }

  private isSceneCompatible(channel: FoxgloveChannel): boolean {
    if (channel.encoding !== 'cdr') return false;
    const topic = channel.topic;
    const expected = this.topicTypes[topic] ?? (topic === TF || topic === STATIC_TF ? TF_TYPE :
      topic === GO2_SIM_TOPICS.clock ? CLOCK_TYPE : undefined);
    return !expected || expected === channel.schemaName;
  }

  private channelPriority(channel: FoxgloveChannel) {
    return this.isSceneCompatible(channel) ? 2 : channel.encoding === 'cdr' ? 1 : 0;
  }

  private preferredOdometry(): string | undefined {
    if (this.simulation) return GO2_SIM_TOPICS.odometry;
    const isOdometry = (channel: FoxgloveChannel | undefined) =>
      channel?.schemaName === ODOM_TYPE && this.isSceneCompatible(channel);
    if (this.a2w) return isOdometry(this.catalog.get(BASE_ODOM)) ? BASE_ODOM : SENSOR_ODOM;
    if (isOdometry(this.catalog.get('/odom'))) return '/odom';
    return [...this.catalog.values()].find(isOdometry)?.topic;
  }

  private aheadOfSimulationClock(stamp: bigint | undefined) {
    return stamp !== undefined && this.simClockStamp !== undefined &&
      stamp - this.simClockStamp > GO2_SIM_LIVE_CONFIG.maxClockLeadNs;
  }

  private onMessage(channel: FoxgloveChannel, payload: Uint8Array, timestamp: bigint) {
    const now = performance.now();
    const topic = channel.topic;
    const schemaName = this.isSceneCompatible(channel) ? channel.schemaName : undefined;
    if (schemaName === STRING && TELEOP_READ_TOPICS.has(topic)) this.teleop?.observe(topic, payload);
    let summary: unknown;
    let frameId: string | undefined;
    let note: string | undefined;
    try {
      switch (schemaName) {
        case CLOCK_TYPE: {
          const clockMessage = decodeClock(payload);
          const stamp = stampNs(clockMessage.clock);
          if (!this.a2w && topic === GO2_SIM_TOPICS.clock) {
            if (this.simClockStamp !== undefined && stamp < this.simClockStamp) {
              this.resetScene({ preserveStaticTf: true, preserveGrids: true });
            }
            this.simClockStamp = stamp;
            this.updateRobotClock(stamp, now, 'server_time');
            if (this.lastGoalBlockReason === 'waiting_clock') this.refreshTopics();
          }
          summary = clockMessage;
          break;
        }
        case TF_TYPE: {
          const decoded = decodeTf(payload, topic === STATIC_TF);
          const edges = topic !== STATIC_TF && this.simClockStamp !== undefined ?
            decoded.filter((edge) => !this.aheadOfSimulationClock(edge.stampNs)) : decoded;
          if (decoded.length > 0 && edges.length === 0) return;
          if (topic === TF || topic === STATIC_TF) {
            if (this.a2w) this.checkA2wBodyStamp(edges);
            this.frames.ingest(edges, now);
          }
          summary = { transforms: edges.slice(0, 12).map(({ stampNs, ...edge }) => ({ ...edge, stampNs: stampNs?.toString() })), count: edges.length };
          if (edges.length === 0) note = '当前 TF 消息无有效变换';
          break;
        }
        case ALIGNMENT_TYPE: {
          const value = decodeAlignment(payload);
          summary = { state: value.state, session: value.session, map_id: value.mapId,
            generation: value.generation.toString(), revision: value.revision.toString() };
          if (!this.a2w || topic !== ALIGNMENT) break;
          const current = this.alignment;
          if (current && current.session === value.session && current.sequence >= value.sequence) return;
          const wasAligned = this.isAligned(now);
          if (current && current.session !== value.session) {
            this.resetScene();
            this.syncTopics(new Set([STATIC_TF]));
            this.syncTopics();
          }
          if (current && (current.generation !== value.generation || value.state !== 4)) this.clearNavigation();
          this.alignment = value;
          this.alignmentExpiry = now + Math.min(value.heartbeatMs, value.validityMs);
          if (value.state === 4) {
            const robotNs = stampNs(value.publishedAt);
            if (!wasAligned || !current || current.session !== value.session || current.generation !== value.generation) {
              this.alignmentValidSinceRobotNs = robotNs;
            }
            this.updateRobotClock(robotNs, now, 'alignment');
          }
          break;
        }
        case CLOUD_TYPE: {
          // Decode into a staging buffer, and recycle the previous cloud only after publishing the new reference.
          const staging = this.cloudBuffers.get(topic) ?? { positions: new Float32Array(), scalars: new Float32Array() };
          const { cloud, summary: decoded } = decodePointCloud(payload, this.a2w && topic === A2W_TOPICS.tomogramRos ? 'cost' : 'intensity', staging);
          if (this.aheadOfSimulationClock(cloud.stampNs)) return;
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
        case LASER_SCAN_TYPE: {
          const { cloud, summary: decoded } = decodeLaserScan(payload);
          if (this.aheadOfSimulationClock(cloud.stampNs)) return;
          this.clouds[topic] = cloud;
          frameId = cloud.frameId;
          summary = decoded;
          if (cloud.pointCount === 0) note = '当前激光扫描没有有效点';
          break;
        }
        case GRID_TYPE: {
          const { grid, summary: decoded } = decodeOccupancyGrid(payload);
          if (this.aheadOfSimulationClock(grid.stampNs)) return;
          this.grids[topic] = grid;
          frameId = grid.frameId;
          summary = decoded;
          break;
        }
        case PATH_TYPE: {
          const useSimulationTime = this.simulation || this.simClockStamp !== undefined;
          const { path, summary: decoded } = decodePath(payload, useSimulationTime ? GO2_SIM_SCENE.pathMaxPoints : undefined);
          if (this.aheadOfSimulationClock(path.stampNs)) return;
          frameId = path.frameId || undefined;
          summary = decoded;
          const stamp = path.stampNs ?? 0n;
          const previousStamp = this.paths[topic]?.stampNs ?? 0n;
          if ((!this.a2w || topic !== A2W_TOPICS.trajectory) && stamp > 0n && previousStamp > stamp) return;
          if (path.points.length === 0) {
            note = '当前路径为空';
            if (this.a2w && topic === A2W_TOPICS.pct) {
              this.pathClearStamp = stamp;
              this.dropTopic(A2W_TOPICS.pctRaw);
              this.clearLocal();
            }
          } else if (this.a2w && (topic === A2W_TOPICS.pct || topic === A2W_TOPICS.pctRaw) &&
            (!this.isAligned(now) || (stamp > 0n && stamp <= this.pathClearStamp))) {
            note = '当前路径尚未应用到场景';
            break;
          }
          this.paths[topic] = path;
          break;
        }
        case MARKER_TYPE:
        case MARKER_ARRAY_TYPE: {
          if (this.a2w && topic === A2W_TOPICS.scan) {
            const marker = decodeMarker(payload);
            summary = marker.summary;
            frameId = marker.path?.frameId;
            if (marker.clear && (marker.key === undefined || marker.key === this.localKey)) {
              this.clearLocal();
              break;
            }
            if (!marker.path || !this.isAligned(now)) {
              note = '当前 Marker 未应用到本地路径';
              break;
            }
            const stamp = marker.path.stampNs ?? 0n;
            if ((this.pathClearStamp > 0n && stamp <= this.pathClearStamp) ||
                (this.paths[topic]?.stampNs ?? 0n) > stamp) return;
            this.paths[topic] = marker.path;
            this.localKey = marker.key;
            this.localExpiresAt = now + (marker.lifetimeMs && marker.lifetimeMs > 0 ? marker.lifetimeMs : A2W_LIVE_CONFIG.localPathTimeoutMs);
            break;
          }
          const decoded = decodeSceneMarkers(payload, channel.schemaName === MARKER_ARRAY_TYPE, channel.schema);
          frameId = this.updateMarkers(topic, decoded.updates, now)[0]?.frameId;
          summary = decoded.summary;
          if (decoded.updates.some(({ unsupported }) => unsupported)) note = '包含暂不支持显示的 Marker 类型';
          break;
        }
        case VELOCITY_TYPE: {
          const measurement = decodeTwistStamped(payload);
          frameId = measurement.header.frame_id;
          if (this.a2w && topic === A2W_TOPICS.velocity) this.ingestMeasuredVelocity(measurement, now);
          summary = measurement;
          break;
        }
        case ODOM_TYPE: {
          const odom = decodeOdometry(payload);
          if (this.aheadOfSimulationClock(stampNs(odom.header.stamp))) return;
          const { position, orientation } = odom.pose.pose;
          const { linear, angular } = odom.twist.twist;
          if (topic === this.preferredOdometry()) {
            this.pose = { x: position.x, y: position.y, yawRad: yawFromQuaternion(orientation), frameId: odom.header.frame_id };
            this.twist = { vx: linear.x, vy: linear.y, wz: angular.z };
            for (const cb of this.poseSubscribers) cb(this.pose, this.twist);
          }
          frameId = odom.header.frame_id;
          summary = odom;
          break;
        }
        default: {
          const decoded = summarizeRosMessage(channel, payload);
          summary = decoded.summary;
          frameId = decoded.frameId;
          note = decoded.note;
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'ROS 2 消息无效';
      this.recordDecoderError(topic, message);
      return;
    }
    if (this.a2w && schemaName && timestamp > 0n && A2W_CLOCK_TOPICS.has(topic)) {
      this.updateRobotClock(timestamp, now, 'message');
    }
    const recovered = this.decoderErrors.delete(topic);
    const previous = this.received.get(topic);
    const publish = !previous || now - previous.sinceUpdate >= this.config.inspectorIntervalMs;
    const hz = previous ? (previous.hz * 0.8 + 0.2 * (1000 / Math.max(1, now - previous.now))) : 0;
    this.received.set(topic, { now, sinceUpdate: publish ? now : previous.sinceUpdate, hz, frameId, note, summary });
    if (publish) for (const listener of this.topicSubscribers.get(topic) ?? []) listener(summary);
    const isTransformUpdate = channel.schemaName === TF_TYPE || channel.schemaName === ALIGNMENT_TYPE;
    if (!previous || previous.note !== note || recovered ||
        (this.lastGoalBlockReason === 'waiting_clock' && this.estimateRobotStampNs(now) !== undefined) ||
        (isTransformUpdate && this.frameSignature(now) !== this.lastFrameSignature)) this.refreshTopics();
  }

  private recordDecoderError(topic: string, message: string) {
    if (this.decoderErrors.get(topic) === message) return;
    this.decoderErrors.set(topic, message);
    this.refreshTopics();
  }

  private checkA2wBodyStamp(edges: ReturnType<typeof decodeTf>) {
    for (const edge of edges) {
      if (edge.parentFrame !== 'camera_init' || edge.childFrame !== 'body' || edge.stampNs === undefined) continue;
      if (this.bodyStamp !== undefined && this.bodyStamp - edge.stampNs > A2W_LIVE_CONFIG.clockRewindNs) {
        this.resetScene();
        this.syncTopics(new Set([STATIC_TF]));
        this.syncTopics();
      }
      if (this.bodyStamp === undefined || edge.stampNs > this.bodyStamp) this.bodyStamp = edge.stampNs;
    }
  }

  private isLocalizerMode() {
    return this.catalog.has(ALIGNMENT) || this.alignment !== undefined;
  }

  private isAligned(now: number) {
    if (!this.a2w) return true;
    return !this.isLocalizerMode() || (this.alignment?.state === 4 && now < this.alignmentExpiry);
  }

  private updateRobotClock(robotNs: bigint, localMs: number, source: RobotClockAnchor['source']) {
    if (robotNs < 0n || robotNs > MAX_ROS_STAMP_NS) return;
    const anchor = this.clockAnchor;
    if (anchor && anchor.robotNs - robotNs > A2W_LIVE_CONFIG.clockRewindNs) {
      if (this.isLocalizerMode()) this.alignmentValidSinceRobotNs = robotNs;
    } else if (anchor) {
      const estimated = this.estimateRobotStampNs(localMs);
      if (estimated !== undefined && robotNs < estimated) {
        if (CLOCK_SOURCE_PRIORITY[source] < CLOCK_SOURCE_PRIORITY[anchor.source] ||
          (source === anchor.source && robotNs < anchor.robotNs)) return;
        robotNs = estimated;
      }
    }
    this.clockAnchor = { robotNs, localMs, source };
  }

  private estimateRobotStampNs(nowMs: number): bigint | undefined {
    const anchor = this.clockAnchor;
    if (!anchor || nowMs - anchor.localMs > A2W_LIVE_CONFIG.clockAnchorMaxAgeMs) return;
    const estimated = anchor.robotNs + BigInt(Math.max(0, Math.round((nowMs - anchor.localMs) * 1e6)));
    if (estimated > MAX_ROS_STAMP_NS) return;
    if (this.isLocalizerMode() && this.alignmentValidSinceRobotNs !== undefined &&
      estimated < this.alignmentValidSinceRobotNs) return;
    return estimated;
  }

  private updateMarkers(topic: string, updates: ReturnType<typeof decodeSceneMarkers>['updates'], now: number) {
    const next = new Map(this.markers.get(topic)?.entries);
    this.expireMarkers(next, now);
    for (const { key, ns, action, stamp, marker, lifetimeNs } of updates) {
      if (this.aheadOfSimulationClock(stamp)) continue;
      if (action === 3) {
        if (ns) {
          for (const [id, { namespace }] of next) if (namespace === ns) next.delete(id);
        } else {
          next.clear();
        }
      } else if (action === 2 || (action === 0 && !marker)) {
        next.delete(key);
      } else if (action === 0 && marker) {
        const expiresAtNs = lifetimeNs > 0n && this.simClockStamp !== undefined ? this.simClockStamp + lifetimeNs : undefined;
        const expiresAtMs = lifetimeNs > 0n && expiresAtNs === undefined ? now + Number(lifetimeNs) / 1e6 : Infinity;
        next.set(key, { namespace: ns, marker, expiresAtNs, expiresAtMs });
      }
    }
    const count = [...next.values()].reduce((total, { marker }) => total + marker.points.length, 0);
    if (next.size > MAX_ACTIVE_MARKERS || count > MAX_ACTIVE_MARKER_POINTS) {
      throw new Error('活动 Marker 数量或点数超过上限');
    }
    const snapshot = Array.from(next.values(), ({ marker }) => marker);
    this.markers.set(topic, { entries: next, snapshot });
    return snapshot;
  }

  private activeMarkers(state: MarkerTopic, now: number) {
    if (this.expireMarkers(state.entries, now)) {
      state.snapshot = Array.from(state.entries.values(), ({ marker }) => marker);
    }
    return state.snapshot;
  }

  private expireMarkers(markers: Map<string, StoredMarker>, now: number) {
    let expired = false;
    for (const [key, { expiresAtMs, expiresAtNs }] of markers) {
      const clock = this.simClockStamp;
      if (now >= expiresAtMs || (expiresAtNs !== undefined && clock !== undefined && clock >= expiresAtNs)) {
        markers.delete(key);
        expired = true;
      }
    }
    return expired;
  }

  private dropTopic(topic: string) {
    if (topic === A2W_TOPICS.velocity && this.measuredVelocity) {
      this.measuredVelocity = undefined;
      clearTimeout(this.velocityDeadline);
      this.publishTelemetry();
    }
    const hadMessage = this.received.delete(topic);
    this.decoderErrors.delete(topic);
    delete this.paths[topic];
    delete this.clouds[topic];
    delete this.grids[topic];
    this.markers.delete(topic);
    this.cloudBuffers.delete(topic);
    if (hadMessage) for (const cb of this.topicSubscribers.get(topic) ?? []) cb(null);
  }

  private clearLocal() {
    this.localKey = undefined;
    this.localExpiresAt = 0;
    delete this.paths[A2W_TOPICS.scan];
  }

  private clearNavigation() {
    for (const topic of PATHS) delete this.paths[topic];
    this.clearLocal();
  }

  private resetScene({ preserveStaticTf = false, preserveGrids = false } = {}) {
    this.sceneEpoch++;
    this.clouds = {};
    this.paths = {};
    const keepSamples = new Set(preserveGrids ? Object.keys(this.grids) : []);
    if (!preserveGrids) this.grids = {};
    this.markers.clear();
    if (preserveStaticTf) keepSamples.add(STATIC_TF);
    for (const topic of this.received.keys()) if (!keepSamples.has(topic)) this.received.delete(topic);
    this.decoderErrors.clear();
    if (preserveStaticTf) {
      this.frames.clearDynamic();
    } else {
      this.frames.clear();
    }
    this.cloudBuffers.clear();
    this.bodyStamp = undefined;
    this.alignment = undefined;
    this.alignmentExpiry = 0;
    this.clockAnchor = undefined;
    this.alignmentValidSinceRobotNs = undefined;
    this.lastGoalSentAtMs = undefined;
    clearTimeout(this.goalCooldownTimer);
    this.goalCooldownTimer = undefined;
    this.pathClearStamp = 0n;
    this.localKey = undefined;
    this.localExpiresAt = 0;
    this.pose = INITIAL_POSE;
    this.twist = ZERO_TWIST;
    this.measuredVelocity = undefined;
    clearTimeout(this.velocityDeadline);
    for (const cb of this.poseSubscribers) cb(this.pose, this.twist);
    for (const [topic, listeners] of this.topicSubscribers) {
      if (keepSamples.has(topic)) continue;
      for (const cb of listeners) cb(null);
    }
  }

  private abortMaps() {
    this.mapRequest?.abort();
    this.mapRequest = undefined;
    this.mapLoaded = false;
    this.mapClouds = {};
    this.mapTopics = [];
  }

  private ensureMaps() {
    if (!this.a2w || this.status !== 'connected' || this.mapLoaded || this.mapRequest ||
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
    return JSON.stringify([active, aligned, [...this.frames.getKnownFrames()]]);
  }

  private refreshTopics() {
    const now = performance.now();
    const topics = [...new Set([...Object.keys(this.topicTypes), ...this.catalog.keys()])];
    const next: TopicMeta[] = topics.map((name) => {
      const channel = this.catalog.get(name);
      const sample = this.received.get(name);
      const messageType = channel?.schemaName ?? this.topicTypes[name];
      const decoderError = this.decoderErrors.get(name);
      const elapsed = now - (sample?.now ?? 0);
      const markers = this.markers.get(name);
      const sceneDataRetained = Boolean(this.grids[name]) || Boolean(markers && this.activeMarkers(markers, now).length > 0);
      const expired = this.a2w && name === A2W_TOPICS.scan && this.localExpiresAt > 0 ?
        now >= this.localExpiresAt : !sceneDataRetained && !this.staticTopics.has(name) &&
        ((this.simulation && name !== GO2_SIM_TOPICS.pctPath) || messageType !== PATH_TYPE) && elapsed > this.config.streamTimeoutMs;
      const mismatch = channel && !this.isSceneCompatible(channel);
      return {
        name, messageType, advertised: channel !== undefined, frameId: sample?.frameId,
        hz: !expired && sample && elapsed <= this.config.streamTimeoutMs ? Math.round(sample.hz * 10) / 10 : 0,
        status: mismatch ? 'type_mismatch' : sample && !expired && !decoderError ? 'active' : 'no_data',
        note: decoderError ?? (!channel ? '网关未发现该话题' : mismatch ? '频道编码或 ROS 消息类型与预设图层不兼容' : sample && expired ? '数据已过期' :
          sample?.note ?? (sample ? undefined : this.simulation ? '等待仿真数据' : '等待消息')),
      };
    });
    next.push(...this.mapTopics);
    const frameSignature = this.frameSignature(now);
    const goalBlockReason = (this.a2w || this.simulation) ? this.getGoalPublishAvailability().blockReason : undefined;
    if (frameSignature === this.lastFrameSignature && goalBlockReason === this.lastGoalBlockReason &&
      JSON.stringify(next) === JSON.stringify(this.topics)) return;
    this.lastFrameSignature = frameSignature;
    this.lastGoalBlockReason = goalBlockReason;
    this.topics = next;
    for (const listener of this.topicListeners) listener();
  }
}

