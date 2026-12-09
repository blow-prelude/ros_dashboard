import type { PointCloudData } from '../contracts';

export interface LocalMapBounds {
  min: readonly [number, number, number];
  max: readonly [number, number, number];
}

export interface ImportedMapLayer {
  cloud: PointCloudData;
  bounds: LocalMapBounds;
}

export type LocalMapLayer = 'pcd' | 'tomogram';

export interface ImportedMapFile extends ImportedMapLayer {
  fileName: string;
}

type MapFiles<T> = { pcd: T; tomogram?: T } | { pcd?: undefined; tomogram: T };

export type LocalMapFiles = MapFiles<ImportedMapFile>;

export type LocalMap = LocalMapFiles & {
  name: string;
  bounds: LocalMapBounds;
};

export interface LocalMapSnapshot {
  status: 'idle' | 'loading' | 'ready' | 'error';
  error?: string;
  map?: LocalMap;
}

export type MapWorkerRequest = MapFiles<File>;

export type MapWorkerResponse = { files: LocalMapFiles } | { error: string };
