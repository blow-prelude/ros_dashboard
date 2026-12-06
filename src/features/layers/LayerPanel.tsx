import { useMemo, useState } from 'react';
import {
  AlertCircle,
  Box,
  ChevronDown,
  ChevronRight,
  Cloud,
  Compass,
  Image as ImageIcon,
  Info,
  Layers,
  Map as MapIcon,
  Route,
  Search,
} from 'lucide-react';
import { useUiStore, type LocalMapLayer } from '@/app/uiStore';
import { LOCAL_MAP_LAYERS } from '@/config/localMapViewConfig';
import { PHASE_NOTICES } from '@/config/workbenchConfig';
import type { FixedFrameId, LayerConfig, LayerKind, PointCloudLayerConfig } from '@/data/contracts';
import { useDataSource, useLocalMapSnapshot, useSourceTopics } from '@/data/useDataSource';
import { isPresetId, LIVE_PROFILES, PRESET_IDS, WORKBENCH_PRESETS } from '@/config/presetRegistry';
import {
  evaluateLayerTopicBinding,
  LAYER_PROPERTY_BOUNDS,
  LAYER_TOPIC_SPECS,
  POINT_CLOUD_COLOR_PRESETS,
} from '@/features/layers/layerConfig';

const LAYER_ICONS: Record<LayerKind, typeof Box> = {
  robot_model: Box,
  tf: Compass,
  pointcloud: Cloud,
  occupancy_map: MapIcon,
  costmap: MapIcon,
  path: Route,
  image_projection: ImageIcon,
};

interface LayerPanelProps {
  /** When true (1440px laptop mode), renders inside the merged left column without duplicate header */
  embeddedInTab?: boolean;
}

export function LayerPanel({ embeddedInTab = false }: LayerPanelProps) {
  const localMapOpen = useUiStore((s) => s.sceneView === 'local_map');
  return localMapOpen ? <LocalMapLayers embeddedInTab={embeddedInTab} /> : <SceneLayers embeddedInTab={embeddedInTab} />;
}

function LocalMapLayers({ embeddedInTab }: LayerPanelProps) {
  const { map } = useLocalMapSnapshot();
  const layers = useUiStore((s) => s.localMapLayers);
  const toggle = useUiStore((s) => s.toggleLocalMapLayer);
  const content = (
    <div className="wb-panel-body">
      {map && (Object.keys(LOCAL_MAP_LAYERS) as LocalMapLayer[]).map((name) => {
        const cloud = map[name];
        if (!cloud) return null;
        const { label } = LOCAL_MAP_LAYERS[name];
        return (
          <label key={name} className="wb-layer-item wb-layer-row">
            <input type="checkbox" aria-label={`切换图层 ${label} 显隐`} checked={layers[name]}
              onChange={() => toggle(name)} />
            <Cloud size={15} aria-hidden="true" />
            <span>{label} <span className="wb-hint">{cloud.pointCount.toLocaleString()} 点</span></span>
          </label>
        );
      })}
    </div>
  );
  if (embeddedInTab) return content;
  return <section className="wb-panel" aria-label="本地地图图层栏">
    <div className="wb-panel-header"><span className="wb-panel-title">本地地图图层</span></div>
    {content}
  </section>;
}

