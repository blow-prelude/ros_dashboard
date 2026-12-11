import { create } from 'zustand';
import {
  DEMO_CAMERA_SOURCES,
  MAPPING_MODE_CATALOG,
  PERSISTENCE_CONFIG,
  WORKBENCH_BREAKPOINTS,
} from '@/config/workbenchConfig';
import type {
  FixedFrameId,
  GoalPickSource,
  GoalPoint3D,
  GoalPublishReceipt,
  LayerConfig,
  ManualConnectionDraft,
  PlannerParameterResult,
  PointCloudLayerConfig,
  Pose2D,
  TeleopSettings,
} from '@/data/contracts';
import { WAREHOUSE_BLUEPRINT } from '@/data/demoFixtures';
import { DEFAULT_TELEOP_SETTINGS } from '@/features/teleop/teleopConfig';
import type { PresetId } from '@/config/presetRegistry';
import type { PlannerOverlayId, PlannerOverlayStatus, PlannerServerId } from '@/config/a2wPlannerConfig';
import { DISPLAY_CONFIG_LIMITS, type AddableLayerKind } from '@/config/displayConfig';
import { LOCAL_MAP_LAYERS } from '@/config/localMapViewConfig';
import type { LocalMapLayer } from '@/data/useDataSource';
import {
  createSceneLayer, isFixedFrame, isLayerLabel, isLayerTopic, parseDisplayConfiguration,
  serializeDisplayConfiguration, type DisplayImportResult,
} from '@/app/displayConfiguration';
import { loadPersistedPrefs, savePersistedPrefs, type PresetPreferences } from '@/app/persistence';

export type ViewportTool = 'pan' | 'rotate' | 'zoom' | 'pick_initial' | 'pick_goal';
export type ViewMode = '3d' | '2d';
export type SceneView = 'scene' | 'local_map';
export type LeftMergedTab = 'layers' | 'teleop';
export type DrawerPanel = 'none' | 'teleop' | 'layers' | 'tasks';
export type LayoutTier = 'wide' | 'laptop' | 'narrow';

export interface A2wGoalDraft extends GoalPoint3D {
  source: GoalPickSource;
  hitLayerId?: string;
}

export interface A2wGoalFeedback {
  tone: 'info' | 'success' | 'warning' | 'danger';
  text: string;
  atMs: number;
}

export interface PlannerInspectorState {
  selected: boolean;
  draw: boolean;
  visible: Partial<Record<PlannerOverlayId, boolean>>;
  result: PlannerParameterResult | null;
  loading: boolean;
  error: string;
}

const initialPlannerInspector: PlannerInspectorState = {
  selected: false, draw: true, visible: {}, result: null, loading: false, error: '',
};

export function resolveLayoutTier(widthPx: number): LayoutTier {
  if (widthPx >= WORKBENCH_BREAKPOINTS.wideMinPx) return 'wide';
  if (widthPx >= WORKBENCH_BREAKPOINTS.laptopMinPx) return 'laptop';
  return 'narrow';
}

export interface WorkbenchUiState {
  // Layout & panels
  layoutTier: LayoutTier;
  leftTab: LeftMergedTab;
  teleopPanelOpen: boolean;
  taskPanelOpen: boolean;
  topicInspectorOpen: boolean;
  activeDrawer: DrawerPanel;
  pipVideoOpen: boolean;
  pipVideoPaused: boolean;
  pipVideoExpandedModal: boolean;
  selectedCameraId: string;

  // Modals
  connectionModalOpen: boolean;
  teleopSettingsModalOpen: boolean;

  // Viewport & camera controls
  viewMode: ViewMode;
  sceneView: SceneView;
  localMapViewMode: ViewMode;
  localMapLayers: Record<LocalMapLayer, PointCloudLayerConfig>;
  selectedLocalMapLayer: LocalMapLayer | null;
  activeTool: ViewportTool;
  followRobot: boolean;
  cameraResetSeq: number;
  localMapCameraResetSeq: number;
  cameraZoomDelta: { seq: number; direction: 1 | -1 };

