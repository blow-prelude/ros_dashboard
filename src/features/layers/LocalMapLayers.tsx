import { ChevronDown, ChevronRight, Cloud } from 'lucide-react';
import { useUiStore } from '@/app/uiStore';
import { LAYER_PROPERTY_BOUNDS } from '@/config/displayConfig';
import { LOCAL_MAP_LAYER_IDS } from '@/config/localMapViewConfig';
import { SCENE_THEME } from '@/config/themeConfig';
import type { PointCloudData } from '@/data/contracts';
import { useLocalMapSnapshot, type LocalMapLayer } from '@/data/useDataSource';
import { LayerRange } from './SceneLayerSettings';
import { formatOpacity, formatPixels } from './layerFormatting';

const COLOR_MODES = [
  { value: 'flat', label: '纯色' },
  { value: 'axis_z', label: '高程' },
  { value: 'intensity', label: '反射强度', scalarKind: 'intensity' },
  { value: 'traversability', label: '通行代价', scalarKind: 'cost' },
] as const;

function LocalMapLayerSettings({ id, cloud, lowZ, highZ }:
  { id: LocalMapLayer; cloud: PointCloudData; lowZ: number; highZ: number }) {
  const layer = useUiStore((s) => s.localMapLayers[id]);
  const update = useUiStore((s) => s.updateLocalMapLayer);
  const modes = COLOR_MODES.filter((mode) => !('scalarKind' in mode) || cloud.scalarKind === mode.scalarKind);
  const { slices } = cloud;

  return (
    <div className="wb-layer-props" role="group" aria-label={`${layer.label}设置`}>
      <LayerRange label="点尺寸" value={layer.pointSize} format={formatPixels} bounds={LAYER_PROPERTY_BOUNDS.pointSize}
        onChange={(pointSize) => update(id, { pointSize })} />
      <LayerRange label="不透明度" value={layer.opacity} format={formatOpacity} bounds={LAYER_PROPERTY_BOUNDS.opacity}
        onChange={(opacity) => update(id, { opacity })} />
      <label>
        <span className="wb-field-label">点云着色</span>
        <select className="wb-select" value={layer.colorMode} onChange={({ currentTarget }) => {
          const mode = modes.find(({ value }) => value === currentTarget.value);
          if (mode) update(id, { colorMode: mode.value });
        }}>
          {modes.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      {layer.colorMode === 'flat' && (
        <label className="wb-kv-row">
          <span className="wb-hint">点云颜色</span>
          <input type="color" value={layer.color} onChange={(event) => update(id, { color: event.target.value })} />
        </label>
      )}
      {layer.colorMode === 'axis_z' && (
        <div role="group" aria-label="高程色标">
          <div className="wb-local-height-scale" style={{
            background: lowZ === highZ ? SCENE_THEME.cloudHeight[0]
              : `linear-gradient(90deg, ${SCENE_THEME.cloudHeight.join(', ')})`,
          }} />
          <div className="wb-kv-row wb-mono wb-hint">
            <span>{lowZ.toFixed(2)} m</span>
            {lowZ !== highZ && <span>{highZ.toFixed(2)} m</span>}
          </div>
        </div>
      )}
      {slices && (
        <label>
          <span className="wb-field-label">层析切片</span>
          <select className="wb-select" value={layer.sliceIndex ?? ''} onChange={({ currentTarget }) => {
            const slice = slices.find(({ index }) => String(index) === currentTarget.value);
            update(id, { sliceIndex: slice?.index });
          }}>
            <option value="">全部切片</option>
            {slices.map(({ index, heightRange }) => (
              <option key={index} value={index}>
                {index + 1} · {heightRange[0].toFixed(2)}～{heightRange[1].toFixed(2)} m
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}

export function LocalMapLayers({ embeddedInTab }: { embeddedInTab: boolean }) {
  const { map } = useLocalMapSnapshot();
  const layers = useUiStore((s) => s.localMapLayers);
  const selected = useUiStore((s) => s.selectedLocalMapLayer);
  const select = useUiStore((s) => s.setSelectedLocalMapLayer);
  const update = useUiStore((s) => s.updateLocalMapLayer);
  const content = (
    <div className="wb-panel-body wb-local-map-layers">
      {map && LOCAL_MAP_LAYER_IDS.map((id) => {
        const file = map[id];
        if (!file) return null;
        const { cloud, fileName } = file;
        const { label, visible } = layers[id];
        const expanded = selected === id;
        const Chevron = expanded ? ChevronDown : ChevronRight;
        return (
          <div key={id} className="wb-layer-item" data-selected={expanded}>
            <div className="wb-layer-row">
              <input type="checkbox" aria-label={`切换图层 ${label} 显隐`} checked={visible}
                onChange={(event) => update(id, { visible: event.target.checked })} />
              <button type="button" className="wb-local-map-layer-button" aria-expanded={expanded}
                aria-label={`${label}设置`} onClick={() => select(expanded ? null : id)}>
                <Cloud size={15} aria-hidden="true" />
                <span>
                  <span>{label} <span className="wb-hint">{cloud.pointCount.toLocaleString()} 点</span></span>
                  <span title={fileName} className="wb-mono wb-hint">{fileName}</span>
                </span>
                <Chevron size={13} aria-hidden="true" />
              </button>
            </div>
            {expanded && <LocalMapLayerSettings id={id} cloud={cloud} lowZ={map.bounds.min[2]} highZ={map.bounds.max[2]} />}
          </div>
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
