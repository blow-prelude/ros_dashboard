import { createContext, useCallback, useContext, useSyncExternalStore } from 'react';
import type { DataMode, RobotDataSource } from '@/data/contracts';

export const DataSourceContext = createContext<RobotDataSource | null>(null);

export function useDataSource(): RobotDataSource {
  const ctx = useContext(DataSourceContext);
  if (!ctx) {
    throw new Error('useDataSource must be used within a DataSourceProvider');
  }
  return ctx;
}

export const DataModeContext = createContext<((mode: DataMode) => void) | null>(null);

export function useDataModeSwitch() {
  return useContext(DataModeContext);
}

export function useSourceTopics() {
  const source = useDataSource();
  const subscribe = useCallback((notify: () => void) => source.subscribeTopics?.(notify) ?? (() => {}), [source]);
  const snapshot = useCallback(() => source.getTopics(), [source]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
