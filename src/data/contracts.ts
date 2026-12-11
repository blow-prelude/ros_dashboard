/**
 * Core frontend data contracts.
 * Phase 1 uses MockRobotDataSource; Phase 2 plugs in LiveRobotDataSource against the exact same interfaces.
 */

export type DataMode = 'mock' | 'live';
export type LiveProfileId = 'a2w' | 'go2_sim' | 'generic';
export type ConnectionStatus = 'connected' | 'disconnected';
export type ChassisType = 'differential' | 'omnidirectional';
export type FixedFrameId = string;

export interface RobotCapabilities {
  canTeleop: boolean;
  supportsStrafe: boolean;
  canNavigate: boolean;
  canMapping: boolean;
  canSaveMap: boolean;
  hardMaxVx: number;
  hardMaxVy: number;
  hardMaxWz: number;
  disabledReasons: {
    navigate: string;
    mapping: string;
    saveMap: string;
  };
}

export interface DeviceProfile {
  id: string;
  name: string;
  ip: string;
  chassisType: ChassisType;
  chassisLabel: string;
  domainId: number;
  agentReady: boolean;
  description: string;
  capabilities: RobotCapabilities;
}

export interface HardwareMetrics {
  cpuPercent: number;
  memoryUsedGb: number;
  memoryTotalGb: number;
  cpuTempC: number | null;
  updatedAt: number;
  freshness: 'fresh' | 'stale' | 'unavailable';
  sourceLabel: string;
}

export interface Pose2D {
  x: number;
  y: number;
  yawRad: number;
  frameId: string;
}

export interface Quaternion {
  x: number;
  y: number;
  z: number;
  w: number;
}

export interface Twist2D {
  vx: number;
  vy: number;
  wz: number;
}

export type RosParamScalar = boolean | number | string;
export type RosParamMap = Readonly<Partial<Record<string, RosParamScalar>>>;

export interface PlannerParameterResult {
  values: RosParamMap;
  unavailableNodes: Readonly<Record<string, 'not_ready' | 'timeout' | 'error'>>;
}

export interface Pose3D extends Pose2D {
  z: number;
  childFrameId: string;
}

export type MapPoseState =
  | { status: 'ok'; pose: Pose3D }
  | { status: 'waiting_alignment' | 'unavailable'; note: string; fallbackPose: Pose3D | null };

export type VelocityState =
  | { status: 'active' | 'demo'; twist: Twist2D; frameId: string }
  | { status: 'stale' | 'unpublished' | 'disconnected' };

export interface RobotTelemetrySnapshot {
  velocity: VelocityState;
  mapPose: MapPoseState;
}

export type GoalPickSource = 'pointcloud' | 'plane' | 'manual';

export interface GoalPoint3D {
  x: number;
  y: number;
  z: number;
  frameId: string;
}

export type GoalPublishBlockReason =
  | 'disconnected'
  | 'unsupported_gateway'
  | 'waiting_alignment'
  | 'missing_map_frame'
  | 'waiting_clock'
  | 'cooldown'
  | 'teleop_active'
  | 'static_nav_preempted';

export interface GoalPublishAvailability {
  ready: boolean;
  gatewaySupported: boolean;
  reason?: string;
  blockReason?: GoalPublishBlockReason;
  frameId: string;
  topic: string;
  cooldownRemainingMs?: number;
}

export interface GoalPublishReceipt {
  ok: boolean;
  goal?: GoalPoint3D;
  topic: string;
  sentAtMs: number;
  rosStampNs?: bigint;
  message: string;
  blockReason?: GoalPublishBlockReason | 'invalid_coordinates' | 'send_failed';
}

export interface Transform3D {
  translation: readonly [number, number, number];
  rotation: Quaternion;
}

export interface TfEdge {
  parentFrame: string;
  childFrame: string;
  x: number;
  y: number;
  z: number;
  yawRad: number;
  isStatic: boolean;
  rotation?: Quaternion;
  stampNs?: bigint;
}

export interface OccupancyGridData {
  frameId: string;
  resolution: number;
  width: number;
  height: number;
  origin: Pose2D;
  originZ?: number;
  stampNs?: bigint;
  /** Standard ROS occupancy values: -1 unknown, 0 free, 100 occupied; costmap: 0..100 */
  data: Int8Array;
}

export interface TomogramSliceMeta {
  index: number;
  start: number;
  count: number;
  heightRange: readonly [number, number];
}

export interface PointCloudData {
  frameId: string;
  pointCount: number;
  /** Packed [x0, y0, z0, x1, y1, z1, ...] in meters */
  positions: Float32Array;
  stampNs?: bigint;
  scalars?: Float32Array;
  scalarRange?: readonly [number, number];
  scalarKind?: 'intensity' | 'height' | 'cost';
  slices?: readonly TomogramSliceMeta[];
}

