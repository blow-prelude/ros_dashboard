import { useState } from 'react';
import {
  ArrowRight,
  Info,
  Lock,
  MapPin,
  PanelRightClose,
  Pause,
  Play,
  Route,
  Target,
} from 'lucide-react';
import { useUiStore } from '@/app/uiStore';
import { MAPPING_MODE_CATALOG, PHASE_NOTICES } from '@/config/workbenchConfig';
import { WORKBENCH_PRESETS } from '@/config/presetRegistry';
import { useDataSource } from '@/data/useDataSource';
import { useDeviceStatus } from '@/features/connection/useDeviceStatus';
import { degToRad, radToDeg } from '@/features/viewport/rosMath';
import { A2wTaskPanel, type PlannerInspectorActions } from './A2wTaskPanel';

export function TaskPanel(actions: PlannerInspectorActions) {
  const source = useDataSource();
  const presetId = useUiStore((s) => s.presetId);
  if (source.liveProfile === 'a2w' && WORKBENCH_PRESETS[presetId].liveProfile === 'a2w') {
    return <A2wTaskPanel {...actions} />;
  }
  if (source.mode === 'live' || presetId !== 'default') return <ReadOnlyTaskPanel />;
  return <DemoTaskPanel />;
}

function ReadOnlyTaskPanel() {
  const source = useDataSource();
  const layoutTier = useUiStore((s) => s.layoutTier);
  const setTaskPanelOpen = useUiStore((s) => s.setTaskPanelOpen);
  const setActiveDrawer = useUiStore((s) => s.setActiveDrawer);
  return (
    <section className="wb-panel" aria-label="任务控制栏">
      <div className="wb-panel-header">
        <span className="wb-panel-title"><Route size={16} />任务控制</span>
        <button type="button" className="wb-icon-btn" aria-label="收起任务控制栏"
          onClick={() => layoutTier === 'narrow' ? setActiveDrawer('none') : setTaskPanelOpen(false)}>
          <PanelRightClose size={15} />
        </button>
      </div>
      <div className="wb-panel-body">
        <p className="wb-hint">{source.liveProfile === 'go2_sim'
          ? '仿真会话只读。建图和运动控制由仿真工作空间执行。'
          : '只读会话仅显示图层。建图、初始位姿与导航控制由机器人端执行。'}</p>
      </div>
    </section>
  );
}

