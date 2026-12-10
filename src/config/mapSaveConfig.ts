import type { LiveProfileId, MapSaveJobStatus } from '@/data/contracts';

export const MAP_SAVE_PREFIXES: Readonly<Record<LiveProfileId, string | null>> = {
  a2w: '/api/a2w/map-save',
  go2_sim: '/api/go2-sim/map-save',
  generic: null,
};

export const MAP_SAVE_CONFIG = {
  nameMaxLength: 128,
  pollIntervalMs: 1000,
  statusTimeoutMs: 3000,
  requestTimeoutMs: 10000,
  maxResponseBytes: 65536,
  menuGapPx: 4,
  menuViewportPaddingPx: 8,
  hoverCloseDelayMs: 150,
} as const;

export const MAP_SAVE_JOB_ID = /^[0-9a-f]{32}$/;

export const MAP_SAVE_UNAVAILABLE = {
  mock: '演示模式不支持保存到被控端',
  disconnected: '请先连接被控端网关',
  unsupported: '当前网关未绑定地图保存服务',
  checking: '正在检查地图保存服务…',
} as const;

export const MAP_SAVE_HTTP_MESSAGES: Readonly<Partial<Record<number, string>>> = {
  401: '地图保存服务认证失败，请重新登录网关',
  403: '当前账号没有地图保存权限，或请求被网关拒绝',
  404: '当前网关未部署地图保存服务，或保存任务不存在',
  413: '地图保存请求体超过网关上限',
  502: '地图保存服务或隧道不可达',
  504: '地图保存服务或隧道响应超时',
};

export const MAP_SAVE_ERROR_MESSAGES: Readonly<Partial<Record<string, string>>> = {
  JOB_IN_PROGRESS: '被控端已有地图保存任务',
  LOCK_BUSY: '被控端正在处理地图文件，请稍后重试',
  NO_MAP_SOURCE: '被控端暂无可用的实时地图源',
  ROBOT_MISMATCH: '被控端已改变，请重新检查保存服务后提交',
  IDEMPOTENCY_CONFLICT: '该提交编号已关联到不同的保存请求',
  FILE_EXISTS: '被控端存在同名文件，请核对后确认覆盖',
  CONFLICT_VERSION_CHANGED: '同名文件版本已变化，请重新核对后确认覆盖',
  NODE_SOURCE_CONFIRM_REQUIRED: '请单独确认允许覆盖建图节点的固定源文件',
  EXISTING_PCD_NOT_FOUND: '被控端未找到同名 PCD 文件',
  SOURCE_PCD_CHANGED: '转换期间源 PCD 文件发生变化，请核对后重新提交',
  TOMOGRAM_ENV_UNAVAILABLE: '被控端层析计算环境不可用',
  TOMOGRAM_BUILD_FAILED: '被控端层析计算失败',
  JOB_NOT_FOUND: '保存任务不存在或记录已过期',
  CANCEL_NOT_ALLOWED: '任务已结束或正在发布产物，无法取消',
  TOO_MANY_REQUESTS: '地图保存服务繁忙，请稍后重试',
  INVALID_REQUEST: '地图保存请求参数无效',
  REQUEST_TIMEOUT: '被控端接收地图保存请求超时',
  WORKER_UNAVAILABLE: '被控端地图保存工作进程不可用',
  WORKER_INTERRUPTED: '被控端地图保存工作进程中断',
  ROS_OUTCOME_UNKNOWN: '建图节点的保存结果待核实',
  UNSAFE_STORAGE: '被控端保存目录或文件状态异常',
  FRAME_MISMATCH: '点云坐标系与保存配置不匹配',
  SAVE_FAILED: '被控端地图保存失败',
};

export const MAP_SAVE_STAGE_LABELS: Readonly<Record<MapSaveJobStatus, string>> = {
  queued: '等待保存',
  saving_pcd: '正在导出 PCD',
  building_tomogram: '正在构建 Pickle',
  committing: '正在提交产物',
  succeeded: '保存完成',
  failed: '保存失败',
  cancelled: '已取消',
  indeterminate: '保存结果待核实',
};

export function validateMapSaveName(name: string): string | null {
  if (!name) return '请输入地图名称';
  if (name.length > MAP_SAVE_CONFIG.nameMaxLength) return '地图名称最多允许 128 个字符';
  if (/[^A-Za-z0-9_.-]/.test(name) || !/^[A-Za-z0-9_]/.test(name)) {
    return '地图名称须以英文字母、数字或下划线开头，仅允许英文字母、数字、下划线、点和短横线';
  }
  if (name.includes('..')) return '地图名称不能包含连续的两个点';
  if (/\.(pcd|pickle|meta\.json)$/i.test(name)) return '请输入地图基名，省略 .pcd、.pickle 和 .meta.json 扩展名';
  return null;
}

export function isMapSaveTerminal(status: MapSaveJobStatus): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled' || status === 'indeterminate';
}
