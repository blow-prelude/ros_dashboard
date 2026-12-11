import { NETWORK_VALIDATION, PHASE_NOTICES } from '@/config/workbenchConfig';
import type {
  DeviceProfile,
  OccupancyGridData,
  PathData,
  PointCloudData,
  Pose2D,
  SceneBoxObstacle,
  SceneSnapshot,
  TfEdge,
} from '@/data/contracts';
import { degToRad } from '@/features/viewport/rosMath';

/** Deterministic Mulberry32 PRNG so fixtures are 100% reproducible across sessions and tests */
function createSeededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const WAREHOUSE_BLUEPRINT = {
  sceneName: 'Warehouse / 室内演示场景',
  widthMeters: 22,
  heightMeters: 16,
  resolutionMeters: 0.1,
  initialRobotPose: {
    x: 11.0,
    y: 12.0,
    yawRad: degToRad(32),
    frameId: 'map',
  } as Pose2D,
  defaultGoalPose: {
    x: 7.5,
    y: 4.6,
    yawRad: degToRad(-90),
    frameId: 'map',
  } as Pose2D,
  pointCloudTargetCount: 20000,
  sparsePointCloudCount: 5000,
  seed: 20261122,
} as const;

const SHARED_DISABLED_REASONS = {
  navigate: PHASE_NOTICES.navDisabledReason,
  mapping: PHASE_NOTICES.mappingDisabledReason,
  saveMap: PHASE_NOTICES.saveMapDisabledReason,
} as const;

export const DEMO_DEVICE_CATALOG: readonly DeviceProfile[] = [
  {
    id: 'rover-01',
    name: 'Rover-01',
    ip: '192.0.2.10',
    chassisType: 'differential',
    chassisLabel: '差速底盘 (2WD)',
    domainId: NETWORK_VALIDATION.domainId.defaultValue,
    agentReady: true,
    description: '差速移动机器人 · 自动过滤左右平移 · Domain 0',
    capabilities: {
      canTeleop: true,
      supportsStrafe: false,
      canNavigate: false,
      canMapping: false,
      canSaveMap: false,
      hardMaxVx: 1.0,
      hardMaxVy: 0,
      hardMaxWz: 1.5,
      disabledReasons: { ...SHARED_DISABLED_REASONS },
    },
  },
  {
    id: 'rover-02',
    name: 'Rover-02',
    ip: '192.0.2.21',
    chassisType: 'omnidirectional',
    chassisLabel: '全向底盘 (Mecanum)',
    domainId: NETWORK_VALIDATION.domainId.defaultValue,
    agentReady: true,
    description: '全向移动机器人 · 支持 N / , 左右平移 · Domain 0',
    capabilities: {
      canTeleop: true,
      supportsStrafe: true,
      canNavigate: false,
      canMapping: false,
      canSaveMap: false,
      hardMaxVx: 1.0,
      hardMaxVy: 0.8,
      hardMaxWz: 1.5,
      disabledReasons: { ...SHARED_DISABLED_REASONS },
    },
  },
  {
    id: 'depthcam-01',
    name: 'DepthCam-01',
    ip: '192.0.2.40',
    chassisType: 'differential',
    chassisLabel: '传感器节点',
    domainId: NETWORK_VALIDATION.domainId.defaultValue,
    agentReady: false,
    description: '深度相机节点 · 未安装 Agent（不可建立监控会话）',
    capabilities: {
      canTeleop: false,
      supportsStrafe: false,
      canNavigate: false,
      canMapping: false,
      canSaveMap: false,
      hardMaxVx: 0,
      hardMaxVy: 0,
      hardMaxWz: 0,
      disabledReasons: { ...SHARED_DISABLED_REASONS },
    },
  },
];

