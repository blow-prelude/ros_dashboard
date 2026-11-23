import { TELEOP_LIMIT_BOUNDS } from '@/config/workbenchConfig';
import type {
  RobotCapabilities,
  TeleopActionId,
  TeleopKeyMap,
  TeleopSettings,
  TeleopSpeedLimits,
  Twist2D,
} from '@/data/contracts';

export interface TeleopActionSpec {
  id: TeleopActionId;
  label: string;
  shortArrow: string;
  commandDesc: string;
  axis: 'vx' | 'vy' | 'wz' | 'stop';
  sign: -1 | 0 | 1;
  requiresStrafe: boolean;
  defaultKey: string;
  gridRow: 0 | 1 | 2;
  gridCol: 0 | 1 | 2;
}

/**
 * Declarative registry for all 7 teleop actions (matches confirmed U/I/O/J/K/L/M layout).
 * TeleopPanel, TeleopSettingsModal, and useTeleop all read from this single source of truth.
 */
export const TELEOP_ACTION_SPECS: readonly TeleopActionSpec[] = [
  {
    id: 'turnLeft',
    label: '左转',
    shortArrow: '↶',
    commandDesc: '角速度 +ωz',
    axis: 'wz',
    sign: 1,
    requiresStrafe: false,
    defaultKey: 'u',
    gridRow: 0,
    gridCol: 0,
  },
  {
    id: 'forward',
    label: '前进',
    shortArrow: '↑',
    commandDesc: '线速度 +vx',
    axis: 'vx',
    sign: 1,
    requiresStrafe: false,
    defaultKey: 'i',
    gridRow: 0,
    gridCol: 1,
  },
  {
    id: 'turnRight',
    label: '右转',
    shortArrow: '↷',
    commandDesc: '角速度 -ωz',
    axis: 'wz',
    sign: -1,
    requiresStrafe: false,
    defaultKey: 'o',
    gridRow: 0,
    gridCol: 2,
  },
  {
    id: 'strafeLeft',
    label: '左平移',
    shortArrow: '←',
    commandDesc: '横向速度 +vy',
    axis: 'vy',
    sign: 1,
    requiresStrafe: true,
    defaultKey: 'j',
    gridRow: 1,
    gridCol: 0,
  },
  {
    id: 'stop',
    label: '停止',
    shortArrow: '■',
    commandDesc: '立即归零停车',
    axis: 'stop',
    sign: 0,
    requiresStrafe: false,
    defaultKey: 'k',
    gridRow: 1,
    gridCol: 1,
  },
  {
    id: 'strafeRight',
    label: '右平移',
    shortArrow: '→',
    commandDesc: '横向速度 -vy',
    axis: 'vy',
    sign: -1,
    requiresStrafe: true,
    defaultKey: 'l',
    gridRow: 1,
    gridCol: 2,
  },
  {
    id: 'backward',
    label: '后退',
    shortArrow: '↓',
    commandDesc: '线速度 -vx',
    axis: 'vx',
    sign: -1,
    requiresStrafe: false,
    defaultKey: 'm',
    gridRow: 2,
    gridCol: 1,
  },
];

export const DEFAULT_TELEOP_KEY_MAP: TeleopKeyMap = TELEOP_ACTION_SPECS.reduce(
  (acc, spec) => {
    acc[spec.id] = spec.defaultKey;
    return acc;
  },
  {} as TeleopKeyMap,
);

export const DEFAULT_TELEOP_LIMITS: TeleopSpeedLimits = {
  maxVx: TELEOP_LIMIT_BOUNDS.vx.defaultMax,
  maxVy: TELEOP_LIMIT_BOUNDS.vy.defaultMax,
  maxWz: TELEOP_LIMIT_BOUNDS.wz.defaultMax,
};

export const DEFAULT_TELEOP_SETTINGS: TeleopSettings = {
  keyMap: { ...DEFAULT_TELEOP_KEY_MAP },
  limits: { ...DEFAULT_TELEOP_LIMITS },
};