  // Layers & spatial reference
  presetId: PresetId;
  layersByPreset: Record<PresetId, PresetPreferences>;
  fixedFrame: FixedFrameId;
  layers: LayerConfig[];
  selectedLayerId: string;

  // Teleop (enabled is NEVER persisted)
  teleopEnabled: boolean;
  teleopSettings: TeleopSettings;
  teleopKeyUpgradePending: boolean;

  // Connection manual draft (demo draft only)
  manualDraft: ManualConnectionDraft;

  // Task drafts (independent of 2D/3D viewport mode)
  initialPoseDraft: Pose2D;
  goalPoseDraft: Pose2D;
  mappingMode: '2d' | '3d';
  selectedSlamId: string;
  selectedPlannerId: string;
  a2wGoalDraft: A2wGoalDraft | null;
  a2wLastSentGoal: GoalPoint3D | null;
  a2wLastSentAtMs: number | null;
  /** Session-only quick-send switch; NEVER persisted to localStorage. */
  a2wGoalQuickSend: boolean;
  a2wGoalFeedback: A2wGoalFeedback | null;
  plannerInspector: Record<PlannerServerId, PlannerInspectorState>;
  plannerOverlayStatuses: Partial<Record<PlannerOverlayId, PlannerOverlayStatus>>;

  // Actions
  syncLayoutTier: (widthPx: number) => void;
  setLeftTab: (tab: LeftMergedTab) => void;
  setTeleopPanelOpen: (open: boolean) => void;
  setTaskPanelOpen: (open: boolean) => void;
  setTopicInspectorOpen: (open: boolean) => void;
  setActiveDrawer: (drawer: DrawerPanel) => void;
  updatePlannerInspector: (id: PlannerServerId, update: Partial<PlannerInspectorState>) => void;
  clearPlannerResults: () => void;
  setPlannerOverlayStatuses: (statuses: WorkbenchUiState['plannerOverlayStatuses']) => void;
  setPipVideoOpen: (open: boolean) => void;
  setPipVideoPaused: (paused: boolean) => void;
  setPipVideoExpandedModal: (open: boolean) => void;
  setSelectedCameraId: (cameraId: string) => void;

  setConnectionModalOpen: (open: boolean) => void;
  setTeleopSettingsModalOpen: (open: boolean) => void;

  setViewMode: (mode: ViewMode) => void;
  setSceneView: (view: SceneView) => void;
  showImportedMap: (layer: LocalMapLayer, overlay: boolean) => void;
  setSelectedLocalMapLayer: (layer: LocalMapLayer | null) => void;
  updateLocalMapLayer: (layer: LocalMapLayer, patch: Partial<Pick<PointCloudLayerConfig,
    'visible' | 'pointSize' | 'opacity' | 'colorMode' | 'color' | 'sliceIndex'>>) => void;
  setActiveTool: (tool: ViewportTool) => void;
  setFollowRobot: (follow: boolean) => void;
  triggerCameraReset: () => void;
  triggerCameraZoom: (direction: 1 | -1) => void;

  setPresetId: (presetId: PresetId) => void;
  setFixedFrame: (frame: FixedFrameId) => boolean;
  setSelectedLayerId: (layerId: string) => void;
  addLayer: (kind: AddableLayerKind, topic?: string) => void;
  removeLayer: (layerId: string) => void;
  renameLayer: (layerId: string, label: string) => boolean;
  setLayerTopic: (layerId: string, topic: string) => boolean;
  toggleLayerVisibility: (layerId: string) => void;
  updateLayer: <T extends LayerConfig>(layerId: string, patch: Partial<T>) => void;
  exportDisplayConfig: () => string;
  importDisplayConfig: (text: string, targetPreset?: PresetId) => DisplayImportResult;

  setTeleopEnabled: (enabled: boolean) => void;
  saveTeleopSettings: (settings: TeleopSettings) => void;
  resetTeleopSettings: () => void;
  dismissTeleopKeyUpgrade: () => void;

