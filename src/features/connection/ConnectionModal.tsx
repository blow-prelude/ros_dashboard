import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Box, Camera, Check, Info, Link2, Radio, Shield, Wifi, X } from 'lucide-react';
import { useUiStore } from '@/app/uiStore';
import { DISCOVERY_MODE_OPTIONS, NETWORK_VALIDATION, PHASE_NOTICES } from '@/config/workbenchConfig';
import { LIVE_PROFILES, WORKBENCH_PRESETS } from '@/config/presetRegistry';
import { getManualGatewayUrl, useConnectionTarget, useDataSource, type ManualGatewayProfile } from '@/data/useDataSource';
import { ManualGatewaySettings } from '@/features/connection/ManualGatewaySettings';
import { useDeviceStatus } from '@/features/connection/useDeviceStatus';
import './connection.css';

const BUILT_IN_GATEWAYS = ['a2w', 'go2_sim'] as const;

function DemoDevices({ onConnect }: { onConnect: () => void }) {
  const source = useDataSource();
  const devices = source.listDevices();
  const defaultDiscoveryMode = useUiStore((state) => state.manualDraft.discoveryMode);
  const [discoveryMode, setDiscoveryMode] = useState(defaultDiscoveryMode);
  const [selectedId, setSelectedId] = useState(() => source.getActiveDevice()?.id ?? devices[0]?.id ?? '');
  const selectedDiscovery = DISCOVERY_MODE_OPTIONS.find(({ id }) => id === discoveryMode);

  return (
    <section className="wb-connection-stack" aria-labelledby="demo-discovery-heading">
      <div className="wb-connection-line">
        <h3 className="wb-connection-heading" id="demo-discovery-heading">局域网设备发现</h3>
        <span className="wb-badge">{devices.length} 台示例设备</span>
      </div>
      <div className="wb-segmented" role="tablist" aria-label="局域网发现方案">
        {DISCOVERY_MODE_OPTIONS.map(({ id, label }) => (
          <button key={id} type="button" role="tab" className="wb-segmented-btn"
            aria-selected={discoveryMode === id} data-active={discoveryMode === id} onClick={() => setDiscoveryMode(id)}>
            {id === 'mdns' && <Radio size={12} className="wb-discovery-radio" />}{label}
          </button>
        ))}
      </div>
      <div className="wb-connection-line">
        <input className="wb-input" readOnly aria-label="发现范围示例"
          value={discoveryMode === 'subnet' ? NETWORK_VALIDATION.defaultSubnetLabel : '_ros-workbench._tcp.local（示例 mDNS 服务名）'} />
        <button type="button" className="wb-btn" disabled title="真实局域网探测将在第二阶段由网关或 mDNS 服务执行">
          <Wifi size={14} />{discoveryMode === 'subnet' ? '扫描局域网' : '监听广播'}
        </button>
      </div>
      <div className="wb-card wb-connection-line wb-discovery-notice">
        <Info size={15} />{PHASE_NOTICES.noNetworkScan}
      </div>
      <div className="wb-connection-stack wb-demo-devices">
        {devices.map((device) => {
          const selected = selectedId === device.id;
          return (
            <button key={device.id} type="button" className="wb-device-card" data-selected={selected}
              disabled={!device.agentReady} onClick={() => setSelectedId(device.id)}>
              <div className="wb-connection-line">
                <div className="wb-discovery-icon" data-selected={selected}>
                  {device.agentReady ? <Box size={20} /> : <Camera size={20} />}
                </div>
                <div>
                  <div className="wb-discovery-name">{device.name}</div>
                  <div className="wb-mono wb-discovery-address">{device.ip}</div>
                  <div className="wb-hint">{device.description}</div>
                </div>
              </div>
              <div className="wb-discovery-status">
                <span className="wb-badge" data-tone={device.agentReady ? 'accent' : 'neutral'}>
                  {device.agentReady ? 'Agent 就绪 · 示例' : '未安装 Agent'}
                </span>
                {selected && <Check size={15} color="var(--color-accent)" />}
              </div>
            </button>
          );
        })}
      </div>
      <div className="wb-hint wb-connection-line"><Shield size={13} />{selectedDiscovery?.description}</div>
      <div>
        <button type="button" className="wb-btn" disabled={!selectedId} onClick={() => { if (source.connect(selectedId)) onConnect(); }}>
          <Check size={14} />切换该演示设备
        </button>
      </div>
    </section>
  );
}

