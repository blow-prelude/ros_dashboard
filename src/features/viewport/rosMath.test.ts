import { describe, expect, it } from 'vitest';
import {
  computePathLength,
  computeYawFromDrag,
  degToRad,
  gridCellToWorld,
  isNormalizedQuaternion,
  quaternionToYaw,
  radToDeg,
  resolveTfTransform,
  stepPlanarKinematics,
  validateDomainId,
  validateIpv4,
  validatePort,
  worldToGridCell,
  yawToQuaternion,
} from '@/features/viewport/rosMath';
import { buildTfEdges } from '@/data/demoFixtures';

describe('rosMath', () => {
  it('converts +90° yaw to normalized quaternion rotating +X to +Y', () => {
    const yaw = degToRad(90);
    const q = yawToQuaternion(yaw);
    expect(isNormalizedQuaternion(q)).toBe(true);
    expect(q.x).toBe(0);
    expect(q.y).toBe(0);
    expect(q.z).toBeCloseTo(Math.SQRT1_2, 5);
    expect(q.w).toBeCloseTo(Math.SQRT1_2, 5);
    expect(radToDeg(quaternionToYaw(q))).toBeCloseTo(90, 4);
  });

  it('resolves multi-hop TF chains and rejects unlinked frames without defaulting to origin', () => {
    const edges = buildTfEdges({ x: 10, y: 5, yawRad: degToRad(90), frameId: 'map' });
    // laser_link is at +0.18 along base_link +X; rotated +90° means +0.18 along map +Y
    const resolved = resolveTfTransform(edges, 'map', 'laser_link');
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.transform.x).toBeCloseTo(10, 4);
      expect(resolved.transform.y).toBeCloseTo(5.18, 4);
      expect(resolved.transform.z).toBeCloseTo(0.55, 4);
      expect(radToDeg(resolved.transform.yawRad)).toBeCloseTo(90, 4);
    }

    const missing = resolveTfTransform(edges, 'map', 'unlinked_lidar');
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.reason).toContain('unlinked_lidar');
    }
  });

  it('maps rotated OccupancyGrid cells without Y-axis flip', () => {
    const origin = { x: 2.0, y: 3.0, yawRad: degToRad(90) };
    const resolution = 0.5;
    // Local cell (col=2, row=1) -> local center (1.25, 0.75)
    // Rotated +90° CCW -> (-0.75, 1.25) -> world (1.25, 4.25)
    const world = gridCellToWorld(2, 1, resolution, origin);
    expect(world.x).toBeCloseTo(1.25, 5);
    expect(world.y).toBeCloseTo(4.25, 5);

    const back = worldToGridCell(world.x, world.y, resolution, origin);
    expect(back).toEqual({ col: 2, row: 1 });
  });

  it('integrates planar kinematics in robot body frame and clamps to arena bounds', () => {
    // Facing +Y (+90°), driving forward (+vx) moves along +Y; strafeLeft (+vy) moves along -X
    const start = { x: 10, y: 10, yawRad: degToRad(90), frameId: 'map' };
    const bounds = { minX: 0, maxX: 20, minY: 0, maxY: 20 };
    const forwardPose = stepPlanarKinematics(start, { vx: 1, vy: 0, wz: 0 }, 1.0, bounds);
    expect(forwardPose.x).toBeCloseTo(10, 4);
    expect(forwardPose.y).toBeCloseTo(11, 4);

    const strafePose = stepPlanarKinematics(start, { vx: 0, vy: 1, wz: 0 }, 1.0, bounds);
    expect(strafePose.x).toBeCloseTo(9, 4);
    expect(strafePose.y).toBeCloseTo(10, 4);

    const clamped = stepPlanarKinematics(
      { x: 19.9, y: 10, yawRad: 0, frameId: 'map' },
      { vx: 2, vy: 0, wz: 0 },
      1.0,
      bounds,
    );
    expect(clamped.x).toBe(20);
  });

  it('computes path lengths and drag yaw accurately', () => {
    expect(
      computePathLength([
        [0, 0, 0],
        [3, 4, 0],
      ]),
    ).toBeCloseTo(5, 5);
    expect(radToDeg(computeYawFromDrag(1, 1, 1, 3))).toBeCloseTo(90, 4);
    expect(radToDeg(computeYawFromDrag(1, 1, 1.01, 1.01, degToRad(-45)))).toBeCloseTo(-45, 4);
  });

  it('validates IPv4, port, and ROS Domain ID boundaries', () => {
    expect(validateIpv4('192.0.2.10').valid).toBe(true);
    expect(validateIpv4('999.0.0.1').valid).toBe(false);
    expect(validateIpv4('not-an-ip').valid).toBe(false);

    expect(validatePort(8765).valid).toBe(true);
    expect(validatePort(0).valid).toBe(false);
    expect(validatePort(70000).valid).toBe(false);

    expect(validateDomainId(0)).toEqual({ valid: true });
    expect(validateDomainId(150).valid).toBe(true);
    expect(validateDomainId(150).warning).toContain('0–101');
    expect(validateDomainId(233).valid).toBe(false);
    expect(validateDomainId(-1).valid).toBe(false);
  });
});
