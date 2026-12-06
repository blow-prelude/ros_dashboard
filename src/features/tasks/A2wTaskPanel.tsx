import { useCallback, useSyncExternalStore } from 'react';
import * as Switch from '@radix-ui/react-switch';
import { PanelRightClose, RefreshCw, Route } from 'lucide-react';
import { useUiStore } from '@/app/uiStore';
import {
  A2W_PLANNER_SERVERS, type PlannerOverlayStatus, type PlannerServerId,
} from '@/config/a2wPlannerConfig';
import { A2W_LIVE_CONFIG, A2W_TOPICS } from '@/config/unitreeA2wConfig';
import type { RosParamScalar } from '@/data/contracts';
import { useDataSource } from '@/data/useDataSource';

export interface PlannerInspectorActions {
  onPlannerSelection: (id: PlannerServerId, selected: boolean) => void;
  onPlannerRefresh: (id: PlannerServerId) => void;
}

const SERVER_NAMES = { pct: 'PCT Planner', scan: 'SCAN Planner' } as const;
const OVERLAY_STATUS: Record<PlannerOverlayStatus, string> = {
  missing_tf: '缺少 TF',
  missing_path: '等待路径',
  missing_params: '缺少参数',
  disabled: '模型停用',
};
const NODE_STATUS = { not_ready: '节点未就绪', timeout: '读取超时', error: '查询失败' } as const;

function formatParameter(value: RosParamScalar) {
  return typeof value === 'boolean' ? (value ? '是' : '否') : String(value);
}

function PlannerCard({ id, connected, onPlannerSelection, onPlannerRefresh }:
  PlannerInspectorActions & { id: PlannerServerId; connected: boolean }) {
  const { selected, draw, visible, loading, result, error } = useUiStore((s) => s.plannerInspector[id]);
  const statuses = useUiStore((s) => s.plannerOverlayStatuses);
  const update = useUiStore((s) => s.updatePlannerInspector);
  const spec = A2W_PLANNER_SERVERS[id];
  const name = SERVER_NAMES[id];
  const fieldLabel = id === 'pct' ? 'Planner Server' : 'Controller Server';
  const fields = spec.parameters.flatMap(({ key, label }) => {
    const value = result?.values[key];
    return value === undefined ? [] : [{ key, label, value: formatParameter(value) }];
  });
  const failures = Object.entries(result?.unavailableNodes ?? {});
  const queryStatus = !connected ? '等待 A2W 网关连接'
    : loading ? '查询中…'
      : error || (result ? `已读取 ${fields.length} 项参数` : selected ? '点击刷新以查询参数' : '');

  return (
    <section className="wb-card wb-planner-card">
      <div className="wb-kv-row">
        <label className="wb-panel-title" htmlFor={`wb-planner-${id}`}>{fieldLabel}</label>
        {selected && (
          <div className="wb-panel-actions">
            <button type="button" className="wb-icon-btn" aria-label={`刷新 ${name} 参数`}
              title={`刷新 ${name} 参数`} disabled={!connected || loading} onClick={() => onPlannerRefresh(id)}>
              <RefreshCw size={14} />
            </button>
            <Switch.Root className="wb-switch" aria-label={`绘制 ${name}`} title={`绘制 ${name}`}
              checked={draw} onCheckedChange={(value) => update(id, { draw: value })}>
              <Switch.Thumb className="wb-switch-thumb" />
            </Switch.Root>
          </div>
        )}
      </div>
      <select id={`wb-planner-${id}`} className="wb-select" value={selected ? id : ''}
        disabled={!connected && !selected} onChange={(event) => onPlannerSelection(id, event.target.value === id)}>
        <option value="">未选择（关闭）</option>
        <option value={id}>{spec.label}</option>
      </select>
      {queryStatus && <div className="wb-hint" role="status">{queryStatus}</div>}
      {failures.map(([node, issue]) => <div className="wb-hint" key={node}>{node} · {NODE_STATUS[issue]}</div>)}
      {selected && (
        <div className="wb-planner-options">
          {spec.overlays.map(({ id: overlay, label, color, defaultVisible }) => {
            const checked = visible[overlay] ?? defaultVisible;
            const status = statuses[overlay];
            return (
              <label className="wb-planner-option" key={overlay}>
                <input type="checkbox" checked={checked} onChange={(event) => update(id, {
                  visible: { ...visible, [overlay]: event.target.checked },
                })} />
                <span className="wb-planner-swatch" aria-hidden="true" style={{ backgroundColor: color }} />
                <span>{label}</span>
                {draw && checked && status && <small className="wb-hint">{OVERLAY_STATUS[status]}</small>}
              </label>
            );
          })}
        </div>
      )}
      {fields.length > 0 && (
        <details className="wb-planner-values" open>
          <summary>关键 ROS 参数</summary>
          <dl>
            {fields.map(({ key, label, value }) => (
              <div className="wb-planner-value" key={key} title={key}>
                <dt>{label}</dt>
                <dd className="wb-mono">{value}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </section>
  );
}

function NavigationStatus() {
  const source = useDataSource();
  const fixedFrame = useUiStore((s) => s.fixedFrame);
  const status = useSyncExternalStore(
    useCallback((notify) => {
      const unsubscribe = source.subscribeTopics?.(notify);
      const timer = setInterval(notify, A2W_LIVE_CONFIG.healthIntervalMs);
      return () => { clearInterval(timer); unsubscribe?.(); };
    }, [source]),
    useCallback(() => {
      const { mapPose } = source.getTelemetrySnapshot();
      const { paths } = source.getSceneSnapshot();
      const alignment = mapPose.status === 'ok'
        ? `地图位姿 · ${mapPose.pose.frameId} ← ${mapPose.pose.childFrameId}` : mapPose.note;
      const pathStatus = (topic: string) => paths[topic]?.points.length ? '在线' : '等待数据';
      return `${alignment}\n全局路径 ${pathStatus(A2W_TOPICS.pct)} · 局部路径 ${pathStatus(A2W_TOPICS.scan)}`;
    }, [source]),
  );
  return (
    <div className="wb-hint wb-planner-navigation">
      <div>Fixed Frame · {fixedFrame}</div>
      {status.split('\n').map((line) => <div key={line}>{line}</div>)}
    </div>
  );
}

export function A2wTaskPanel(actions: PlannerInspectorActions) {
  const source = useDataSource();
  const tier = useUiStore((s) => s.layoutTier);
  const setDrawer = useUiStore((s) => s.setActiveDrawer);
  const setOpen = useUiStore((s) => s.setTaskPanelOpen);
  const status = useSyncExternalStore(
    useCallback((notify) => source.subscribeStatus(notify), [source]),
    useCallback(() => source.getStatus(), [source]),
  );
  return (
    <section className="wb-panel" aria-label="任务控制栏">
      <div className="wb-panel-header">
        <span className="wb-panel-title"><Route size={16} />任务控制</span>
        <button type="button" className="wb-icon-btn" aria-label="收起任务控制栏" title="收起任务控制栏"
          onClick={() => tier === 'narrow' ? setDrawer('none') : setOpen(false)}>
          <PanelRightClose size={15} />
        </button>
      </div>
      <div className="wb-panel-body">
        <PlannerCard id="pct" connected={status === 'connected'} {...actions} />
        <PlannerCard id="scan" connected={status === 'connected'} {...actions} />
        <NavigationStatus />
      </div>
    </section>
  );
}
