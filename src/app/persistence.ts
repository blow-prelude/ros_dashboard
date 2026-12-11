import { NETWORK_VALIDATION, PERSISTENCE_CONFIG } from '@/config/workbenchConfig';
import type {
  LayerConfig,
  ManualConnectionDraft,
  TeleopActionId,
  TeleopSettings,
} from '@/data/contracts';
import {
  decodeDisplayConfiguration, isColor, isLayerTopic, isNumberInRange, type DisplayConfiguration,
} from '@/app/displayConfiguration';
import { LAYER_PROPERTY_BOUNDS } from '@/config/displayConfig';
import { isPresetId, LIVE_PROFILES, PRESET_IDS, WORKBENCH_PRESETS, type PresetId } from '@/config/presetRegistry';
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
export type PresetPreferences = DisplayConfiguration;

export interface PersistedWorkbenchPrefs extends PresetPreferences {
  version: number;
  presetId: PresetId;
  layersByPreset: Record<PresetId, PresetPreferences>;
  teleopSettings: TeleopSettings;
  teleopKeyUpgradePending: boolean;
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

const TELEOP_SETTINGS_SCHEMA_VERSION = 2;

function sanitizeTeleopSettings(raw: unknown): Pick<PersistedWorkbenchPrefs, 'teleopSettings' | 'teleopKeyUpgradePending'> {
  const obj = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const hasKeyMap = Boolean(obj.keyMap && typeof obj.keyMap === 'object');
  const isCurrent = obj.schemaVersion === TELEOP_SETTINGS_SCHEMA_VERSION;

  const keyMap = { ...DEFAULT_TELEOP_SETTINGS.keyMap };
  if (isCurrent && hasKeyMap) {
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

  return {
    teleopSettings: { keyMap: safeKeyMap, limits },
    teleopKeyUpgradePending: isCurrent ? obj.keyUpgradePending === true : hasKeyMap,
  };
}

function migrateLayers(presetId: PresetId, raw: unknown): LayerConfig[] {
  const preset = WORKBENCH_PRESETS[presetId];
  const defaults = preset.createLayers();
  const profile = preset.liveProfile && LIVE_PROFILES[preset.liveProfile];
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
    const topic = (fallback: string) => isLayerTopic(saved.topic)
      && (!profile || (profile.topicChoices[def.id] ?? [fallback]).includes(saved.topic))
      ? saved.topic : fallback;
    switch (def.kind) {
      case 'robot_model':
        return {
          ...def,
          visible: presetId === 'default' && visible,
          opacity: isNumberInRange(saved.opacity, LAYER_PROPERTY_BOUNDS.opacity) ? saved.opacity : def.opacity,
        };
      case 'tf':
        return {
          ...def,
          visible,
          axisLength: isNumberInRange(saved.axisLength, LAYER_PROPERTY_BOUNDS.axisLength) ? saved.axisLength : def.axisLength,
          showLabels: typeof saved.showLabels === 'boolean' ? saved.showLabels : def.showLabels,
        };
      case 'pointcloud':
        return {
          ...def,
          visible,
          topic: topic(def.topic),
          colorMode: saved.colorMode === 'flat' || saved.colorMode === 'axis_z'
            || saved.colorMode === 'intensity' || saved.colorMode === 'traversability' ? saved.colorMode : def.colorMode,
          sliceIndex: typeof saved.sliceIndex === 'number' && Number.isSafeInteger(saved.sliceIndex)
            && saved.sliceIndex >= 0 ? saved.sliceIndex : def.sliceIndex,
          decaySec: def.decaySec !== undefined
            ? profile?.decayOptions.find((option) => option === saved.decaySec) ?? def.decaySec
            : undefined,
          pointSize: isNumberInRange(saved.pointSize, LAYER_PROPERTY_BOUNDS.pointSize) ? saved.pointSize : def.pointSize,
          color: isColor(saved.color) ? saved.color : def.color,
          opacity: isNumberInRange(saved.opacity, LAYER_PROPERTY_BOUNDS.opacity) ? saved.opacity : def.opacity,
        };
      case 'occupancy_map':
      case 'markers':
      case 'costmap':
        return {
          ...def,
          visible,
          topic: topic(def.topic),
          opacity: isNumberInRange(saved.opacity, LAYER_PROPERTY_BOUNDS.opacity) ? saved.opacity : def.opacity,
        };
      case 'path':
        return {
          ...def,
          visible,
          topic: topic(def.topic),
          lineWidth: isNumberInRange(saved.lineWidth, LAYER_PROPERTY_BOUNDS.lineWidth) ? saved.lineWidth : def.lineWidth,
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

function sanitizePreset(presetId: PresetId, raw: unknown, version: unknown): PresetPreferences {
  const preset = WORKBENCH_PRESETS[presetId];
  const viewMode = 'viewMode' in preset ? preset.viewMode : undefined;
  if (version === PERSISTENCE_CONFIG.schemaVersion) {
    return decodeDisplayConfiguration(raw) ?? { fixedFrame: preset.fixedFrame, layers: preset.createLayers(), viewMode };
  }
  const saved = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const fixedFrame = preset.fixedFrames.find((option) => option.id === saved.fixedFrame)?.id ?? preset.fixedFrame;
  return { fixedFrame, layers: migrateLayers(presetId, saved.layers), viewMode };
}

function preferencesByPreset(raw?: Record<string, unknown>): Record<PresetId, PresetPreferences> {
  const slots = raw?.layersByPreset;
  const saved = slots && typeof slots === 'object' ? slots as Record<string, unknown> : {};
  return Object.fromEntries(PRESET_IDS.map((id) => [
    id, sanitizePreset(id, saved[id] ?? (id === 'default' ? raw : undefined), raw?.version),
  ])) as Record<PresetId, PresetPreferences>;
}

export function loadPersistedPrefs(): PersistedWorkbenchPrefs {
  let saved: Record<string, unknown> = {};
  try {
    const rawText = typeof window === 'undefined' ? null : window.localStorage.getItem(PERSISTENCE_CONFIG.storageKey);
    const parsed: unknown = rawText ? JSON.parse(rawText) : null;
    if (parsed && typeof parsed === 'object') saved = parsed as Record<string, unknown>;
  } catch {
    // A corrupt preference or unavailable browser storage falls back to defaults.
  }

  const presetId = isPresetId(saved.presetId) ? saved.presetId : 'default';
  const layersByPreset = preferencesByPreset(saved);
  return {
    version: PERSISTENCE_CONFIG.schemaVersion,
    presetId,
    layersByPreset,
    ...layersByPreset[presetId],
    ...sanitizeTeleopSettings(saved.teleopSettings),
    manualDraft: sanitizeManualDraft(saved.manualDraft),
  };
}

export function savePersistedPrefs(prefs: PersistedWorkbenchPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    const { version, presetId, layersByPreset, manualDraft, teleopSettings, teleopKeyUpgradePending } = prefs;
    window.localStorage.setItem(PERSISTENCE_CONFIG.storageKey, JSON.stringify({
      version, presetId, layersByPreset: { ...layersByPreset, [presetId]: {
        fixedFrame: prefs.fixedFrame, layers: prefs.layers, viewMode: prefs.viewMode,
      } }, manualDraft, teleopSettings: {
        schemaVersion: TELEOP_SETTINGS_SCHEMA_VERSION,
        keyUpgradePending: teleopKeyUpgradePending,
        ...teleopSettings,
      },
    }));
  } catch {
    // Storage quota or private mode: ignore silently without disrupting workbench operation
  }
}
