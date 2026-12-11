const rosNamespace = /^(?:\/[A-Za-z_][A-Za-z0-9_]*)+$/;
const configuredNamespace: unknown = import.meta.env.VITE_TELEOP_NAMESPACE;
const configuredPath: unknown = import.meta.env.VITE_TELEOP_CONTROL_PATH;

export const TELEOP_GATEWAY_CONFIG = {
  namespace: typeof configuredNamespace === 'string' && rosNamespace.test(configuredNamespace)
    ? configuredNamespace : '/console',
  operatorPath: typeof configuredPath === 'string' && /^\/[A-Za-z0-9/_-]+$/.test(configuredPath) && !configuredPath.startsWith('//')
    ? configuredPath : '/api/a2w/control-ws',
  heartbeatMs: 50,
  maxBufferedBytes: 4096,
  congestionTimeoutMs: 300,
  renewMs: 1000,
  retryMs: 250,
  requestTimeoutMs: 2200,
  actionTimeoutMs: 10000,
  stateTimeoutMs: 1200,
  clockTimeoutMs: 1200,
  maxStatusBytes: 16384,
  maxRequestBytes: 4096,
} as const;

const base = `${TELEOP_GATEWAY_CONFIG.namespace}/teleop`;
export const TELEOP_TOPICS = {
  velocity: `${base}/cmd_vel`,
  action: `${base}/action`,
  estop: `${base}/estop`,
  capabilities: `${base}/capabilities`,
  state: `${base}/state`,
  grant: `${base}/lease_grant`,
} as const;

export const TELEOP_EXTENSION_ACTIONS = [
  'switch_gait', 'speed_level', 'lock_stand', 'balance_stand', 'stand_down', 'recovery_stand',
  'damp', 'auto_recovery', 'body_height', 'handstand', 'biped_stand',
] as const;
