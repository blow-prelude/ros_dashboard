import { createContext, useCallback, useContext, useSyncExternalStore } from 'react';
import type { LiveProfileId, RobotDataSource } from '@/data/contracts';
import type { LocalMapSource } from '@/data/maps/localMapSource';
import type { ManualGatewayProfile } from '@/data/manualGateway';

export { getPersistentSceneTransform } from '@/data/sceneTransforms';
export { getTfDisplayFrames } from '@/data/tfFrames';
export type { LocalMap, LocalMapLayer } from '@/data/maps/localMapSource';
export {
  getManualGatewayConnectionError, getManualGatewayUrl, loadManualGatewayProfiles,
  saveManualGatewayProfiles, validateManualGateway, type ManualGatewayForm, type ManualGatewayProfile,
} from '@/data/manualGateway';

export const DataSourceContext = createContext<RobotDataSource | null>(null);

export function useDataSource(): RobotDataSource {
  const ctx = useContext(DataSourceContext);
  if (!ctx) {
    throw new Error('useDataSource must be used within a DataSourceProvider');
  }
  return ctx;
}

export type ConnectionTarget = 'mock' | Exclude<LiveProfileId, 'generic'> | { profile: 'generic'; gateway: ManualGatewayProfile };

export const ConnectionTargetContext = createContext<{
  target: ConnectionTarget;
  switchTarget: (target: ConnectionTarget) => void;
  loading: boolean;
  error: string;
} | null>(null);
export const LocalMapContext = createContext<LocalMapSource | null>(null);
export const NavBaseMapContext = createContext<LocalMapSource | null>(null);

export function useConnectionTarget() {
  return useContext(ConnectionTargetContext);
}

export function useLocalMapSource() {
  const source = useContext(LocalMapContext);
  if (!source) throw new Error('useLocalMapSource must be used within a DataSourceProvider');
  return source;
}

export function useLocalMapSnapshot() {
  const source = useLocalMapSource();
  return useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot);
}

export function useNavBaseMapSource() {
  const source = useContext(NavBaseMapContext);
  if (!source) throw new Error('useNavBaseMapSource must be used within a DataSourceProvider');
  return source;
}

export function useNavBaseMapSnapshot() {
  const source = useNavBaseMapSource();
  return useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot);
}

export function useSourceTopics() {
  const source = useDataSource();
  const subscribe = useCallback((notify: () => void) => source.subscribeTopics?.(notify) ?? (() => {}), [source]);
  const snapshot = useCallback(() => source.getTopics(), [source]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