export function ConnectionModal() {
  const source = useDataSource();
  const { device: activeDevice, status, message } = useDeviceStatus();
  const connection = useConnectionTarget();
  const presetId = useUiStore((state) => state.presetId);
  const setPresetId = useUiStore((state) => state.setPresetId);
  const open = useUiStore((state) => state.connectionModalOpen);
  const setOpen = useUiStore((state) => state.setConnectionModalOpen);
  const isLive = source.mode === 'live';
  const currentProfileId = source.liveProfile ?? 'a2w';
  const currentProfile = LIVE_PROFILES[currentProfileId];
  const activeGateway = typeof connection?.target === 'object' ? connection.target.gateway : undefined;
  const [liveDevice] = isLive ? source.listDevices() : [];
  const sessionName = activeDevice?.name ?? liveDevice?.name ?? currentProfile.gateway;

  function connectManualGateway(gateway: ManualGatewayProfile) {
    if (!connection) return;
    if (presetId === 'default') setPresetId('custom');
    connection.switchTarget({ profile: 'generic', gateway });
  }

  function selectGateway(id: typeof BUILT_IN_GATEWAYS[number]) {
    if (!connection) return;
    if (WORKBENCH_PRESETS[presetId].liveProfile !== id && presetId !== 'custom') setPresetId(LIVE_PROFILES[id].initialPreset);
    connection.switchTarget(id);
  }

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="wb-modal-overlay" />
        <Dialog.Content className="wb-modal-content">
          <div className="wb-modal-header">
            <div className="wb-connection-line wb-connection-title">
              <Wifi size={22} color="var(--color-accent)" />
              <div>
                <Dialog.Title>连接机器人</Dialog.Title>
                <Dialog.Description>连接只读 ROS 2 网关或切换内置演示设备。</Dialog.Description>
              </div>
            </div>
            <div className="wb-connection-line">
              <span className="wb-badge" data-tone="warning">{isLive ? currentProfile.badge : '演示 · 未探测网络'}</span>
              <Dialog.Close asChild>
                <button type="button" className="wb-icon-btn" aria-label="关闭弹窗"><X size={16} /></button>
              </Dialog.Close>
            </div>
          </div>

          <div className="wb-modal-body">
            <div className="wb-modal-cols wb-connection-columns">
              <div className="wb-connection-stack">
                {isLive ? (
                  <section className="wb-card wb-connection-stack" aria-label="当前网关会话">
                    <h3 className="wb-connection-heading">{sessionName}</h3>
                    {activeGateway && (
                      <div className="wb-hint wb-connection-endpoint">
                        <code>{getManualGatewayUrl(activeGateway)}</code> · 配置 Domain {activeGateway.domainId}
                      </div>
                    )}
                    <p className="wb-connection-note" role="status">{message || (status === 'connected' ? '已连接' : '已断开')}</p>
                    <div className="wb-connection-actions wb-connection-actions-start">
                      {activeDevice && (
                        <button type="button" className="wb-btn" onClick={() => source.disconnect()}>
                          {status === 'connected' ? '断开当前会话' : '停止连接'}
                        </button>
                      )}
                      {status !== 'connected' && liveDevice && (
                        <button type="button" className="wb-btn" onClick={() => source.connect(liveDevice.id)}>重新连接 {sessionName}</button>
                      )}
                    </div>
                  </section>
                ) : <DemoDevices onConnect={() => setOpen(false)} />}
                <section className="wb-connection-stack" aria-labelledby="builtin-gateways-heading">
                  <h3 className="wb-connection-heading" id="builtin-gateways-heading">内置实时网关</h3>
                  <div className="wb-connection-actions wb-connection-actions-start">
                    {BUILT_IN_GATEWAYS.filter((id) => !isLive || id !== currentProfileId).map((id) => (
                      <button key={id} type="button" className="wb-btn" disabled={!connection || connection.loading}
                        onClick={() => selectGateway(id)}>
                        <Link2 size={14} />连接 {id === 'a2w' ? 'A2W 网关' : LIVE_PROFILES[id].gateway}
                      </button>
                    ))}
                  </div>
                </section>
              </div>
              <ManualGatewaySettings activeGatewayId={activeGateway?.id}
                onConnect={connection && !connection.loading ? connectManualGateway : undefined} />
            </div>
          </div>

          <div className="wb-modal-footer">
            {connection?.error ? <span className="wb-error" role="alert">{connection.error}</span> :
              <span className="wb-hint" role={connection?.loading ? 'status' : undefined}>
                {connection?.loading ? '正在加载网关会话…' : '实时数据由 Foxglove WebSocket 网关提供'}
              </span>}
            <div className="wb-connection-actions">
              {isLive && (
                <button type="button" className="wb-btn" disabled={!connection || connection.loading} onClick={() => {
                  setPresetId('default');
                  connection?.switchTarget('mock');
                }}>返回演示</button>
              )}
              <Dialog.Close asChild><button type="button" className="wb-btn">关闭</button></Dialog.Close>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
