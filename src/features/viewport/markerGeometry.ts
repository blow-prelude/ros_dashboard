import type { SceneMarker } from '@/data/contracts';

export function markerLinePositions(
  shape: 'line_list' | 'line_strip',
  points: SceneMarker['points'],
): Float32Array {
  const segments = shape === 'line_list' ? Math.floor(points.length / 2) : Math.max(0, points.length - 1);
  const positions = new Float32Array(segments * 6);
  const increment = shape === 'line_list' ? 2 : 1;
  for (let index = 0; index < segments; index += 1) {
    const first = index * increment;
    positions.set(points[first], index * 6);
    positions.set(points[first + 1], index * 6 + 3);
  }
  return positions;
}
