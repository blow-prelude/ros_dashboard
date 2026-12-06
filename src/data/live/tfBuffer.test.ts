import { expect, it } from 'vitest';
import type { TfEdge } from '@/data/contracts';
import { TfBuffer } from './tfBuffer';

const edge = (parentFrame: string, childFrame: string, x: number, stampNs: bigint, isStatic = false): TfEdge =>
  ({ parentFrame, childFrame, x, y: 0, z: 0, yawRad: 0, stampNs, isStatic });

it('interpolates robot pose at the scan stamp but uses the latest map correction', () => {
  const buffer = new TfBuffer();
  buffer.ingest([edge('map', 'camera_init', 5, 30n), edge('camera_init', 'body', 1, 10n)], 0);
  buffer.ingest([edge('camera_init', 'body', 3, 20n)], 10);
  expect(buffer.getTransform('map', 'body', 15n, 10)?.translation).toEqual([7, 0, 0]);
  expect(buffer.getTransform('body', 'map', 15n, 10)?.translation).toEqual([-7, 0, 0]);
  expect(buffer.getTransform('map', 'body', 9n, 10)).toBeUndefined();
});

it('rejects a duplicate parent and inverse-edge conflict until the session clears', () => {
  const buffer = new TfBuffer();
  buffer.ingest([edge('map', 'camera_init', 3, 10n, true), edge('camera_init', 'map', 5, 10n)], 0);
  expect(buffer.getTransform('map', 'camera_init', undefined, 0)).toBeUndefined();
  buffer.clear();
  buffer.ingest([edge('camera_init', 'map', 5, 15n, true)], 0);
  expect(buffer.getTransform('map', 'camera_init', undefined, 0)?.translation).toEqual([-5, 0, 0]);
});

it('does not invent a TF frame and excludes expired edges', () => {
  const buffer = new TfBuffer();
  expect(buffer.getTransform('body', 'body', undefined, 0)).toBeUndefined();
  buffer.ingest([edge('camera_init', 'body', 1, 10n)], 0);
  expect(buffer.getTransform('camera_init', 'body', undefined, 120_000)).toBeUndefined();
});

it('tracks only accepted frames and drops dynamic frame names on an epoch rewind', () => {
  const buffer = new TfBuffer();
  buffer.ingest([edge('static_parent', 'static_child', 0, 0n, true)], 0);
  buffer.ingest(Array.from({ length: 512 }, (_, index) => edge(`parent_${index}`, `child_${index}`, 1, 10n)), 0);
  expect(buffer.getKnownFrames().size).toBe(1024);
  expect(buffer.getKnownFrames().has('child_511')).toBe(false);
  buffer.clearDynamic();
  expect([...buffer.getKnownFrames()]).toEqual(['static_parent', 'static_child']);
  buffer.clear();
  expect(buffer.getKnownFrames().size).toBe(0);
});
