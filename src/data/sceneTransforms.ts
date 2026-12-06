import type { RobotDataSource, Transform3D } from './contracts';

interface StampedSample {
  frameId: string;
  stampNs?: bigint;
  frameLocked?: boolean;
}

interface EpochPlacements {
  epoch: number | undefined;
  samples: WeakMap<StampedSample, Map<string, Transform3D>>;
}

const identity: Transform3D = {
  translation: [0, 0, 0],
  rotation: { x: 0, y: 0, z: 0, w: 1 },
};
const maxTargetsPerSample = 8;
const placements = new WeakMap<RobotDataSource, EpochPlacements>();

/** A static marker or grid keeps its successfully resolved placement after TF history rolls over. */
export function getPersistentSceneTransform(
  source: RobotDataSource,
  target: string,
  sample: StampedSample,
): Transform3D | undefined {
  if (sample.frameId === target) return identity;
  if (!sample.stampNs || sample.frameLocked) return source.getLiveTransform?.(target, sample.frameId);

  const epoch = source.getLiveSceneEpoch?.();
  let collection = placements.get(source);
  if (!collection || collection.epoch !== epoch) {
    collection = { epoch, samples: new WeakMap() };
    placements.set(source, collection);
  }

  let samplePlacements = collection.samples.get(sample);
  const existing = samplePlacements?.get(target);
  if (existing) return existing;
  const transform = source.getLiveTransform?.(target, sample.frameId, sample.stampNs);
  if (!transform) return undefined;

  if (!samplePlacements) {
    samplePlacements = new Map();
    collection.samples.set(sample, samplePlacements);
  }
  if (samplePlacements.size >= maxTargetsPerSample) samplePlacements.clear();
  samplePlacements.set(target, transform);
  return transform;
}