export interface PathData {
  frameId: string;
  points: readonly [number, number, number][];
  colors?: Float32Array;
  stampNs?: bigint;
}

export interface SceneMarker {
  id: string;
  frameId: string;
  stampNs?: bigint;
  frameLocked?: boolean;
  shape: 'line_list' | 'line_strip' | 'sphere_list' | 'points';
  points: readonly (readonly [number, number, number])[];
  color: readonly [number, number, number, number];
  scale: readonly [number, number, number];
}

export interface SceneBoxObstacle {
  id: string;
  label?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  zHeight: number;
  kind: 'wall' | 'rack';
}

export interface SceneSnapshot {
  sceneName: string;
  bounds: { width: number; height: number };
  obstacles: readonly SceneBoxObstacle[];
  tfEdges: readonly TfEdge[];
  occupancyGrids: Readonly<Record<string, OccupancyGridData>>;
  pointClouds: Readonly<Record<string, PointCloudData>>;
  paths: Readonly<Record<string, PathData>>;
  markers?: Readonly<Record<string, readonly SceneMarker[]>>;
  localPath: PathData;
}

/** Standard ROS 2 nav_msgs/msg/Odometry structure */
export interface Ros2OdometryMessage {
  header: {
    stamp: { sec: number; nanosec: number };
    frame_id: string;
  };
  child_frame_id: string;
  pose: {
    pose: {
      position: { x: number; y: number; z: number };
      orientation: Quaternion;
    };
    covariance: string;
  };
  twist: {
    twist: {
      linear: { x: number; y: number; z: number };
      angular: { x: number; y: number; z: number };
    };
    covariance: string;
  };
}

export type TopicHealth = 'active' | 'no_data' | 'type_mismatch' | 'missing_tf';

export interface TopicMeta {
  name: string;
  messageType: string;
  advertised?: boolean;
  hz: number;
  frameId?: string;
  status: TopicHealth;
  note?: string;
  warning?: string;
}

export type LayerKind =
  | 'robot_model'
  | 'tf'
  | 'pointcloud'
  | 'occupancy_map'
  | 'costmap'
  | 'path'
  | 'markers'
  | 'image_projection';

interface BaseLayerConfig {
  id: string;
  kind: LayerKind;
  label: string;
  visible: boolean;
}

export interface RobotModelLayerConfig extends BaseLayerConfig {
  kind: 'robot_model';
  modelName: string;
  opacity: number;
}

export interface TfLayerConfig extends BaseLayerConfig {
  kind: 'tf';
  axisLength: number;
  showLabels: boolean;
  frameScope?: 'auto' | 'tree' | 'preset';
  frameWhitelist?: readonly string[];
}

export interface PointCloudLayerConfig extends BaseLayerConfig {
  kind: 'pointcloud';
  topic: string;
  pointSize: number;
  colorMode?: 'flat' | 'axis_z' | 'intensity' | 'traversability';
  sliceIndex?: number;
  decaySec?: number;
  color: string;
  opacity: number;
}

export interface OccupancyMapLayerConfig extends BaseLayerConfig {
  kind: 'occupancy_map';
  topic: string;
  opacity: number;
}

export interface CostmapLayerConfig extends BaseLayerConfig {
  kind: 'costmap';
  variant: 'global' | 'local';
  topic: string;
  opacity: number;
}

export interface PathLayerConfig extends BaseLayerConfig {
  kind: 'path';
  topic: string;
  lineWidth: number;
  showLocalPath: boolean;
  preserveZ?: boolean;
  color?: string;
  zBias?: number;
  useVertexColor?: boolean;
  showArrows?: boolean;
}

export interface ImageProjectionLayerConfig extends BaseLayerConfig {
  kind: 'image_projection';
  topic: string;
  calibrated: boolean;
  opacity: number;
}

export interface MarkerLayerConfig extends BaseLayerConfig {
  kind: 'markers';
  topic: string;
  opacity: number;
}

export type LayerConfig =
  | RobotModelLayerConfig
  | TfLayerConfig
  | PointCloudLayerConfig
  | OccupancyMapLayerConfig
  | CostmapLayerConfig
  | PathLayerConfig
  | MarkerLayerConfig
  | ImageProjectionLayerConfig;

export type TeleopActionId =
  | 'forwardLeft'
  | 'forwardRight'
  | 'turnLeft'
  | 'forward'
  | 'turnRight'
  | 'strafeLeft'
  | 'stop'
  | 'strafeRight'
  | 'backward';

export type TeleopKeyMap = Record<TeleopActionId, string>;

