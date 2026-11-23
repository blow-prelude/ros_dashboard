import { NETWORK_VALIDATION, PERSISTENCE_CONFIG } from '@/config/workbenchConfig';
import type {
  FixedFrameId,
  LayerConfig,
  ManualConnectionDraft,
  TeleopActionId,
  TeleopSettings,
} from '@/data/contracts';
import { createDefaultLayers } from '@/features/layers/layerConfig';
import {
  clampTeleopLimits,
  DEFAULT_TELEOP_SETTINGS,
  findConflictingActions,
  normalizeBindableKey,
  TELEOP_ACTION_SPECS,
} from '@/features/teleop/teleopConfig';

/**
 * Only safe UI preferences are persisted.
 * Teleop enabled state, non-zero velocities, active tasks, and live connection states are NEVER persisted.
 */
export interface PersistedWorkbenchPrefs {
  version: number;
  fixedFrame: FixedFrameId;
  layers: LayerConfig[];
  teleopSettings: TeleopSettings;
  manualDraft: ManualConnectionDraft;
}

export const DEFAULT_MANUAL_DRAFT: ManualConnectionDraft = {
  ip: NETWORK_VALIDATION.defaultManualIp,
  port: NETWORK_VALIDATION.port.defaultValue,
  domainId: NETWORK_VALIDATION.domainId.defaultValue,
  discoveryMode: 'subnet',
  rosBridge: 'rosbridge',
  videoChannel: 'go2rtc_webrtc',
};

function sanitizeTeleopSettings(raw: unknown): TeleopSettings {
  if (!raw || typeof raw !== 'object') return DEFAULT_TELEOP_SETTINGS;
  const obj = raw as Record<string, unknown>;

  const keyMap = { ...DEFAULT_TELEOP_SETTINGS.keyMap };
  if (obj.keyMap && typeof obj.keyMap === 'object') {
    const rawMap = obj.keyMap as Record<string, unknown>;
    for (const spec of TELEOP_ACTION_SPECS) {
      const candidate = typeof rawMap[spec.id] === 'string' ? normalizeBindableKey(rawMap[spec.id] as string) : null;
      if (candidate) {
        keyMap[spec.id as TeleopActionId] = candidate;
      }
    }
  }
  const safeKeyMap = findConflictingActions(keyMap).length === 0 ? keyMap : { ...DEFAULT_TELEOP_SETTINGS.keyMap };

  const rawLimits = (obj.limits && typeof obj.limits === 'object' ? obj.limits : {}) as Record<string, unknown>;
  const limits = clampTeleopLimits({
    maxVx: typeof rawLimits.maxVx === 'number' ? rawLimits.maxVx : DEFAULT_TELEOP_SETTINGS.limits.maxVx,
    maxVy: typeof rawLimits.maxVy === 'number' ? rawLimits.maxVy : DEFAULT_TELEOP_SETTINGS.limits.maxVy,
    maxWz: typeof rawLimits.maxWz === 'number' ? rawLimits.maxWz : DEFAULT_TELEOP_SETTINGS.limits.maxWz,
  });

  return { keyMap: safeKeyMap, limits };
}

