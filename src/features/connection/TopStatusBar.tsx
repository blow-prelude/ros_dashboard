import {
  Box,
  Cpu,
  Keyboard,
  Layers,
  MemoryStick,
  PanelRight,
  Thermometer,
  Wifi,
} from 'lucide-react';
import { useUiStore } from '@/app/uiStore';
import { PHASE_NOTICES } from '@/config/workbenchConfig';
import { LIVE_PROFILES } from '@/config/presetRegistry';
import { useConnectionTarget, useDataSource } from '@/data/useDataSource';
import { useDeviceStatus } from '@/features/connection/useDeviceStatus';

function formatClock(epochMs: number): string {
  const date = new Date(epochMs);
  return date.toTimeString().slice(0, 8);
}

export function TopStatusBar() {
  const source = useDataSource();
  const isLive = source.mode === 'live';
  const liveProfile = LIVE_PROFILES[source.liveProfile ?? 'a2w'];
  const connection = useConnectionTarget();
  const liveDomain = typeof connection?.target === 'object' ? connection.target.gateway.domainId : undefined;
  const { status, device, hardware, message } = useDeviceStatus();
  const layoutTier = useUiStore((s) => s.layoutTier);
  const activeDrawer = useUiStore((s) => s.activeDrawer);
  const setActiveDrawer = useUiStore((s) => s.setActiveDrawer);
  const setConnectionModalOpen = useUiStore((s) => s.setConnectionModalOpen);
  const setTeleopEnabled = useUiStore((s) => s.setTeleopEnabled);
  const manualDraft = useUiStore((s) => s.manualDraft);

  const devices = source.listDevices();
  const isNarrow = layoutTier === 'narrow';
  const isWide = layoutTier === 'wide';
  const isStale = hardware.freshness !== 'fresh';
  const memPercent = Math.round((hardware.memoryUsedGb / hardware.memoryTotalGb) * 100);

  const handleQuickDeviceChange = (value: string) => {
    setTeleopEnabled(false);
    if (value === '__disconnect__') {
      source.disconnect();
      return;
    }
    source.connect(value);
  };

  return (
    <header className="wb-topbar" aria-label="全局连接与硬件监控栏">
      <div className="wb-topbar-left">
        <div className="wb-brand">
          <div className="wb-brand-icon" aria-hidden="true">
            <Box size={17} />
          </div>
          <div>
            <div className="wb-brand-title">ROS Console</div>
            {isWide && <div className="wb-brand-sub">机器人工作台 v2</div>}
          </div>
        </div>

        <div className="wb-vdiv" />

        {isNarrow && (
          <>
            <button
              type="button"
              className="wb-btn wb-btn-sm"
              data-active={activeDrawer === 'teleop'}
              onClick={() => setActiveDrawer(activeDrawer === 'teleop' ? 'none' : 'teleop')}
            >
              <Keyboard size={14} />
              遥控
            </button>
            <button
              type="button"
              className="wb-btn wb-btn-sm"
              data-active={activeDrawer === 'layers'}
              onClick={() => setActiveDrawer(activeDrawer === 'layers' ? 'none' : 'layers')}
            >
              <Layers size={14} />
              图层
            </button>
            <button
              type="button"
              className="wb-btn wb-btn-sm"
              data-active={activeDrawer === 'tasks'}
              onClick={() => setActiveDrawer(activeDrawer === 'tasks' ? 'none' : 'tasks')}
            >
              <PanelRight size={14} />
              任务
            </button>
            <div className="wb-vdiv" />
          </>
        )}

        {isLive ? (
          <div className="wb-device-select-wrap" title={message} role="status">
            <span className="wb-status-dot" data-status={status} />
            <span className="wb-current-device-name" title={device?.name ?? devices[0]?.name}>
              {device?.name ?? devices[0]?.name ?? liveProfile.gateway}
            </span>
            <span>· {status === 'connected' ? '已连接' : '未连接'}</span>
          </div>
        ) : (
        <div className="wb-device-select-wrap" title="切换内置虚拟演示设备或断开会话">
          <span className="wb-status-dot" data-status={status} />
          <select
            aria-label="当前演示设备"
            className="wb-device-select"
            value={status === 'connected' && device ? device.id : '__disconnect__'}
            onChange={(e) => handleQuickDeviceChange(e.target.value)}
          >
            {devices
              .filter((d) => d.agentReady)
              .map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} ({d.chassisType === 'differential' ? '差速' : '全向'} · {d.ip})
                </option>
              ))}
            <option value="__disconnect__">断开演示会话</option>
          </select>
        </div>
        )}

        <button
          type="button"
          className="wb-btn wb-btn-sm"
          onClick={() => setConnectionModalOpen(true)}
        >
          <Wifi size={14} />
          {isNarrow ? '连接' : '连接管理'}
        </button>

        {!isNarrow && (!isLive || liveDomain !== undefined) && (
          <button
            type="button"
            className="wb-domain-chip"
            onClick={() => setConnectionModalOpen(true)}
            title={isLive ? '网关配置中的 ROS Domain' : '当前演示设备的 ROS Domain'}
          >
            <span>{isLive ? '配置 Domain' : 'Domain'}</span>
            <strong>{liveDomain ?? device?.domainId ?? manualDraft.domainId}</strong>
          </button>
        )}
      </div>

      {!isNarrow && !isLive && (
        <div className="wb-topbar-metrics" aria-label="整机硬件监控指标">
          <div className="wb-metric" data-stale={isStale}>
            <Cpu size={15} color="var(--color-secondary)" />
            <div>
              <div className="wb-metric-label">CPU</div>
              <div className="wb-metric-value">{hardware.cpuPercent.toFixed(1)}%</div>
            </div>
            <div className="wb-bar-track" aria-hidden="true">
              <div className="wb-bar-fill" style={{ width: `${hardware.cpuPercent}%` }} />
            </div>
          </div>

          <div className="wb-vdiv" />

          <div className="wb-metric" data-stale={isStale}>
            <MemoryStick size={15} color="var(--color-secondary)" />
            <div>
              <div className="wb-metric-label">内存</div>
              <div className="wb-metric-value">
                {hardware.memoryUsedGb.toFixed(1)} / {hardware.memoryTotalGb} GB
              </div>
            </div>
            {isWide && <span className="wb-badge">{memPercent}%</span>}
          </div>

          <div className="wb-vdiv" />

          <div className="wb-metric" data-stale={isStale}>
            <Thermometer size={15} color="var(--color-secondary)" />
            <div>
              <div className="wb-metric-label">CPU 温度</div>
              <div className="wb-metric-value">
                {hardware.cpuTempC === null ? '—' : `${hardware.cpuTempC.toFixed(1)}°C`}
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="wb-topbar-right">
        <span className="wb-badge" data-tone="warning">
          {isLive ? liveProfile.badge : PHASE_NOTICES.demoBadge}
        </span>
        {isWide && !isLive && (
          <span className="wb-timestamp">
            {formatClock(hardware.updatedAt)} · {hardware.sourceLabel}
          </span>
        )}
      </div>
    </header>
  );
}