export interface TeleopSpeedLimits {
  maxVx: number;
  maxVy: number;
  maxWz: number;
}

export interface TeleopSettings {
  keyMap: TeleopKeyMap;
  limits: TeleopSpeedLimits;
}

export type TeleopExtensionAction =
  | 'switch_gait' | 'speed_level' | 'lock_stand' | 'balance_stand' | 'stand_down'
  | 'recovery_stand' | 'damp' | 'auto_recovery' | 'body_height' | 'handstand' | 'biped_stand';

export type TeleopActionParams = Record<string, string | number | boolean>;

export interface TeleopActionCapability {
  supported: boolean;
  values?: readonly (string | number)[];
  min?: number;
  max?: number;
  step?: number;
  payloadProtected?: boolean;
  unavailableReason?: string;
}

export interface TeleopCapabilities {
  v: 1;
  robotId: string;
  adapterId: string;
  chassisType: 'differential' | 'omnidirectional';
  supportsStrafe: boolean;
  commandTimeoutSec: number;
  leaseTimeoutSec: number;
  latchMaxDurationSec: number;
  allowRemoteForceTakeover: boolean;
  speedCaps: { defaultLimits: TeleopSpeedLimits; hardMax: TeleopSpeedLimits };
  actions: Partial<Record<TeleopExtensionAction, TeleopActionCapability>>;
}

export interface TeleopAck {
  reqId: string;
  leaseEpoch: number;
  action: string;
  phase: 'accepted' | 'dispatched' | 'succeeded' | 'failed';
  code: number;
  message: string;
  atMs: number;
}

export type TeleopEstopSource = 'LOCAL_ROS_ESTOP' | 'WEB_SOFT_ESTOP' | 'DAMP_LATCH';

export interface TeleopAdapterState {
  v: 1;
  stampMs: number;
  adapterOnline: boolean;
  controlOwner: 'idle' | 'nav' | 'teleop' | 'estop' | 'relocalize_hold';
  leaseEpoch: number;
  minMotionEpoch: number;
  holderTag: string | null;
  leaseRemainingMs: number;
  latchRemainingMs: number;
  relocalizeHoldActive: boolean;
  navPreempted: boolean;
  staticNavPreempted?: boolean;
  estop: {
    latched: boolean;
    epoch: number;
    sources: readonly TeleopEstopSource[];
    stopRpcConfirmed: boolean;
    measuredStopped: boolean;
  };
  effectiveCaps: TeleopSpeedLimits;
  requestedCmdVel: Twist2D;
  robotState: {
    fresh: boolean;
    fsmId: number | null;
    fsmName: string | null;
    speedLevel: number | null;
    autoRecovery: boolean | null;
    processState: string;
    bodyHeight: { status: 'requested' | 'measured' | 'unknown'; requested: number | null; measured: number | null };
  };
  acks: readonly TeleopAck[];
}

export interface TeleopSnapshot {
  operatorConnection: 'disconnected' | 'connecting' | 'connected' | 'unavailable';
  canAcquire: boolean;
  capabilities: TeleopCapabilities | null;
  state: TeleopAdapterState | null;
  lease: 'none' | 'acquiring' | 'held';
  motionReady: boolean;
  message: string;
}

export interface RobotTeleopContract {
  getSnapshot(): TeleopSnapshot;
  subscribe(notify: () => void): () => void;
  connectOperator(): void;
  acquire(): void;
  release(): void;
  stop(scope: 'session' | 'global'): void;
  sendVelocity(twist: Twist2D, newSegment: boolean): 'sent' | 'backpressure' | 'blocked';
  dispatchAction(action: TeleopExtensionAction, params?: TeleopActionParams): Promise<TeleopAck>;
  resetEstop(): Promise<TeleopAck>;
  engageEstop(): void;
}

export interface ManualConnectionDraft {
  ip: string;
  port: number;
  domainId: number;
  discoveryMode: 'subnet' | 'mdns';
  rosBridge: 'rosbridge' | 'foxglove_bridge' | 'agent_binary';
  videoChannel: 'go2rtc_webrtc' | 'ros_compressed';
}

export type MapSaveFormat = 'pcd' | 'pickle';
export type MapSaveSource = 'live_mapping' | 'existing_pcd';
export type MapSaveJobStatus =
  | 'queued' | 'saving_pcd' | 'building_tomogram' | 'committing'
  | 'succeeded' | 'failed' | 'cancelled' | 'indeterminate';

export interface MapSaveConflictItem {
  relativePath: string;
  sizeBytes: number;
  mtimeIso: string;
  versionToken: string;
}

