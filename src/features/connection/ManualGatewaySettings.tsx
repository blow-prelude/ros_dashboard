import { useState } from 'react';
import { Link2, Save, Trash2 } from 'lucide-react';
import { MANUAL_GATEWAY_CONFIG, MANUAL_GATEWAY_PROTOCOLS } from '@/config/manualGatewayConfig';
import { NETWORK_VALIDATION } from '@/config/workbenchConfig';
import {
  getManualGatewayConnectionError, loadManualGatewayProfiles, saveManualGatewayProfiles, validateManualGateway,
  type ManualGatewayForm, type ManualGatewayProfile,
} from '@/data/useDataSource';

function createForm(profile?: ManualGatewayProfile): ManualGatewayForm {
  if (profile) {
    const { name, host, port, domainId, protocol, path } = profile;
    return { name, host, port: String(port), domainId: String(domainId), protocol, path };
  }
  return {
    name: '', host: '', path: '',
    port: String(NETWORK_VALIDATION.port.defaultValue),
    domainId: String(NETWORK_VALIDATION.domainId.defaultValue),
    protocol: window.location.protocol === 'https:' ? 'wss' : 'ws',
  };
}

interface ManualGatewaySettingsProps {
  activeGatewayId?: string;
  onConnect?: (profile: ManualGatewayProfile) => void;
}

export function ManualGatewaySettings({ activeGatewayId, onConnect }: ManualGatewaySettingsProps) {
  const [profiles, setProfiles] = useState(loadManualGatewayProfiles);
  const [editingId, setEditingId] = useState(() => profiles.find(({ id }) => id === activeGatewayId)?.id ?? '');
  const [form, setForm] = useState(() => createForm(profiles.find(({ id }) => id === editingId)));
  const [notice, setNotice] = useState('');
  const { profile, errors } = validateManualGateway(form, editingId);
  const connectionError = profile && getManualGatewayConnectionError(profile, window.location.protocol);

  function updateField<K extends keyof ManualGatewayForm>(key: K, value: ManualGatewayForm[K]) {
    setForm((previous) => ({ ...previous, [key]: value }));
    setNotice('');
  }

  function selectProfile(id: string) {
    setEditingId(id);
    setForm(createForm(profiles.find((entry) => entry.id === id)));
    setNotice('');
  }

  function save(connect: boolean) {
    if (!profile || (connect && connectionError)) return;
    const id = editingId || Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
    const saved = { ...profile, id };
    const next = editingId ? profiles.map((entry) => entry.id === id ? saved : entry) : [...profiles, saved];
    const persisted = saveManualGatewayProfiles(next);
    setProfiles(next);
    setEditingId(id);
    setForm(createForm(saved));
    setNotice(persisted ? '网关配置已保存' : '浏览器无法写入本地存储，本次会话仍可使用该配置。');
    if (connect) onConnect?.(saved);
  }

  function remove() {
    const next = profiles.filter(({ id }) => id !== editingId);
    if (!saveManualGatewayProfiles(next)) {
      setNotice('浏览器无法更新已保存的网关。');
      return;
    }
    setProfiles(next);
    selectProfile('');
    setNotice('已删除网关配置');
  }

  return (
    <form className="wb-connection-stack" onSubmit={(event) => { event.preventDefault(); save(false); }}>
      <h3 className="wb-connection-heading">手动添加 Foxglove 网关</h3>
      <div>
        <label className="wb-field-label" htmlFor="saved-gateway">已保存的网关</label>
        <select className="wb-select" id="saved-gateway" value={editingId} onChange={(event) => selectProfile(event.target.value)}>
          <option value="">新增网关</option>
          {profiles.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
      </div>
      <div>
        <label className="wb-field-label" htmlFor="gateway-name">网关名称</label>
        <input id="gateway-name" className="wb-input" maxLength={MANUAL_GATEWAY_CONFIG.nameMaxLength}
          placeholder="例如 仓储机器人" autoComplete="off" value={form.name} aria-invalid={!!errors?.name}
          onChange={(event) => updateField('name', event.target.value)} />
        {form.name && errors?.name && <div className="wb-error">{errors.name}</div>}
      </div>
      <div>
        <label className="wb-field-label" htmlFor="gateway-host">网关主机</label>
        <input id="gateway-host" className="wb-input wb-input-mono" maxLength={MANUAL_GATEWAY_CONFIG.hostMaxLength}
          placeholder="robot.local / 192.168.1.20 / localhost" autoComplete="off" spellCheck={false} value={form.host} aria-invalid={!!errors?.host}
          onChange={(event) => updateField('host', event.target.value)} />
        {form.host && errors?.host && <div className="wb-error">{errors.host}</div>}
      </div>
      <div className="wb-connection-fields">
        <div>
          <label className="wb-field-label" htmlFor="gateway-port">监听端口</label>
          <input id="gateway-port" type="number" className="wb-input wb-input-mono" value={form.port}
            min={NETWORK_VALIDATION.port.min} max={NETWORK_VALIDATION.port.max} aria-invalid={!!errors?.port}
            onChange={(event) => updateField('port', event.target.value)} />
          {errors?.port && <div className="wb-error">{errors.port}</div>}
        </div>
        <div>
          <label className="wb-field-label" htmlFor="gateway-domain">ROS Domain</label>
          <input id="gateway-domain" type="number" className="wb-input wb-input-mono" value={form.domainId}
            min={NETWORK_VALIDATION.domainId.min} max={NETWORK_VALIDATION.domainId.max} aria-invalid={!!errors?.domainId}
            onChange={(event) => updateField('domainId', event.target.value)} />
          {errors?.domainId && <div className="wb-error">{errors.domainId}</div>}
        </div>
      </div>
      <div className="wb-connection-fields">
        <div>
          <label className="wb-field-label" htmlFor="gateway-protocol">协议</label>
          <select id="gateway-protocol" className="wb-select" value={form.protocol}
            onChange={(event) => updateField('protocol', event.target.value as ManualGatewayForm['protocol'])}>
            {MANUAL_GATEWAY_PROTOCOLS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select>
        </div>
        <div>
          <label className="wb-field-label" htmlFor="gateway-path">WebSocket 路径（可选）</label>
          <input id="gateway-path" className="wb-input wb-input-mono" maxLength={MANUAL_GATEWAY_CONFIG.pathMaxLength}
            placeholder="/" autoComplete="off" spellCheck={false} value={form.path} aria-invalid={!!errors?.path}
            onChange={(event) => updateField('path', event.target.value)} />
          {errors?.path && <div className="wb-error">{errors.path}</div>}
        </div>
      </div>
      <p className="wb-hint wb-connection-note">
        在网关终端执行 <code>{`export ROS_DOMAIN_ID=${errors?.domainId ? '<域编号>' : Number(form.domainId)}`}</code>，
        再启动只读 Foxglove Bridge。实际 ROS 域由网关进程决定，网页仅记录填写值。
      </p>
      {connectionError && <p className="wb-error wb-connection-note">{connectionError}</p>}
      <div className="wb-connection-actions">
        {editingId && <button type="button" className="wb-btn" onClick={remove}><Trash2 size={14} />删除网关</button>}
        <button type="submit" className="wb-btn" disabled={!profile}><Save size={14} />保存网关</button>
        <button type="button" className="wb-btn wb-btn-primary" disabled={!onConnect || !profile || !!connectionError}
          onClick={() => save(true)}><Link2 size={14} />保存并连接</button>
      </div>
      {notice && <p className="wb-hint wb-connection-note" role="status">{notice}</p>}
    </form>
  );
}
