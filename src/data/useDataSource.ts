import { createContext, useContext } from 'react';
import type { RobotDataSource } from '@/data/contracts';

export const DataSourceContext = createContext<RobotDataSource | null>(null);

export function useDataSource(): RobotDataSource {
  const ctx = useContext(DataSourceContext);
  if (!ctx) {
    throw new Error('useDataSource must be used within a DataSourceProvider');
  }
  return ctx;
}