const BINDABLE_KEY_PATTERN = /^[a-z0-9,.;/[\]-]$/;

/** Normalize a keyboard event key into a bindable single-character key, or null if reserved/invalid. */
export function normalizeBindableKey(rawKey: string): string | null {
  const lowered = rawKey.toLowerCase();
  if (lowered.length !== 1) return null;
  if (!BINDABLE_KEY_PATTERN.test(lowered)) return null;
  return lowered;
}

export function clampTeleopLimits(limits: TeleopSpeedLimits): TeleopSpeedLimits {
  const clamp = (v: number, min: number, max: number) =>
    Number(Math.min(max, Math.max(min, Number.isFinite(v) ? v : min)).toFixed(2));
  return {
    maxVx: clamp(limits.maxVx, TELEOP_LIMIT_BOUNDS.vx.min, TELEOP_LIMIT_BOUNDS.vx.max),
    maxVy: clamp(limits.maxVy, TELEOP_LIMIT_BOUNDS.vy.min, TELEOP_LIMIT_BOUNDS.vy.max),
    maxWz: clamp(limits.maxWz, TELEOP_LIMIT_BOUNDS.wz.min, TELEOP_LIMIT_BOUNDS.wz.max),
  };
}

/** Return action IDs that share a duplicated key binding. */
export function findConflictingActions(keyMap: TeleopKeyMap): TeleopActionId[] {
  const byKey = new Map<string, TeleopActionId[]>();
  for (const spec of TELEOP_ACTION_SPECS) {
    const k = keyMap[spec.id]?.toLowerCase() ?? '';
    const list = byKey.get(k) ?? [];
    list.push(spec.id);
    byKey.set(k, list);
  }
  const conflicts: TeleopActionId[] = [];
  for (const actions of byKey.values()) {
    if (actions.length > 1) {
      conflicts.push(...actions);
    }
  }
  return conflicts;
}

export interface ComputedTeleopResult {
  twist: Twist2D;
  filteredStrafe: boolean;
}

/**
 * Translate currently held actions into a Twist2D command.
 * Enforces differential-drive strafe filtering and hardware safety caps from device capabilities.
 */
export function computeTeleopTwist(
  pressedActions: ReadonlySet<TeleopActionId>,
  limits: TeleopSpeedLimits,
  capabilities: RobotCapabilities | null,
): ComputedTeleopResult {
  if (!capabilities || !capabilities.canTeleop || pressedActions.has('stop')) {
    return { twist: { vx: 0, vy: 0, wz: 0 }, filteredStrafe: false };
  }

  const effectiveMaxVx = Math.min(limits.maxVx, capabilities.hardMaxVx);
  const effectiveMaxVy = capabilities.supportsStrafe
    ? Math.min(limits.maxVy, capabilities.hardMaxVy)
    : 0;
  const effectiveMaxWz = Math.min(limits.maxWz, capabilities.hardMaxWz);

  let vxDir = 0;
  let vyDir = 0;
  let wzDir = 0;
  let filteredStrafe = false;

  for (const spec of TELEOP_ACTION_SPECS) {
    if (!pressedActions.has(spec.id)) continue;
    if (spec.requiresStrafe && !capabilities.supportsStrafe) {
      filteredStrafe = true;
      continue;
    }
    if (spec.axis === 'vx') vxDir += spec.sign;
    if (spec.axis === 'vy') vyDir += spec.sign;
    if (spec.axis === 'wz') wzDir += spec.sign;
  }

  const clampDir = (d: number) => Math.max(-1, Math.min(1, d));

  return {
    twist: {
      vx: Number((clampDir(vxDir) * effectiveMaxVx).toFixed(3)),
      vy: Number((clampDir(vyDir) * effectiveMaxVy).toFixed(3)),
      wz: Number((clampDir(wzDir) * effectiveMaxWz).toFixed(3)),
    },
    filteredStrafe,
  };
}
