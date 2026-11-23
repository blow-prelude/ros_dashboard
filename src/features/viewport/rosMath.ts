import { NETWORK_VALIDATION } from '@/config/workbenchConfig';
import type { Pose2D, Quaternion, TfEdge, Twist2D } from '@/data/contracts';

export function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function radToDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

/** Normalize radians into (-PI, PI] */
export function normalizeAngleRad(rad: number): number {
  let angle = ((rad + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
  if (angle <= -Math.PI) {
    angle += 2 * Math.PI;
  }
  return angle;
}

/**
 * Convert ROS planar yaw (CCW from +X toward +Y around +Z) into a unit quaternion.
 */
export function yawToQuaternion(yawRad: number): Quaternion {
  const half = normalizeAngleRad(yawRad) / 2;
  const z = Math.sin(half);
  const w = Math.cos(half);
  const norm = Math.hypot(z, w) || 1;
  return { x: 0, y: 0, z: z / norm, w: w / norm };
}

export function quaternionToYaw(q: Quaternion): number {
  const sinyCosp = 2 * (q.w * q.z + q.x * q.y);
  const cosyCosp = 1 - 2 * (q.y * q.y + q.z * q.z);
  return normalizeAngleRad(Math.atan2(sinyCosp, cosyCosp));
}

export function isNormalizedQuaternion(q: Quaternion, tolerance = 1e-5): boolean {
  const norm = Math.hypot(q.x, q.y, q.z, q.w);
  return Math.abs(norm - 1) <= tolerance;
}

export interface Transform2D {
  x: number;
  y: number;
  z: number;
  yawRad: number;
}

export function composeTransform(a: Transform2D, b: Transform2D): Transform2D {
  const c = Math.cos(a.yawRad);
  const s = Math.sin(a.yawRad);
  return {
    x: a.x + c * b.x - s * b.y,
    y: a.y + s * b.x + c * b.y,
    z: a.z + b.z,
    yawRad: normalizeAngleRad(a.yawRad + b.yawRad),
  };
}

export function invertTransform(t: Transform2D): Transform2D {
  const c = Math.cos(t.yawRad);
  const s = Math.sin(t.yawRad);
  return {
    x: -(c * t.x + s * t.y),
    y: s * t.x - c * t.y,
    z: -t.z,
    yawRad: normalizeAngleRad(-t.yawRad),
  };
}

export type TfResolutionResult =
  | { ok: true; transform: Transform2D }
  | { ok: false; reason: string };

/**
 * Resolve transform T_{target <- source} by BFS over undirected TF graph.
 * Returns { ok: false } when disconnected rather than silently placing data at origin.
 */
export function resolveTfTransform(
  edges: readonly TfEdge[],
  targetFrame: string,
  sourceFrame: string,
): TfResolutionResult {
  if (targetFrame === sourceFrame) {
    return { ok: true, transform: { x: 0, y: 0, z: 0, yawRad: 0 } };
  }

  // Adjacency: frame -> list of { neighbor, transformFromNeighborToFrame }
  const adj = new Map<string, Array<{ next: string; t: Transform2D }>>();
  const pushEdge = (from: string, to: string, t: Transform2D) => {
    const list = adj.get(from) ?? [];
    list.push({ next: to, t });
    adj.set(from, list);
  };

  for (const e of edges) {
    const parentToChild: Transform2D = { x: e.x, y: e.y, z: e.z, yawRad: e.yawRad };
    // Transforming point in child into parent: p_parent = T_{parent<-child} * p_child
    pushEdge(e.childFrame, e.parentFrame, parentToChild);
    pushEdge(e.parentFrame, e.childFrame, invertTransform(parentToChild));
  }

  const visited = new Set<string>([sourceFrame]);
  const queue: Array<{ frame: string; acc: Transform2D }> = [
    { frame: sourceFrame, acc: { x: 0, y: 0, z: 0, yawRad: 0 } },
  ];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const neighbors = adj.get(current.frame) ?? [];
    for (const { next, t } of neighbors) {
      if (visited.has(next)) continue;
      // current.acc maps source -> current.frame; t maps current.frame -> next
      const nextAcc = composeTransform(t, current.acc);
      if (next === targetFrame) {
        return { ok: true, transform: nextAcc };
      }
      visited.add(next);
      queue.push({ frame: next, acc: nextAcc });
    }
  }

  return {
    ok: false,
    reason: `缺少 TF 变换：${sourceFrame} → ${targetFrame}`,
  };
}

/**
 * Map ROS OccupancyGrid cell center (col, row) to world (x, y) honoring full origin pose rotation.
 * Row-major indexing: index = row * width + col.
 */
export function gridCellToWorld(
  col: number,
  row: number,
  resolution: number,
  origin: Pick<Pose2D, 'x' | 'y' | 'yawRad'>,
): { x: number; y: number } {
  const lx = (col + 0.5) * resolution;
  const ly = (row + 0.5) * resolution;
  const c = Math.cos(origin.yawRad);
  const s = Math.sin(origin.yawRad);
  return {
    x: origin.x + c * lx - s * ly,
    y: origin.y + s * lx + c * ly,
  };
}

export function worldToGridCell(
  worldX: number,
  worldY: number,
  resolution: number,
  origin: Pick<Pose2D, 'x' | 'y' | 'yawRad'>,
): { col: number; row: number } {
  const dx = worldX - origin.x;
  const dy = worldY - origin.y;
  const c = Math.cos(origin.yawRad);
  const s = Math.sin(origin.yawRad);
  const lx = c * dx + s * dy;
  const ly = -s * dx + c * dy;
  return {
    col: Math.floor(lx / resolution),
    row: Math.floor(ly / resolution),
  };
}

export function computePathLength(points: readonly [number, number, number][]): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    const dx = points[i][0] - points[i - 1][0];
    const dy = points[i][1] - points[i - 1][1];
    const dz = points[i][2] - points[i - 1][2];
    total += Math.hypot(dx, dy, dz);
  }
  return total;
}

