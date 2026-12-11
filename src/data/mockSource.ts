import { SIMULATION_CONFIG } from '@/config/workbenchConfig';
import type {
  ConnectionStatus,
  DeviceProfile,
  HardwareMetrics,
  Pose2D,
  RobotDataSource,
  RobotTelemetrySnapshot,
  Ros2OdometryMessage,
  SceneSnapshot,
  TopicMeta,
  Twist2D,
} from '@/data/contracts';
import {
  buildTfEdges,
  DEMO_DEVICE_CATALOG,
  getDemoSceneSnapshot,
  WAREHOUSE_BLUEPRINT,
} from '@/data/demoFixtures';
import { MockTeleop } from './mockTeleop';
import { stepPlanarKinematics, yawToQuaternion } from '@/features/viewport/rosMath';

function buildRos2Odometry(pose: Pose2D, twist: Twist2D, nowMs: number): Ros2OdometryMessage {
  const sec = Math.floor(nowMs / 1000);
  const nanosec = Math.floor((nowMs % 1000) * 1e6);
  const q = yawToQuaternion(pose.yawRad);
  const round = (n: number, digits = 4) => Number(n.toFixed(digits));
  return {
    header: {
      stamp: { sec, nanosec },
      frame_id: pose.frameId,
    },
    child_frame_id: 'base_link',
    pose: {
      pose: {
        position: { x: round(pose.x, 3), y: round(pose.y, 3), z: 0 },
        orientation: {
          x: round(q.x),
          y: round(q.y),
          z: round(q.z),
          w: round(q.w),
        },
      },
      covariance: '[float64[36] · 已折叠摘要]',
    },
    twist: {
      twist: {
        linear: { x: round(twist.vx, 3), y: round(twist.vy, 3), z: 0 },
        angular: { x: 0, y: 0, z: round(twist.wz, 3) },
      },
      covariance: '[float64[36] · 已折叠摘要]',
    },
  };
}

export const DEMO_TOPIC_CATALOG: readonly TopicMeta[] = [
  { name: '/odom', messageType: 'nav_msgs/msg/Odometry', hz: 20, frameId: 'map', status: 'active' },
  { name: '/points', messageType: 'sensor_msgs/msg/PointCloud2', hz: 10, frameId: 'map', status: 'active' },
  { name: '/points_sparse', messageType: 'sensor_msgs/msg/PointCloud2', hz: 10, frameId: 'map', status: 'active' },
  {
    name: '/points_unlinked',
    messageType: 'sensor_msgs/msg/PointCloud2',
    hz: 5,
    frameId: 'unlinked_lidar',
    status: 'missing_tf',
    note: '用于验证缺失 TF 报错',
  },
  { name: '/map', messageType: 'nav_msgs/msg/OccupancyGrid', hz: 1, frameId: 'map', status: 'active' },
  { name: '/global_costmap', messageType: 'nav_msgs/msg/OccupancyGrid', hz: 2, frameId: 'map', status: 'active' },
  { name: '/local_costmap', messageType: 'nav_msgs/msg/OccupancyGrid', hz: 5, frameId: 'map', status: 'active' },
  { name: '/plan', messageType: 'nav_msgs/msg/Path', hz: 5, frameId: 'map', status: 'active' },
  { name: '/plan_alt', messageType: 'nav_msgs/msg/Path', hz: 5, frameId: 'map', status: 'active' },
  { name: '/tf', messageType: 'tf2_msgs/msg/TFMessage', hz: 20, status: 'active' },
  { name: '/camera/front/compressed', messageType: 'sensor_msgs/msg/CompressedImage', hz: 15, frameId: 'base_link', status: 'active' },
  { name: '/camera/rear/compressed', messageType: 'sensor_msgs/msg/CompressedImage', hz: 15, frameId: 'base_link', status: 'active' },
  {
    name: '/map_missing',
    messageType: 'nav_msgs/msg/OccupancyGrid',
    hz: 0,
    frameId: 'map',
    status: 'no_data',
    note: '无发布者（演示空数据提示）',
  },
];

export class MockRobotDataSource implements RobotDataSource {
  readonly mode = 'mock' as const;

  private readonly devices: readonly DeviceProfile[] = DEMO_DEVICE_CATALOG;
  private status: ConnectionStatus = 'connected';
  private activeDevice: DeviceProfile | null = DEMO_DEVICE_CATALOG[0];
  private pose: Pose2D = { ...WAREHOUSE_BLUEPRINT.initialRobotPose };
  private twist: Twist2D = { vx: 0, vy: 0, wz: 0 };
  private tickCount = 0;
  private hardware: HardwareMetrics;

