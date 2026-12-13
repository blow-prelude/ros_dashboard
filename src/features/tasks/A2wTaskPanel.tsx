import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import * as Switch from '@radix-ui/react-switch';
import { Check, MapPin, PanelRightClose, RefreshCw, RotateCcw, Route, Send, Trash2 } from 'lucide-react';
import { useUiStore } from '@/app/uiStore';
import {
  A2W_PLANNER_SERVERS, type PlannerGroupSpec, type PlannerOverlayStatus, type PlannerServerId,
} from '@/config/a2wPlannerConfig';
import {
  GO2_SIM_SCAN_GROUPS, GO2_SIM_SCAN_OVERLAYS, GO2_SIM_SCAN_PARAM_SPECS,
} from '@/config/go2SimPlannerConfig';
import { LIVE_PROFILES, WORKBENCH_PRESETS } from '@/config/presetRegistry';
import { A2W_LIVE_CONFIG } from '@/config/unitreeA2wConfig';
import type {
  GoalPickSource, GoalPublishAvailability, LiveProfileId, PlannerParameterUpdateResult, RosParamMap, RosParamScalar,
} from '@/data/contracts';
import { useDataSource } from '@/data/useDataSource';

export interface PlannerInspectorActions {
  onPlannerSelection: (id: PlannerServerId, selected: boolean) => void;
  onPlannerRefresh: (id: PlannerServerId) => void;
  onPlannerApply?: (
    id: PlannerServerId,
    updates: Readonly<Record<string, RosParamScalar>>,
  ) => Promise<PlannerParameterUpdateResult | null>;
}

const SERVER_NAMES = { pct: 'PCT Planner', scan: 'SCAN Planner' } as const;
const OVERLAY_STATUS: Record<PlannerOverlayStatus, string> = {
  missing_tf: '缺少 TF',
  missing_path: '等待路径',
  missing_params: '缺少参数',
  disabled: '模型停用',
};
const NODE_STATUS = { not_ready: '节点未就绪', timeout: '读取超时', error: '查询失败' } as const;
const SOURCE_LABELS: Record<GoalPickSource, string> = {
  pointcloud: '点云表面',
  plane: '参考平面',
  manual: '手动输入',
};

const DEFAULT_AVAILABILITY: GoalPublishAvailability = {
  ready: false,
  gatewaySupported: false,
  blockReason: 'unsupported_gateway',
  reason: '当前连接不支持目标点下发',
  frameId: A2W_LIVE_CONFIG.goalFrameId,
  topic: A2W_LIVE_CONFIG.goalTopic,
};

function formatParameter(value: RosParamScalar) {
  return typeof value === 'boolean' ? (value ? '是' : '否') : String(value);
}