function sanitizeLayers(raw: unknown): LayerConfig[] {
  const defaults = createDefaultLayers();
  if (!Array.isArray(raw)) return defaults;

  const byId = new Map<string, Record<string, unknown>>();
  for (const item of raw) {
    if (item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string') {
      byId.set((item as { id: string }).id, item as Record<string, unknown>);
    }
  }

  return defaults.map((def) => {
    const saved = byId.get(def.id);
    if (!saved || saved.kind !== def.kind) return def;

    const visible = typeof saved.visible === 'boolean' ? saved.visible : def.visible;
    switch (def.kind) {
      case 'robot_model':
        return { ...def, visible, opacity: typeof saved.opacity === 'number' ? saved.opacity : def.opacity };
      case 'tf':
        return {
          ...def,
          visible,
          axisLength: typeof saved.axisLength === 'number' ? saved.axisLength : def.axisLength,
          showLabels: typeof saved.showLabels === 'boolean' ? saved.showLabels : def.showLabels,
        };
      case 'pointcloud':
        return {
          ...def,
          visible,
          topic: typeof saved.topic === 'string' ? saved.topic : def.topic,
          pointSize: typeof saved.pointSize === 'number' ? saved.pointSize : def.pointSize,
          color: typeof saved.color === 'string' ? saved.color : def.color,
          opacity: typeof saved.opacity === 'number' ? saved.opacity : def.opacity,
        };
      case 'occupancy_map':
        return {
          ...def,
          visible,
          topic: typeof saved.topic === 'string' ? saved.topic : def.topic,
          opacity: typeof saved.opacity === 'number' ? saved.opacity : def.opacity,
        };
      case 'costmap':
        return {
          ...def,
          visible,
          topic: typeof saved.topic === 'string' ? saved.topic : def.topic,
          opacity: typeof saved.opacity === 'number' ? saved.opacity : def.opacity,
        };
      case 'path':
        return {
          ...def,
          visible,
          topic: typeof saved.topic === 'string' ? saved.topic : def.topic,
          lineWidth: typeof saved.lineWidth === 'number' ? saved.lineWidth : def.lineWidth,
          showLocalPath: typeof saved.showLocalPath === 'boolean' ? saved.showLocalPath : def.showLocalPath,
        };
      case 'image_projection':
        // Calibrated stays false in Phase 1 until real camera_info is connected
        return { ...def, visible: false, calibrated: false };
    }
  });
}

function sanitizeManualDraft(raw: unknown): ManualConnectionDraft {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_MANUAL_DRAFT };
  const obj = raw as Record<string, unknown>;
  return {
    ip: typeof obj.ip === 'string' ? obj.ip : DEFAULT_MANUAL_DRAFT.ip,
    port: typeof obj.port === 'number' && Number.isInteger(obj.port) ? obj.port : DEFAULT_MANUAL_DRAFT.port,
    domainId:
      typeof obj.domainId === 'number' && Number.isInteger(obj.domainId)
        ? obj.domainId
        : DEFAULT_MANUAL_DRAFT.domainId,
    discoveryMode: obj.discoveryMode === 'mdns' ? 'mdns' : 'subnet',
    rosBridge:
      obj.rosBridge === 'foxglove_bridge' || obj.rosBridge === 'agent_binary'
        ? obj.rosBridge
        : 'rosbridge',
    videoChannel: obj.videoChannel === 'ros_compressed' ? 'ros_compressed' : 'go2rtc_webrtc',
  };
}

export function loadPersistedPrefs(): PersistedWorkbenchPrefs {
  const fallback: PersistedWorkbenchPrefs = {
    version: PERSISTENCE_CONFIG.schemaVersion,
    fixedFrame: 'map',
    layers: createDefaultLayers(),
    teleopSettings: {
      keyMap: { ...DEFAULT_TELEOP_SETTINGS.keyMap },
      limits: { ...DEFAULT_TELEOP_SETTINGS.limits },
    },
    manualDraft: { ...DEFAULT_MANUAL_DRAFT },
  };

  if (typeof window === 'undefined' || !window.localStorage) {
    return fallback;
  }

  try {
    const rawText = window.localStorage.getItem(PERSISTENCE_CONFIG.storageKey);
    if (!rawText) return fallback;
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return fallback;

    const fixedFrame: FixedFrameId =
      parsed.fixedFrame === 'odom' || parsed.fixedFrame === 'base_link' ? parsed.fixedFrame : 'map';

    return {
      version: PERSISTENCE_CONFIG.schemaVersion,
      fixedFrame,
      layers: sanitizeLayers(parsed.layers),
      teleopSettings: sanitizeTeleopSettings(parsed.teleopSettings),
      manualDraft: sanitizeManualDraft(parsed.manualDraft),
    };
  } catch {
    return fallback;
  }
}

export function savePersistedPrefs(prefs: PersistedWorkbenchPrefs): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(PERSISTENCE_CONFIG.storageKey, JSON.stringify(prefs));
  } catch {
    // Storage quota or private mode: ignore silently without disrupting workbench operation
  }
}