  saveManualDraft: (draft: ManualConnectionDraft) => void;

  setInitialPoseDraft: (pose: Pose2D) => void;
  setGoalPoseDraft: (pose: Pose2D) => void;
  setA2wGoalDraft: (draft: A2wGoalDraft | null) => void;
  setA2wGoalQuickSend: (enabled: boolean) => void;
  setA2wGoalFeedback: (feedback: A2wGoalFeedback | null) => void;
  recordA2wGoalReceipt: (receipt: GoalPublishReceipt) => void;
  resetA2wGoalInteraction: (options?: {
    clearDraft?: boolean;
    disarmQuickSend?: boolean;
    clearFeedback?: boolean;
    clearLastSent?: boolean;
  }) => void;
  setMappingMode: (mode: '2d' | '3d') => void;
  setSelectedSlamId: (id: string) => void;
  setSelectedPlannerId: (id: string) => void;
}

const initialPrefs = loadPersistedPrefs();
const initialWidth = typeof window !== 'undefined' ? window.innerWidth : 1920;
const initialTier = resolveLayoutTier(initialWidth);

function persistSubset(state: WorkbenchUiState): void {
  savePersistedPrefs({
    version: PERSISTENCE_CONFIG.schemaVersion,
    presetId: state.presetId,
    layersByPreset: state.layersByPreset,
    fixedFrame: state.fixedFrame,
    layers: state.layers,
    viewMode: state.viewMode,
    teleopSettings: state.teleopSettings,
    teleopKeyUpgradePending: state.teleopKeyUpgradePending,
    manualDraft: state.manualDraft,
  });
}

function defaultSelectedLayer(layers: LayerConfig[]): string {
  return layers.find(({ kind }) => kind === 'pointcloud')?.id ?? layers[0]?.id ?? '';
}

