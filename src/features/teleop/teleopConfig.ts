import { TELEOP_LIMIT_BOUNDS } from '@/config/workbenchConfig';
import type {
  TeleopActionId,
  TeleopCapabilities,
  TeleopKeyMap,
  TeleopSettings,
  TeleopSpeedLimits,
  Twist2D,
} from '@/data/contracts';

interface TeleopActionSpec {
  label: string;
  shortArrow: string;
  commandDesc: string;
  direction: readonly [vx: number, vy: number, wz: number];
  defaultKey: string;
}

// Insertion order matches the visual and keyboard order of the nine-key pad.
const TELEOP_ACTIONS = {
  forwardLeft: { label: '左前进', shortArrow: '↖', commandDesc: '弧线前进 · +vx / +ωz', direction: [1, 0, 1], defaultKey: 'u' },
  forward: { label: '前进', shortArrow: '↑', commandDesc: '线速度 +vx', direction: [1, 0, 0], defaultKey: 'i' },
  forwardRight: { label: '右前进', shortArrow: '↗', commandDesc: '弧线前进 · +vx / −ωz', direction: [1, 0, -1], defaultKey: 'o' },
  turnLeft: { label: '左转', shortArrow: '↶', commandDesc: '角速度 +ωz', direction: [0, 0, 1], defaultKey: 'j' },
  stop: { label: '停止', shortArrow: '■', commandDesc: '立即归零停车', direction: [0, 0, 0], defaultKey: 'k' },
  turnRight: { label: '右转', shortArrow: '↷', commandDesc: '角速度 −ωz', direction: [0, 0, -1], defaultKey: 'l' },
  strafeLeft: { label: '左平移', shortArrow: '←', commandDesc: '横向速度 +vy', direction: [0, 1, 0], defaultKey: 'n' },
  backward: { label: '后退', shortArrow: '↓', commandDesc: '线速度 −vx', direction: [-1, 0, 0], defaultKey: 'm' },
  strafeRight: { label: '右平移', shortArrow: '→', commandDesc: '横向速度 −vy', direction: [0, -1, 0], defaultKey: ',' },
} as const satisfies Record<TeleopActionId, TeleopActionSpec>;

export const TELEOP_ACTION_SPECS = (Object.keys(TELEOP_ACTIONS) as TeleopActionId[]).map((id) => ({
  ...TELEOP_ACTIONS[id], id, requiresStrafe: TELEOP_ACTIONS[id].direction[1] !== 0,
}));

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

export function effectiveTeleopLimits(
  limits: TeleopSpeedLimits,
  capabilities: TeleopCapabilities,
  adapterLimits: TeleopSpeedLimits,
): TeleopSpeedLimits {
  const { hardMax } = capabilities.speedCaps;
  return {
    maxVx: Math.min(limits.maxVx, hardMax.maxVx, adapterLimits.maxVx),
    maxVy: capabilities.supportsStrafe ? Math.min(limits.maxVy, hardMax.maxVy, adapterLimits.maxVy) : 0,
    maxWz: Math.min(limits.maxWz, hardMax.maxWz, adapterLimits.maxWz),
  };
}

export function computeTeleopTwist(action: TeleopActionId, limits: TeleopSpeedLimits): Twist2D {
  const [x, y, z] = TELEOP_ACTIONS[action].direction;
  return {
    vx: x === 0 ? 0 : x * limits.maxVx,
    vy: y === 0 || limits.maxVy === 0 ? 0 : y * limits.maxVy,
    wz: z === 0 ? 0 : z * limits.maxWz,
  };
}
