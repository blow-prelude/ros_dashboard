import type { LocalMapBounds } from './mapImportTypes';

export class MapBounds {
  private readonly min: [number, number, number] = [Infinity, Infinity, Infinity];
  private readonly max: [number, number, number] = [-Infinity, -Infinity, -Infinity];

  add(x: number, y: number, z: number) {
    this.min[0] = Math.min(this.min[0], x);
    this.min[1] = Math.min(this.min[1], y);
    this.min[2] = Math.min(this.min[2], z);
    this.max[0] = Math.max(this.max[0], x);
    this.max[1] = Math.max(this.max[1], y);
    this.max[2] = Math.max(this.max[2], z);
  }

  get bounds(): LocalMapBounds {
    return { min: this.min, max: this.max };
  }
}

export function mergeBounds(a: LocalMapBounds, b: LocalMapBounds): LocalMapBounds {
  const range = new MapBounds();
  range.add(...a.min);
  range.add(...a.max);
  range.add(...b.min);
  range.add(...b.max);
  return range.bounds;
}
