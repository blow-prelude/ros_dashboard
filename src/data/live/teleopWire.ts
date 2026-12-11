import { TELEOP_EXTENSION_ACTIONS, TELEOP_GATEWAY_CONFIG as config } from '@/config/teleopGatewayConfig';
import type {
  TeleopAck, TeleopActionCapability, TeleopAdapterState, TeleopCapabilities, TeleopSpeedLimits,
} from '@/data/contracts';
import { CdrReader } from './cdr';

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const natural = (value: unknown): value is number => finite(value) && Number.isSafeInteger(value) && value >= 0;
const text = (value: unknown): value is string => typeof value === 'string' && value.length <= 512;
const flag = (value: unknown): value is boolean => typeof value === 'boolean';
const positive = (value: unknown): value is number => finite(value) && value > 0;
const nullable = <T>(value: unknown, check: (value: unknown) => value is T): value is T | null =>
  value === null || check(value);

function limits(value: unknown): value is TeleopSpeedLimits {
  return record(value) && [value.maxVx, value.maxVy, value.maxWz].every((item) => finite(item) && item >= 0);
}

function capability(value: unknown): value is TeleopActionCapability {
  return record(value) && flag(value.supported) &&
    (value.values === undefined || (Array.isArray(value.values) && value.values.length <= 16 &&
      value.values.every((item) => text(item) || finite(item)))) &&
    [value.min, value.max, value.step].every((item) => item === undefined || finite(item)) &&
    (value.payloadProtected === undefined || flag(value.payloadProtected)) &&
    (value.unavailableReason === undefined || text(value.unavailableReason));
}

export function readCapabilities(value: unknown): TeleopCapabilities | undefined {
  if (!record(value) || value.v !== 1 || (value.robotName !== undefined && !text(value.robotName)) ||
    !text(value.adapterId) ||
    (value.chassisType !== 'omnidirectional' && value.chassisType !== 'differential') ||
    !flag(value.supportsStrafe) || !positive(value.commandTimeoutSec) ||
    !record(value.speedCaps) || !limits(value.speedCaps.hardMax) || !limits(value.speedCaps.defaultLimits) ||
    !record(value.actions)) return;
  const actions: TeleopCapabilities['actions'] = {};
  for (const id of TELEOP_EXTENSION_ACTIONS) {
    const entry = value.actions[id];
    if (entry === undefined) continue;
    if (!capability(entry)) return;
    if (id === 'body_height') {
      const { min, max, step } = entry;
      const hasRange = min !== undefined || max !== undefined || step !== undefined;
      if ((hasRange || entry.supported) && (!finite(min) || !finite(max) || min >= max || !positive(step) || step > max - min)) return;
    }
    actions[id] = entry;
  }
  return {
    v: 1, robotName: value.robotName, adapterId: value.adapterId, chassisType: value.chassisType,
    supportsStrafe: value.chassisType === 'omnidirectional' && value.supportsStrafe,
    commandTimeoutSec: value.commandTimeoutSec,
    speedCaps: { defaultLimits: value.speedCaps.defaultLimits, hardMax: value.speedCaps.hardMax }, actions,
  };
}

function readAck(value: unknown): TeleopAck | undefined {
  if (!record(value) || !text(value.reqId) || !text(value.action) || !flag(value.ok) ||
    !finite(value.code) || !text(value.message) || !natural(value.atMs)) return;
  return {
    reqId: value.reqId, action: value.action, ok: value.ok, code: value.code, message: value.message, atMs: value.atMs,
  };
}

export function readAdapterState(value: unknown): TeleopAdapterState | undefined {
  if (!record(value) || value.v !== 1 || !flag(value.adapterOnline) || !flag(value.estopLatched) ||
    !flag(value.relocalizeHoldActive) || !flag(value.navPreempted) ||
    (value.staticNavPreempted !== undefined && !flag(value.staticNavPreempted)) ||
    !limits(value.effectiveCaps) || !record(value.robotState) ||
    !Array.isArray(value.estopSources) || value.estopSources.length > 3) return;
  const { controlOwner } = value;
  if (controlOwner !== 'idle' && controlOwner !== 'teleop' && controlOwner !== 'nav' &&
    controlOwner !== 'estop' && controlOwner !== 'relocalize_hold') return;
  const sources: TeleopAdapterState['estopSources'][number][] = [];
  for (const source of value.estopSources) {
    if (source !== 'LOCAL_ROS_ESTOP' && source !== 'WEB_ESTOP' && source !== 'DAMP_LATCH') return;
    sources.push(source);
  }
  const robot = value.robotState;
  if (!flag(robot.fresh) || !nullable(robot.fsmId, natural) || !nullable(robot.fsmName, text) ||
    !nullable(robot.speedLevel, natural) || !nullable(robot.autoRecovery, flag) || !text(robot.processState)) return;
  return {
    v: 1, controlOwner, adapterOnline: value.adapterOnline,
    relocalizeHoldActive: value.relocalizeHoldActive, navPreempted: value.navPreempted,
    staticNavPreempted: value.staticNavPreempted === true,
    // Either signal alone is enough to treat the robot as stopped by an emergency source.
    estopLatched: value.estopLatched || sources.length > 0, estopSources: sources,
    effectiveCaps: value.effectiveCaps,
    robotState: {
      fresh: robot.fresh, fsmId: robot.fsmId, fsmName: robot.fsmName, speedLevel: robot.speedLevel,
      autoRecovery: robot.autoRecovery, processState: robot.processState,
    },
    lastAck: value.lastAck == null ? null : readAck(value.lastAck) ?? null,
  };
}

export function readTeleopJson(payload: Uint8Array): unknown {
  if (payload.byteLength > config.maxStatusBytes) return;
  try {
    return JSON.parse(new CdrReader(payload).string(config.maxStatusBytes));
  } catch {
    return undefined;
  }
}