export interface MapSaveArtifact {
  kind: 'pcd' | 'pickle' | 'metadata';
  relativePath: string;
  sizeBytes: number;
  sha256Prefix: string;
  pointCount?: number;
  sliceCount?: number;
  resolution?: number;
}

export interface MapSaveJob {
  jobId: string;
  clientRequestId: string;
  format: MapSaveFormat;
  mapName: string;
  source: MapSaveSource;
  scene?: string;
  cancelRequested: boolean;
  status: MapSaveJobStatus;
  stageLabel: string;
  startedAt: string;
  finishedAt?: string;
  elapsedSec: number;
  artifacts: readonly MapSaveArtifact[];
  warning?: string;
  error?: { code: string; message: string; conflicts?: readonly MapSaveConflictItem[] };
}

export interface MapSaveCapabilityStatus {
  supported: boolean;
  robotInstanceId: string;
  defaultPaths: { pcdDirLabel: string; pickleDirLabel: string };
  pcdExport: {
    ready: boolean;
    activeStrategy: 'pgo_save_maps' | 'trigger_service' | 'pointcloud_topic' | null;
    sourceDescription: string;
    coverageNote?: string;
    requiresNodeSourceOverwriteConfirm: boolean;
  };
  tomogram: {
    available: boolean;
    backend: 'cupy' | 'numpy_cpu' | null;
    defaultScene: string | null;
    scenes: readonly string[];
    unavailableReason: string | null;
  };
  activeJob: MapSaveJob | null;
  recentJobs: readonly MapSaveJob[];
}

export interface MapSaveRequest {
  clientRequestId: string;
  expectedRobotInstanceId: string;
  format: MapSaveFormat;
  mapName: string;
  overwrite: boolean;
  expectedConflictVersions?: Readonly<Record<string, string>>;
  allowOverwriteNodeSource?: boolean;
  source: MapSaveSource;
  scene?: string;
}

export class MapSaveHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly conflicts?: readonly MapSaveConflictItem[],
    readonly jobId?: string,
  ) {
    super(message);
    this.name = 'MapSaveHttpError';
  }
}

export interface RobotDataSource {
  readonly mode: DataMode;
  readonly liveProfile?: LiveProfileId;
  readonly teleop?: RobotTeleopContract;
  listDevices(): readonly DeviceProfile[];
  connect(deviceId: string): boolean;
  disconnect(): void;
  getStatus(): ConnectionStatus;
  getActiveDevice(): DeviceProfile | null;
  getCurrentPose(): Pose2D;
  getCurrentTwist(): Twist2D;
  getHardwareSnapshot(): HardwareMetrics;
  getSceneSnapshot(): SceneSnapshot;
  getTopics(): readonly TopicMeta[];
  getLatestTopicMessage(topicName: string): unknown;

  setLayerTopics?(topics: readonly string[]): void;
  getLiveTransform?(target: string, source: string, stampNs?: bigint): Transform3D | undefined;
  getLiveTfFrames?(): ReadonlySet<string>;
  getLiveFrameStatus?(target: string, frame: string): 'online' | 'unpublished' | 'unavailable';
  getLiveSceneEpoch?(): number;
  subscribeTopics?(notify: () => void): () => void;
  getConnectionMessage?(): string;
  reloadMap?(): void;
  queryParameters?(serverId: 'pct' | 'scan', signal?: AbortSignal): Promise<PlannerParameterResult>;
  getMapSaveStatus?(signal?: AbortSignal): Promise<MapSaveCapabilityStatus>;
  startMapSave?(request: MapSaveRequest, signal?: AbortSignal): Promise<MapSaveJob>;
  getMapSaveJob?(jobId: string, signal?: AbortSignal): Promise<MapSaveJob>;
  cancelMapSaveJob?(jobId: string, signal?: AbortSignal): Promise<MapSaveJob>;
  getGoalPublishAvailability?(): GoalPublishAvailability;
  publishNavGoal?(goal: GoalPoint3D): GoalPublishReceipt;
  getTelemetrySnapshot(): RobotTelemetrySnapshot;
  subscribeTelemetry(cb: (snapshot: RobotTelemetrySnapshot) => void): () => void;

  subscribeStatus(cb: (status: ConnectionStatus, device: DeviceProfile | null) => void): () => void;
  subscribeHardware(cb: (metrics: HardwareMetrics) => void): () => void;
  subscribePose(cb: (pose: Pose2D, twist: Twist2D) => void): () => void;
  subscribeTopicMessage(topicName: string, cb: (payload: unknown) => void): () => void;

  /** Local simulation helpers used by the map and demo adapter */
  demoControls: {
    setTwist(twist: Twist2D): void;
    applyInitialPose(pose: Pose2D): void;
  };
  dispose(): void;
}

