import { A2W_LIVE_CONFIG } from '@/config/unitreeA2wConfig';
import type { PlannerParameterResult, RosParamScalar } from '@/data/contracts';

const MAX_PARAMS = 64;
const MAX_RESPONSE_LENGTH = 64 * 1024;
const NODES = {
  pct: ['/pct_planner', '/pct_path_mission'],
  scan: ['/scan_planner_node', '/scan_velocity_adapter'],
} as const;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function scalar(value: unknown): value is RosParamScalar {
  return typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) ||
    (typeof value === 'string' && value.length <= 4096);
}

function parseResult(value: unknown, nodes: readonly string[]): PlannerParameterResult {
  const invalid = 'A2W 参数响应格式无效';
  if (!record(value) || !record(value.values) || !record(value.unavailableNodes)) throw new Error(invalid);
  const entries = Object.entries(value.values);
  if (entries.length > MAX_PARAMS) throw new Error(invalid);
  const values: Record<string, RosParamScalar> = {};
  for (const [key, entry] of entries) {
    const separator = key.indexOf('.');
    if (!nodes.includes(key.slice(0, separator)) || !/^[\w]+(?:\.[\w]+)*$/.test(key.slice(separator + 1)) || !scalar(entry)) {
      throw new Error(invalid);
    }
    values[key] = entry;
  }
  const unavailableNodes: Record<string, 'not_ready' | 'timeout' | 'error'> = {};
  for (const [node, issue] of Object.entries(value.unavailableNodes)) {
    if (!nodes.includes(node) || (issue !== 'not_ready' && issue !== 'timeout' && issue !== 'error')) throw new Error(invalid);
    unavailableNodes[node] = issue;
  }
  return { values, unavailableNodes };
}

export async function loadPlannerParameters(
  server: keyof typeof NODES,
  signal: AbortSignal,
  fetcher: typeof fetch,
): Promise<PlannerParameterResult> {
  const response = await fetcher(`${A2W_LIVE_CONFIG.plannerParamsPath}/${server}`, {
    signal, cache: 'no-store', credentials: 'same-origin', redirect: 'error',
  });
  if (response.status === 404) throw new Error('当前 A2W 网关未部署参数查询接口');
  if (response.status === 401 || response.status === 403) throw new Error('参数服务认证失败');
  if (!response.ok) throw new Error(`参数服务 HTTP ${response.status}`);
  if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json' ||
      Number(response.headers.get('content-length')) > MAX_RESPONSE_LENGTH) {
    throw new Error('A2W 参数响应格式无效');
  }
  const body = await response.text();
  if (body.length > MAX_RESPONSE_LENGTH) throw new Error('A2W 参数响应过大');
  return parseResult(JSON.parse(body) as unknown, NODES[server]);
}
