import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { RobotDataSource } from '@/data/contracts';
import { getManualGatewayConnectionError, getManualGatewayUrl } from '@/data/manualGateway';
import { MockRobotDataSource } from '@/data/mockSource';
import { LocalMapSource } from '@/data/maps/localMapSource';
import {
  ConnectionTargetContext, DataSourceContext, LocalMapContext, NavBaseMapContext, type ConnectionTarget,
} from '@/data/useDataSource';

export interface DataSourceProviderProps {
  source?: RobotDataSource;
  children: ReactNode;
}

interface ConnectionRequest { target: ConnectionTarget }

export function DataSourceProvider({ source, children }: DataSourceProviderProps) {
  const [request, setRequest] = useState<ConnectionRequest>({ target: 'mock' });
  const [current, setCurrent] = useState<{ request: ConnectionRequest; source: RobotDataSource } | null>(null);
  const [connectionError, setConnectionError] = useState('');
  const ownedSource = useRef<RobotDataSource>();
  const [localMaps] = useState(() => new LocalMapSource());
  const [navBaseMaps] = useState(() => new LocalMapSource());

  useEffect(() => () => localMaps.dispose(), [localMaps]);
  useEffect(() => () => navBaseMaps.dispose(), [navBaseMaps]);
  useEffect(() => () => {
    ownedSource.current?.dispose();
    ownedSource.current = undefined;
  }, [source]);

  const switchTarget = useCallback((target: ConnectionTarget) => {
    setConnectionError('');
    setRequest({ target });
  }, []);

  useEffect(() => {
    if (source) return;
    const { target } = request;
    let cancelled = false;
    const activate = (nextSource: RobotDataSource) => {
      const previous = ownedSource.current;
      ownedSource.current = nextSource;
      setCurrent({ request, source: nextSource });
      previous?.dispose();
    };

    if (target === 'mock') {
      activate(new MockRobotDataSource());
    } else {
      const gateway = typeof target === 'object' ? target.gateway : undefined;
      const blocked = gateway && getManualGatewayConnectionError(gateway, window.location.protocol);
      if (blocked) {
        setConnectionError(blocked);
        return;
      }
      void import('@/data/live/liveSource').then(({ LiveRobotDataSource }) => {
        if (cancelled) return;
        const live = new LiveRobotDataSource(typeof target === 'object' ? {
          profile: target.profile,
          url: getManualGatewayUrl(target.gateway),
          deviceName: target.gateway.name,
          domainId: target.gateway.domainId,
        } : { profile: target });
        const [device] = live.listDevices();
        if (device) live.connect(device.id);
        activate(live);
      }).catch(() => {
        if (!cancelled) setConnectionError('无法加载只读数据源，请重试。');
      });
    }

    return () => { cancelled = true; };
  }, [request, source]);

  const activeSource = source ?? current?.source;
  if (!activeSource) return null;

  return (
    <ConnectionTargetContext.Provider value={source ? null : {
      target: current?.request.target ?? 'mock',
      switchTarget,
      loading: !connectionError && request !== current?.request,
      error: connectionError,
    }}>
      <DataSourceContext.Provider value={activeSource}>
        <LocalMapContext.Provider value={localMaps}>
          <NavBaseMapContext.Provider value={navBaseMaps}>{children}</NavBaseMapContext.Provider>
        </LocalMapContext.Provider>
      </DataSourceContext.Provider>
    </ConnectionTargetContext.Provider>
  );
}
