import { useId, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Box,
  ChevronDown,
  ChevronRight,
  Cloud,
  Compass,
  FolderOpen,
  Image as ImageIcon,
  Info,
  Layers,
  Map as MapIcon,
  MapPin,
  Plus,
  Route,
  Search,
  Trash2,
} from 'lucide-react';
import { useUiStore } from '@/app/uiStore';
import {
  DISPLAY_CONFIG_LIMITS, LAYER_ADD_OPTIONS, LAYER_PROPERTY_BOUNDS, ROS_TOPIC_NAME_PATTERN,
  TF_FRAME_NAME_PATTERN, TF_FRAME_SCOPES, type AddableLayerKind,
} from '@/config/displayConfig';
import { GO2_SIM_TOPICS } from '@/config/go2SimConfig';
import { SCENE_THEME } from '@/config/themeConfig';
import { A2W_TOPICS } from '@/config/unitreeA2wConfig';
import { PHASE_NOTICES } from '@/config/workbenchConfig';
import type { LayerConfig, LayerKind, PointCloudLayerConfig, TopicMeta } from '@/data/contracts';
import {
  getPersistentSceneTransform, getTfDisplayFrames, useDataSource, useNavBaseMapSnapshot,
  useNavBaseMapSource, useSourceTopics, type LocalMapLayer,
} from '@/data/useDataSource';
import { isPresetId, LIVE_PROFILES, matchesLivePreset, PRESET_IDS, WORKBENCH_PRESETS } from '@/config/presetRegistry';
import {
  acceptsLayerTopic,
  DEMO_LAYER_TOPICS,
  describeTopicMismatch,
  evaluateLayerTopicBinding,
  POINT_CLOUD_COLOR_PRESETS,
} from './layerConfig';
import { DisplayConfigActions, EditableChoice, LayerRange, TextSetting } from './SceneLayerSettings';
import { formatOpacity, formatPixels } from './layerFormatting';
import { LocalMapLayers } from './LocalMapLayers';

const LAYER_ICONS: Record<LayerKind, typeof Box> = {
  robot_model: Box,
  tf: Compass,
  pointcloud: Cloud,
  occupancy_map: MapIcon,
  costmap: MapIcon,
  path: Route,
  markers: MapPin,
  image_projection: ImageIcon,
};

function isDiscoveredName(name: string, pattern: RegExp): boolean {
  return name.length <= DISPLAY_CONFIG_LIMITS.nameLength && pattern.test(name);
}

function navLocalKind(topic: string): LocalMapLayer | null {
  if (topic === GO2_SIM_TOPICS.navLocalPcd) return 'pcd';
  if (topic === GO2_SIM_TOPICS.navLocalTomogram) return 'tomogram';
  return null;
}

function NavBaseMapFileSetting({ kind }: { kind: LocalMapLayer }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const navBaseMaps = useNavBaseMapSource();
  const snapshot = useNavBaseMapSnapshot();
  const file = snapshot.map?.[kind];
  const loading = snapshot.status === 'loading';
  const ext = kind === 'pcd' ? '.pcd' : '.pickle';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <input
        ref={inputRef}
        type="file"
        accept={ext}
        style={{ display: 'none' }}
        aria-label={`选择导航底图 ${ext} 文件`}
        onChange={(event) => {
          const picked = event.target.files?.[0];
          event.target.value = '';
          if (picked) void navBaseMaps.loadSingleLayer(kind, picked);
        }}
      />
      <div style={{ display: 'flex', gap: 6 }}>
        <button
          type="button"
          className="wb-btn wb-btn-sm"
          style={{ flex: 1 }}
          disabled={loading}
          onClick={() => inputRef.current?.click()}
        >
          <FolderOpen size={13} aria-hidden="true" />
          {loading ? '正在解析…' : file ? `替换 ${ext} 文件` : `导入 ${ext} 文件`}
        </button>
        {file && (
          <button
            type="button"
            className="wb-btn wb-btn-sm"
            aria-label={`清空本地${kind === 'pcd' ? 'PCD' : 'PCT'}底图`}
            disabled={loading}
            onClick={() => navBaseMaps.clearLayer(kind)}
          >
            清空
          </button>
        )}
      </div>
      {file && (
        <div className="wb-mono wb-hint" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          title={file.fileName}>
          {file.fileName} · {file.cloud.pointCount.toLocaleString()} 点
        </div>
      )}
      {snapshot.status === 'error' && snapshot.error && (
        <div className="wb-error" role="alert">{snapshot.error}</div>
      )}
    </div>
  );
}

