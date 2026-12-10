import {
  MAP_SAVE_CONFIG, MAP_SAVE_ERROR_MESSAGES, MAP_SAVE_HTTP_MESSAGES, MAP_SAVE_JOB_ID, validateMapSaveName,
} from '@/config/mapSaveConfig';
import {
  MapSaveHttpError, type MapSaveArtifact, type MapSaveCapabilityStatus, type MapSaveConflictItem,
  type MapSaveJob, type MapSaveRequest,
} from '@/data/contracts';

export { MapSaveHttpError } from '@/data/contracts';

const FORMATS = ['pcd', 'pickle'] as const;
const SOURCES = ['live_mapping', 'existing_pcd'] as const;
const JOB_STATUSES = [
  'queued', 'saving_pcd', 'building_tomogram', 'committing', 'succeeded', 'failed', 'cancelled', 'indeterminate',
] as const;
const STRATEGIES = ['pgo_save_maps', 'trigger_service', 'pointcloud_topic', null] as const;
const BACKENDS = ['cupy', 'numpy_cpu', null] as const;
const ARTIFACT_KINDS = ['pcd', 'pickle', 'metadata'] as const;

function invalid(field: string): never {
  throw new Error(`地图保存服务响应格式无效（${field}）`);
}

type Parser<T> = (value: unknown, field: string) => T;

function object(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid(field);
  return value as Record<string, unknown>;
}

function string(value: unknown, field: string): string {
  if (typeof value !== 'string') invalid(field);
  return value;
}

function nonempty(value: unknown, field: string): string {
  const result = string(value, field);
  return result.trim().length ? result : invalid(field);
}

function boolean(value: unknown, field: string): boolean {
  return typeof value === 'boolean' ? value : invalid(field);
}

function nonnegative(value: unknown, field: string): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : invalid(field);
}

function count(value: unknown, field: string): number {
  const result = nonnegative(value, field);
  return Number.isSafeInteger(result) ? result : invalid(field);
}

function positive(value: unknown, field: string): number {
  const result = nonnegative(value, field);
  return result > 0 ? result : invalid(field);
}

function matching(value: unknown, field: string, pattern: RegExp): string {
  const result = string(value, field);
  return pattern.exec(result)?.[0] === result ? result : invalid(field);
}

function timestamp(value: unknown, field: string): string {
  const result = matching(value, field, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/);
  return Number.isFinite(Date.parse(result)) ? result : invalid(field);
}

function relativePath(value: unknown, field: string): string {
  const result = nonempty(value, field);
  if (result.includes('\\') || result.includes('\0') || /^[A-Za-z]:/.test(result) ||
    result.split('/').some((part) => part === '' || part === '.' || part === '..')) invalid(field);
  return result;
}

function oneOf<T>(value: unknown, field: string, allowed: readonly T[]): T {
  if (!(allowed as readonly unknown[]).includes(value)) invalid(field);
  return value as T;
}

function optional<T>(value: Record<string, unknown>, field: string, parse: Parser<T>): T | undefined {
  return Object.hasOwn(value, field) ? parse(value[field], field) : undefined;
}

function list<T>(value: unknown, field: string, parse: Parser<T>): T[] {
  if (!Array.isArray(value)) invalid(field);
  return value.map((item: unknown) => parse(item, field));
}

function conflicts(value: unknown, field: string): MapSaveConflictItem[] {
  const items = list(value, field, (item, label) => {
    const entry = object(item, label);
    return {
      relativePath: relativePath(entry.relativePath, 'relativePath'),
      sizeBytes: count(entry.sizeBytes, 'sizeBytes'),
      mtimeIso: timestamp(entry.mtimeIso, 'mtimeIso'),
      versionToken: matching(entry.versionToken, 'versionToken', /^\d{1,20}:-?\d{1,20}$/),
    };
  });
  if (new Set(items.map((item) => item.relativePath)).size !== items.length) invalid(field);
  return items;
}

