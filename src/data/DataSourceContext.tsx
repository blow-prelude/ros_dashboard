import { useEffect, useState, type ReactNode } from 'react';
import type { RobotDataSource } from '@/data/contracts';
import { MockRobotDataSource } from '@/data/mockSource';
import { LocalMapSource } from '@/data/maps/localMapSource';
import { ConnectionTargetContext, DataSourceContext, LocalMapContext, type ConnectionTarget } from '@/data/useDataSource';

export interface DataSourceProviderProps {
  source?: RobotDataSource;
  children: ReactNode;
}

export function DataSourceProvider({ source, children }: DataSourceProviderProps) {
  const [target, setTarget] = useState<ConnectionTarget>('mock');
  const [internalSource, setInternalSource] = useState<RobotDataSource | null>(null);
  const [localMaps] = useState(() => new LocalMapSource());

  useEffect(() => () => localMaps.dispose(), [localMaps]);

  useEffect(() => {
    if (source) return;
    let cancelled = false;
    let owned: RobotDataSource | undefined;

    if (target === 'mock') {
      owned = new MockRobotDataSource();
      setInternalSource(owned);
    } else {
      void import('@/data/live/liveSource').then(({ LiveRobotDataSource }) => {
        if (cancelled) return;
        const live = new LiveRobotDataSource({ profile: target });
        owned = live;
        const [device] = live.listDevices();
        if (device) live.connect(device.id);
        setInternalSource(live);
      }).catch((error: unknown) => {
        if (cancelled) return;
        console.error('只读数据源加载失败', error);
        setTarget('mock');
      });
    }

    return () => {
      cancelled = true;
      owned?.dispose();
    };
  }, [target, source]);

  const activeSource = source ?? internalSource;
  if (!activeSource) return null;

  return (
    <ConnectionTargetContext.Provider value={source ? null : setTarget}>
      <DataSourceContext.Provider value={activeSource}>
        <LocalMapContext.Provider value={localMaps}>{children}</LocalMapContext.Provider>
      </DataSourceContext.Provider>
    </ConnectionTargetContext.Provider>
  );
}
