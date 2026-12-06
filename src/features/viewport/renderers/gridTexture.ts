import * as THREE from 'three';
import { SCENE_THEME } from '@/config/themeConfig';
import { LAYER_Z_OFFSETS } from '@/config/workbenchConfig';
import type { CostmapLayerConfig, OccupancyGridData, OccupancyMapLayerConfig } from '@/data/contracts';

export type GridStyle = 'occupancy' | 'global_costmap' | 'local_costmap';

export function gridLayerStyle(layer: OccupancyMapLayerConfig | CostmapLayerConfig): readonly [GridStyle, number] {
  if (layer.kind === 'occupancy_map') return ['occupancy', LAYER_Z_OFFSETS.occupancyMap];
  return layer.variant === 'global' ? ['global_costmap', LAYER_Z_OFFSETS.globalCostmap]
    : ['local_costmap', LAYER_Z_OFFSETS.localCostmap];
}

function rgb(hex: string): [number, number, number] {
  return [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16)) as [number, number, number];
}

const freeColor = rgb(SCENE_THEME.mapFloor);
const occupiedColor = rgb(SCENE_THEME.mapOccupied);

function writePixels(grid: OccupancyGridData, kind: GridStyle, pixels: Uint8Array) {
  const low = kind === 'local_costmap' ? SCENE_THEME.costmapLocalLow : SCENE_THEME.costmapGlobalLow;
  const high = kind === 'local_costmap' ? SCENE_THEME.costmapLocalHigh : SCENE_THEME.costmapGlobalHigh;
  for (let index = 0; index < grid.data.length; index += 1) {
    const value = grid.data[index];
    const offset = index * 4;
    if (value < 0 || (kind !== 'occupancy' && value <= 2)) {
      pixels[offset + 3] = 0;
    } else if (kind === 'occupancy') {
      pixels.set(value >= 65 ? occupiedColor : freeColor, offset);
      pixels[offset + 3] = value >= 65 ? 240 : 225;
    } else {
      const t = Math.min(1, value / 100);
      for (let channel = 0; channel < 3; channel += 1) {
        pixels[offset + channel] = Math.round(low[channel] + t * (high[channel] - low[channel]));
      }
      pixels[offset + 3] = Math.round(75 + t * 145);
    }
  }
}

export function updateGridTexture(grid: OccupancyGridData, kind: GridStyle, texture?: THREE.DataTexture) {
  if (texture && (texture.image.width !== grid.width || texture.image.height !== grid.height)) {
    texture.dispose();
    texture = undefined;
  }
  if (!texture) {
    texture = new THREE.DataTexture(new Uint8Array(grid.data.length * 4), grid.width, grid.height, THREE.RGBAFormat);
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.NearestFilter;
    texture.flipY = false;
  }
  writePixels(grid, kind, texture.image.data as Uint8Array);
  texture.needsUpdate = true;
  return texture;
}