function artifact(value: unknown, field: string): MapSaveArtifact {
  const entry = object(value, field);
  return {
    kind: oneOf(entry.kind, 'kind', ARTIFACT_KINDS),
    relativePath: relativePath(entry.relativePath, 'relativePath'),
    sizeBytes: count(entry.sizeBytes, 'sizeBytes'),
    sha256Prefix: matching(entry.sha256Prefix, 'sha256Prefix', /^[0-9a-f]{1,64}$/i),
    pointCount: optional(entry, 'pointCount', count),
    sliceCount: optional(entry, 'sliceCount', count),
    resolution: optional(entry, 'resolution', positive),
  };
}

function errorDetails(value: unknown, field: string) {
  const entry = object(value, field);
  return {
    code: matching(entry.code, 'code', /^[A-Z][A-Z0-9_]*$/),
    message: nonempty(entry.message, 'message'),
    conflicts: optional(entry, 'conflicts', conflicts),
    jobId: optional(entry, 'jobId', (id, label) => matching(id, label, MAP_SAVE_JOB_ID)),
  };
}

function job(value: unknown, field: string): MapSaveJob {
  const entry = object(value, field);
  const mapName = string(entry.mapName, 'mapName');
  const format = oneOf(entry.format, 'format', FORMATS);
  const source = oneOf(entry.source, 'source', SOURCES);
  if (validateMapSaveName(mapName)) invalid('mapName');
  if (format === 'pcd' && source === 'existing_pcd') invalid('source');
  const error = optional(entry, 'error', errorDetails);
  return {
    jobId: matching(entry.jobId, 'jobId', MAP_SAVE_JOB_ID),
    clientRequestId: matching(entry.clientRequestId, 'clientRequestId', /^[A-Za-z0-9_-]{1,128}$/),
    format, mapName, source,
    scene: optional(entry, 'scene', nonempty),
    cancelRequested: boolean(entry.cancelRequested, 'cancelRequested'),
    status: oneOf(entry.status, 'status', JOB_STATUSES),
    stageLabel: nonempty(entry.stageLabel, 'stageLabel'),
    startedAt: timestamp(entry.startedAt, 'startedAt'),
    finishedAt: optional(entry, 'finishedAt', timestamp),
    elapsedSec: nonnegative(entry.elapsedSec, 'elapsedSec'),
    artifacts: list(entry.artifacts, 'artifacts', artifact),
    error: error && { code: error.code, message: error.message, conflicts: error.conflicts },
    warning: optional(entry, 'warning', string),
  };
}

function capability(value: unknown): MapSaveCapabilityStatus {
  const entry = object(value, 'status');
  const paths = object(entry.defaultPaths, 'defaultPaths');
  const pcd = object(entry.pcdExport, 'pcdExport');
  const tomo = object(entry.tomogram, 'tomogram');
  const scenes = list(tomo.scenes, 'scenes', nonempty);
  const defaultScene = tomo.defaultScene === null ? null : nonempty(tomo.defaultScene, 'defaultScene');
  if (defaultScene !== null && !scenes.includes(defaultScene)) invalid('defaultScene');
  return {
    supported: boolean(entry.supported, 'supported'),
    robotInstanceId: nonempty(entry.robotInstanceId, 'robotInstanceId'),
    defaultPaths: {
      pcdDirLabel: nonempty(paths.pcdDirLabel, 'pcdDirLabel'),
      pickleDirLabel: nonempty(paths.pickleDirLabel, 'pickleDirLabel'),
    },
    pcdExport: {
      ready: boolean(pcd.ready, 'ready'),
      activeStrategy: oneOf(pcd.activeStrategy, 'activeStrategy', STRATEGIES),
      sourceDescription: string(pcd.sourceDescription, 'sourceDescription'),
      coverageNote: optional(pcd, 'coverageNote', string),
      requiresNodeSourceOverwriteConfirm: boolean(pcd.requiresNodeSourceOverwriteConfirm, 'requiresNodeSourceOverwriteConfirm'),
    },
    tomogram: {
      available: boolean(tomo.available, 'available'),
      backend: oneOf(tomo.backend, 'backend', BACKENDS),
      defaultScene, scenes,
      unavailableReason: tomo.unavailableReason === null ? null : string(tomo.unavailableReason, 'unavailableReason'),
    },
    activeJob: entry.activeJob === null ? null : job(entry.activeJob, 'activeJob'),
    recentJobs: list(entry.recentJobs, 'recentJobs', job),
  };
}

