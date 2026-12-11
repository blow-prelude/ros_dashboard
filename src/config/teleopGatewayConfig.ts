const rosNamespace = /^(?:\/[A-Za-z_][A-Za-z0-9_]*)+$/;
const configuredNamespace: unknown = import.meta.env.VITE_TELEOP_NAMESPACE;

export const TELEOP_GATEWAY_CONFIG = {
  namespace: typeof configuredNamespace === 'string' && rosNamespace.test(configuredNamespace)
    ? configuredNamespace : '/console',
  /** 20 Hz velocity heartbeat; the robot-side watchdog stops motion about 0.4 s after the stream ends. */
  heartbeatMs: 50,
  /** Skip a non-zero velocity frame while more than this many bytes are queued on the WebSocket. */
  maxBufferedBytes: 4096,
  /** Adapter state older than this is treated as unknown and blocks motion. */
  stateTimeoutMs: 1200,
  /** Upper bound for an action to be acknowledged through the adapter state. */
  actionTimeoutMs: 10_000,
  /** Largest adapter JSON message accepted from the network boundary. */
  maxStatusBytes: 16_384,
} as const;

const base = `${TELEOP_GATEWAY_CONFIG.namespace}/teleop`;
/** The four standard ROS 2 topics of the abstract control bus. */
export const TELEOP_TOPICS = {
  velocity: `${base}/cmd_vel`,
  action: `${base}/action`,
  capabilities: `${base}/capabilities`,
  state: `${base}/state`,
} as const;

export const TELEOP_EXTENSION_ACTIONS = [
  'switch_gait', 'speed_level', 'lock_stand', 'balance_stand', 'stand_down', 'recovery_stand',
  'damp', 'auto_recovery', 'body_height', 'handstand', 'biped_stand',
] as const;