export const WAREHOUSE_OBSTACLES: readonly SceneBoxObstacle[] = [
  // Asymmetric perimeter walls (with doorway openings on east & north for orientation verification)
  { id: 'wall-s', x: 0, y: 0, w: 22, h: 0.2, zHeight: 0.7, kind: 'wall' },
  { id: 'wall-w', x: 0, y: 0, w: 0.2, h: 16, zHeight: 0.7, kind: 'wall' },
  { id: 'wall-e1', x: 21.8, y: 0, w: 0.2, h: 7.0, zHeight: 0.7, kind: 'wall' },
  { id: 'wall-e2', x: 21.8, y: 10.0, w: 0.2, h: 6.0, zHeight: 0.7, kind: 'wall' },
  { id: 'wall-n1', x: 0, y: 15.8, w: 7.0, h: 0.2, zHeight: 0.5, kind: 'wall' },
  { id: 'wall-n2', x: 15.0, y: 15.8, w: 7.0, h: 0.2, zHeight: 0.5, kind: 'wall' },

  // Warehouse storage racks
  { id: 'rack-a1', label: 'A-01', x: 2, y: 2, w: 4.0, h: 1.6, zHeight: 1.1, kind: 'rack' },
  { id: 'rack-a2', label: 'A-02', x: 9, y: 2, w: 4.0, h: 1.6, zHeight: 1.1, kind: 'rack' },
  { id: 'rack-a3', label: 'A-03', x: 16, y: 2, w: 4.0, h: 1.6, zHeight: 1.1, kind: 'rack' },
  { id: 'rack-b1', label: 'B-01', x: 2, y: 7, w: 4.0, h: 1.6, zHeight: 1.1, kind: 'rack' },
  { id: 'rack-b2', label: 'B-02', x: 9, y: 7, w: 4.0, h: 1.6, zHeight: 1.1, kind: 'rack' },
  { id: 'rack-b3', label: 'B-03', x: 16, y: 7, w: 4.0, h: 1.6, zHeight: 1.1, kind: 'rack' },
  { id: 'rack-c1', label: 'C-01', x: 2, y: 12.4, w: 3.0, h: 1.4, zHeight: 0.75, kind: 'rack' },
  { id: 'rack-c2', label: 'C-02', x: 17, y: 12.4, w: 3.0, h: 1.4, zHeight: 0.75, kind: 'rack' },
];

const GLOBAL_PATH_PRIMARY: PathData = {
  frameId: 'map',
  points: [
    [11.0, 12.0, 0],
    [14.5, 12.0, 0],
    [14.5, 5.2, 0],
    [7.5, 5.2, 0],
    [7.5, 4.6, 0],
  ],
};

const GLOBAL_PATH_ALT: PathData = {
  frameId: 'map',
  points: [
    [11.0, 12.0, 0],
    [7.4, 12.0, 0],
    [7.4, 9.6, 0],
    [7.4, 5.2, 0],
    [7.5, 4.6, 0],
  ],
};

const LOCAL_PATH_DEMO: PathData = {
  frameId: 'map',
  points: [
    [11.0, 12.0, 0],
    [13.6, 12.12, 0],
    [14.55, 11.65, 0],
    [14.6, 10.2, 0],
  ],
};

function buildOccupancyAndCostmaps(obstacles: readonly SceneBoxObstacle[]): {
  occupancy: OccupancyGridData;
  globalCostmap: OccupancyGridData;
  localCostmap: OccupancyGridData;
} {
  const res = WAREHOUSE_BLUEPRINT.resolutionMeters;
  const width = Math.round(WAREHOUSE_BLUEPRINT.widthMeters / res);
  const height = Math.round(WAREHOUSE_BLUEPRINT.heightMeters / res);
  const occData = new Int8Array(width * height);
  const globalCostData = new Int8Array(width * height);
  const localCostData = new Int8Array(width * height);

  // Fill unknown border outside warehouse walls to verify unknown cells are never rendered as low-cost
  occData.fill(0);
  globalCostData.fill(0);
  localCostData.fill(-1);

  const origin: Pose2D = { x: 0, y: 0, yawRad: 0, frameId: 'map' };
  const inflationRadius = 0.75;

  // Mark exterior unknown corner pocket (northeast outside wall-n2 opening)
  for (let row = 0; row < height; row += 1) {
    const wy = (row + 0.5) * res;
    for (let col = 0; col < width; col += 1) {
      const wx = (col + 0.5) * res;
      const idx = row * width + col;

      if (wx < 0.25 || wy < 0.25 || (wx > 20.6 && wy > 14.5)) {
        occData[idx] = -1;
        globalCostData[idx] = -1;
      }

      let minDist = Infinity;
      let inside = false;
      for (const obs of obstacles) {
        const dx = Math.max(obs.x - wx, 0, wx - (obs.x + obs.w));
        const dy = Math.max(obs.y - wy, 0, wy - (obs.y + obs.h));
        const d = Math.hypot(dx, dy);
        if (d === 0) {
          inside = true;
          minDist = 0;
          break;
        }
        if (d < minDist) {
          minDist = d;
        }
      }

      if (inside) {
        occData[idx] = 100;
        globalCostData[idx] = 100;
      } else if (minDist < inflationRadius && occData[idx] !== -1) {
        const cost = Math.round((1 - minDist / inflationRadius) * 92);
        globalCostData[idx] = Math.max(globalCostData[idx], cost);
      }

      // Local costmap covers a 7m x 7m rolling window around the default robot pose
      const dxR = wx - WAREHOUSE_BLUEPRINT.initialRobotPose.x;
      const dyR = wy - WAREHOUSE_BLUEPRINT.initialRobotPose.y;
      if (Math.abs(dxR) <= 3.5 && Math.abs(dyR) <= 3.5) {
        localCostData[idx] = globalCostData[idx];
      }
    }
  }

  return {
    occupancy: { frameId: 'map', resolution: res, width, height, origin, data: occData },
    globalCostmap: { frameId: 'map', resolution: res, width, height, origin, data: globalCostData },
    localCostmap: { frameId: 'map', resolution: res, width, height, origin, data: localCostData },
  };
}