async function readJson(response: Response): Promise<unknown> {
  const tooLarge = '地图保存服务响应超过 64 KiB 上限';
  let body = '';
  if (response.body === null) {
    body = await response.text();
    if (new TextEncoder().encode(body).byteLength > MAP_SAVE_CONFIG.maxResponseBytes) throw new Error(tooLarge);
  } else {
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let size = 0;
    let done = false;
    try {
      while (!done) {
        const chunk = await reader.read();
        done = chunk.done;
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > MAP_SAVE_CONFIG.maxResponseBytes) throw new Error(tooLarge);
        body += decoder.decode(chunk.value, { stream: true });
      }
      body += decoder.decode();
    } finally {
      if (!done) void reader.cancel().catch(() => { /* Preserve the read error when the stream is already closed. */ });
      reader.releaseLock();
    }
  }
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new Error('地图保存服务返回了无效的 JSON');
  }
}

export class MapSaveClient {
  constructor(private readonly prefix: string, private readonly fetcher: typeof fetch = (input, init) => globalThis.fetch(input, init)) {}

  async status(signal: AbortSignal): Promise<MapSaveCapabilityStatus> {
    return capability(await this.request('/status', signal));
  }

  async startJob(request: MapSaveRequest, signal: AbortSignal): Promise<MapSaveJob> {
    const result = job(await this.request('/jobs', signal, JSON.stringify(request)), 'job');
    if (result.clientRequestId !== request.clientRequestId || result.mapName !== request.mapName ||
      result.format !== request.format || result.source !== request.source ||
      (request.scene !== undefined && result.scene !== request.scene)) invalid('job');
    return result;
  }

  async getJob(jobId: string, signal: AbortSignal): Promise<MapSaveJob> {
    return this.requestJob(jobId, signal, false);
  }

  async cancelJob(jobId: string, signal: AbortSignal): Promise<MapSaveJob> {
    return this.requestJob(jobId, signal, true);
  }

  private async requestJob(jobId: string, signal: AbortSignal, cancel: boolean): Promise<MapSaveJob> {
    if (jobId.length !== 32 || !MAP_SAVE_JOB_ID.test(jobId)) throw new Error('地图保存任务编号无效');
    const path = `/jobs/${jobId}${cancel ? '/cancel' : ''}`;
    const result = job(await this.request(path, signal, cancel ? '{}' : undefined), 'job');
    if (result.jobId !== jobId) invalid('jobId');
    return result;
  }

  private async request(path: string, signal: AbortSignal, body?: string): Promise<unknown> {
    signal.throwIfAborted();
    const fetcher = this.fetcher;
    const response = await fetcher(`${this.prefix}${path}`, {
      signal, cache: 'no-store', credentials: 'same-origin', redirect: 'error',
      ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }),
    });
    signal.throwIfAborted();
    const gatewayMessage = MAP_SAVE_HTTP_MESSAGES[response.status];
    const contentType = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
    if (contentType !== 'application/json') {
      if (!response.ok) throw new MapSaveHttpError(gatewayMessage ?? `地图保存服务返回 HTTP ${response.status}`, response.status);
      invalid('Content-Type');
    }
    const value = await readJson(response);
    signal.throwIfAborted();
    if (!response.ok) {
      const entry = object(value, 'error');
      const details = errorDetails(Object.hasOwn(entry, 'error') ? entry.error : entry, 'error');
      const jobId = details.jobId ?? optional(entry, 'jobId', (id, label) => matching(id, label, MAP_SAVE_JOB_ID));
      throw new MapSaveHttpError(MAP_SAVE_ERROR_MESSAGES[details.code] ?? gatewayMessage ?? details.message,
        response.status, details.code, details.conflicts, jobId);
    }
    return value;
  }
}
