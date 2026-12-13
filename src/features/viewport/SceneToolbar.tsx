import {
  Box,
  Crosshair,
  MapPin,
  Move,
  PanelRight,
  RotateCcw,
  RotateCw,
  Search,
  Target,
} from 'lucide-react';
import { useUiStore, type ViewportTool } from '@/app/uiStore';
import { matchesLivePreset, WORKBENCH_PRESETS } from '@/config/presetRegistry';
import { useDataSource } from '@/data/useDataSource';
import { useDeviceStatus } from '@/features/connection/useDeviceStatus';
import { MapTools } from './MapTools';

export function SceneToolbar() {
  const source = useDataSource();
  const { status } = useDeviceStatus();
  const presetId = useUiStore((s) => s.presetId);
  const localMapOpen = useUiStore((s) => s.sceneView === 'local_map');
  const isDemoPick = !localMapOpen && source.mode === 'mock' && presetId === 'default';
  const isGoalLive = !localMapOpen && source.mode === 'live'
    && (source.liveProfile === 'a2w' || source.liveProfile === 'go2_sim')
    && matchesLivePreset(source.liveProfile, WORKBENCH_PRESETS[presetId].liveProfile);
  const canPickInitial = isDemoPick;
  const canPickGoal = isDemoPick || (isGoalLive && status === 'connected');
  const goalDisabledTitle = isGoalLive ? '请先连接网关后再在地图上选点' : '当前视图仅供查看';
  const layoutTier = useUiStore((s) => s.layoutTier);
  const viewMode = useUiStore((s) => s.sceneView === 'local_map' ? s.localMapViewMode : s.viewMode);
  const activeTool = useUiStore((s) => s.activeTool);
  const followRobot = useUiStore((s) => s.followRobot);
  const taskPanelOpen = useUiStore((s) => s.taskPanelOpen);

  const setViewMode = useUiStore((s) => s.setViewMode);
  const setActiveTool = useUiStore((s) => s.setActiveTool);
  const setFollowRobot = useUiStore((s) => s.setFollowRobot);
  const triggerCameraReset = useUiStore((s) => s.triggerCameraReset);
  const setTaskPanelOpen = useUiStore((s) => s.setTaskPanelOpen);

  const cameraTools: ReadonlyArray<{
    id: ViewportTool;
    label: string;
    icon: typeof Move;
    disabled?: boolean;
  }> = [
    { id: 'pan', label: '平移', icon: Move },
    { id: 'rotate', label: '旋转', icon: RotateCw, disabled: viewMode === '2d' },
    { id: 'zoom', label: '缩放', icon: Search },
  ];

  return (
    <div className="wb-toolbar" role="toolbar" aria-label="场景视角与选点工具栏">
      <div className="wb-toolbar-group">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 12.5 }}>
          <Box size={15} color="var(--color-accent)" />
          场景
        </span>
        <div className="wb-vdiv" style={{ height: 20 }} />

        {cameraTools.map(({ id, label, icon: Icon, disabled }) => (
          <button
            key={id}
            type="button"
            className="wb-btn wb-btn-sm"
            data-active={activeTool === id}
            disabled={disabled}
            onClick={() => setActiveTool(id)}
          >
            <Icon size={13} />
            {label}
          </button>
        ))}

        <button
          type="button"
          className="wb-btn wb-btn-sm"
          onClick={triggerCameraReset}
          title="复位相机到默认视角"
        >
          <RotateCcw size={13} />
          复位
        </button>

        <div className="wb-vdiv" style={{ height: 20 }} />

        <button
          type="button"
          className="wb-btn wb-btn-sm"
          data-active={activeTool === 'pick_initial'}
          disabled={!canPickInitial}
          title={canPickInitial ? undefined : '当前视图仅供查看'}
          onClick={() => setActiveTool(activeTool === 'pick_initial' ? 'pan' : 'pick_initial')}
        >
          <Target size={13} />
          设置初始位姿
        </button>

        <button
          type="button"
          className="wb-btn wb-btn-sm"
          data-active={activeTool === 'pick_goal'}
          disabled={!canPickGoal}
          title={canPickGoal ? (isGoalLive ? '在 3D/2D 地图上点击拾取导航目标点' : undefined) : goalDisabledTitle}
          onClick={() => {
            const next = activeTool === 'pick_goal' ? 'pan' : 'pick_goal';
            setActiveTool(next);
            if (next === 'pick_goal' && isGoalLive && layoutTier !== 'narrow' && !taskPanelOpen) {
              setTaskPanelOpen(true);
            }
          }}
        >
          <MapPin size={13} />
          导航目标点
        </button>
      </div>

      <div className="wb-toolbar-group">
        <div
          className="wb-segmented"
          style={{ width: 92 }}
          role="group"
          aria-label="2D 俯视与 3D 透视切换（独立于建图模式）"
        >
          <button
            type="button"
            className="wb-segmented-btn wb-mono"
            style={{ height: 22 }}
            data-active={viewMode === '2d'}
            onClick={() => setViewMode('2d')}
          >
            2D
          </button>
          <button
            type="button"
            className="wb-segmented-btn wb-mono"
            style={{ height: 22 }}
            data-active={viewMode === '3d'}
            onClick={() => setViewMode('3d')}
          >
            3D
          </button>
        </div>

        <button
          type="button"
          className="wb-btn wb-btn-sm"
          data-active={followRobot}
          disabled={localMapOpen}
          onClick={() => setFollowRobot(!followRobot)}
        >
          <Crosshair size={13} />
          跟随机器人
        </button>

        {layoutTier !== 'narrow' && !taskPanelOpen && (
          <button
            type="button"
            className="wb-btn wb-btn-sm"
            onClick={() => setTaskPanelOpen(true)}
          >
            <PanelRight size={13} />
            展开任务栏
          </button>
        )}
        <MapTools />
      </div>
    </div>
  );
}
