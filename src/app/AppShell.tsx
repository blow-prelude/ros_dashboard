import { useDataSource } from '@/data/useDataSource';
import { useEffect } from 'react';
import { ChevronLeft, ChevronRight, Keyboard, Map as MapIcon, MapPin, Play } from 'lucide-react';
import { useUiStore } from '@/app/uiStore';
import { usePlannerInspector } from '@/app/usePlannerInspector';
import { PHASE_NOTICES } from '@/config/workbenchConfig';
import { LIVE_PROFILES, matchesLivePreset, WORKBENCH_PRESETS } from '@/config/presetRegistry';
import { LOCAL_MAP_FRAME } from '@/config/mapImportConfig';
import { TopStatusBar } from '@/features/connection/TopStatusBar';
import { ConnectionModal } from '@/features/connection/ConnectionModal';
import { LayerPanel } from '@/features/layers/LayerPanel';
import { TeleopPanel } from '@/features/teleop/TeleopPanel';
import { TeleopSettingsModal } from '@/features/teleop/TeleopSettingsModal';
import { SceneToolbar } from '@/features/viewport/SceneToolbar';
import { RobotViewport } from '@/features/viewport/RobotViewport';
import { TopicInspector } from '@/features/topics/TopicInspector';
import { TaskPanel } from '@/features/tasks/TaskPanel';