function DemoTaskPanel() {
  const source = useDataSource();
  const { status, device } = useDeviceStatus();
  const layoutTier = useUiStore((s) => s.layoutTier);
  const activeTool = useUiStore((s) => s.activeTool);
  const initialPoseDraft = useUiStore((s) => s.initialPoseDraft);
  const goalPoseDraft = useUiStore((s) => s.goalPoseDraft);
  const mappingMode = useUiStore((s) => s.mappingMode);
  const selectedSlamId = useUiStore((s) => s.selectedSlamId);
  const selectedPlannerId = useUiStore((s) => s.selectedPlannerId);

  const setTaskPanelOpen = useUiStore((s) => s.setTaskPanelOpen);
  const setActiveDrawer = useUiStore((s) => s.setActiveDrawer);
  const setActiveTool = useUiStore((s) => s.setActiveTool);
  const setInitialPoseDraft = useUiStore((s) => s.setInitialPoseDraft);
  const setGoalPoseDraft = useUiStore((s) => s.setGoalPoseDraft);
  const setMappingMode = useUiStore((s) => s.setMappingMode);
  const setSelectedSlamId = useUiStore((s) => s.setSelectedSlamId);
  const setSelectedPlannerId = useUiStore((s) => s.setSelectedPlannerId);

  const [appliedHint, setAppliedHint] = useState<string | null>(null);

  const mappingSpec = MAPPING_MODE_CATALOG[mappingMode];
  const caps = device?.capabilities;

  const updatePoseField = (
    target: 'initial' | 'goal',
    field: 'x' | 'y' | 'yawDeg',
    rawValue: string,
  ) => {
    const num = Number(rawValue);
    if (!Number.isFinite(num)) return;
    const current = target === 'initial' ? initialPoseDraft : goalPoseDraft;
    const next =
      field === 'yawDeg'
        ? { ...current, yawRad: degToRad(num) }
        : { ...current, [field]: num };
    if (target === 'initial') {
      setInitialPoseDraft(next);
    } else {
      setGoalPoseDraft(next);
    }
  };

  const handleApplyInitialPose = () => {
    if (status !== 'connected') return;
    source.demoControls.applyInitialPose(initialPoseDraft);
    setAppliedHint('已应用到本地演示机器人');
    window.setTimeout(() => setAppliedHint(null), 1800);
  };

  const handleClose = () => {
    if (layoutTier === 'narrow') {
      setActiveDrawer('none');
    } else {
      setTaskPanelOpen(false);
    }
  };

  return (
    <section className="wb-panel" aria-label="任务控制栏">
      <div className="wb-panel-header">
        <span className="wb-panel-title">
          <Route size={16} color="var(--color-accent)" />
          任务控制
        </span>
        <button
          type="button"
          className="wb-icon-btn"
          aria-label="收起任务控制栏"
          title="收起任务控制栏"
          onClick={handleClose}
        >
          <PanelRightClose size={15} />
        </button>
      </div>

      <div className="wb-panel-body">
        {/* 1. Navigation Goal Draft */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="wb-kv-row">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 12.5 }}>
              <MapPin size={15} color="var(--color-ros-global-path)" />
              导航目标
            </span>
            <span className="wb-badge" data-tone="warning">
              草稿
            </span>
          </div>

          <div className="wb-pose-grid">
            <div>
              <label className="wb-field-label wb-mono" htmlFor="goal-x">
                X / m
              </label>
              <input
                id="goal-x"
                type="number"
                step="0.1"
                className="wb-input wb-input-mono"
                value={Number(goalPoseDraft.x.toFixed(2))}
                onChange={(e) => updatePoseField('goal', 'x', e.target.value)}
              />
            </div>
            <div>
              <label className="wb-field-label wb-mono" htmlFor="goal-y">
                Y / m
              </label>
              <input
                id="goal-y"
                type="number"
                step="0.1"
                className="wb-input wb-input-mono"
                value={Number(goalPoseDraft.y.toFixed(2))}
                onChange={(e) => updatePoseField('goal', 'y', e.target.value)}
              />
            </div>
            <div>
              <label className="wb-field-label wb-mono" htmlFor="goal-yaw">
                Yaw / °
              </label>
              <input
                id="goal-yaw"
                type="number"
                step="5"
                className="wb-input wb-input-mono"
                value={Number(radToDeg(goalPoseDraft.yawRad).toFixed(1))}
                onChange={(e) => updatePoseField('goal', 'yawDeg', e.target.value)}
              />
            </div>
          </div>

          <button
            type="button"
            className="wb-btn"
            data-active={activeTool === 'pick_goal'}
            onClick={() => setActiveTool(activeTool === 'pick_goal' ? 'pan' : 'pick_goal')}
          >
            <MapPin size={14} />
            {activeTool === 'pick_goal' ? '正在选点 · 按 Esc 取消' : '在地图上选点'}
          </button>

          <button
            type="button"
            className="wb-btn"
            disabled={!caps?.canNavigate}
            title={caps?.disabledReasons.navigate ?? PHASE_NOTICES.navDisabledReason}
          >
            <ArrowRight size={14} />
            发送导航目标
          </button>

          <div className="wb-hint" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <Lock size={11} />
            <span>{PHASE_NOTICES.navDisabledReason}</span>
          </div>
        </div>

        <hr className="wb-divider" />

        {/* 2. Initial Pose Draft (can be explicitly applied to local demo robot) */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="wb-kv-row">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 12 }}>
              <Target size={14} color="var(--color-accent)" />
              初始位姿
            </span>
            <button
              type="button"
              className="wb-btn wb-btn-sm"
              data-active={activeTool === 'pick_initial'}
              onClick={() => setActiveTool(activeTool === 'pick_initial' ? 'pan' : 'pick_initial')}
            >
              地图选点
            </button>
          </div>

          <div className="wb-pose-grid">
            <div>
              <label className="wb-field-label wb-mono" htmlFor="init-x">
                X / m
              </label>
              <input
                id="init-x"
                type="number"
                step="0.1"
                className="wb-input wb-input-mono"
                value={Number(initialPoseDraft.x.toFixed(2))}
                onChange={(e) => updatePoseField('initial', 'x', e.target.value)}
              />
            </div>
            <div>
              <label className="wb-field-label wb-mono" htmlFor="init-y">
                Y / m
              </label>
              <input
                id="init-y"
                type="number"
                step="0.1"
                className="wb-input wb-input-mono"
                value={Number(initialPoseDraft.y.toFixed(2))}
                onChange={(e) => updatePoseField('initial', 'y', e.target.value)}
              />
            </div>
            <div>
              <label className="wb-field-label wb-mono" htmlFor="init-yaw">
                Yaw / °
              </label>
              <input
                id="init-yaw"
                type="number"
                step="5"
                className="wb-input wb-input-mono"
                value={Number(radToDeg(initialPoseDraft.yawRad).toFixed(1))}
                onChange={(e) => updatePoseField('initial', 'yawDeg', e.target.value)}
              />
            </div>
          </div>

          <button
            type="button"
            className="wb-btn wb-btn-sm"
            disabled={status !== 'connected'}
            onClick={handleApplyInitialPose}
          >
            应用到演示机器人
          </button>
          {appliedHint && (
            <div style={{ fontSize: 10, color: 'var(--color-accent)' }}>{appliedHint}</div>
          )}
        </div>

        <hr className="wb-divider" />

        {/* 3. Mapping & Map Saving (UNIFIED SINGLE ENTRY POINT FOR SAVE MAP) */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
          <div className="wb-kv-row">
            <strong style={{ fontSize: 12.5 }}>建图与地图管理</strong>
            <span className="wb-badge" data-tone="accent">
              唯一保存入口
            </span>
          </div>

          <div className="wb-segmented" role="group" aria-label="2D 与 3D 建图模式（独立于视角模式）">
            {(['2d', '3d'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                className="wb-segmented-btn"
                data-active={mappingMode === mode}
                onClick={() => setMappingMode(mode)}
              >
                {MAPPING_MODE_CATALOG[mode].label}
              </button>
            ))}
          </div>

          <div>
            <div className="wb-kv-row" style={{ marginBottom: 4 }}>
              <label className="wb-field-label" style={{ margin: 0 }} htmlFor="slam-select">
                SLAM 算法
              </label>
              <span className="wb-hint">示例配置</span>
            </div>
            <select
              id="slam-select"
              className="wb-select wb-mono"
              value={selectedSlamId}
              onChange={(e) => setSelectedSlamId(e.target.value)}
            >
              {mappingSpec.slamAlgorithms.map((alg) => (
                <option key={alg.id} value={alg.id}>
                  {alg.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="wb-field-label" htmlFor="planner-select">
              导航规划器
            </label>
            <select
              id="planner-select"
              className="wb-select"
              value={selectedPlannerId}
              onChange={(e) => setSelectedPlannerId(e.target.value)}
            >
              {mappingSpec.navPlanners.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <button
              type="button"
              className="wb-btn"
              disabled={!caps?.canMapping}
              title={caps?.disabledReasons.mapping ?? PHASE_NOTICES.mappingDisabledReason}
            >
              <Play size={13} />
              开始建图
            </button>
          </div>

          <div className="wb-hint">{mappingSpec.saveArtifactsHint}</div>
        </div>

        <hr className="wb-divider" />

        {/* 4. Task Status */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 'auto' }}>
          <strong style={{ fontSize: 12 }}>任务状态</strong>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, padding: '6px 0' }}>
            <div
              style={{
                width: 34,
                height: 34,
                borderRadius: '50%',
                background: 'var(--color-field)',
                border: '1px solid var(--color-border)',
                display: 'grid',
                placeItems: 'center',
              }}
            >
              <Pause size={14} color="var(--color-muted)" />
            </div>
            <span className="wb-hint">当前无执行中的任务</span>
          </div>

          <div className="wb-card" style={{ display: 'flex', gap: 7, alignItems: 'flex-start' }}>
            <Info size={14} color="var(--color-accent)" style={{ flexShrink: 0, marginTop: 1 }} />
            <div className="wb-hint">
              按后端能力声明开放真实操作；选择示例配置不会启动机器人程序。
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
