import { describe, expect, it, vi } from 'vitest';
import type { PointCloudData, Transform3D } from '@/data/contracts';
import { getCloudDrawRange, getCloudTransforms, PointCloudHistory, writeScenePath } from './liveSceneMath';

const identity: Transform3D = {
  translation: [0, 0, 0],
  rotation: { x: 0, y: 0, z: 0, w: 1 },
};

describe('A2W scene geometry', () => {
  it('places body scans at acquisition time before applying the current map alignment', () => {
    const scanPose: Transform3D = { ...identity, translation: [2, 3, 4] };
    const mapOffset: Transform3D = {
      translation: [10, 20, 30],
      rotation: { x: 0, y: 0, z: 1, w: 0 },
    };
    const resolve = vi.fn((target: string, source: string, stamp?: bigint) => {
      if (target === 'camera_init' && source === 'body' && stamp === 5n) return scanPose;
      if (target === 'map' && source === 'camera_init' && stamp === undefined) return mapOffset;
      return undefined;
    });
    expect(getCloudTransforms(resolve, 'map', 'body', 5n)?.fixed.translation).toEqual([8, 17, 34]);
    expect(getCloudTransforms(resolve, 'map', 'body', 6n)).toBeUndefined();
    expect(getCloudTransforms(resolve, 'map', 'body')).toBeUndefined();
  });

  it('allows a native map asset before map-to-odometry alignment and selects a slice by its ID', () => {
    const cloud: PointCloudData = {
      frameId: 'map', pointCount: 4, positions: new Float32Array(12),
      slices: [{ index: 10, start: 0, count: 1, heightRange: [0, 1] },
        { index: 20, start: 1, count: 3, heightRange: [2, 3] }],
    };
    const unavailable = () => undefined;
    expect(getCloudTransforms(unavailable, 'map', cloud.frameId)?.fixed).toEqual(identity);
    expect(getCloudTransforms(unavailable, 'camera_init', cloud.frameId)).toBeUndefined();
    expect(getCloudDrawRange(cloud, 20)).toEqual([1, 3]);
    expect(getCloudDrawRange(cloud, 99)).toEqual([0, 4]);
    expect(getCloudDrawRange(cloud, undefined)).toEqual([0, 4]);
  });

  it('transforms paths before their Z offset and retains original slopes', () => {
    const positions = new Float32Array(6);
    const halfTurn = { ...identity, rotation: { x: 1, y: 0, z: 0, w: 0 } };
    writeScenePath(positions, [[1, 2, 3], [3, 5, 0]], halfTurn, true, 0.25);
    expect([...positions]).toEqual([1, -2, -2.75, 3, -5, 0.25]);
  });

  it('bounds a mapping preview by voxel, count, age and source lifetime', () => {
    const history = new PointCloudHistory(2, 1, 20);
    history.add(new Float32Array([0.1, 0, 0, 0.5, 0, 0, 1.1, 0, 0]), 3, 10);
    expect(history.size).toBe(2);
    history.add(new Float32Array([2.1, 0, 0]), 1, 20);
    expect(history.size).toBe(2);
    expect(history.expire(15)).toBe(true);
    expect(history.size).toBe(1);
    history.clear();
    expect(history.size).toBe(0);
  });
});