export function AppShell() {
  const source = useDataSource();
  const plannerActions = usePlannerInspector(source);
  const isLive = source.mode === 'live';
  const layers = useUiStore((s) => s.layers);
  const presetProfile = useUiStore((s) => WORKBENCH_PRESETS[s.presetId].liveProfile);

  useEffect(() => {
    const matches = source.mode === 'mock' || matchesLivePreset(source.liveProfile, presetProfile);
    const topics = matches
      ? [...new Set(layers.flatMap((layer) =>
        layer.visible && 'topic' in layer && layer.topic && !layer.topic.startsWith('local://') ? [layer.topic] : []))]
      : [];
    source.setLayerTopics?.(topics);
  }, [source, layers, presetProfile]);
  const layoutTier = useUiStore((s) => s.layoutTier);
  const leftTab = useUiStore((s) => s.leftTab);
  const teleopPanelOpen = useUiStore((s) => s.teleopPanelOpen);
  const taskPanelOpen = useUiStore((s) => s.taskPanelOpen);
  const activeDrawer = useUiStore((s) => s.activeDrawer);
  const fixedFrame = useUiStore((s) => s.fixedFrame);
  const sceneView = useUiStore((s) => s.sceneView);

  const syncLayoutTier = useUiStore((s) => s.syncLayoutTier);
  const setLeftTab = useUiStore((s) => s.setLeftTab);
  const setTeleopPanelOpen = useUiStore((s) => s.setTeleopPanelOpen);
  const setTaskPanelOpen = useUiStore((s) => s.setTaskPanelOpen);
  const setActiveDrawer = useUiStore((s) => s.setActiveDrawer);

  // Responsive viewport tier synchronization
  useEffect(() => {
    const onResize = () => syncLayoutTier(window.innerWidth);
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [syncLayoutTier]);

  // Escape closes narrow-screen drawers
  useEffect(() => {
    if (activeDrawer === 'none') return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        setActiveDrawer('none');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeDrawer, setActiveDrawer]);

  const tierLabel =
    layoutTier === 'wide' ? '大屏展开态' : layoutTier === 'laptop' ? '笔记本自适应态' : '窄屏抽屉态';

  return (
    <div className="wb-root" data-tier={layoutTier}>
      <TopStatusBar />

      <main className="wb-body">
        {/* Wide (>=1680px): Dual left columns (Teleop + Layers) */}
        {layoutTier === 'wide' && (
          <>
            {teleopPanelOpen ? (
              <div className="wb-col-teleop"><TeleopPanel /></div>
            ) : (
              <button type="button" className="wb-teleop-rail" aria-label="展开键盘遥控栏"
                onClick={() => setTeleopPanelOpen(true)}>
                <ChevronRight size={16} color="var(--color-accent)" />
                <span className="wb-task-rail-label">键盘遥控</span>
                <Keyboard size={15} />
              </button>
            )}
            <div className="wb-col-layers">
              <LayerPanel />
            </div>
          </>
        )}

        {/* Laptop (1280-1679px): Merged left column with [显示图层 | 键盘遥控] Tab */}
        {layoutTier === 'laptop' && (
          <div className="wb-col-left-merged">
            <section className="wb-panel" aria-label="左侧图层与遥控面板">
              <div style={{ padding: '10px 10px 8px', borderBottom: '1px solid var(--color-border)' }}>
                <div className="wb-segmented" role="tablist" aria-label="切换图层与遥控">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={leftTab === 'layers'}
                    className="wb-segmented-btn"
                    data-active={leftTab === 'layers'}
                    onClick={() => setLeftTab('layers')}
                  >
                    显示图层
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={leftTab === 'teleop'}
                    className="wb-segmented-btn"
                    data-active={leftTab === 'teleop'}
                    onClick={() => setLeftTab('teleop')}
                  >
                    键盘遥控
                  </button>
                </div>
              </div>
              {leftTab === 'layers' ? <LayerPanel embeddedInTab /> : <TeleopPanel embeddedInTab />}
            </section>
          </div>
        )}

        {/* Center Workspace: Scene Toolbar + 3D/2D Viewport + Bottom Topic Inspector */}
        <div className="wb-center">
          <SceneToolbar />
          <RobotViewport />
          <TopicInspector />
        </div>

        {/* Right Task Panel: inline on wide, overlay on laptop when open, rail when collapsed */}
        {layoutTier === 'wide' &&
          (taskPanelOpen ? (
            <div className="wb-col-task">
              <TaskPanel {...plannerActions} />
            </div>
          ) : (
            <button
              type="button"
              className="wb-task-rail"
              aria-label="展开任务控制栏"
              onClick={() => setTaskPanelOpen(true)}
            >
              <ChevronLeft size={16} color="var(--color-accent)" />
              <span className="wb-task-rail-label">任务控制</span>
              <MapPin size={15} />
              <MapIcon size={15} />
              <Play size={15} />
            </button>
          ))}

        {layoutTier === 'laptop' &&
          (taskPanelOpen ? (
            <div className="wb-col-task-overlay">
              <TaskPanel {...plannerActions} />
            </div>
          ) : (
            <button
              type="button"
              className="wb-task-rail"
              aria-label="展开任务控制栏"
              onClick={() => setTaskPanelOpen(true)}
            >
              <ChevronLeft size={16} color="var(--color-accent)" />
              <span className="wb-task-rail-label">任务控制</span>
              <MapPin size={15} />
              <MapIcon size={15} />
              <Play size={15} />
            </button>
          ))}

        {/* Narrow (<1280px): Single active drawer overlay */}
        {layoutTier === 'narrow' && activeDrawer !== 'none' && (
          <>
            <div
              className="wb-drawer-backdrop"
              onClick={() => setActiveDrawer('none')}
              aria-hidden="true"
            />
            <div
              className="wb-drawer"
              data-side={activeDrawer === 'tasks' ? 'right' : 'left'}
              role="dialog"
              aria-label="侧栏抽屉"
            >
              {activeDrawer === 'teleop' && <TeleopPanel />}
              {activeDrawer === 'layers' && <LayerPanel />}
              {activeDrawer === 'tasks' && <TaskPanel {...plannerActions} />}
            </div>
          </>
        )}
      </main>

      <footer className="wb-footer">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {!isLive && <span className="wb-status-dot" data-status="disconnected" style={{ width: 6, height: 6 }} />}
          <span>{isLive ? LIVE_PROFILES[source.liveProfile ?? 'a2w'].badge : PHASE_NOTICES.demoFooter}</span>
          <span className="wb-mono">Fixed frame: {sceneView === 'local_map' ? LOCAL_MAP_FRAME : fixedFrame} · 单位 m / rad / °</span>
        </div>
        <span className="wb-mono">ROS Console {isLive ? 'Phase 2' : 'Phase 1'} · {tierLabel}</span>
      </footer>

      {/* Global Dialogs */}
      <ConnectionModal />
      <TeleopSettingsModal />
    </div>
  );
}