function formatClock(ms: number): string {
  const date = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function availabilityBadge(availability: GoalPublishAvailability): {
  label: string;
  tone?: 'accent' | 'warning' | 'danger';
} {
  if (availability.ready) return { label: '可下发', tone: 'accent' };
  switch (availability.blockReason) {
    case 'waiting_alignment':
      return { label: '等待对齐', tone: 'warning' };
    case 'waiting_clock':
      return { label: '时钟同步中', tone: 'warning' };
    case 'cooldown':
      return { label: '冷却中', tone: 'warning' };
    case 'missing_map_frame':
      return { label: '缺 map TF', tone: 'warning' };
    case 'static_nav_preempted':
      return { label: '需重启静态导航', tone: 'warning' };
    case 'teleop_active':
      return { label: '遥控或急停占用', tone: 'warning' };
    case 'unsupported_gateway':
      return { label: '不可下发', tone: 'danger' };
    default:
      return { label: '未连接' };
  }
}

function A2wGoalCard({ connected }: { connected: boolean }) {
  const source = useDataSource();
  const activeTool = useUiStore((s) => s.activeTool);
  const setActiveTool = useUiStore((s) => s.setActiveTool);
  const draft = useUiStore((s) => s.a2wGoalDraft);
  const lastSent = useUiStore((s) => s.a2wLastSentGoal);
  const lastSentAtMs = useUiStore((s) => s.a2wLastSentAtMs);
  const quickSend = useUiStore((s) => s.a2wGoalQuickSend);
  const feedback = useUiStore((s) => s.a2wGoalFeedback);
  const setDraft = useUiStore((s) => s.setA2wGoalDraft);
  const setQuickSend = useUiStore((s) => s.setA2wGoalQuickSend);
  const setFeedback = useUiStore((s) => s.setA2wGoalFeedback);
  const recordReceipt = useUiStore((s) => s.recordA2wGoalReceipt);

  const [cooldownTick, setCooldownTick] = useState(0);

  const availabilityKey = useSyncExternalStore(
    useCallback((notify) => {
      const unsubStatus = source.subscribeStatus(notify);
      const unsubTopics = source.subscribeTopics?.(notify);
      const unsubTelemetry = source.subscribeTelemetry(notify);
      const timer = setInterval(notify, A2W_LIVE_CONFIG.healthIntervalMs);
      return () => {
        clearInterval(timer);
        unsubStatus();
        unsubTopics?.();
        unsubTelemetry();
      };
    }, [source]),
    useCallback(() => {
      const next = source.getGoalPublishAvailability?.() ?? DEFAULT_AVAILABILITY;
      // Exclude continuously drifting cooldownRemainingMs so useSyncExternalStore gets a stable snapshot.
      return JSON.stringify({
        ready: next.ready,
        gatewaySupported: next.gatewaySupported,
        blockReason: next.blockReason,
        reason: next.reason,
        frameId: next.frameId,
        topic: next.topic,
      });
    }, [source]),
  );

  const availability = useMemo<GoalPublishAvailability>(() => {
    void cooldownTick;
    return JSON.parse(availabilityKey) as GoalPublishAvailability;
  }, [availabilityKey, cooldownTick]);

  useEffect(() => {
    if (availability.blockReason !== 'cooldown') return undefined;
    const remainingMs = source.getGoalPublishAvailability?.().cooldownRemainingMs ?? A2W_LIVE_CONFIG.goalCooldownMs;
    const waitMs = Math.max(50, remainingMs + 20);
    const timer = setTimeout(() => setCooldownTick((n) => n + 1), waitMs);
    return () => clearTimeout(timer);
  }, [availability.blockReason, source]);

  const navInterrupted = availability.blockReason === 'teleop_active' || availability.blockReason === 'static_nav_preempted';
  useEffect(() => {
    if ((!availability.gatewaySupported || navInterrupted) && quickSend) {
      setQuickSend(false);
    }
  }, [navInterrupted, availability.gatewaySupported, quickSend, setQuickSend]);

  const badge = availabilityBadge(availability);

  const updateAxis = (axis: 'x' | 'y' | 'z', raw: string) => {
    const value = Number(raw);
    if (!Number.isFinite(value)) return;
    const mapPose = source.getTelemetrySnapshot().mapPose;
    const base = draft ?? {
      x: mapPose.status === 'ok' ? Number(mapPose.pose.x.toFixed(2)) : 0,
      y: mapPose.status === 'ok' ? Number(mapPose.pose.y.toFixed(2)) : 0,
      z: mapPose.status === 'ok' ? Number(mapPose.pose.z.toFixed(2)) : 0,
      frameId: availability.frameId,
      source: 'manual' as const,
    };
    setDraft({
      ...base,
      [axis]: value,
      frameId: availability.frameId,
      source: 'manual',
      hitLayerId: undefined,
    });
  };

  const handleSend = () => {
    if (!draft || !source.publishNavGoal) return;
    const receipt = source.publishNavGoal({
      x: draft.x,
      y: draft.y,
      z: draft.z,
      frameId: draft.frameId,
    });
    recordReceipt(receipt);
    if (receipt.ok && activeTool === 'pick_goal') {
      setActiveTool('pan');
    }
    setCooldownTick((n) => n + 1);
  };

  const handleClear = () => {
    setDraft(null);
    setFeedback(null);
    if (activeTool === 'pick_goal') setActiveTool('pan');
  };

  return (
    <section className="wb-card wb-goal-card" aria-label="导航目标下发">
      <div className="wb-kv-row">
        <span className="wb-panel-title">
          <MapPin size={15} color="var(--color-ros-global-path)" />
          导航目标下发
        </span>
        <span className="wb-badge" data-tone={badge.tone}>
          {badge.label}
        </span>
      </div>

      <div className="wb-goal-mode-row" data-armed={quickSend}>
        <label htmlFor="a2w-goal-quick-send">点击即发送（单次直发）</label>
        <Switch.Root
          id="a2w-goal-quick-send"
          className="wb-switch"
          aria-label="点击即发送"
          checked={quickSend}
          disabled={!connected || !availability.gatewaySupported || navInterrupted}
          onCheckedChange={(checked) => setQuickSend(checked)}
        >
          <Switch.Thumb className="wb-switch-thumb" />
        </Switch.Root>
      </div>
      <div className="wb-hint">
        {quickSend
          ? '单次武装：下次左键点击点云表面将直接发布 /clicked_point 并自动退出选点（未命中点云时仍转草稿确认）。'
          : '两步确认：先在地图选点预览或微调 3D 坐标，再点击下方按钮发送。'}
      </div>

      <button
        type="button"
        className="wb-btn"
        data-active={activeTool === 'pick_goal'}
        disabled={!connected}
        title={connected ? '在 3D/2D 视图左键单击点云拾取目标' : '请先连接支持目标点下发的网关'}
        onClick={() => setActiveTool(activeTool === 'pick_goal' ? 'pan' : 'pick_goal')}
      >
        <MapPin size={14} />
        {activeTool === 'pick_goal' ? '正在地图选点 · 按 Esc 取消' : '在地图上点击选点'}
      </button>

      <div className="wb-pose-grid">
        <div>
          <label className="wb-field-label wb-mono" htmlFor="a2w-goal-x">
            X / m
          </label>
          <input
            id="a2w-goal-x"
            type="number"
            step="0.05"
            className="wb-input wb-input-mono"
            placeholder="0.00"
            value={draft ? draft.x : ''}
            disabled={!connected}
            onChange={(e) => updateAxis('x', e.target.value)}
          />
        </div>
        <div>
          <label className="wb-field-label wb-mono" htmlFor="a2w-goal-y">
            Y / m
          </label>
          <input
            id="a2w-goal-y"
            type="number"
            step="0.05"
            className="wb-input wb-input-mono"
            placeholder="0.00"
            value={draft ? draft.y : ''}
            disabled={!connected}
            onChange={(e) => updateAxis('y', e.target.value)}
          />
        </div>
        <div>
          <label className="wb-field-label wb-mono" htmlFor="a2w-goal-z">
            Z / m
          </label>
          <input
            id="a2w-goal-z"
            type="number"
            step="0.05"
            className="wb-input wb-input-mono"
            placeholder="0.00"
            value={draft ? draft.z : ''}
            disabled={!connected}
            onChange={(e) => updateAxis('z', e.target.value)}
          />
        </div>
      </div>

      {draft && (
        <div className="wb-kv-row wb-hint">
          <span className="wb-mono">frame: {draft.frameId}</span>
          <span>
            来源：{SOURCE_LABELS[draft.source]}
            {draft.hitLayerId ? ` · ${draft.hitLayerId}` : ''}
          </span>
        </div>
      )}

      <div className="wb-goal-actions">
        <button
          type="button"
          className="wb-btn wb-btn-primary"
          disabled={!draft || !availability.ready}
          title={!draft ? '请先在地图选点或输入目标坐标' : availability.reason}
          onClick={handleSend}
        >
          <Send size={13} />
          发送目标点
        </button>
        <button
          type="button"
          className="wb-btn"
          aria-label="清除目标草稿"
          title="清除目标草稿"
          disabled={!draft && !feedback}
          onClick={handleClear}
        >
          <Trash2 size={13} />
        </button>
      </div>

      {!availability.ready && availability.reason && (
        <div className="wb-hint" role="note">
          {availability.reason}
        </div>
      )}

      {feedback && (
        <div className="wb-goal-feedback" data-tone={feedback.tone} role="status">
          {feedback.text}
        </div>
      )}

      {lastSent && lastSentAtMs !== null && (
        <div className="wb-hint wb-mono">
          最近下发 {formatClock(lastSentAtMs)} · X {lastSent.x.toFixed(2)} Y {lastSent.y.toFixed(2)} Z {lastSent.z.toFixed(2)}
        </div>
      )}
    </section>
  );
}

interface UnifiedParamSpec {
  key: string;
  label: string;
  group: string;
  valueType: 'number' | 'boolean' | 'string';
  readonly?: boolean;
  rebuildsMap?: boolean;
  step?: number;
  unit?: string;
}

function PlannerParamGroups({
  serverId,
  connected,
  groups,
  specs,
  values,
  onApply,
}: {
  serverId: PlannerServerId;
  connected: boolean;
  groups: readonly PlannerGroupSpec[];
  specs: readonly UnifiedParamSpec[];
  values: RosParamMap;
  onApply?: PlannerInspectorActions['onPlannerApply'];
}) {
  const [drafts, setDrafts] = useState<Record<string, string | boolean>>({});
  const [applying, setApplying] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'info' | 'warning' | 'danger'; text: string } | null>(null);

  const specByKey = useMemo(() => new Map(specs.map((spec) => [spec.key, spec])), [specs]);

  useEffect(() => {
    setDrafts((current) => {
      const next: Record<string, string | boolean> = {};
      for (const [key, raw] of Object.entries(current)) {
        const live = values[key];
        if (typeof raw === 'boolean') {
          if (live === raw) continue;
        } else {
          const parsed = Number(raw);
          if (typeof live === 'number' && Number.isFinite(parsed) && Math.abs(parsed - live) <= 1e-6) continue;
        }
        next[key] = raw;
      }
      return Object.keys(next).length === Object.keys(current).length ? current : next;
    });
  }, [values]);

  const dirtyKeys = Object.keys(drafts);
  const hasMapChange = dirtyKeys.some((key) => specByKey.get(key)?.rebuildsMap);

  const handleApply = async () => {
    if (!onApply || dirtyKeys.length === 0 || applying) return;
    const updates: Record<string, RosParamScalar> = {};
    for (const key of dirtyKeys) {
      const spec = specByKey.get(key);
      const raw = drafts[key];
      if (!spec || spec.readonly) {
        setFeedback({ tone: 'danger', text: `${spec?.label ?? key} 为只读参数` });
        return;
      }
      if (typeof raw === 'boolean') {
        updates[key] = raw;
      } else {
        const num = Number(raw);
        if (raw.trim() === '' || !Number.isFinite(num)) {
          setFeedback({ tone: 'danger', text: `${spec.label} 输入无效，请输入有效数值` });
          return;
        }
        updates[key] = num;
      }
    }
    setApplying(true);
    setFeedback(null);
    try {
      const outcome = await onApply(serverId, updates);
      if (!outcome) {
        setFeedback({ tone: 'danger', text: '当前连接不支持在线修改规划器参数' });
        return;
      }
      setDrafts((current) => {
        const next = { ...current };
        for (const key of outcome.appliedKeys) delete next[key];
        return next;
      });
      setFeedback({
        tone: outcome.rejectedKeys.length === 0 ? 'info' : outcome.appliedKeys.length > 0 ? 'warning' : 'danger',
        text: outcome.message ?? `已应用 ${outcome.appliedKeys.length} 项参数`,
      });
    } catch (error) {
      setFeedback({
        tone: 'danger',
        text: error instanceof Error ? error.message : '参数应用失败',
      });
    } finally {
      setApplying(false);
    }
  };

  const renderParam = (spec: UnifiedParamSpec) => {
    const liveValue = values[spec.key];
    if (liveValue === undefined) return null;
    if (spec.readonly || spec.valueType === 'string') {
      return (
        <div className="wb-planner-param-row" key={spec.key} title={spec.key}>
          <span className="wb-planner-param-label">{spec.label}</span>
          <span className="wb-mono wb-hint">
            {formatParameter(liveValue)}{spec.unit ? ` ${spec.unit}` : ''}
          </span>
        </div>
      );
    }
    const dirty = Object.hasOwn(drafts, spec.key);
    const inputId = `planner-param-${serverId}-${spec.key}`;
    if (spec.valueType === 'boolean' && typeof liveValue === 'boolean') {
      const checked = dirty && typeof drafts[spec.key] === 'boolean' ? Boolean(drafts[spec.key]) : liveValue;
      return (
        <div className="wb-planner-param-row" key={spec.key} title={spec.key} data-dirty={dirty || undefined}>
          <label className="wb-planner-param-label" htmlFor={inputId}>{spec.label}</label>
          <input
            id={inputId}
            type="checkbox"
            checked={checked}
            disabled={!connected || applying}
            style={{ justifySelf: 'end' }}
            onChange={(event) => {
              const nextVal = event.target.checked;
              setFeedback(null);
              setDrafts((current) => {
                const next = { ...current };
                if (nextVal === liveValue) delete next[spec.key];
                else next[spec.key] = nextVal;
                return next;
              });
            }}
          />
        </div>
      );
    }
    const displayValue = dirty ? String(drafts[spec.key]) : String(liveValue);
    return (
      <div className="wb-planner-param-row" key={spec.key} title={spec.key} data-dirty={dirty || undefined}>
        <label className="wb-planner-param-label" htmlFor={inputId}>
          {spec.label}
          {spec.unit && <small className="wb-hint"> ({spec.unit})</small>}
        </label>
        <input
          id={inputId}
          type="number"
          step={spec.step ?? 'any'}
          className="wb-input wb-input-mono wb-planner-param-input"
          value={displayValue}
          disabled={!connected || applying}
          onChange={(event) => {
            const raw = event.target.value;
            setFeedback(null);
            setDrafts((current) => {
              const next = { ...current };
              const parsed = Number(raw);
              if (raw.trim() !== '' && typeof liveValue === 'number' && Number.isFinite(parsed) && Math.abs(parsed - liveValue) <= 1e-6) {
                delete next[spec.key];
              } else {
                next[spec.key] = raw;
              }
              return next;
            });
          }}
        />
      </div>
    );
  };

  return (
    <div className="wb-planner-groups">
      {groups.map((group) => {
        const items = specs.filter((spec) => spec.group === group.id && values[spec.key] !== undefined);
        if (items.length === 0) return null;
        return (
          <details className="wb-planner-group" key={group.id} open={group.defaultOpen}>
            <summary>{group.label}</summary>
            {group.description && <div className="wb-hint">{group.description}</div>}
            <div className="wb-planner-param-list">{items.map(renderParam)}</div>
          </details>
        );
      })}
      {dirtyKeys.length > 0 && (
        <div className="wb-planner-apply-bar">
          {hasMapChange && (
            <div className="wb-hint">包含局部地图参数，应用后将原地重建局部地图</div>
          )}
          <div className="wb-goal-actions">
            <button
              type="button"
              className="wb-btn wb-btn-sm wb-btn-primary"
              disabled={!connected || applying || !onApply}
              onClick={() => void handleApply()}
            >
              <Check size={13} />
              {applying ? '应用中…' : `应用修改 (${dirtyKeys.length})`}
            </button>
            <button
              type="button"
              className="wb-btn wb-btn-sm"
              disabled={applying}
              onClick={() => { setDrafts({}); setFeedback(null); }}
            >
              <RotateCcw size={13} />
              撤销
            </button>
          </div>
        </div>
      )}
      {feedback && (
        <div className="wb-goal-feedback" data-tone={feedback.tone} role="status">
          {feedback.text}
        </div>
      )}
    </div>
  );
}

