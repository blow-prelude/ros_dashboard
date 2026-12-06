import { describe, expect, it } from 'vitest';
import { TF_TREE_DISPLAY_LIMIT } from '@/config/displayConfig';
import { getTfDisplayFrames } from './tfFrames';

const edge = (parentFrame: string, childFrame: string) => ({ parentFrame, childFrame });
const links = [edge('map', 'lidar'), edge('lidar', 'body'), edge('robot/odom', 'robot/base'), edge('robot/base', 'robot/camera')];
const layer = { frameWhitelist: ['map', 'lidar'] };

describe('TF display scope', () => {
  it('automatically shows a selected disconnected tree and keeps the configured focal frames in their original tree', () => {
    expect(getTfDisplayFrames(layer, 'lidar', links)).toEqual(['map', 'lidar']);
    expect(getTfDisplayFrames(layer, 'robot/base', links)).toEqual(['robot/base', 'robot/odom', 'robot/camera']);
    expect(getTfDisplayFrames(layer, 'missing_frame', links)).toEqual([]);
  });

  it('applies the explicit tree mode to a fixed frame in the whitelist', () => {
    expect(getTfDisplayFrames({ ...layer, frameScope: 'tree' }, 'lidar', links)).toEqual(['lidar', 'map', 'body']);
  });

  it('allocates the display budget within the active tree rather than spending it on disconnected frames', () => {
    const absent = Array.from({ length: TF_TREE_DISPLAY_LIMIT + 10 }, (_, index) => edge('a', `a/${index}`));
    expect(getTfDisplayFrames({}, 'robot/odom', [...absent, ...links]))
      .toEqual(['robot/odom', 'robot/base', 'robot/camera']);
    expect(getTfDisplayFrames({}, 'a', [...absent, ...links])).toHaveLength(TF_TREE_DISPLAY_LIMIT);
  });
});
