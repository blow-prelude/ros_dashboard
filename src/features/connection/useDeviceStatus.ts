import { useEffect, useState } from 'react';
import { useDataSource } from '@/data/useDataSource';
import type { ConnectionStatus, DeviceProfile, HardwareMetrics } from '@/data/contracts';

export function useDeviceStatus(): {
  status: ConnectionStatus;
  device: DeviceProfile | null;
  hardware: HardwareMetrics;
  message: string;
} {
  const source = useDataSource();
  const readStatus = () => ({
    source,
    status: source.getStatus(),
    device: source.getActiveDevice(),
    hardware: source.getHardwareSnapshot(),
    message: source.getConnectionMessage?.() ?? '',
  });
  const [snapshot, setSnapshot] = useState(readStatus);

  useEffect(() => {
    const update = () => setSnapshot({
      source,
      status: source.getStatus(),
      device: source.getActiveDevice(),
      hardware: source.getHardwareSnapshot(),
      message: source.getConnectionMessage?.() ?? '',
    });
    const unsubscribeStatus = source.subscribeStatus(update);
    const unsubscribeHardware = source.subscribeHardware(update);
    update();
    return () => {
      unsubscribeStatus();
      unsubscribeHardware();
    };
  }, [source]);

  return snapshot.source === source ? snapshot : readStatus();
}
