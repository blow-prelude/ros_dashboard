import { GO2_SIM_TOPICS } from '@/config/go2SimConfig';
import { A2W_TOPICS } from '@/config/unitreeA2wConfig';
import {
  DISPLAY_CONFIG_FILE, DISPLAY_CONFIG_LIMITS, LAYER_ADD_OPTIONS, LAYER_PROPERTY_BOUNDS, ROS_TOPIC_NAME_PATTERN,
  TF_FRAME_NAME_PATTERN, TF_FRAME_SCOPES, type AddableLayerKind,
} from '@/config/displayConfig';
import { SCENE_THEME } from '@/config/themeConfig';
import type { LayerConfig } from '@/data/contracts';

export interface DisplayConfiguration {
  fixedFrame: string;
  layers: LayerConfig[];
  viewMode?: '2d' | '3d';
}

export type DisplayImportResult = { ok: true } | { ok: false; message: string };

const { axisLength, lineWidth, opacity, pointSize } = LAYER_PROPERTY_BOUNDS;
const colors = ['flat', 'axis_z', 'intensity', 'traversability'] as const;
const assetTopics = [
  A2W_TOPICS.pcd,
  A2W_TOPICS.tomogram,
  GO2_SIM_TOPICS.navLocalPcd,
  GO2_SIM_TOPICS.navLocalTomogram,
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength
    && !/[\p{Cc}]/u.test(value);
}

export function isLayerLabel(value: unknown): value is string {
  return isText(value, DISPLAY_CONFIG_LIMITS.labelLength);
}

export function isFixedFrame(value: unknown): value is string {
  return isText(value, DISPLAY_CONFIG_LIMITS.nameLength)
    && TF_FRAME_NAME_PATTERN.test(value);
}

export function isLayerTopic(value: unknown): value is string {
  return value === '' || (isText(value, DISPLAY_CONFIG_LIMITS.nameLength)
    && (assetTopics.some((topic) => topic === value) || ROS_TOPIC_NAME_PATTERN.test(value)));
}

export function isNumberInRange(value: unknown, { min, max }: { min: number; max: number }): value is number {
  return typeof value === 'number' && value >= min && value <= max;
}

export function isColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
}

function decodeLayer(raw: unknown): LayerConfig | null {
  if (!isRecord(raw)) return null;
  const { id, kind, label, visible, topic } = raw;
  if (!isText(id, DISPLAY_CONFIG_LIMITS.idLength) || !/^[\w-]+$/.test(id)
    || !isLayerLabel(label) || typeof visible !== 'boolean') return null;

  const base = { id, label, visible };
  switch (kind) {
    case 'robot_model':
      return isText(raw.modelName, DISPLAY_CONFIG_LIMITS.nameLength) && isNumberInRange(raw.opacity, opacity)
        ? { ...base, kind, modelName: raw.modelName, opacity: raw.opacity } : null;
    case 'tf': {
      const { frameWhitelist, showLabels } = raw;
      if (!isNumberInRange(raw.axisLength, axisLength) || typeof showLabels !== 'boolean') return null;
      if (frameWhitelist !== undefined && (!Array.isArray(frameWhitelist)
        || frameWhitelist.length > DISPLAY_CONFIG_LIMITS.frameWhitelistCount || !frameWhitelist.every(isFixedFrame))) return null;
      const frameScope = TF_FRAME_SCOPES.find(({ id }) => id === raw.frameScope)?.id;
      if (raw.frameScope !== undefined && !frameScope) return null;
      return { ...base, kind, axisLength: raw.axisLength, showLabels, frameWhitelist, frameScope };
    }
    case 'pointcloud': {
      const { color, sliceIndex, decaySec } = raw;
      const colorMode = colors.find((mode) => mode === raw.colorMode);
      if (!isLayerTopic(topic) || !isColor(color) || !isNumberInRange(raw.pointSize, pointSize)
        || !isNumberInRange(raw.opacity, opacity) || (raw.colorMode !== undefined && !colorMode)
        || (sliceIndex !== undefined && (typeof sliceIndex !== 'number' || !Number.isSafeInteger(sliceIndex) || sliceIndex < 0))
        || (decaySec !== undefined && !isNumberInRange(decaySec, { min: 0, max: DISPLAY_CONFIG_LIMITS.decaySeconds }))) return null;
      return { ...base, kind, topic, color, colorMode, sliceIndex, decaySec, pointSize: raw.pointSize, opacity: raw.opacity };
    }
    case 'occupancy_map':
    case 'markers':
      return isLayerTopic(topic) && isNumberInRange(raw.opacity, opacity)
        ? { ...base, kind, topic, opacity: raw.opacity } : null;
    case 'costmap':
      return isLayerTopic(topic) && isNumberInRange(raw.opacity, opacity)
        && (raw.variant === 'global' || raw.variant === 'local')
        ? { ...base, kind, topic, variant: raw.variant, opacity: raw.opacity } : null;
    case 'path': {
      const { color, preserveZ, showLocalPath, zBias, showArrows, useVertexColor } = raw;
      const limit = DISPLAY_CONFIG_LIMITS.zBias;
      if (!isLayerTopic(topic) || !isNumberInRange(raw.lineWidth, lineWidth) || typeof showLocalPath !== 'boolean'
        || (color !== undefined && !isColor(color)) || (preserveZ !== undefined && typeof preserveZ !== 'boolean')
        || (showArrows !== undefined && typeof showArrows !== 'boolean')
        || (useVertexColor !== undefined && typeof useVertexColor !== 'boolean')
        || (zBias !== undefined && !isNumberInRange(zBias, { min: -limit, max: limit }))) return null;
      return {
        ...base, kind, topic, lineWidth: raw.lineWidth, showLocalPath, color, preserveZ, zBias, showArrows, useVertexColor,
      };
    }
    case 'image_projection':
      return isLayerTopic(topic) && isNumberInRange(raw.opacity, opacity)
        ? { ...base, kind, topic, opacity: raw.opacity, visible: false, calibrated: false } : null;
    default:
      return null;
  }
}