function buildPointCloud(
  obstacles: readonly SceneBoxObstacle[],
  targetCount: number,
  seed: number,
  frameId: string,
): PointCloudData {
  const rng = createSeededRandom(seed);
  const positions = new Float32Array(targetCount * 3);
  const perObstacle = Math.floor(targetCount / obstacles.length);

  let cursor = 0;
  for (const obs of obstacles) {
    for (let i = 0; i < perObstacle && cursor < targetCount; i += 1) {
      const face = i % 4;
      let px = obs.x;
      let py = obs.y;
      if (face === 0) {
        px = obs.x + rng() * obs.w;
        py = obs.y;
      } else if (face === 1) {
        px = obs.x + rng() * obs.w;
        py = obs.y + obs.h;
      } else if (face === 2) {
        px = obs.x;
        py = obs.y + rng() * obs.h;
      } else {
        px = obs.x + obs.w;
        py = obs.y + rng() * obs.h;
      }
      // Subtle sensor noise
      px += (rng() - 0.5) * 0.08;
      py += (rng() - 0.5) * 0.08;
      const pz = 0.08 + rng() * (obs.zHeight + 0.06);

      const base = cursor * 3;
      positions[base] = px;
      positions[base + 1] = py;
      positions[base + 2] = pz;
      cursor += 1;
    }
  }

  // Fill any remainder along perimeter scan rings
  while (cursor < targetCount) {
    const angle = rng() * Math.PI * 2;
    const radius = 2.0 + rng() * 6.5;
    const base = cursor * 3;
    positions[base] = Math.min(21.6, Math.max(0.4, 11 + Math.cos(angle) * radius));
    positions[base + 1] = Math.min(15.6, Math.max(0.4, 8 + Math.sin(angle) * radius));
    positions[base + 2] = 0.04 + rng() * 0.14;
    cursor += 1;
  }

  return { frameId, pointCount: targetCount, positions };
}

export function buildTfEdges(robotPose: Pose2D): TfEdge[] {
  return [
    { parentFrame: 'map', childFrame: 'odom', x: 0, y: 0, z: 0, yawRad: 0, isStatic: false },
    {
      parentFrame: 'odom',
      childFrame: 'base_link',
      x: robotPose.x,
      y: robotPose.y,
      z: 0,
      yawRad: robotPose.yawRad,
      isStatic: false,
    },
    { parentFrame: 'base_link', childFrame: 'laser_link', x: 0.18, y: 0, z: 0.55, yawRad: 0, isStatic: true },
  ];
}

let cachedSnapshot: SceneSnapshot | null = null;

export function getDemoSceneSnapshot(): SceneSnapshot {
  if (cachedSnapshot) return cachedSnapshot;

  const { occupancy, globalCostmap, localCostmap } = buildOccupancyAndCostmaps(WAREHOUSE_OBSTACLES);
  const denseCloud = buildPointCloud(
    WAREHOUSE_OBSTACLES,
    WAREHOUSE_BLUEPRINT.pointCloudTargetCount,
    WAREHOUSE_BLUEPRINT.seed,
    'map',
  );
  const sparseCloud = buildPointCloud(
    WAREHOUSE_OBSTACLES,
    WAREHOUSE_BLUEPRINT.sparsePointCloudCount,
    WAREHOUSE_BLUEPRINT.seed + 99,
    'map',
  );
  const unlinkedCloud = buildPointCloud(
    WAREHOUSE_OBSTACLES,
    1200,
    WAREHOUSE_BLUEPRINT.seed + 199,
    'unlinked_lidar',
  );

  cachedSnapshot = {
    sceneName: WAREHOUSE_BLUEPRINT.sceneName,
    bounds: {
      width: WAREHOUSE_BLUEPRINT.widthMeters,
      height: WAREHOUSE_BLUEPRINT.heightMeters,
    },
    obstacles: WAREHOUSE_OBSTACLES,
    tfEdges: buildTfEdges(WAREHOUSE_BLUEPRINT.initialRobotPose),
    occupancyGrids: {
      '/map': occupancy,
      '/global_costmap': globalCostmap,
      '/local_costmap': localCostmap,
    },
    pointClouds: {
      '/points': denseCloud,
      '/points_sparse': sparseCloud,
      '/points_unlinked': unlinkedCloud,
    },
    paths: {
      '/plan': GLOBAL_PATH_PRIMARY,
      '/plan_alt': GLOBAL_PATH_ALT,
    },
    localPath: LOCAL_PATH_DEMO,
  };

  return cachedSnapshot;
}
