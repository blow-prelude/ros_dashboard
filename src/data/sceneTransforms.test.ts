import { expect, it, vi } from 'vitest';
import type { RobotDataSource, Transform3D } from './contracts';
import { MockRobotDataSource } from './mockSource';
import { getPersistentSceneTransform } from './sceneTransforms';

const first: Transform3D = { translation: [1, 2, 3], rotation: { x: 0, y: 0, z: 0, w: 1 } };

it('preserves the stamped placement after TF history eviction and drops it with the epoch', () => {
  const resolve = vi.fn<NonNullable<RobotDataSource['getLiveTransform']>>().mockReturnValueOnce(first);
  let epoch = 1;
  const source: RobotDataSource = Object.assign(new MockRobotDataSource(), {
    getLiveTransform: resolve,
    getLiveSceneEpoch: () => epoch,
  });
  const sample = { frameId: 'lidar', stampNs: 3n };
  try {
    expect(getPersistentSceneTransform(source, 'map', sample)).toBe(first);
    expect(getPersistentSceneTransform(source, 'map', sample)).toBe(first);
    expect(resolve).toHaveBeenCalledTimes(1);
    epoch += 1;
    expect(getPersistentSceneTransform(source, 'map', sample)).toBeUndefined();
  } finally {
    source.dispose();
  }
});

it('moves a frame-locked marker with current TF rather than preserving a stamped placement', () => {
  const next: Transform3D = { ...first, translation: [3, 2, 1] };
  const resolve = vi.fn<NonNullable<RobotDataSource['getLiveTransform']>>()
    .mockReturnValueOnce(first).mockReturnValueOnce(next);
  const source: RobotDataSource = Object.assign(new MockRobotDataSource(), { getLiveTransform: resolve });
  const sample = { frameId: 'lidar', stampNs: 3n, frameLocked: true };
  try {
    expect(getPersistentSceneTransform(source, 'map', sample)).toBe(first);
    expect(getPersistentSceneTransform(source, 'map', sample)).toBe(next);
    expect(resolve).toHaveBeenCalledWith('map', 'lidar');
  } finally {
    source.dispose();
  }
});
