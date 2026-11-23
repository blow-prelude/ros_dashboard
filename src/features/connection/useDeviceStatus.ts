import { useEffect, useState } from 'react';
import { useDataSource } from '@/data/useDataSource';
import type { ConnectionStatus, DeviceProfile, HardwareMetrics } from '@/data/contracts';

export function useDeviceStatus(): {
  status: ConnectionStatus;
  device: DeviceProfile | null;
  hardware: HardwareMetrics;
} {
  const source = useDataSource();
  const [status, setStatus] = useState<ConnectionStatus>(() => source.getStatus());
  const [device, setDevice] = useState<DeviceProfile | null>(() => source.getActiveDevice());
  const [hardware, setHardware] = useState<HardwareMetrics>(() => source.getHardwareSnapshot());

  useEffect(() => {
    const unsubStatus = source.subscribeStatus((nextStatus, nextDevice) => {
      setStatus(nextStatus);
      setDevice(nextDevice);
    });
    const unsubHw = source.subscribeHardware((metrics) => {
      setHardware(metrics);
    });
    return () => {
      unsubStatus();
      unsubHw();
    };
  }, [source]);

  return { status, device, hardware };
}
