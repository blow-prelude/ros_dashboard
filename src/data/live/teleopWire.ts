import { TELEOP_EXTENSION_ACTIONS, TELEOP_GATEWAY_CONFIG as config } from '@/config/teleopGatewayConfig';
import type {
  TeleopAck, TeleopActionCapability, TeleopAdapterState, TeleopCapabilities, TeleopSpeedLimits, Twist2D,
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

function twist(value: unknown): value is Twist2D {
  return record(value) && [value.vx, value.vy, value.wz].every(finite);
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
  if (!record(value) || value.v !== 1 || !text(value.robotId) || !text(value.adapterId) ||
    (value.chassisType !== 'omnidirectional' && value.chassisType !== 'differential') ||
    !flag(value.supportsStrafe) || !flag(value.allowRemoteForceTakeover) ||
    !positive(value.commandTimeoutSec) || !positive(value.leaseTimeoutSec) || !positive(value.latchMaxDurationSec) ||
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
    v: 1, robotId: value.robotId, adapterId: value.adapterId, chassisType: value.chassisType,
    supportsStrafe: value.chassisType === 'omnidirectional' && value.supportsStrafe,
    commandTimeoutSec: value.commandTimeoutSec, leaseTimeoutSec: value.leaseTimeoutSec,
    latchMaxDurationSec: value.latchMaxDurationSec, allowRemoteForceTakeover: value.allowRemoteForceTakeover,
    speedCaps: { defaultLimits: value.speedCaps.defaultLimits, hardMax: value.speedCaps.hardMax }, actions,
  };
}

function readAck(value: unknown): TeleopAck | undefined {
  if (!record(value) || !text(value.reqId) || !natural(value.leaseEpoch) || !text(value.action) ||
    (value.phase !== 'accepted' && value.phase !== 'dispatched' && value.phase !== 'succeeded' && value.phase !== 'failed') ||
    !finite(value.code) || !text(value.message) || !natural(value.atMs)) return;
  return {
    reqId: value.reqId, leaseEpoch: value.leaseEpoch, action: value.action,
    phase: value.phase, code: value.code, message: value.message, atMs: value.atMs,
  };
}

function readEstop(value: unknown): TeleopAdapterState['estop'] | undefined {
  if (!record(value) || !flag(value.latched) || !natural(value.epoch) ||
    !flag(value.stopRpcConfirmed) || !flag(value.measuredStopped) || !Array.isArray(value.sources) ||
    value.sources.length > 3) return;
  const sources: TeleopAdapterState['estop']['sources'][number][] = [];
  for (const source of value.sources) {
    if (source !== 'LOCAL_ROS_ESTOP' && source !== 'WEB_SOFT_ESTOP' && source !== 'DAMP_LATCH') return;
    sources.push(source);
  }
  if (value.latched !== (sources.length !== 0)) return;
  return { latched: value.latched, epoch: value.epoch, stopRpcConfirmed: value.stopRpcConfirmed, measuredStopped: value.measuredStopped, sources };
}

function readRobotState(value: unknown): TeleopAdapterState['robotState'] | undefined {
  if (!record(value) || !flag(value.fresh) || !nullable(value.fsmId, natural) || !nullable(value.fsmName, text) ||
    !nullable(value.speedLevel, natural) || !nullable(value.autoRecovery, flag) || !text(value.processState) ||
    !record(value.bodyHeight)) return;
  const { status, requested, measured } = value.bodyHeight;
  if ((status !== 'unknown' && status !== 'requested' && status !== 'measured') ||
    !nullable(requested, finite) || !nullable(measured, finite)) return;
  return {
    fresh: value.fresh, fsmId: value.fsmId, fsmName: value.fsmName, speedLevel: value.speedLevel,
    autoRecovery: value.autoRecovery, processState: value.processState, bodyHeight: { status, requested, measured },
  };
}

export function readAdapterState(value: unknown): TeleopAdapterState | undefined {
  if (!record(value) || value.v !== 1 || !natural(value.stampMs) || !flag(value.adapterOnline) ||
    !natural(value.leaseEpoch) || !natural(value.minMotionEpoch) || !nullable(value.holderTag, text) ||
    !natural(value.leaseRemainingMs) || !natural(value.latchRemainingMs) || !flag(value.relocalizeHoldActive) ||
    !flag(value.navPreempted) || (value.staticNavPreempted !== undefined && !flag(value.staticNavPreempted)) || !limits(value.effectiveCaps) || !twist(value.requestedCmdVel) ||
    !Array.isArray(value.acks) || value.acks.length > 32) return;
  const { controlOwner } = value;
  if (controlOwner !== 'idle' && controlOwner !== 'teleop' && controlOwner !== 'nav' &&
    controlOwner !== 'estop' && controlOwner !== 'relocalize_hold') return;
  const estop = readEstop(value.estop);
  const robotState = readRobotState(value.robotState);
  if (!estop || !robotState) return;
  return {
    v: 1, controlOwner, estop, robotState, stampMs: value.stampMs, adapterOnline: value.adapterOnline,
    leaseEpoch: value.leaseEpoch, minMotionEpoch: value.minMotionEpoch, holderTag: value.holderTag,
    leaseRemainingMs: value.leaseRemainingMs, latchRemainingMs: value.latchRemainingMs,
    relocalizeHoldActive: value.relocalizeHoldActive, navPreempted: value.navPreempted,
    staticNavPreempted: value.staticNavPreempted === true,
    effectiveCaps: value.effectiveCaps, requestedCmdVel: value.requestedCmdVel,
    acks: value.acks.flatMap((entry) => readAck(entry) ?? []),
  };
}

export function readLeaseGrant(value: unknown) {
  if (!record(value) || value.v !== 1 || !text(value.reqId) || !natural(value.leaseEpoch) ||
    typeof value.leaseToken !== 'string' || !/^[a-f0-9]{24,128}$/.test(value.leaseToken) ||
    typeof value.leaseTokenHash8 !== 'string' || !/^[a-f0-9]{8}$/.test(value.leaseTokenHash8)) return;
  return {
    reqId: value.reqId, leaseEpoch: value.leaseEpoch,
    leaseToken: value.leaseToken, leaseTokenHash8: value.leaseTokenHash8,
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