interface LayerPanelProps {
  /** When true (1440px laptop mode), renders inside the merged left column without duplicate header */
  embeddedInTab?: boolean;
}

export function LayerPanel({ embeddedInTab = false }: LayerPanelProps) {
  const localMapOpen = useUiStore((s) => s.sceneView === 'local_map');
  return localMapOpen ? <LocalMapLayers embeddedInTab={embeddedInTab} /> : <SceneLayers embeddedInTab={embeddedInTab} />;
}

function SceneLayers({ embeddedInTab }: LayerPanelProps) {
  const source = useDataSource();
  const tfScopeId = useId();
  const [query, setQuery] = useState('');
  const [kindToAdd, setKindToAdd] = useState<AddableLayerKind>('pointcloud');

  const presetId = useUiStore((state) => state.presetId);
  const setPresetId = useUiStore((state) => state.setPresetId);
  const preset = WORKBENCH_PRESETS[presetId];
  const profile = preset.liveProfile ? LIVE_PROFILES[preset.liveProfile] : null;
  const sourceMatches = source.mode === 'live' && matchesLivePreset(source.liveProfile, preset.liveProfile);
  const fixedFrame = useUiStore((state) => state.fixedFrame);
  const layers = useUiStore((state) => state.layers);
  const selectedLayerId = useUiStore((state) => state.selectedLayerId);
  const setFixedFrame = useUiStore((state) => state.setFixedFrame);
  const setSelectedLayerId = useUiStore((state) => state.setSelectedLayerId);
  const toggleLayerVisibility = useUiStore((state) => state.toggleLayerVisibility);
  const updateLayer = useUiStore((state) => state.updateLayer);
  const addLayer = useUiStore((state) => state.addLayer);
  const removeLayer = useUiStore((state) => state.removeLayer);
  const renameLayer = useUiStore((state) => state.renameLayer);
  const setLayerTopic = useUiStore((state) => state.setLayerTopic);

  const topics = useSourceTopics();
  const navBaseMap = useNavBaseMapSnapshot();
  const scene = source.getSceneSnapshot();
  const demo = source.mode === 'mock' && !profile;
  const availableTopics = demo || sourceMatches ? topics : [];
  const fixedFrames = new Map<string, string>(preset.fixedFrames.map(({ id, label }) => [id, label]));
  const discoveredFrames = new Set<string>();
  if (demo || sourceMatches) {
    for (const frame of source.getLiveTfFrames?.() ?? []) {
      if (isDiscoveredName(frame, TF_FRAME_NAME_PATTERN)) discoveredFrames.add(frame);
    }
    for (const { parentFrame, childFrame } of scene.tfEdges) {
      if (isDiscoveredName(parentFrame, TF_FRAME_NAME_PATTERN)) discoveredFrames.add(parentFrame);
      if (isDiscoveredName(childFrame, TF_FRAME_NAME_PATTERN)) discoveredFrames.add(childFrame);
    }
    for (const { frameId } of availableTopics) {
      if (frameId && isDiscoveredName(frameId, TF_FRAME_NAME_PATTERN)) discoveredFrames.add(frameId);
    }
  }
  for (const frame of [...discoveredFrames].sort()) {
    if (!fixedFrames.has(frame)) fixedFrames.set(frame, frame);
  }
  const unknownFixedFrame = sourceMatches && source.getStatus() === 'connected' && !discoveredFrames.has(fixedFrame);

  function acceptsDisplayTopic(kind: LayerKind, { name, messageType }: TopicMeta) {
    if (sourceMatches && (source.liveProfile ?? 'a2w') === 'a2w' && name === A2W_TOPICS.scan
      && messageType.replace('/msg/', '/') === 'visualization_msgs/Marker') return kind === 'path';
    return acceptsLayerTopic(kind, messageType);
  }

  function discoveredTopics(kind: LayerKind) {
    return availableTopics.filter((topic) => topic.advertised !== false
      && isDiscoveredName(topic.name, ROS_TOPIC_NAME_PATTERN) && acceptsDisplayTopic(kind, topic));
  }

  function layerBinding(layer: LayerConfig): { ok: boolean; message: string; warning?: string } {
    if (demo) return evaluateLayerTopicBinding(layer, topics, scene.tfEdges, fixedFrame);
    if (!('topic' in layer)) return { ok: true, message: '' };
    if (!layer.topic) return { ok: false, message: '请选择话题' };
    const navKind = navLocalKind(layer.topic);
    if (navKind) {
      const entry = navBaseMap.map?.[navKind];
      if (navBaseMap.status === 'loading' && !entry) {
        return { ok: false, message: '正在解析本地地图…' };
      }
      if (!entry) {
        return {
          ok: false,
          message: navBaseMap.status === 'error' && navBaseMap.error ? navBaseMap.error : '未导入本地地图',
        };
      }
      if (sourceMatches && fixedFrame !== 'map' && !source.getLiveTransform?.(fixedFrame, 'map')) {
        return { ok: false, message: `变换不可用：map → ${fixedFrame}` };
      }
      return { ok: true, message: `${entry.fileName} · ${entry.cloud.pointCount.toLocaleString()} 点` };
    }
    if (!sourceMatches || !profile) {
      return { ok: false, message: profile ? `等待连接 ${profile.gateway}` : '通用预设使用演示数据' };
    }
    const meta = topics.find(({ name }) => name === layer.topic);
    if (meta?.messageType && !acceptsDisplayTopic(layer.kind, meta)) {
      return { ok: false, message: describeTopicMismatch(layer.kind, meta.messageType) };
    }
    if (!meta || meta.status !== 'active') {
      return { ok: false, message: meta?.note ?? `无数据：${layer.topic}` };
    }
    const grid = scene.occupancyGrids[layer.topic];
    if (layer.kind === 'markers') {
      const missingMarker = scene.markers?.[layer.topic]?.find((marker) =>
        !getPersistentSceneTransform(source, fixedFrame, marker));
      if (missingMarker) {
        return { ok: false, message: `标记变换不可用：${missingMarker.frameId} → ${fixedFrame}` };
      }
    } else if (grid) {
      if (!getPersistentSceneTransform(source, fixedFrame, grid)) {
        return { ok: false, message: `变换不可用：${grid.frameId} → ${fixedFrame}` };
      }
    } else {
      const cloud = scene.pointClouds[layer.topic];
      const frame = cloud?.frameId ?? scene.paths[layer.topic]?.frameId ?? meta.frameId;
      const movingFrames: readonly string[] = profile.movingFrames;
      const movingCloud = cloud && movingFrames.includes(cloud.frameId);
      const queryFrame = movingCloud ? profile.worldFrame : fixedFrame;
      if (frame && ((movingCloud && cloud.stampNs === undefined)
        || (frame !== queryFrame && !source.getLiveTransform?.(queryFrame, frame, movingCloud ? cloud.stampNs : undefined))
        || (queryFrame !== fixedFrame && !source.getLiveTransform?.(fixedFrame, queryFrame)))) {
        return { ok: false, message: `变换不可用：${frame} → ${fixedFrame}` };
      }
    }
    return { ok: true, warning: meta.warning, message: meta.note ?? (meta.hz > 0 ? `${meta.hz} Hz` : '已收到数据') };
  }

  function topicSetting(layer: Extract<LayerConfig, { topic: string }>) {
    const options = new Map<string, string>();
    const candidates = profile ? profile.topicChoices[layer.id] ?? [] : DEMO_LAYER_TOPICS[layer.kind];
    for (const topic of candidates) {
      const meta = availableTopics.find(({ name }) => name === topic);
      if (demo || !meta || acceptsDisplayTopic(layer.kind, meta)) options.set(topic, topic);
    }
    for (const { name } of discoveredTopics(layer.kind)) options.set(name, name);
    return (
      <EditableChoice label="话题来源" manualLabel="手动输入话题" value={layer.topic} choices={options}
        emptyLabel="选择或输入话题" maxLength={DISPLAY_CONFIG_LIMITS.nameLength}
        errorMessage="请输入以 / 开头的 ROS 话题，例如 /robot/points"
        onCommit={(value) => setLayerTopic(layer.id, value)} />
    );
  }

  function layerProperties(layer: LayerConfig, binding: ReturnType<typeof layerBinding>) {
    switch (layer.kind) {
      case 'robot_model':
        return (
          <>
            <div className="wb-kv-row">
              <span className="wb-hint">模型来源</span>
              <span className="wb-mono" style={{ fontSize: 10 }}>{layer.modelName}</span>
            </div>
            <LayerRange label="不透明度" format={formatOpacity} value={layer.opacity}
              bounds={LAYER_PROPERTY_BOUNDS.opacity} onChange={(opacity) => updateLayer(layer.id, { opacity })} />
          </>
        );

      case 'tf': {
        const frames = profile ? getTfDisplayFrames(layer, fixedFrame, sourceMatches ? scene.tfEdges : []) : [];
        return (
          <>
            <LayerRange label="坐标轴长度" value={layer.axisLength} format={(value) => `${value.toFixed(1)} m`}
              bounds={LAYER_PROPERTY_BOUNDS.axisLength} onChange={(axisLength) => updateLayer(layer.id, { axisLength })} />
            <LayerCheckbox label="显示坐标系名称标签" checked={layer.showLabels}
              onChange={(showLabels) => updateLayer(layer.id, { showLabels })} />
            {profile && layer.frameWhitelist && <div>
              <label className="wb-field-label" htmlFor={tfScopeId}>显示范围</label>
              <select id={tfScopeId} className="wb-select" value={layer.frameScope ?? 'auto'} onChange={(event) => {
                const scope = TF_FRAME_SCOPES.find(({ id }) => id === event.target.value);
                if (scope) updateLayer(layer.id, { frameScope: scope.id });
              }}>
                {TF_FRAME_SCOPES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
              </select>
            </div>}
            {profile && frames.length === 0 && (
              <span className="wb-hint">当前固定坐标系暂无可用的 TF 树</span>
            )}
            {frames.map((frame) => {
              const status = sourceMatches ? source.getLiveFrameStatus?.(fixedFrame, frame) ?? 'unpublished' : 'unpublished';
              const label = { online: '在线', unpublished: '未发布', unavailable: '变换不可用' }[status];
              return (
                <div className="wb-kv-row" key={frame}>
                  <span className="wb-mono">{frame}</span>
                  <span className="wb-badge" aria-label={`${frame} ${label}`}
                    data-tone={status === 'online' ? 'accent' : 'neutral'}>{label}</span>
                </div>
              );
            })}
          </>
        );
      }

      case 'pointcloud': {
        const navKind = navLocalKind(layer.topic);
        const cloud = navKind ? navBaseMap.map?.[navKind]?.cloud : scene.pointClouds[layer.topic];
        const slices = cloud?.slices;
        const sliceIndex = slices?.some(({ index }) => index === layer.sliceIndex) ? layer.sliceIndex : undefined;
        const colorMode = layer.colorMode ?? 'flat';
        return (
          <>
            {navKind ? <NavBaseMapFileSetting kind={navKind} /> : topicSetting(layer)}
            <LayerRange label="点尺寸" value={layer.pointSize} format={formatPixels} bounds={LAYER_PROPERTY_BOUNDS.pointSize}
              onChange={(pointSize) => updateLayer(layer.id, { pointSize })} />
            {profile && (
              <>
                <div>
                  <label className="wb-field-label" htmlFor="cloud-color-mode">点云着色</label>
                  <select id="cloud-color-mode" className="wb-select" value={colorMode}
                    onChange={(event) => updateLayer(layer.id, { colorMode: event.target.value as PointCloudLayerConfig['colorMode'] })}>
                    <option value="flat">纯色</option>
                    <option value="axis_z">高程</option>
                    {(colorMode === 'intensity' || cloud?.scalarKind === 'intensity') && <option value="intensity">反射强度</option>}
                    {(colorMode === 'traversability' || cloud?.scalarKind === 'cost') && <option value="traversability">通行代价</option>}
                  </select>
                </div>
                {layer.decaySec !== undefined && layer.topic === profile.accumulationTopic && (
                  <div>
                    <label className="wb-field-label" htmlFor="cloud-decay">建图预览</label>
                    <select id="cloud-decay" className="wb-select" value={layer.decaySec}
                      onChange={(event) => updateLayer(layer.id, { decaySec: Number(event.target.value) })}>
                      {profile.decayOptions.map((seconds) => (
                        <option key={seconds} value={seconds}>{seconds ? `最近 ${seconds} 秒` : '实时单帧'}</option>
                      ))}
                    </select>
                  </div>
                )}
                {slices && slices.length > 0 && (
                  <div>
                    <label className="wb-field-label" htmlFor="map-slice">层析切片</label>
                    <select id="map-slice" className="wb-select" value={sliceIndex ?? ''}
                      onChange={(event) => updateLayer(layer.id, {
                        sliceIndex: event.target.value === '' ? undefined : Number(event.target.value),
                      })}>
                      <option value="">全部切片</option>
                      {slices.map(({ index, heightRange }) => (
                        <option key={index} value={index}>
                          {index + 1} · {heightRange[0].toFixed(2)}～{heightRange[1].toFixed(2)} m
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </>
            )}
            {(!profile || colorMode === 'flat') && (
              <div className="wb-kv-row">
                <span className="wb-hint">颜色预设</span>
                <div style={{ display: 'flex', gap: 5 }}>
                  {POINT_CLOUD_COLOR_PRESETS.map((preset) => (
                    <button key={preset.value} type="button" title={preset.label} aria-label={`点云颜色 ${preset.label}`}
                      aria-pressed={layer.color === preset.value} onClick={() => updateLayer(layer.id, { color: preset.value })}
                      style={{
                        width: 18, height: 16, borderRadius: 3, background: preset.value, cursor: 'pointer',
                        border: layer.color === preset.value ? '2px solid var(--color-text)' : '1px solid var(--color-border)',
                      }} />
                  ))}
                </div>
              </div>
            )}
            <LayerRange label="不透明度" format={formatOpacity} value={layer.opacity}
              bounds={LAYER_PROPERTY_BOUNDS.opacity} onChange={(opacity) => updateLayer(layer.id, { opacity })} />
            <div className={binding.ok ? 'wb-hint' : 'wb-error'}>{binding.message}</div>
          </>
        );
      }

      case 'occupancy_map':
      case 'costmap':
      case 'markers':
        return (
          <>
            {topicSetting(layer)}
            <LayerRange label="不透明度" format={formatOpacity} value={layer.opacity}
              bounds={LAYER_PROPERTY_BOUNDS.opacity} onChange={(opacity) => updateLayer(layer.id, { opacity })} />
            <div className={binding.ok ? 'wb-hint' : 'wb-error'}>{binding.message}</div>
          </>
        );

      case 'path':
        return (
          <>
            {topicSetting(layer)}
            <LayerRange label="路径线宽" value={layer.lineWidth} format={formatPixels}
              bounds={LAYER_PROPERTY_BOUNDS.lineWidth} onChange={(lineWidth) => updateLayer(layer.id, { lineWidth })} />
            {profile ? (
              <label className="wb-kv-row">
                <span className="wb-hint">路径颜色</span>
                <input type="color" value={layer.color ?? SCENE_THEME.globalPath}
                  onChange={(event) => updateLayer(layer.id, { color: event.target.value })} />
              </label>
            ) : (
              <LayerCheckbox label="同时显示局部路径（虚线）" checked={layer.showLocalPath}
                onChange={(showLocalPath) => updateLayer(layer.id, { showLocalPath })} />
            )}
            <div className={binding.ok ? 'wb-hint' : 'wb-error'}>{binding.message}</div>
          </>
        );

      case 'image_projection':
        return (
          <>
            <span className="wb-badge" data-tone="warning">仅用于带标定的 3D 空间投影</span>
            <div className="wb-hint">{PHASE_NOTICES.imageLayerNotice}</div>
          </>
        );
    }
  }

  const filteredLayers = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term ? layers.filter((layer) => layer.label.toLowerCase().includes(term)
      || ('topic' in layer && layer.topic.toLowerCase().includes(term))) : layers;
  }, [layers, query]);
  const visibleCount = layers.filter(({ visible }) => visible).length;
  const body = (
    <div className="wb-panel-body">
      <div>
        <label className="wb-field-label" htmlFor="layer-preset">配置预设</label>
        <select id="layer-preset" className="wb-select" value={presetId} onChange={(event) => {
          const id = event.target.value;
          if (isPresetId(id)) setPresetId(id);
        }}>
          {PRESET_IDS.filter((id) => id !== 'default' || source.mode !== 'live' || presetId === 'default')
            .map((id) => <option key={id} value={id}>{WORKBENCH_PRESETS[id].label}</option>)}
        </select>
      </div>
      <DisplayConfigActions key={`config-${presetId}`} />
      {presetId === 'a2w_navigation' && sourceMatches && source.reloadMap && (
        <button type="button" className="wb-btn wb-btn-sm" onClick={() => source.reloadMap?.()}>刷新离线地图</button>
      )}
      <EditableChoice key={`frame-${presetId}`} label="固定坐标系" manualLabel="手动输入坐标系" value={fixedFrame} choices={fixedFrames}
        maxLength={DISPLAY_CONFIG_LIMITS.nameLength} errorMessage="请输入有效的 TF 坐标系，例如 robot/map"
        onCommit={setFixedFrame} />
      {unknownFixedFrame && <div className="wb-error" role="status">尚未收到坐标系 {fixedFrame}</div>}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <select className="wb-select" style={{ minWidth: 0 }} value={kindToAdd} aria-label="图层类型"
          onChange={(event) => setKindToAdd(event.target.value as AddableLayerKind)}>
          {Object.entries(LAYER_ADD_OPTIONS).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
        </select>
        <button type="button" className="wb-btn wb-btn-sm" style={{ flexShrink: 0 }}
          disabled={layers.length >= DISPLAY_CONFIG_LIMITS.layerCount}
          onClick={() => {
            addLayer(kindToAdd, discoveredTopics(kindToAdd)[0]?.name);
            setQuery('');
          }}>
          <Plus size={13} aria-hidden="true" /> 添加图层
        </button>
      </div>
      <div style={{ position: 'relative' }}>
        <Search size={13} color="var(--color-muted)" aria-hidden="true"
          style={{ position: 'absolute', left: 9, top: 9, pointerEvents: 'none' }} />
        <input type="search" className="wb-input" style={{ paddingLeft: 28, height: 30 }}
          placeholder="搜索图层或话题" aria-label="搜索图层或话题" value={query}
          onChange={(event) => setQuery(event.target.value)} />
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {filteredLayers.map((layer) => {
          const Icon = LAYER_ICONS[layer.kind];
          const isSelected = selectedLayerId === layer.id;
          const binding = layerBinding(layer);
          const navKind = 'topic' in layer ? navLocalKind(layer.topic) : null;
          const subtitle = layer.kind === 'robot_model' ? profile ? '未接入 URDF' : 'demo_rover'
            : layer.kind === 'tf' ? '/tf · /tf_static'
            : layer.kind === 'image_projection' ? '未标定'
            : navKind ? (navBaseMap.map?.[navKind]?.fileName ?? '未导入本地文件')
            : layer.topic || '未绑定话题';
          return (
            <div key={layer.id} className="wb-layer-item" data-selected={isSelected}>
              <div className="wb-layer-row">
                <input type="checkbox" aria-label={`切换图层 ${layer.label} 显隐`} checked={layer.visible}
                  disabled={(Boolean(profile) && layer.kind === 'robot_model') || (layer.kind === 'image_projection' && !layer.calibrated)}
                  onChange={() => toggleLayerVisibility(layer.id)} />
                <button type="button" aria-expanded={isSelected}
                  style={{
                    display: 'flex', alignItems: 'center', textAlign: 'left', flex: 1, minWidth: 0, gap: 8,
                    color: 'inherit', font: 'inherit', border: 0, background: 'transparent', padding: 0, cursor: 'pointer',
                  }}
                  onClick={() => setSelectedLayerId(isSelected ? '' : layer.id)}>
                  <Icon size={15} color={isSelected ? 'var(--color-accent)' : 'var(--color-secondary)'}
                    style={{ flexShrink: 0 }} aria-hidden="true" />
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ fontSize: 11.5, fontWeight: 500, display: 'flex', alignItems: 'center', gap: 5 }}>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{layer.label}</span>
                      {layer.visible && binding.warning && (
                        <span className="wb-badge" data-tone="warning" title={binding.warning}
                          aria-label={binding.warning}>地图不一致</span>
                      )}
                      {!binding.ok && layer.visible && (
                        <AlertCircle size={12} color="var(--color-danger-ink)" aria-label={binding.message} />
                      )}
                    </span>
                    <span className="wb-mono wb-hint"
                      style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {subtitle}
                    </span>
                  </span>
                  {isSelected
                    ? <ChevronDown size={13} color="var(--color-muted)" aria-hidden="true" />
                    : <ChevronRight size={13} color="var(--color-muted)" aria-hidden="true" />}
                </button>
              </div>
              {isSelected && (
                <div className="wb-layer-props">
                  <TextSetting label="图层名称" value={layer.label} maxLength={DISPLAY_CONFIG_LIMITS.labelLength}
                    errorMessage="请输入图层名称" onCommit={(name) => renameLayer(layer.id, name)} />
                  {layerProperties(layer, binding)}
                  <button type="button" className="wb-btn wb-btn-sm" aria-label={`移除图层 ${layer.label}`}
                    onClick={() => removeLayer(layer.id)}>
                    <Trash2 size={13} aria-hidden="true" /> 移除图层
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div style={{ marginTop: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div className="wb-kv-row">
          <span className="wb-hint">{layers.length} 个图层</span>
          <span className="wb-badge">{visibleCount} 个可见</span>
        </div>
        {!profile && layers.some(({ kind }) => kind === 'image_projection') && (
          <div className="wb-card" style={{ display: 'flex', gap: 7, alignItems: 'flex-start' }}>
            <Info size={14} color="var(--color-accent)" style={{ flexShrink: 0, marginTop: 1 }} />
            <div className="wb-hint">图像图层仅做 3D 标定投影；普通实时画面请在场景右下角“视频画中画”中查看。</div>
          </div>
        )}
      </div>
    </div>
  );
  if (embeddedInTab) return body;
  return (
    <section className="wb-panel" aria-label="显示图层栏">
      <div className="wb-panel-header">
        <span className="wb-panel-title"><Layers size={16} color="var(--color-accent)" />显示图层</span>
        <span className="wb-badge">{visibleCount}/{layers.length}</span>
      </div>
      {body}
    </section>
  );
}

function LayerCheckbox({ label, checked, onChange }:
  { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10.5, cursor: 'pointer' }}>
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      {label}
    </label>
  );
}