  private readonly statusSubs = new Set<(status: ConnectionStatus, device: DeviceProfile | null) => void>();
  private readonly hardwareSubs = new Set<(metrics: HardwareMetrics) => void>();
  private readonly poseSubs = new Set<(pose: Pose2D, twist: Twist2D) => void>();
  private readonly topicSubs = new Map<string, Set<(payload: unknown) => void>>();

  private poseTimer: ReturnType<typeof setInterval> | null = null;
  private hardwareTimer: ReturnType<typeof setInterval> | null = null;
  private lastTopicEmitMs = 0;

  readonly teleop = new MockTeleop((twist) => this.demoControls.setTwist(twist));

  constructor(initialDeviceId = DEMO_DEVICE_CATALOG[0].id) {
    const found = this.devices.find((d) => d.id === initialDeviceId && d.agentReady) ?? this.devices[0];
    this.activeDevice = found;
    this.teleop.connect(found);
    this.hardware = this.computeHardwareMetrics(Date.now(), 'fresh');
    this.startTimers();
  }

  listDevices(): readonly DeviceProfile[] {
    return this.devices;
  }

  connect(deviceId: string): boolean {
    const target = this.devices.find((d) => d.id === deviceId);
    if (!target || !target.agentReady) {
      return false;
    }
    this.activeDevice = target;
    this.status = 'connected';
    this.teleop.connect(target);
    this.twist = { vx: 0, vy: 0, wz: 0 };
    this.hardware = this.computeHardwareMetrics(Date.now(), 'fresh');
    this.startTimers();
    this.emitStatus();
    this.emitHardware();
    this.emitPose();
    return true;
  }

  disconnect(): void {
    this.status = 'disconnected';
    this.teleop.disconnect();
    this.twist = { vx: 0, vy: 0, wz: 0 };
    this.stopTimers();
    this.hardware = {
      ...this.hardware,
      freshness: 'stale',
      sourceLabel: '已断开 · 历史示例值',
    };
    this.emitStatus();
    this.emitHardware();
    this.emitPose();
  }

  getStatus(): ConnectionStatus {
    return this.status;
  }

  getActiveDevice(): DeviceProfile | null {
    return this.activeDevice;
  }

  getCurrentPose(): Pose2D {
    return { ...this.pose };
  }

  getCurrentTwist(): Twist2D {
    return { ...this.twist };
  }

  getTelemetrySnapshot(): RobotTelemetrySnapshot {
    if (this.status !== 'connected') {
      return {
        velocity: { status: 'disconnected' },
        mapPose: { status: 'unavailable', note: '演示设备未连接', fallbackPose: null },
      };
    }
    return {
      velocity: { status: 'demo', frameId: 'base_link', twist: this.getCurrentTwist() },
      mapPose: { status: 'ok', pose: { ...this.getCurrentPose(), z: 0, childFrameId: 'base_link' } },
    };
  }

  subscribeTelemetry(cb: (snapshot: RobotTelemetrySnapshot) => void): () => void {
    const emit = () => cb(this.getTelemetrySnapshot());
    const removePose = this.subscribePose(emit);
    const removeStatus = this.subscribeStatus(emit);
    return () => { removePose(); removeStatus(); };
  }

  getHardwareSnapshot(): HardwareMetrics {
    return { ...this.hardware };
  }

  getSceneSnapshot(): SceneSnapshot {
    const base = getDemoSceneSnapshot();
    return {
      ...base,
      tfEdges: buildTfEdges(this.pose),
    };
  }

  getTopics(): readonly TopicMeta[] {
    return DEMO_TOPIC_CATALOG;
  }