function PlannerCard({ id, profileId, connected, onPlannerSelection, onPlannerRefresh, onPlannerApply }:
  PlannerInspectorActions & { id: PlannerServerId; profileId: LiveProfileId; connected: boolean }) {
  const { selected, draw, visible, loading, result, error } = useUiStore((s) => s.plannerInspector[id]);
  const statuses = useUiStore((s) => s.plannerOverlayStatuses);
  const update = useUiStore((s) => s.updatePlannerInspector);
  const go2ScanMode = profileId === 'go2_sim' && id === 'scan';
  const spec = A2W_PLANNER_SERVERS[id];
  const overlays = go2ScanMode ? GO2_SIM_SCAN_OVERLAYS : spec.overlays;
  const groups: readonly PlannerGroupSpec[] = go2ScanMode ? GO2_SIM_SCAN_GROUPS : spec.groups;
  const paramSpecs: readonly UnifiedParamSpec[] = go2ScanMode
    ? GO2_SIM_SCAN_PARAM_SPECS.map((item) => ({ ...item, valueType: item.readonly && typeof result?.values[item.key] !== 'number' ? 'string' : 'number' }))
    : spec.parameters;
  const name = SERVER_NAMES[id];
  const fieldLabel = id === 'pct' ? 'Planner Server' : 'Controller Server';
  const fieldsCount = paramSpecs.filter(({ key }) => result?.values[key] !== undefined).length;
  const failures = Object.entries(result?.unavailableNodes ?? {});
  const queryStatus = !connected ? '等待网关连接'
    : loading ? '查询中…'
      : error || (result ? `已读取 ${fieldsCount} 项参数` : selected ? '点击刷新以查询参数' : '');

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
          {overlays.map(({ id: overlay, label, color, defaultVisible }) => {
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
      {fieldsCount > 0 && result && (
        <PlannerParamGroups
          serverId={id}
          connected={connected}
          groups={groups}
          specs={paramSpecs}
          values={result.values}
          onApply={onPlannerApply}
        />
      )}
    </section>
  );
}

function NavigationStatus({ profileId }: { profileId: LiveProfileId }) {
  const source = useDataSource();
  const fixedFrame = useUiStore((s) => s.fixedFrame);
  const { globalPathTopic, localPathTopic } = LIVE_PROFILES[profileId];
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
      return `${alignment}\n全局路径 ${pathStatus(globalPathTopic)} · 局部路径 ${pathStatus(localPathTopic)}`;
    }, [source, globalPathTopic, localPathTopic]),
  );
  return (
    <div className="wb-hint wb-planner-navigation">
      <div>Fixed Frame · {fixedFrame}</div>
      {status.split('\n').map((line) => <div key={line}>{line}</div>)}
    </div>
  );
}

export function LiveTaskPanel(actions: PlannerInspectorActions) {
  const source = useDataSource();
  const presetId = useUiStore((s) => s.presetId);
  const tier = useUiStore((s) => s.layoutTier);
  const setDrawer = useUiStore((s) => s.setActiveDrawer);
  const setOpen = useUiStore((s) => s.setTaskPanelOpen);
  const status = useSyncExternalStore(
    useCallback((notify) => source.subscribeStatus(notify), [source]),
    useCallback(() => source.getStatus(), [source]),
  );
  const profileId = WORKBENCH_PRESETS[presetId].liveProfile ?? source.liveProfile ?? 'a2w';
  const servers = LIVE_PROFILES[profileId].plannerServers;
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
        <A2wGoalCard connected={status === 'connected'} />
        {servers.map((id) => (
          <PlannerCard key={id} id={id} profileId={profileId} connected={status === 'connected'} {...actions} />
        ))}
        <NavigationStatus profileId={profileId} />
      </div>
    </section>
  );
}

export const A2wTaskPanel = LiveTaskPanel;
