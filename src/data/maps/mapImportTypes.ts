import type { PointCloudData } from '../contracts';

export interface LocalMapBounds {
  min: readonly [number, number, number];
  max: readonly [number, number, number];
}

export interface ImportedMapLayer {
  cloud: PointCloudData;
  bounds: LocalMapBounds;
}

export interface LocalMap {
  name: string;
  pcd?: PointCloudData;
  tomogram?: PointCloudData;
  bounds: LocalMapBounds;
}

export interface LocalMapSnapshot {
  status: 'idle' | 'loading' | 'ready' | 'error';
  error?: string;
  map?: LocalMap;
}

export interface MapWorkerRequest {
  name: string;
  pcd?: File;
  tomogram?: File;
}

export type MapWorkerResponse = { map: LocalMap } | { error: string };