  getLatestTopicMessage(topicName: string): unknown {
    const nowMs = Date.now();
    const scene = getDemoSceneSnapshot();

    switch (topicName) {
      case '/odom':
        return buildRos2Odometry(this.pose, this.twist, nowMs);
      case '/points':
      case '/points_sparse':
      case '/points_unlinked': {
        const cloud = scene.pointClouds[topicName];
        if (!cloud) return null;
        return {
          header: { frame_id: cloud.frameId, stamp: { sec: Math.floor(nowMs / 1000), nanosec: 0 } },
          height: 1,
          width: cloud.pointCount,
          point_step: 12,
          is_dense: true,
          fields: ['x (FLOAT32)', 'y (FLOAT32)', 'z (FLOAT32)'],
          data: `[Float32Array · ${cloud.pointCount.toLocaleString()} points 已折叠摘要]`,
          sample_points: Array.from({ length: SIMULATION_CONFIG.summarySampleCount }, (_, i) => ({
            x: Number(cloud.positions[i * 3].toFixed(3)),
            y: Number(cloud.positions[i * 3 + 1].toFixed(3)),
            z: Number(cloud.positions[i * 3 + 2].toFixed(3)),
          })),
        };
      }
      case '/map':
      case '/global_costmap':
      case '/local_costmap': {
        const grid = scene.occupancyGrids[topicName];
        if (!grid) return null;
        return {
          header: { frame_id: grid.frameId, stamp: { sec: Math.floor(nowMs / 1000), nanosec: 0 } },
          info: {
            resolution: grid.resolution,
            width: grid.width,
            height: grid.height,
            origin: {
              position: { x: grid.origin.x, y: grid.origin.y, z: 0 },
              orientation: yawToQuaternion(grid.origin.yawRad),
            },
          },
          data: `[Int8Array · ${(grid.width * grid.height).toLocaleString()} cells 已折叠摘要]`,
        };
      }
      case '/plan':
      case '/plan_alt': {
        const path = scene.paths[topicName];
        return {
          header: { frame_id: path.frameId, stamp: { sec: Math.floor(nowMs / 1000), nanosec: 0 } },
          poses_count: path.points.length,
          poses: path.points.map(([x, y, z]) => ({ position: { x, y, z } })),
        };
      }
      case '/tf':
        return {
          transforms: buildTfEdges(this.pose).map((e) => ({
            header: { frame_id: e.parentFrame },
            child_frame_id: e.childFrame,
            transform: {
              translation: { x: Number(e.x.toFixed(3)), y: Number(e.y.toFixed(3)), z: e.z },
              rotation: yawToQuaternion(e.yawRad),
            },
          })),
        };
      case '/camera/front/compressed':
      case '/camera/rear/compressed':
        return {
          header: { frame_id: 'base_link', stamp: { sec: Math.floor(nowMs / 1000), nanosec: 0 } },
          format: 'jpeg (simulated)',
          resolution: '1280x720',
          data: '[Uint8Array · 模拟相机压缩帧已折叠摘要]',
        };
      case '/map_missing':
        return { notice: '该示例话题当前无发布者（no_data）' };
      default:
        return null;
    }
  }

  subscribeStatus(cb: (status: ConnectionStatus, device: DeviceProfile | null) => void): () => void {
    this.statusSubs.add(cb);
    cb(this.status, this.activeDevice);
    return () => {
      this.statusSubs.delete(cb);
    };
  }

  subscribeHardware(cb: (metrics: HardwareMetrics) => void): () => void {
    this.hardwareSubs.add(cb);
    cb(this.getHardwareSnapshot());
    return () => {
      this.hardwareSubs.delete(cb);
    };
  }

  subscribePose(cb: (pose: Pose2D, twist: Twist2D) => void): () => void {
    this.poseSubs.add(cb);
    cb(this.getCurrentPose(), this.getCurrentTwist());
    return () => {
      this.poseSubs.delete(cb);
    };
  }

  subscribeTopicMessage(topicName: string, cb: (payload: unknown) => void): () => void {
    const set = this.topicSubs.get(topicName) ?? new Set();
    set.add(cb);
    this.topicSubs.set(topicName, set);
    cb(this.getLatestTopicMessage(topicName));
    return () => {
      const target = this.topicSubs.get(topicName);
      if (target) {
        target.delete(cb);
        if (target.size === 0) {
          this.topicSubs.delete(topicName);
        }
      }
    };
  }

  readonly demoControls = {
    setTwist: (twist: Twist2D): void => {
      if (this.status !== 'connected' || !this.activeDevice?.capabilities.canTeleop) {
        this.twist = { vx: 0, vy: 0, wz: 0 };
        this.emitPose();
        return;
      }
      const caps = this.activeDevice.capabilities;
      // Defensive kinematic filtering inside simulator as well as UI hook
      this.twist = {
        vx: Math.max(-caps.hardMaxVx, Math.min(caps.hardMaxVx, twist.vx)),
        vy: caps.supportsStrafe
          ? Math.max(-caps.hardMaxVy, Math.min(caps.hardMaxVy, twist.vy))
          : 0,
        wz: Math.max(-caps.hardMaxWz, Math.min(caps.hardMaxWz, twist.wz)),
      };
      this.emitPose();
    },
    applyInitialPose: (pose: Pose2D): void => {
      if (this.status !== 'connected') return;
      this.pose = {
        x: Math.min(WAREHOUSE_BLUEPRINT.widthMeters - 0.6, Math.max(0.6, pose.x)),
        y: Math.min(WAREHOUSE_BLUEPRINT.heightMeters - 0.6, Math.max(0.6, pose.y)),
        yawRad: pose.yawRad,
        frameId: pose.frameId || 'map',
      };
      this.twist = { vx: 0, vy: 0, wz: 0 };
      this.emitPose();
      this.emitSubscribedTopics(true);
    },
  };

