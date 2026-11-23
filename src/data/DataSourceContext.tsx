import { useEffect, useState, type ReactNode } from 'react';
import type { RobotDataSource } from '@/data/contracts';
import { MockRobotDataSource } from '@/data/mockSource';
import { DataSourceContext } from '@/data/useDataSource';

export interface DataSourceProviderProps {
  /** Optional custom DataSource injection (for Phase 2 LiveRobotDataSource or tests). */
  source?: RobotDataSource;
  children: ReactNode;
}

export function DataSourceProvider({ source, children }: DataSourceProviderProps) {
  const [internalSource] = useState<RobotDataSource>(() => source ?? new MockRobotDataSource());
  const activeSource = source ?? internalSource;

  useEffect(() => {
    if (source) return undefined;
    return () => {
      internalSource.dispose();
    };
  }, [internalSource, source]);

  return <DataSourceContext.Provider value={activeSource}>{children}</DataSourceContext.Provider>;
}
