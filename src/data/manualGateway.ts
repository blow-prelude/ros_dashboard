import { MANUAL_GATEWAY_CONFIG } from '@/config/manualGatewayConfig';
import { NETWORK_VALIDATION } from '@/config/workbenchConfig';

export interface ManualGatewayProfile {
  id: string;
  name: string;
  host: string;
  port: number;
  domainId: number;
  protocol: 'ws' | 'wss';
  path: string;
}

export type ManualGatewayForm = Omit<ManualGatewayProfile, 'id' | 'port' | 'domainId'> & {
  port: string;
  domainId: string;
};

type FormErrors = Partial<Record<keyof ManualGatewayForm, string>>;
type Validation = { profile: ManualGatewayProfile; errors?: never } | { errors: FormErrors; profile?: never };

const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const IPV4 = /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/;

function normalizeHost(value: string): string | undefined {
  const host = value.trim();
  if (!host || host.length > MANUAL_GATEWAY_CONFIG.hostMaxLength) return undefined;
  if (/^\[?[\da-f:.]+\]?$/i.test(host) && host.includes(':')) {
    const literal = host.startsWith('[') ? host : `[${host}]`;
    try { return new URL(`http://${literal}`).hostname; }
    catch { return undefined; }
  }

  const labels = host.replace(/\.$/, '').split('.');
  if (!labels.every((label) => DNS_LABEL.test(label))) return undefined;
  try {
    const canonical = new URL(`http://${host}`).hostname;
    if (IPV4.test(canonical) && canonical !== host) return undefined;
    return canonical;
  } catch {
    return undefined;
  }
}

function parseInteger(value: string, { min, max }: { min: number; max: number }) {
  const trimmed = value.trim();
  const parsed = Number(trimmed);
  return /^\d+$/.test(trimmed) && parsed >= min && parsed <= max ? parsed : undefined;
}

export function validateManualGateway(form: ManualGatewayForm, id: string): Validation {
  const name = form.name.trim();
  const host = normalizeHost(form.host);
  const port = parseInteger(form.port, NETWORK_VALIDATION.port);
  const domainId = parseInteger(form.domainId, NETWORK_VALIDATION.domainId);
  const path = form.path.trim();
  const { protocol } = form;
  const errors: FormErrors = {};

  if (!name || name.length > MANUAL_GATEWAY_CONFIG.nameMaxLength || /\p{Cc}/u.test(name)) {
    errors.name = `请输入网关名称（最多 ${MANUAL_GATEWAY_CONFIG.nameMaxLength} 个字符）`;
  }
  if (host === undefined) errors.host = '请输入有效的主机名、IPv4 或 IPv6 地址';
  if (port === undefined) errors.port = `端口须为 ${NETWORK_VALIDATION.port.min}–${NETWORK_VALIDATION.port.max} 的整数`;
  if (domainId === undefined) errors.domainId = `ROS Domain 须为 ${NETWORK_VALIDATION.domainId.min}–${NETWORK_VALIDATION.domainId.max} 的整数`;
  if (protocol !== 'ws' && protocol !== 'wss') errors.protocol = '请使用 WS 或 WSS 协议';
  if (path && (!path.startsWith('/') || path.startsWith('//') || /[\s\\?#\p{Cc}]/u.test(path) || path.length > MANUAL_GATEWAY_CONFIG.pathMaxLength)) {
    errors.path = '请输入以 / 开头的路径，路径不能包含查询参数或片段';
  }

  if (host === undefined || port === undefined || domainId === undefined || Object.keys(errors).length) return { errors };
  return { profile: { id, name, host, port, domainId, protocol, path } };
}

export function getManualGatewayUrl({ protocol, host, port, path }: ManualGatewayProfile) {
  return `${protocol}://${host}:${port}${path || '/'}`;
}

export function getManualGatewayConnectionError(profile: ManualGatewayProfile, pageProtocol: string): string | undefined {
  const host = profile.host.replace(/\.$/, '');
  const loopback = host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127\./.test(host) && IPV4.test(host);
  if (pageProtocol === 'https:' && profile.protocol === 'ws' && !loopback) {
    return 'HTTPS 页面连接此网关需要 WSS。请填写启用 TLS 的网关地址。';
  }
}

function sanitizeProfiles(value: unknown): ManualGatewayProfile[] {
  if (!Array.isArray(value)) return [];
  const profiles = new Map<string, ManualGatewayProfile>();
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Record<string, unknown>;
    const { id, name, host, port, domainId, protocol, path } = raw;
    if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id) || profiles.has(id) ||
      typeof name !== 'string' || typeof host !== 'string' || typeof port !== 'number' || typeof domainId !== 'number' ||
      (protocol !== 'ws' && protocol !== 'wss') || typeof path !== 'string') continue;
    const result = validateManualGateway({ name, host, port: String(port), domainId: String(domainId), protocol, path }, id);
    if (result.profile) profiles.set(id, result.profile);
  }
  return [...profiles.values()];
}

export function loadManualGatewayProfiles(): ManualGatewayProfile[] {
  try {
    return sanitizeProfiles(JSON.parse(window.localStorage.getItem(MANUAL_GATEWAY_CONFIG.storageKey) ?? '[]'));
  } catch {
    return [];
  }
}

export function saveManualGatewayProfiles(profiles: readonly ManualGatewayProfile[]): boolean {
  try {
    window.localStorage.setItem(MANUAL_GATEWAY_CONFIG.storageKey, JSON.stringify(sanitizeProfiles(profiles)));
    return true;
  } catch {
    return false;
  }
}
