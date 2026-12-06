import { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  Box,
  Camera,
  Check,
  Info,
  Link2,
  Lock,
  Radio,
  Save,
  Shield,
  Wifi,
  X,
} from 'lucide-react';
import { useUiStore } from '@/app/uiStore';
import {
  DISCOVERY_MODE_OPTIONS,
  NETWORK_VALIDATION,
  PHASE_NOTICES,
  ROS_BRIDGE_OPTIONS,
  VIDEO_CHANNEL_OPTIONS,
} from '@/config/workbenchConfig';
import { LIVE_PROFILES, WORKBENCH_PRESETS } from '@/config/presetRegistry';
import type { LiveProfileId, ManualConnectionDraft } from '@/data/contracts';
import { useConnectionTargetSwitch, useDataSource } from '@/data/useDataSource';
import { useDeviceStatus } from '@/features/connection/useDeviceStatus';
import { validateDomainId, validateIpv4, validatePort } from '@/features/viewport/rosMath';

export function ConnectionModal() {
  const source = useDataSource();
  const { device: activeDevice, status, message } = useDeviceStatus();
  const setConnectionTarget = useConnectionTargetSwitch();
  const presetId = useUiStore((s) => s.presetId);
  const setPresetId = useUiStore((s) => s.setPresetId);
  const isLive = source.mode === 'live';
  const currentProfileId = source.liveProfile ?? 'a2w';
  const currentProfile = LIVE_PROFILES[currentProfileId];
  const open = useUiStore((s) => s.connectionModalOpen);
  const setOpen = useUiStore((s) => s.setConnectionModalOpen);
  const storedDraft = useUiStore((s) => s.manualDraft);
  const saveManualDraft = useUiStore((s) => s.saveManualDraft);

  const devices = source.listDevices();
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>(activeDevice?.id ?? devices[0]?.id ?? '');
  const [draft, setDraft] = useState<ManualConnectionDraft>(storedDraft);
  const [portText, setPortText] = useState<string>(String(storedDraft.port));
  const [domainText, setDomainText] = useState<string>(String(storedDraft.domainId));
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setSelectedDeviceId(activeDevice?.id ?? devices[0]?.id ?? '');
      setDraft(storedDraft);
      setPortText(String(storedDraft.port));
      setDomainText(String(storedDraft.domainId));
      setSavedNotice(null);
    }
  }, [open, activeDevice, devices, storedDraft]);

  const ipCheck = validateIpv4(draft.ip);
  const parsedPort = Number(portText);
  const portCheck = validatePort(parsedPort);
  const parsedDomain = Number(domainText);
  const domainCheck = validateDomainId(parsedDomain);
  const draftValid = ipCheck.valid && portCheck.valid && domainCheck.valid;

  const selectedBridgeInfo = ROS_BRIDGE_OPTIONS.find((o) => o.id === draft.rosBridge);
  const selectedVideoInfo = VIDEO_CHANNEL_OPTIONS.find((o) => o.id === draft.videoChannel);
  const selectedDiscoveryInfo = DISCOVERY_MODE_OPTIONS.find((o) => o.id === draft.discoveryMode);

  const handleSaveDraft = () => {
    if (!draftValid) return;
    saveManualDraft({
      ...draft,
      ip: draft.ip.trim(),
      port: parsedPort,
      domainId: parsedDomain,
    });
    setSavedNotice('地址与二期通道草稿已保存到本地（未发起真实网络连接）');
  };

  const handleConfirmDemoDevice = () => {
    if (source.connect(selectedDeviceId)) {
      setOpen(false);
    }
  };

  const selectGateway = (id: LiveProfileId) => {
    if (WORKBENCH_PRESETS[presetId].liveProfile !== id) setPresetId(LIVE_PROFILES[id].initialPreset);
    setConnectionTarget?.(id);
  };

  const gatewayButton = (id: LiveProfileId) => (
    <button type="button" className="wb-btn" disabled={!setConnectionTarget}
      onClick={() => selectGateway(id)}>
      <Link2 size={14} />连接 {id === 'a2w' ? 'A2W 网关' : LIVE_PROFILES[id].gateway}（只读）
    </button>
  );

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="wb-modal-overlay" />
        <Dialog.Content className="wb-modal-content">
          <div className="wb-modal-header">
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <Wifi size={22} color="var(--color-accent)" />
              <div>
                <Dialog.Title style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
                  连接机器人
                </Dialog.Title>
                <Dialog.Description
                  style={{ margin: '4px 0 0', fontSize: 11.5, color: 'var(--color-secondary)' }}
                >
                  {isLive ? `通过${currentProfile.gateway}订阅 ROS 2 图层` : '选择演示设备，或连接已配置的只读网关'}
                </Dialog.Description>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span className="wb-badge" data-tone="warning">
                {isLive ? currentProfile.badge : '原型示例 · 未探测网络'}
              </span>
              <Dialog.Close asChild>
                <button type="button" className="wb-icon-btn" aria-label="关闭弹窗">
                  <X size={16} />
                </button>
              </Dialog.Close>
            </div>
          </div>

          <div className="wb-modal-body">
            {isLive ? (
              <section className="wb-card" aria-label={currentProfile.gateway}>
                <strong>{currentProfile.gateway}</strong>
                <p role="status">{message || (status === 'connected' ? '已连接' : '已断开')}</p>
                <p className="wb-hint">该会话仅接收图层数据。ROS Domain 由网关及其上游 ROS 进程决定。</p>
                {status === 'connected' ? (
                  <button type="button" className="wb-btn" onClick={() => source.disconnect()}>断开当前会话</button>
                ) : (
                  <button type="button" className="wb-btn" disabled={!selectedDeviceId}
                    onClick={() => source.connect(selectedDeviceId)}>重新连接 {currentProfile.gateway}</button>
                )}
                {' '}{gatewayButton(currentProfileId === 'a2w' ? 'go2_sim' : 'a2w')}
              </section>
            ) : (
            <div className="wb-modal-cols">
              {/* Left: Discovery & Virtual Devices */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <strong style={{ fontSize: 13.5 }}>局域网设备发现</strong>
                  <span className="wb-badge">{devices.length} 台示例设备</span>
                </div>

                <div className="wb-segmented" role="tablist" aria-label="局域网发现方案">
                  {DISCOVERY_MODE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      role="tab"
                      aria-selected={draft.discoveryMode === opt.id}
                      className="wb-segmented-btn"
                      data-active={draft.discoveryMode === opt.id}
                      onClick={() => setDraft((d) => ({ ...d, discoveryMode: opt.id }))}
                    >
                      {opt.id === 'mdns' && (
                        <Radio size={12} style={{ verticalAlign: '-2px', marginRight: 5 }} />
                      )}
                      {opt.label}
                    </button>
                  ))}
                </div>

                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    type="text"
                    className="wb-input"
                    readOnly
                    value={
                      draft.discoveryMode === 'subnet'
                        ? NETWORK_VALIDATION.defaultSubnetLabel
                        : '_ros-workbench._tcp.local（示例 mDNS 服务名）'
                    }
                    aria-label="发现范围示例"
                  />
                  <button
                    type="button"
                    className="wb-btn"
                    disabled
                    title="真实局域网探测将在第二阶段由网关或 mDNS 服务执行"
                  >
                    <Wifi size={14} />
                    {draft.discoveryMode === 'subnet' ? '扫描局域网' : '监听广播'}
                  </button>
                </div>

                <div
                  className="wb-card"
                  style={{
                    background: 'var(--color-warn-bg)',
                    borderColor: 'var(--color-warn-bd)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    fontSize: 11,
                  }}
                >
                  <Info size={15} color="var(--color-warning)" style={{ flexShrink: 0 }} />
                  <span>{PHASE_NOTICES.noNetworkScan}</span>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {devices.map((dev) => {
                    const isSelected = selectedDeviceId === dev.id;
                    return (
                      <button
                        key={dev.id}
                        type="button"
                        className="wb-device-card"
                        data-selected={isSelected}
                        disabled={!dev.agentReady}
                        onClick={() => setSelectedDeviceId(dev.id)}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                          <div
                            style={{
                              width: 40,
                              height: 40,
                              borderRadius: 8,
                              display: 'grid',
                              placeItems: 'center',
                              background: isSelected ? '#203b48' : 'var(--color-raised)',
                              color: isSelected ? 'var(--color-accent)' : 'var(--color-secondary)',
                            }}
                          >
                            {dev.agentReady ? <Box size={20} /> : <Camera size={20} />}
                          </div>
                          <div>
                            <div style={{ fontWeight: 600, fontSize: 13 }}>{dev.name}</div>
                            <div className="wb-mono" style={{ fontSize: 11, color: 'var(--color-secondary)' }}>
                              {dev.ip}
                            </div>
                            <div className="wb-hint">{dev.description}</div>
                          </div>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
                          <span
                            className="wb-badge"
                            data-tone={dev.agentReady ? 'accent' : 'neutral'}
                          >
                            {dev.agentReady ? 'Agent 就绪 · 示例' : '未安装 Agent'}
                          </span>
                          {isSelected && <Check size={15} color="var(--color-accent)" />}
                        </div>
                      </button>
                    );
                  })}
                </div>

                <div className="wb-hint" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Shield size={13} />
                  <span>{selectedDiscoveryInfo?.description}</span>
                </div>
              </div>

              {/* Right: Manual Draft & Phase 2 Channel Options */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <strong style={{ fontSize: 13.5 }}>手动连接与二期通道配置</strong>

                <div>
                  <label className="wb-field-label" htmlFor="manual-ip-input">
                    机器人 / 网关 IP
                  </label>
                  <input
                    id="manual-ip-input"
                    type="text"
                    className="wb-input wb-input-mono"
                    value={draft.ip}
                    onChange={(e) => {
                      setDraft((d) => ({ ...d, ip: e.target.value }));
                      setSavedNotice(null);
                    }}
                  />
                  {!ipCheck.valid && <div className="wb-error">{ipCheck.error}</div>}
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div>
                    <label className="wb-field-label" htmlFor="manual-port-input">
                      端口
                    </label>
                    <input
                      id="manual-port-input"
                      type="number"
                      className="wb-input wb-input-mono"
                      value={portText}
                      onChange={(e) => {
                        setPortText(e.target.value);
                        setSavedNotice(null);
                      }}
                    />
                    {!portCheck.valid && <div className="wb-error">{portCheck.error}</div>}
                  </div>

                  <div>
                    <label className="wb-field-label" htmlFor="manual-domain-input">
                      ROS Domain ({NETWORK_VALIDATION.domainId.min}–{NETWORK_VALIDATION.domainId.max})
                    </label>
                    <input
                      id="manual-domain-input"
                      type="number"
                      className="wb-input wb-input-mono"
                      value={domainText}
                      onChange={(e) => {
                        setDomainText(e.target.value);
                        setSavedNotice(null);
                      }}
                    />
                    {!domainCheck.valid && <div className="wb-error">{domainCheck.error}</div>}
                    {domainCheck.valid && domainCheck.warning && (
                      <div className="wb-warning-text">{domainCheck.warning}</div>
                    )}
                  </div>
                </div>

                <div>
                  <label className="wb-field-label" htmlFor="ros-bridge-select">
                    ROS 数据桥（二期契约可选）
                  </label>
                  <select
                    id="ros-bridge-select"
                    className="wb-select"
                    value={draft.rosBridge}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        rosBridge: e.target.value as ManualConnectionDraft['rosBridge'],
                      }))
                    }
                  >
                    {ROS_BRIDGE_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        [{opt.badge}] {opt.label}
                      </option>
                    ))}
                  </select>
                  {selectedBridgeInfo && (
                    <div className="wb-hint" style={{ marginTop: 4, color: 'var(--color-accent)' }}>
                      {selectedBridgeInfo.description}
                    </div>
                  )}
                </div>

                <div>
                  <label className="wb-field-label" htmlFor="video-channel-select">
                    视频通道（二期契约可选）
                  </label>
                  <select
                    id="video-channel-select"
                    className="wb-select"
                    value={draft.videoChannel}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        videoChannel: e.target.value as ManualConnectionDraft['videoChannel'],
                      }))
                    }
                  >
                    {VIDEO_CHANNEL_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        [{opt.badge}] {opt.label}
                      </option>
                    ))}
                  </select>
                  {selectedVideoInfo && (
                    <div className="wb-hint" style={{ marginTop: 4, color: 'var(--color-accent)' }}>
                      {selectedVideoInfo.description}
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <button
                    type="button"
                    className="wb-btn"
                    disabled={!draftValid}
                    onClick={handleSaveDraft}
                  >
                    <Save size={14} />
                    保存地址草稿
                  </button>
                  {savedNotice && (
                    <div style={{ fontSize: 10.5, color: 'var(--color-accent)' }}>{savedNotice}</div>
                  )}
                  {gatewayButton('a2w')}
                  {gatewayButton('go2_sim')}
                </div>

                <div className="wb-card" style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 11 }}>
                    <Lock size={14} color="var(--color-muted)" />
                    二期只读接入 · 后端统一鉴权
                  </div>
                  <div className="wb-hint">• 支持模式 A 单机直连 / 模式 B 中控网关</div>
                  <div className="wb-hint">• 实际协议与视频源在真机对接清单中拍板</div>
                </div>
              </div>
            </div>
            )}
          </div>

          <div className="wb-modal-footer">
            <span className="wb-hint">{isLive ? '实时数据由网关授权' : '内置设备使用本地演示数据'}</span>
            <div style={{ display: 'flex', gap: 8 }}>
              <Dialog.Close asChild>
                <button type="button" className="wb-btn">
                  取消
                </button>
              </Dialog.Close>
              {isLive ? (
                <button type="button" className="wb-btn wb-btn-primary" disabled={!setConnectionTarget}
                  onClick={() => {
                    setPresetId('default');
                    setConnectionTarget?.('mock');
                  }}>返回演示</button>
              ) : (
                <button type="button" className="wb-btn wb-btn-primary" onClick={handleConfirmDemoDevice}>
                  <Check size={14} />
                  切换该演示设备
                </button>
              )}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