export const useUiStore = create<WorkbenchUiState>((set, get) => ({
  layoutTier: initialTier,
  leftTab: 'layers',
  teleopPanelOpen: true,
  taskPanelOpen: initialTier === 'wide',
  topicInspectorOpen: false,
  activeDrawer: 'none',
  pipVideoOpen: initialTier === 'wide',
  pipVideoPaused: false,
  pipVideoExpandedModal: false,
  selectedCameraId: DEMO_CAMERA_SOURCES[0].id,

  connectionModalOpen: false,
  teleopSettingsModalOpen: false,

  viewMode: initialPrefs.viewMode ?? '3d',
  sceneView: 'scene',
  localMapViewMode: '3d',
  localMapLayers: LOCAL_MAP_LAYERS,
  selectedLocalMapLayer: null,
  activeTool: 'pan',
  followRobot: false,
  cameraResetSeq: 0,
  localMapCameraResetSeq: 0,
  cameraZoomDelta: { seq: 0, direction: 1 },

  presetId: initialPrefs.presetId,
  layersByPreset: initialPrefs.layersByPreset,
  fixedFrame: initialPrefs.fixedFrame,
  layers: initialPrefs.layers,
  selectedLayerId: defaultSelectedLayer(initialPrefs.layers),

  teleopEnabled: false,
  teleopSettings: initialPrefs.teleopSettings,
  teleopKeyUpgradePending: initialPrefs.teleopKeyUpgradePending,

  manualDraft: initialPrefs.manualDraft,

  initialPoseDraft: { ...WAREHOUSE_BLUEPRINT.initialRobotPose },
  goalPoseDraft: { ...WAREHOUSE_BLUEPRINT.defaultGoalPose },
  mappingMode: '2d',
  selectedSlamId: MAPPING_MODE_CATALOG['2d'].slamAlgorithms[0].id,
  selectedPlannerId: MAPPING_MODE_CATALOG['2d'].navPlanners[0].id,
  a2wGoalDraft: null,
  a2wLastSentGoal: null,
  a2wLastSentAtMs: null,
  a2wGoalQuickSend: false,
  a2wGoalFeedback: null,
  plannerInspector: { pct: initialPlannerInspector, scan: initialPlannerInspector },
  plannerOverlayStatuses: {},

  syncLayoutTier: (widthPx) => {
    const nextTier = resolveLayoutTier(widthPx);
    const prevTier = get().layoutTier;
    if (nextTier === prevTier) return;
    set({
      layoutTier: nextTier,
      taskPanelOpen: nextTier === 'wide',
      pipVideoOpen: nextTier === 'wide',
      activeDrawer: 'none',
      teleopEnabled: false,
    });
  },

  setLeftTab: (leftTab) => set((s) => ({ leftTab, teleopEnabled: leftTab === 'teleop' && s.teleopEnabled })),
  setTeleopPanelOpen: (teleopPanelOpen) => set((s) => ({ teleopPanelOpen, teleopEnabled: teleopPanelOpen && s.teleopEnabled })),
  setTaskPanelOpen: (taskPanelOpen) => set({ taskPanelOpen }),
  setTopicInspectorOpen: (topicInspectorOpen) => set({ topicInspectorOpen }),
  setActiveDrawer: (activeDrawer) => set((s) => ({
    activeDrawer,
    teleopEnabled: s.teleopEnabled && (s.activeDrawer !== 'teleop' || activeDrawer === 'teleop'),
  })),
  updatePlannerInspector: (id, update) => set(({ plannerInspector }) => ({
    plannerInspector: { ...plannerInspector, [id]: { ...plannerInspector[id], ...update } },
  })),
  clearPlannerResults: () => set(({ plannerInspector }) => ({
    plannerInspector: {
      pct: { ...plannerInspector.pct, result: null, loading: false, error: '' },
      scan: { ...plannerInspector.scan, result: null, loading: false, error: '' },
    },
    plannerOverlayStatuses: {},
  })),
  setPlannerOverlayStatuses: (plannerOverlayStatuses) => set({ plannerOverlayStatuses }),
  setPipVideoOpen: (pipVideoOpen) => set({ pipVideoOpen }),
  setPipVideoPaused: (pipVideoPaused) => set({ pipVideoPaused }),
  setPipVideoExpandedModal: (pipVideoExpandedModal) => set((state) => ({
    pipVideoExpandedModal,
    teleopEnabled: !pipVideoExpandedModal && state.teleopEnabled,
  })),
  setSelectedCameraId: (selectedCameraId) => set({ selectedCameraId }),

  setConnectionModalOpen: (open) =>
    set((s) => ({
      connectionModalOpen: open,
      // Opening any modal forces teleop disabled for safety
      teleopEnabled: open ? false : s.teleopEnabled,
    })),

  setTeleopSettingsModalOpen: (open) =>
    set((s) => ({
      teleopSettingsModalOpen: open,
      teleopEnabled: open ? false : s.teleopEnabled,
    })),

  setViewMode: (viewMode) => {
    set((s) => ({
      ...(s.sceneView === 'local_map' ? { localMapViewMode: viewMode } : { viewMode }),
      // Rotation tool is disabled in 2D top-down view
      activeTool: viewMode === '2d' && s.activeTool === 'rotate' ? 'pan' : s.activeTool,
    }));
    if (get().sceneView === 'scene') persistSubset(get());
  },

  setSceneView: (sceneView) => set((state) => ({
    sceneView,
    activeTool: state.sceneView !== sceneView ? 'pan' : state.activeTool,
    teleopEnabled: sceneView === 'local_map' ? false : state.teleopEnabled,
    a2wGoalQuickSend: sceneView === 'local_map' ? false : state.a2wGoalQuickSend,
  })),

  showImportedMap: (layer, overlay) => set((state) => ({
    sceneView: 'local_map',
    localMapViewMode: overlay ? state.localMapViewMode : '3d',
    localMapLayers: overlay ? { ...state.localMapLayers, [layer]: LOCAL_MAP_LAYERS[layer] } : LOCAL_MAP_LAYERS,
    selectedLocalMapLayer: layer,
    activeTool: 'pan',
    leftTab: 'layers',
    teleopEnabled: false,
    a2wGoalQuickSend: false,
  })),

  setSelectedLocalMapLayer: (selectedLocalMapLayer) => set({ selectedLocalMapLayer }),
  updateLocalMapLayer: (layer, patch) => set((state) => ({
    localMapLayers: { ...state.localMapLayers, [layer]: { ...state.localMapLayers[layer], ...patch } },
  })),

  setActiveTool: (activeTool) => set({ activeTool }),
  setFollowRobot: (followRobot) => set({ followRobot }),
  triggerCameraReset: () => set((state) => state.sceneView === 'local_map'
    ? { localMapCameraResetSeq: state.localMapCameraResetSeq + 1 }
    : { cameraResetSeq: state.cameraResetSeq + 1 }),
  triggerCameraZoom: (direction) =>
    set((s) => ({ cameraZoomDelta: { seq: s.cameraZoomDelta.seq + 1, direction } })),

  setPresetId: (presetId) => {
    const current = get();
    if (presetId === current.presetId) return;
    const layersByPreset = { ...current.layersByPreset, [current.presetId]: {
      fixedFrame: current.fixedFrame, layers: current.layers, viewMode: current.viewMode,
    } };
    const { fixedFrame, layers, viewMode = current.viewMode } = layersByPreset[presetId];
    set({
      presetId, layersByPreset, fixedFrame, layers, viewMode,
      selectedLayerId: defaultSelectedLayer(layers),
      activeTool: 'pan', followRobot: false, teleopEnabled: false,
      a2wGoalDraft: null, a2wLastSentGoal: null, a2wLastSentAtMs: null,
      a2wGoalQuickSend: false, a2wGoalFeedback: null,
      cameraResetSeq: current.cameraResetSeq + 1,
    });
    persistSubset(get());
  },

  setFixedFrame: (fixedFrame) => {
    if (!isFixedFrame(fixedFrame)) return false;
    set({ fixedFrame });
    persistSubset(get());
    return true;
  },

  setSelectedLayerId: (selectedLayerId) => set({ selectedLayerId }),

  addLayer: (kind, topic = '') => {
    const { layers } = get();
    if (layers.length >= DISPLAY_CONFIG_LIMITS.layerCount || !isLayerTopic(topic)) return;
    const ids = new Set(layers.map(({ id }) => id));
    let index = 1;
    while (ids.has(`${kind}_${index}`)) index += 1;
    const id = `${kind}_${index}`;
    set({ layers: [...layers, createSceneLayer(kind, id, topic)], selectedLayerId: id });
    persistSubset(get());
  },

  removeLayer: (layerId) => {
    set(({ layers, selectedLayerId }) => ({
      layers: layers.filter(({ id }) => id !== layerId),
      selectedLayerId: selectedLayerId === layerId ? '' : selectedLayerId,
    }));
    persistSubset(get());
  },

  renameLayer: (layerId, label) => {
    if (!isLayerLabel(label)) return false;
    get().updateLayer(layerId, { label: label.trim() });
    return true;
  },

  setLayerTopic: (layerId, topic) => {
    if (!isLayerTopic(topic)) return false;
    set(({ layers }) => ({ layers: layers.map((layer) => {
      if (layer.id !== layerId || !('topic' in layer) || layer.topic === topic) return layer;
      return layer.kind === 'pointcloud' ? { ...layer, topic, sliceIndex: undefined } : { ...layer, topic };
    }) }));
    persistSubset(get());
    return true;
  },

  toggleLayerVisibility: (layerId) => {
    set((s) => ({
      layers: s.layers.map((layer) =>
        layer.id === layerId
          ? layer.kind === 'image_projection' && !layer.calibrated
            ? layer
            : { ...layer, visible: !layer.visible }
          : layer,
      ),
    }));
    persistSubset(get());
  },

  updateLayer: (layerId, patch) => {
    set((s) => ({
      layers: s.layers.map((layer) =>
        layer.id === layerId ? ({ ...layer, ...patch } as LayerConfig) : layer,
      ),
    }));
    persistSubset(get());
  },

  exportDisplayConfig: () => serializeDisplayConfiguration(get()),

  importDisplayConfig: (text, targetPreset) => {
    const current = get();
    if (targetPreset !== undefined && targetPreset !== current.presetId) {
      return { ok: false, message: '读取文件期间已切换预设，请在目标预设中重新加载' };
    }
    const result = parseDisplayConfiguration(text);
    if (!result.ok) return result;
    const { layers, fixedFrame, viewMode = current.viewMode } = result.configuration;
    set({
      layers, fixedFrame, viewMode, selectedLayerId: defaultSelectedLayer(layers),
      followRobot: false, activeTool: 'pan', teleopEnabled: false, cameraResetSeq: current.cameraResetSeq + 1,
    });
    persistSubset(get());
    return { ok: true };
  },

  setTeleopEnabled: (teleopEnabled) => set({ teleopEnabled }),

  saveTeleopSettings: (teleopSettings) => {
    set({ teleopSettings });
    persistSubset(get());
  },

  resetTeleopSettings: () => {
    set({
      teleopSettings: {
        keyMap: { ...DEFAULT_TELEOP_SETTINGS.keyMap },
        limits: { ...DEFAULT_TELEOP_SETTINGS.limits },
      },
    });
    persistSubset(get());
  },

  dismissTeleopKeyUpgrade: () => {
    set({ teleopKeyUpgradePending: false });
    persistSubset(get());
  },

  saveManualDraft: (manualDraft) => {
    set({ manualDraft });
    persistSubset(get());
  },

  setInitialPoseDraft: (initialPoseDraft) => set({ initialPoseDraft }),
  setGoalPoseDraft: (goalPoseDraft) => set({ goalPoseDraft }),
  setA2wGoalDraft: (a2wGoalDraft) => set({ a2wGoalDraft }),
  setA2wGoalQuickSend: (a2wGoalQuickSend) => set({ a2wGoalQuickSend }),
  setA2wGoalFeedback: (a2wGoalFeedback) => set({ a2wGoalFeedback }),
  recordA2wGoalReceipt: (receipt) => set((s) => ({
    a2wLastSentGoal: receipt.ok && receipt.goal ? receipt.goal : s.a2wLastSentGoal,
    a2wLastSentAtMs: receipt.ok ? receipt.sentAtMs : s.a2wLastSentAtMs,
    a2wGoalFeedback: {
      tone: receipt.ok ? 'success' : 'danger',
      text: receipt.message,
      atMs: receipt.sentAtMs,
    },
  })),
  resetA2wGoalInteraction: (options) => set((s) => ({
    activeTool: s.activeTool === 'pick_goal' ? 'pan' : s.activeTool,
    a2wGoalDraft: options?.clearDraft ? null : s.a2wGoalDraft,
    a2wGoalQuickSend: options?.disarmQuickSend ? false : s.a2wGoalQuickSend,
    a2wGoalFeedback: options?.clearFeedback ? null : s.a2wGoalFeedback,
    a2wLastSentGoal: options?.clearLastSent ? null : s.a2wLastSentGoal,
    a2wLastSentAtMs: options?.clearLastSent ? null : s.a2wLastSentAtMs,
  })),

  setMappingMode: (mappingMode) => {
    const spec = MAPPING_MODE_CATALOG[mappingMode];
    set({
      mappingMode,
      selectedSlamId: spec.slamAlgorithms[0].id,
      selectedPlannerId: spec.navPlanners[0].id,
    });
  },
  setSelectedSlamId: (selectedSlamId) => set({ selectedSlamId }),
  setSelectedPlannerId: (selectedPlannerId) => set({ selectedPlannerId }),
}));