function SceneLayers({ embeddedInTab }: LayerPanelProps) {
  const source = useDataSource();
  const [query, setQuery] = useState('');

  const presetId = useUiStore((s) => s.presetId);
  const setPresetId = useUiStore((s) => s.setPresetId);
  const preset = WORKBENCH_PRESETS[presetId];
  const liveProfile = preset.liveProfile;
  const profile = liveProfile ? LIVE_PROFILES[liveProfile] : null;
  const sourceMatches = source.mode === 'live' && liveProfile === (source.liveProfile ?? 'a2w');
  const fixedFrame = useUiStore((s) => s.fixedFrame);
  const layers = useUiStore((s) => s.layers);
  const selectedLayerId = useUiStore((s) => s.selectedLayerId);
  const setFixedFrame = useUiStore((s) => s.setFixedFrame);
  const setSelectedLayerId = useUiStore((s) => s.setSelectedLayerId);
  const toggleLayerVisibility = useUiStore((s) => s.toggleLayerVisibility);
  const updateLayer = useUiStore((s) => s.updateLayer);

  const topics = useSourceTopics();
  const scene = source.getSceneSnapshot();
  const demo = source.mode === 'mock' && !profile;

  const layerBinding = (layer: LayerConfig): { ok: boolean; message: string; warning?: string } => {
    if (demo) return evaluateLayerTopicBinding(layer, topics, scene.tfEdges, fixedFrame);
    if (layer.kind === 'tf' || !('topic' in layer)) return { ok: true, message: '' };
    if (!sourceMatches || !profile) {
      return { ok: false, message: profile ? `等待连接 ${profile.gateway}` : '通用预设使用演示数据' };
    }
    const meta = topics.find(({ name }) => name === layer.topic);
    if (!meta || meta.status !== 'active') {
      return { ok: false, message: meta?.note ?? `无数据：${layer.topic}` };
    }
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
    return {
      ok: true, warning: meta.warning, message: meta.note ?? (meta.hz > 0 ? `${meta.hz} Hz` : '已收到数据'),
    };
  };

  const filteredLayers = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return layers;
    return layers.filter((layer) => {
      const topic = 'topic' in layer ? layer.topic : '';
      return layer.label.toLowerCase().includes(q) || topic.toLowerCase().includes(q);
    });
  }, [layers, query]);

  const visibleCount = layers.filter((l) => l.visible).length;

  const renderLayerProperties = (layer: LayerConfig) => {
    const binding = layerBinding(layer);
    const topicChoices = profile && 'topic' in layer
      ? profile.topicChoices[layer.id] ?? [layer.topic]
      : LAYER_TOPIC_SPECS[layer.kind].candidateTopics;

    switch (layer.kind) {
      case 'robot_model':
        return (
          <>
            <div className="wb-kv-row">
              <span className="wb-hint">模型来源</span>
              <span className="wb-mono" style={{ fontSize: 10 }}>
                {layer.modelName}
              </span>
            </div>
            <div>
              <div className="wb-kv-row">
                <span className="wb-hint">不透明度</span>
                <span className="wb-mono">{Math.round(layer.opacity * 100)}%</span>
              </div>
              <input
                type="range"
                className="wb-range"
                min={LAYER_PROPERTY_BOUNDS.opacity.min}
                max={LAYER_PROPERTY_BOUNDS.opacity.max}
                step={LAYER_PROPERTY_BOUNDS.opacity.step}
                value={layer.opacity}
                onChange={(e) => updateLayer(layer.id, { opacity: Number(e.target.value) })}
              />
            </div>
          </>
        );

      case 'tf':
        return (
          <>
            <div>
              <div className="wb-kv-row">
                <span className="wb-hint">坐标轴长度</span>
                <span className="wb-mono">{layer.axisLength.toFixed(1)} m</span>
              </div>
              <input
                type="range"
                className="wb-range"
                min={LAYER_PROPERTY_BOUNDS.axisLength.min}
                max={LAYER_PROPERTY_BOUNDS.axisLength.max}
                step={LAYER_PROPERTY_BOUNDS.axisLength.step}
                value={layer.axisLength}
                onChange={(e) => updateLayer(layer.id, { axisLength: Number(e.target.value) })}
              />
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10.5, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={layer.showLabels}
                onChange={(e) => updateLayer(layer.id, { showLabels: e.target.checked })}
              />
              显示坐标系名称标签
            </label>
            {profile && layer.frameWhitelist?.map((frame) => {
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

      case 'pointcloud': {
        const cloud = scene.pointClouds[layer.topic];
        const slices = cloud?.slices;
        const sliceIndex = slices?.some(({ index }) => index === layer.sliceIndex) ? layer.sliceIndex : undefined;
        return (
          <>
            <div>
              <label className="wb-field-label" htmlFor="pc-topic-select">
                话题来源
              </label>
              <select
                id="pc-topic-select"
                className="wb-select wb-mono"
                value={layer.topic}
                onChange={(e) => updateLayer(layer.id, { topic: e.target.value })}
              >
                {topicChoices.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <div className="wb-kv-row">
                <span className="wb-hint">点尺寸</span>
                <span className="wb-mono">{layer.pointSize.toFixed(1)} px</span>
              </div>
              <input
                type="range"
                className="wb-range"
                min={LAYER_PROPERTY_BOUNDS.pointSize.min}
                max={LAYER_PROPERTY_BOUNDS.pointSize.max}
                step={LAYER_PROPERTY_BOUNDS.pointSize.step}
                value={layer.pointSize}
                onChange={(e) => updateLayer(layer.id, { pointSize: Number(e.target.value) })}
              />
            </div>
            {profile && (
              <>
                <label className="wb-field-label" htmlFor="cloud-color-mode">点云着色</label>
                <select
                  id="cloud-color-mode" className="wb-select" value={layer.colorMode ?? 'flat'}
                  onChange={(event) => updateLayer(layer.id, { colorMode: event.target.value as PointCloudLayerConfig['colorMode'] })}
                >
                  <option value="flat">纯色</option>
                  <option value="axis_z">高程</option>
                  {(layer.colorMode === 'intensity' || cloud?.scalarKind === 'intensity') && (
                    <option value="intensity">反射强度</option>
                  )}
                  {(layer.id === 'a2w_tomogram' || cloud?.scalarKind === 'cost') && (
                    <option value="traversability">通行代价</option>
                  )}
                </select>
                {layer.decaySec !== undefined && layer.topic === profile.accumulationTopic && (
                  <>
                    <label className="wb-field-label" htmlFor="cloud-decay">建图预览</label>
                    <select id="cloud-decay" className="wb-select" value={layer.decaySec}
                      onChange={(event) => updateLayer(layer.id, { decaySec: Number(event.target.value) })}>
                      {profile.decayOptions.map((seconds) => (
                        <option key={seconds} value={seconds}>{seconds ? `最近 ${seconds} 秒` : '实时单帧'}</option>
                      ))}
                    </select>
                  </>
                )}
                {slices && slices.length > 0 && (
                  <>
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
                  </>
                )}
              </>
            )}
            {(!profile || layer.colorMode === 'flat') && <div>
              <div className="wb-kv-row">
                <span className="wb-hint">颜色预设</span>
                <div style={{ display: 'flex', gap: 5 }}>
                  {POINT_CLOUD_COLOR_PRESETS.map((preset) => (
                    <button
                      key={preset.value}
                      type="button"
                      title={preset.label}
                      aria-label={`点云颜色 ${preset.label}`}
                      onClick={() => updateLayer(layer.id, { color: preset.value })}
                      style={{
                        width: 18,
                        height: 16,
                        borderRadius: 3,
                        border:
                          layer.color === preset.value
                            ? '2px solid var(--color-text)'
                            : '1px solid var(--color-border)',
                        background: preset.value,
                        cursor: 'pointer',
                      }}
                    />
                  ))}
                </div>
              </div>
            </div>}
            <div>
              <div className="wb-kv-row">
                <span className="wb-hint">不透明度</span>
                <span className="wb-mono">{Math.round(layer.opacity * 100)}%</span>
              </div>
              <input
                type="range"
                className="wb-range"
                min={LAYER_PROPERTY_BOUNDS.opacity.min}
                max={LAYER_PROPERTY_BOUNDS.opacity.max}
                step={LAYER_PROPERTY_BOUNDS.opacity.step}
                value={layer.opacity}
                onChange={(e) => updateLayer(layer.id, { opacity: Number(e.target.value) })}
              />
            </div>
            <div className={binding.ok ? 'wb-hint' : 'wb-error'}>{binding.message}</div>
          </>
        );

      }

      case 'occupancy_map':
      case 'costmap':
        return (
          <>
            <div>
              <label className="wb-field-label" htmlFor={`topic-${layer.id}`}>
                话题来源
              </label>
              <select
                id={`topic-${layer.id}`}
                className="wb-select wb-mono"
                value={layer.topic}
                onChange={(e) => updateLayer(layer.id, { topic: e.target.value })}
              >
                {topicChoices.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <div className="wb-kv-row">
                <span className="wb-hint">不透明度</span>
                <span className="wb-mono">{Math.round(layer.opacity * 100)}%</span>
              </div>
              <input
                type="range"
                className="wb-range"
                min={LAYER_PROPERTY_BOUNDS.opacity.min}
                max={LAYER_PROPERTY_BOUNDS.opacity.max}
                step={LAYER_PROPERTY_BOUNDS.opacity.step}
                value={layer.opacity}
                onChange={(e) => updateLayer(layer.id, { opacity: Number(e.target.value) })}
              />
            </div>
            <div className={binding.ok ? 'wb-hint' : 'wb-error'}>{binding.message}</div>
          </>
        );

      case 'path':
        return (
          <>
            <div>
              <label className="wb-field-label" htmlFor="path-topic-select">
                {profile ? '路径来源' : '全局路径话题'}
              </label>
              <select
                id="path-topic-select"
                className="wb-select wb-mono"
                value={layer.topic}
                onChange={(e) => updateLayer(layer.id, { topic: e.target.value })}
              >
                {topicChoices.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <div className="wb-kv-row">
                <span className="wb-hint">路径线宽</span>
                <span className="wb-mono">{layer.lineWidth.toFixed(1)} px</span>
              </div>
              <input
                type="range"
                className="wb-range"
                min={LAYER_PROPERTY_BOUNDS.lineWidth.min}
                max={LAYER_PROPERTY_BOUNDS.lineWidth.max}
                step={LAYER_PROPERTY_BOUNDS.lineWidth.step}
                value={layer.lineWidth}
                onChange={(e) => updateLayer(layer.id, { lineWidth: Number(e.target.value) })}
              />
            </div>
            {!profile && <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10.5, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={layer.showLocalPath}
                onChange={(e) => updateLayer(layer.id, { showLocalPath: e.target.checked })}
              />
              同时显示局部路径（虚线）
            </label>}
            <div className={binding.ok ? 'wb-hint' : 'wb-error'}>{binding.message}</div>
          </>
        );

      case 'image_projection':
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span className="wb-badge" data-tone="warning">
              仅用于带标定的 3D 空间投影
            </span>
            <div className="wb-hint">{PHASE_NOTICES.imageLayerNotice}</div>
            <div className="wb-error">{binding.message}</div>
          </div>
        );
    }
  };

  const content = (
    <div className="wb-panel-body">
      <div>
        <label className="wb-field-label" htmlFor="layer-preset">配置预设</label>
        <select id="layer-preset" className="wb-select" value={presetId}
          onChange={(event) => {
            const id = event.target.value;
            if (isPresetId(id)) setPresetId(id);
          }}>
          {PRESET_IDS.filter((id) => id !== 'default' || source.mode !== 'live' || presetId === 'default')
            .map((id) => <option key={id} value={id}>{WORKBENCH_PRESETS[id].label}</option>)}
        </select>
      </div>
      {presetId === 'a2w_navigation' && sourceMatches && source.reloadMap && (
        <button type="button" className="wb-btn wb-btn-sm" onClick={() => source.reloadMap?.()}>刷新离线地图</button>
      )}
      {/* Search box */}
      <div style={{ position: 'relative' }}>
        <Search
          size={13}
          color="var(--color-muted)"
          style={{ position: 'absolute', left: 9, top: 9, pointerEvents: 'none' }}
        />
        <input
          type="text"
          className="wb-input"
          style={{ paddingLeft: 28, height: 30 }}
          placeholder="搜索图层或话题"
          aria-label="搜索图层或话题"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      {/* Fixed Frame */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <label htmlFor="fixed-frame-select" style={{ fontSize: 11, color: 'var(--color-secondary)' }}>
          固定坐标系
        </label>
        <select
          id="fixed-frame-select"
          className="wb-select wb-mono"
          style={{ width: 108, height: 28 }}
          value={fixedFrame}
          onChange={(e) => setFixedFrame(e.target.value as FixedFrameId)}
        >
          {preset.fixedFrames.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>

      {/* Layer list */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {filteredLayers.map((layer) => {
          const Icon = LAYER_ICONS[layer.kind];
          const isSelected = selectedLayerId === layer.id;
          const binding = layerBinding(layer);
          const subtitle =
            layer.kind === 'robot_model'
              ? profile ? '未接入 URDF' : 'demo_rover'
              : layer.kind === 'tf'
                ? '/tf · /tf_static'
                : layer.kind === 'image_projection'
                  ? '未标定 · 默认关闭'
                  : layer.topic;

          return (
            <div key={layer.id} className="wb-layer-item" data-selected={isSelected}>
              <div
                className="wb-layer-row"
                onClick={() => setSelectedLayerId(isSelected ? '' : layer.id)}
              >
                <input
                  type="checkbox"
                  aria-label={`切换图层 ${layer.label} 显隐`}
                  checked={layer.visible}
                  disabled={(Boolean(profile) && layer.kind === 'robot_model') || (layer.kind === 'image_projection' && !layer.calibrated)}
                  onClick={(e) => e.stopPropagation()}
                  onChange={() => toggleLayerVisibility(layer.id)}
                />
                <Icon
                  size={15}
                  color={isSelected ? 'var(--color-accent)' : layer.visible ? 'var(--color-secondary)' : 'var(--color-dim)'}
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 11.5, fontWeight: 500, display: 'flex', alignItems: 'center', gap: 5 }}>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {layer.label}
                    </span>
                    {layer.visible && binding.warning && (
                      <span className="wb-badge" data-tone="warning" title={binding.warning}
                        aria-label={binding.warning}>地图不一致</span>
                    )}
                    {!binding.ok && layer.visible && (
                      <AlertCircle size={12} color="var(--color-danger-ink)" aria-label={binding.message} />
                    )}
                  </div>
                  <div
                    className="wb-mono wb-hint"
                    style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                  >
                    {subtitle}
                  </div>
                </div>
                {layer.kind === 'image_projection' ? (
                  <span className="wb-badge" style={{ height: 18, padding: '0 5px', fontSize: 9 }}>
                    仅标定
                  </span>
                ) : isSelected ? (
                  <ChevronDown size={13} color="var(--color-muted)" />
                ) : (
                  <ChevronRight size={13} color="var(--color-muted)" />
                )}
              </div>

              {isSelected && <div className="wb-layer-props">{renderLayerProperties(layer)}</div>}
            </div>
          );
        })}
      </div>

      {/* Footer note */}
      <div style={{ marginTop: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div className="wb-kv-row">
          <span className="wb-hint">{layers.length} 个图层</span>
          <span className="wb-badge">{visibleCount} 个可见</span>
        </div>
        {!profile && <div className="wb-card" style={{ display: 'flex', gap: 7, alignItems: 'flex-start' }}>
          <Info size={14} color="var(--color-accent)" style={{ flexShrink: 0, marginTop: 1 }} />
          <div className="wb-hint">
            图像图层仅做 3D 标定投影；普通实时画面请在场景右下角“视频画中画”中查看。
          </div>
        </div>}
      </div>
    </div>
  );

  if (embeddedInTab) return content;

  return (
    <section className="wb-panel" aria-label="显示图层栏">
      <div className="wb-panel-header">
        <span className="wb-panel-title">
          <Layers size={16} color="var(--color-accent)" />
          显示图层
        </span>
        <span className="wb-badge">{visibleCount}/{layers.length}</span>
      </div>
      {content}
    </section>
  );
}