export function computeYawFromDrag(
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  fallbackYawRad = 0,
): number {
  const dx = endX - startX;
  const dy = endY - startY;
  if (Math.hypot(dx, dy) < 0.05) {
    return normalizeAngleRad(fallbackYawRad);
  }
  return normalizeAngleRad(Math.atan2(dy, dx));
}

export function stepPlanarKinematics(
  pose: Pose2D,
  twist: Twist2D,
  dtSec: number,
  bounds: { minX: number; maxX: number; minY: number; maxY: number },
): Pose2D {
  const nextYaw = normalizeAngleRad(pose.yawRad + twist.wz * dtSec);
  const midYaw = pose.yawRad + (twist.wz * dtSec) / 2;
  const c = Math.cos(midYaw);
  const s = Math.sin(midYaw);
  const vxWorld = c * twist.vx - s * twist.vy;
  const vyWorld = s * twist.vx + c * twist.vy;
  const nextX = Math.min(bounds.maxX, Math.max(bounds.minX, pose.x + vxWorld * dtSec));
  const nextY = Math.min(bounds.maxY, Math.max(bounds.minY, pose.y + vyWorld * dtSec));
  return {
    ...pose,
    x: nextX,
    y: nextY,
    yawRad: nextYaw,
  };
}

export function validateIpv4(ip: string): { valid: boolean; error?: string } {
  const trimmed = ip.trim();
  if (!trimmed) {
    return { valid: false, error: '请输入 IPv4 地址' };
  }
  const parts = trimmed.split('.');
  if (parts.length !== 4) {
    return { valid: false, error: 'IPv4 需为 4 段数字（如 192.0.2.10）' };
  }
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return { valid: false, error: '每段仅允许 0–255 整数' };
    }
    const n = Number(part);
    if (n < 0 || n > 255) {
      return { valid: false, error: 'IPv4 每段范围为 0–255' };
    }
  }
  return { valid: true };
}

export function validatePort(port: number): { valid: boolean; error?: string } {
  if (!Number.isInteger(port) || port < NETWORK_VALIDATION.port.min || port > NETWORK_VALIDATION.port.max) {
    return {
      valid: false,
      error: `端口需为 ${NETWORK_VALIDATION.port.min}–${NETWORK_VALIDATION.port.max} 的整数`,
    };
  }
  return { valid: true };
}

export function validateDomainId(domainId: number): {
  valid: boolean;
  warning?: string;
  error?: string;
} {
  const { min, max, linuxRecommendedMax } = NETWORK_VALIDATION.domainId;
  if (!Number.isInteger(domainId) || domainId < min || domainId > max) {
    return { valid: false, error: `ROS Domain 需为 ${min}–${max} 的整数` };
  }
  if (domainId > linuxRecommendedMax) {
    return {
      valid: true,
      warning: `Linux 环境通常推荐 ${min}–${linuxRecommendedMax}`,
    };
  }
  return { valid: true };
}
