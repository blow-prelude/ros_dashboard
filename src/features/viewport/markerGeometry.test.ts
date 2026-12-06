import { describe, expect, it } from 'vitest';
import { markerLinePositions } from './markerGeometry';

const points = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [9, 10, 11]] as const;

describe('marker segments', () => {
  it('keeps PGO loop pairs separate for LINE_LIST', () => {
    expect(Array.from(markerLinePositions('line_list', points))).toEqual(points.flat());
  });

  it('joins consecutive vertices for LINE_STRIP', () => {
    expect(Array.from(markerLinePositions('line_strip', points))).toEqual([
      ...points[0], ...points[1], ...points[1], ...points[2], ...points[2], ...points[3],
    ]);
  });
});
