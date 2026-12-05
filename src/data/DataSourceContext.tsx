import { useEffect, useState, type ReactNode } from 'react';
import type { DataMode, RobotDataSource } from '@/data/contracts';
import { MockRobotDataSource } from '@/data/mockSource';
import { DataSourceContext, DataModeContext } from '@/data/useDataSource';

export interface DataSourceProviderProps {
  source?: RobotDataSource;
  children: ReactNode;
}

export function DataSourceProvider({ source, children }: DataSourceProviderProps) {
  const [mode, setMode] = useState<DataMode>('mock');
  const [internalSource, setInternalSource] = useState<RobotDataSource | null>(null);

  useEffect(() => {
    if (source) return;
    let cancelled = false;
    let owned: RobotDataSource | undefined;

    if (mode === 'mock') {
      owned = new MockRobotDataSource();
      setInternalSource(owned);
    } else {
      void import('@/data/live/liveSource').then(({ LiveRobotDataSource }) => {
        if (cancelled) return;
        const live = new LiveRobotDataSource();
        owned = live;
        const [device] = live.listDevices();
        if (device) live.connect(device.id);
        setInternalSource(live);
      }).catch((error: unknown) => {
        if (cancelled) return;
        console.error('A2W 数据源加载失败', error);
        setMode('mock');
      });
    }

    return () => {
      cancelled = true;
      owned?.dispose();
    };
  }, [mode, source]);

  const activeSource = source ?? internalSource;
  if (!activeSource) return null;

  return (
    <DataModeContext.Provider value={source ? null : setMode}>
      <DataSourceContext.Provider value={activeSource}>{children}</DataSourceContext.Provider>
    </DataModeContext.Provider>
  );
}