  dispose(): void {
    this.teleop.disconnect();
    this.stopTimers();
    this.statusSubs.clear();
    this.hardwareSubs.clear();
    this.poseSubs.clear();
    this.topicSubs.clear();
  }

  private startTimers(): void {
    this.stopTimers();
    const poseStepMs = Math.round(1000 / SIMULATION_CONFIG.poseStepHz);
    const dtSec = poseStepMs / 1000;
    const margin = 0.65;
    const bounds = {
      minX: margin,
      maxX: WAREHOUSE_BLUEPRINT.widthMeters - margin,
      minY: margin,
      maxY: WAREHOUSE_BLUEPRINT.heightMeters - margin,
    };

    this.poseTimer = setInterval(() => {
      if (this.status !== 'connected') return;
      const moving =
        Math.abs(this.twist.vx) > 1e-4 ||
        Math.abs(this.twist.vy) > 1e-4 ||
        Math.abs(this.twist.wz) > 1e-4;
      if (moving) {
        this.pose = stepPlanarKinematics(this.pose, this.twist, dtSec, bounds);
        this.emitPose();
      }
      this.emitSubscribedTopics(false);
    }, poseStepMs);

    const hwMs = Math.round(1000 / SIMULATION_CONFIG.hardwareUpdateHz);
    this.hardwareTimer = setInterval(() => {
      if (this.status !== 'connected') return;
      this.tickCount += 1;
      this.hardware = this.computeHardwareMetrics(Date.now(), 'fresh');
      this.emitHardware();
    }, hwMs);
  }

  private stopTimers(): void {
    if (this.poseTimer !== null) {
      clearInterval(this.poseTimer);
      this.poseTimer = null;
    }
    if (this.hardwareTimer !== null) {
      clearInterval(this.hardwareTimer);
      this.hardwareTimer = null;
    }
  }

  private computeHardwareMetrics(nowMs: number, freshness: HardwareMetrics['freshness']): HardwareMetrics {
    const deviceOffset = this.activeDevice?.id === 'rover-02' ? 8.5 : 0;
    const motionLoad = (Math.abs(this.twist.vx) + Math.abs(this.twist.vy) + Math.abs(this.twist.wz)) * 6;
    const wave = Math.sin(this.tickCount * 0.45) * 2.4 + Math.cos(this.tickCount * 0.21) * 1.1;
    const cpuPercent = Number(Math.min(95, Math.max(8, 32.6 + deviceOffset + motionLoad + wave)).toFixed(1));
    const memoryTotalGb = 16;
    const memoryUsedGb = Number(
      Math.min(memoryTotalGb - 1, Math.max(3.2, 6.2 + (deviceOffset > 0 ? 1.1 : 0) + Math.sin(this.tickCount * 0.15) * 0.15)).toFixed(1),
    );
    // Rover-02 demonstrates unavailable temperature sensor gracefully ("—", never faked as 0)
    const cpuTempC =
      this.activeDevice?.id === 'rover-02'
        ? null
        : Number((48.2 + Math.sin(this.tickCount * 0.25) * 0.8 + motionLoad * 0.25).toFixed(1));

    return {
      cpuPercent,
      memoryUsedGb,
      memoryTotalGb,
      cpuTempC,
      updatedAt: nowMs,
      freshness,
      sourceLabel: '示例快照',
    };
  }

  private emitStatus(): void {
    for (const cb of this.statusSubs) {
      cb(this.status, this.activeDevice);
    }
  }

  private emitHardware(): void {
    const snap = this.getHardwareSnapshot();
    for (const cb of this.hardwareSubs) {
      cb(snap);
    }
  }

  private emitPose(): void {
    const p = this.getCurrentPose();
    const t = this.getCurrentTwist();
    for (const cb of this.poseSubs) {
      cb(p, t);
    }
  }

  private emitSubscribedTopics(force: boolean): void {
    if (this.topicSubs.size === 0) return;
    const now = Date.now();
    if (!force && now - this.lastTopicEmitMs < SIMULATION_CONFIG.topicMessageThrottleMs) {
      return;
    }
    this.lastTopicEmitMs = now;
    for (const [topicName, callbacks] of this.topicSubs.entries()) {
      const payload = this.getLatestTopicMessage(topicName);
      for (const cb of callbacks) {
        cb(payload);
      }
    }
  }
}