export function decodeDisplayConfiguration(raw: unknown): DisplayConfiguration | null {
  if (!isRecord(raw) || !isFixedFrame(raw.fixedFrame) || !Array.isArray(raw.layers)
    || raw.layers.length > DISPLAY_CONFIG_LIMITS.layerCount
    || (raw.viewMode !== undefined && raw.viewMode !== '2d' && raw.viewMode !== '3d')) return null;

  const layers: LayerConfig[] = [];
  const ids = new Set<string>();
  for (const item of raw.layers) {
    const layer = decodeLayer(item);
    if (!layer || ids.has(layer.id)) return null;
    layers.push(layer);
    ids.add(layer.id);
  }
  return { fixedFrame: raw.fixedFrame, layers, viewMode: raw.viewMode };
}

export function serializeDisplayConfiguration({ fixedFrame, layers, viewMode }: DisplayConfiguration): string {
  const { format, version } = DISPLAY_CONFIG_FILE;
  const configuration = { format, version, fixedFrame, layers, viewMode };
  const formatted = JSON.stringify(configuration, null, 2);
  return exceedsFileSize(formatted) ? JSON.stringify(configuration) : formatted;
}

function exceedsFileSize(text: string): boolean {
  return new TextEncoder().encode(text).byteLength > DISPLAY_CONFIG_FILE.maxBytes;
}

export function parseDisplayConfiguration(text: string):
  { ok: true; configuration: DisplayConfiguration } | { ok: false; message: string } {
  if (exceedsFileSize(text)) {
    return { ok: false, message: '配置文件超出大小限制' };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, message: '无法解析配置文件，请选择有效的 JSON 文件' };
  }
  if (!isRecord(raw) || raw.format !== DISPLAY_CONFIG_FILE.format || raw.version !== DISPLAY_CONFIG_FILE.version) {
    return { ok: false, message: '配置文件格式或版本不受支持' };
  }
  const configuration = decodeDisplayConfiguration(raw);
  if (!configuration) return { ok: false, message: '配置中的坐标系、图层属性或图层编号无效' };
  if (exceedsFileSize(serializeDisplayConfiguration(configuration))) {
    return { ok: false, message: '配置文件超出大小限制' };
  }
  return { ok: true, configuration };
}

export function createSceneLayer(kind: AddableLayerKind, id: string, topic: string): LayerConfig {
  const base = { id, label: LAYER_ADD_OPTIONS[kind], visible: true };
  switch (kind) {
    case 'tf':
      return { ...base, kind, axisLength: 0.8, showLabels: true };
    case 'pointcloud':
      return { ...base, kind, topic, pointSize: 2, color: SCENE_THEME.pointCloudDefault, opacity: 1, colorMode: 'flat' };
    case 'path':
      return { ...base, kind, topic, lineWidth: 3, showLocalPath: false, preserveZ: true, color: SCENE_THEME.globalPath };
    case 'markers':
    case 'occupancy_map':
      return { ...base, kind, topic, opacity: 1 };
  }
}
