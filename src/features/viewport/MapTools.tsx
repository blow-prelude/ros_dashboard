import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type ChangeEvent, type FocusEvent, type KeyboardEvent, type PointerEvent,
} from 'react';
import { createPortal, flushSync } from 'react-dom';
import { ChevronDown, ChevronRight, FolderOpen, Layers, Map, Save, X } from 'lucide-react';
import { useUiStore } from '@/app/uiStore';
import { isMapSaveTerminal, MAP_SAVE_CONFIG, MAP_SAVE_STAGE_LABELS, MAP_SAVE_UNAVAILABLE } from '@/config/mapSaveConfig';
import { MapSaveHttpError, type MapSaveCapabilityStatus, type MapSaveFormat, type MapSaveJob,
  type MapSaveRequest, type RobotDataSource } from '@/data/contracts';
import { useDataSource, useLocalMapSnapshot, useLocalMapSource } from '@/data/useDataSource';
import { MapSaveModal } from './MapSaveModal';

type Tracking =
  | { kind: 'request'; request: MapSaveRequest; retryReady: boolean }
  | { kind: 'job'; robotInstanceId: string; job: MapSaveJob; expired?: true };

type SaveRejection = { request: MapSaveRequest; error: MapSaveHttpError };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '地图保存服务通信失败';
}

function useMapSave(robot: RobotDataSource, connected: boolean, generation: number) {
  const api = useMemo(() => {
    const { getMapSaveStatus, startMapSave, getMapSaveJob, cancelMapSaveJob } = robot;
    if (robot.mode !== 'live' || robot.liveProfile === 'generic' ||
      !getMapSaveStatus || !startMapSave || !getMapSaveJob || !cancelMapSaveJob) return null;
    return {
      status: getMapSaveStatus.bind(robot), start: startMapSave.bind(robot),
      job: getMapSaveJob.bind(robot), cancel: cancelMapSaveJob.bind(robot),
    };
  }, [robot]);
  const [capability, setCapability] = useState<MapSaveCapabilityStatus | null>(null);
  const [probeError, setProbeError] = useState('');
  const [checking, setChecking] = useState(false);
  const [tracking, setTracking] = useState<Tracking | null>(null);
  const [busy, setBusy] = useState(false);
  const [progressError, setProgressError] = useState('');
  const [rejection, setRejection] = useState<SaveRejection | null>(null);
  const session = useRef<AbortController>();
  const probing = useRef<AbortSignal>();
  const operation = useRef<AbortSignal>();

  useLayoutEffect(() => {
    const controller = new AbortController();
    session.current = controller;
    setBusy(false);
    setChecking(false);
    setProbeError('');
    return () => controller.abort();
  }, [generation]);

  const probe = useCallback(() => {
    const signal = session.current?.signal;
    if (!api || !connected || !signal || signal.aborted || probing.current === signal) return;
    probing.current = signal;
    setChecking(true);
    void api.status(signal).then((next) => {
      if (signal.aborted) return;
      setCapability(next);
      setProbeError('');
      const job = next.activeJob;
      if (job) setTracking((current) => current ?? { kind: 'job', robotInstanceId: next.robotInstanceId, job });
    }).catch((error: unknown) => {
      if (!signal.aborted) setProbeError(errorMessage(error));
    }).finally(() => {
      if (probing.current === signal) probing.current = undefined;
      if (!signal.aborted) setChecking(false);
    });
  }, [api, connected]);

  const request = tracking?.kind === 'request' ? tracking.request : undefined;
  const job = tracking?.kind === 'job' ? tracking.job : undefined;
  const expired = tracking?.kind === 'job' && tracking.expired === true;
  const active = Boolean(request || (job && !expired && !isMapSaveTerminal(job.status)));
  const jobId = job?.jobId;
  const trackedRobot = tracking?.kind === 'job' ? tracking.robotInstanceId : request?.expectedRobotInstanceId;
  const lastPollGeneration = useRef(generation);

  useEffect(() => {
    if (!active) probe();
  }, [active, generation, probe]);

  useEffect(() => {
    if (!api || !connected || !active || busy || !trackedRobot) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    const updateJob = (next: MapSaveJob) => {
      setTracking({ kind: 'job', robotInstanceId: trackedRobot, job: next });
      setProgressError('');
    };
    const poll = async () => {
      try {
        if (jobId) {
          try {
            const next = await api.job(jobId, signal);
            if (!signal.aborted) updateJob(next);
            return;
          } catch (error) {
            if (signal.aborted || !(error instanceof MapSaveHttpError) || error.status !== 404) throw error;
          }
        }
        const next = await api.status(signal);
        if (signal.aborted) return;
        setCapability(next);
        setProbeError('');
        if (next.robotInstanceId !== trackedRobot) {
          setTracking(null);
          setProgressError('被控端已改变，原地图保存任务无法在当前网关查询');
          return;
        }
        const matches = (candidate: MapSaveJob) => jobId ? candidate.jobId === jobId :
          candidate.clientRequestId === request?.clientRequestId;
        const found = next.activeJob && matches(next.activeJob) ? next.activeJob : next.recentJobs.find(matches);
        if (found) updateJob(found);
        else if (request) {
          setTracking({ kind: 'request', request, retryReady: next.supported });
          setProgressError('');
        }
        else {
          setTracking((current) => current?.kind === 'job' ? { ...current, expired: true } : current);
          setProgressError('被控端已无此任务记录，请核实保存目录');
        }
      } catch (error) {
        if (!signal.aborted) setProgressError(errorMessage(error));
      } finally {
        if (!signal.aborted) timer = setTimeout(() => void poll(), MAP_SAVE_CONFIG.pollIntervalMs);
      }
    };
    const reconnected = lastPollGeneration.current !== generation;
    lastPollGeneration.current = generation;
    timer = setTimeout(() => void poll(), reconnected ? 0 : MAP_SAVE_CONFIG.pollIntervalMs);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [active, api, busy, connected, generation, jobId, request, trackedRobot]);

  const submit = async (input: MapSaveRequest) => {
    const signal = session.current?.signal;
    if (!api || !connected || !signal || signal.aborted || operation.current === signal) return;
    operation.current = signal;
    setBusy(true);
    setProgressError('');
    setRejection(null);
    setTracking({ kind: 'request', request: input, retryReady: false });
    try {
      const result = await api.start(input, signal);
      if (!signal.aborted) setTracking({ kind: 'job', robotInstanceId: input.expectedRobotInstanceId, job: result });
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof MapSaveHttpError && ((error.status < 500 && error.status !== 408) ||
        (error.status === 503 && error.code))) {
        setTracking(null);
        setRejection({ request: input, error });
        if (error.code === 'JOB_IN_PROGRESS' || error.code === 'ROBOT_MISMATCH') probe();
      } else {
        setProgressError(`${errorMessage(error)}。正在核对被控端是否已创建任务。`);
      }
    } finally {
      if (operation.current === signal) operation.current = undefined;
      if (!signal.aborted) setBusy(false);
    }
  };

  const cancel = async () => {
    const signal = session.current?.signal;
    if (!api || !job || !trackedRobot || !connected || !signal || signal.aborted || operation.current === signal) return;
    operation.current = signal;
    setBusy(true);
    setProgressError('');
    try {
      const next = await api.cancel(job.jobId, signal);
      if (!signal.aborted) setTracking({ kind: 'job', robotInstanceId: trackedRobot, job: next });
    } catch (error) {
      if (!signal.aborted) setProgressError(errorMessage(error));
    } finally {
      if (operation.current === signal) operation.current = undefined;
      if (!signal.aborted) setBusy(false);
    }
  };

  const reason = robot.mode === 'mock' ? MAP_SAVE_UNAVAILABLE.mock : !connected ? MAP_SAVE_UNAVAILABLE.disconnected :
    !api ? MAP_SAVE_UNAVAILABLE.unsupported : probeError || (!capability ? MAP_SAVE_UNAVAILABLE.checking :
      !capability.supported ? MAP_SAVE_UNAVAILABLE.unsupported : '');

  const dismiss = () => { setTracking(null); setProgressError(''); };
  const prepareForm = () => { setRejection(null); setProgressError(''); probe(); };
  return { active, busy, cancel, capability, checking, dismiss, expired, job, probe, progressError, reason, rejection,
    prepareForm, request, resetRejection: () => setRejection(null), retryReady: tracking?.kind === 'request' && tracking.retryReady, submit };
}

export function MapTools() {
  const robot = useDataSource();
  const [connection, setConnection] = useState(() => ({
    robot, status: robot.getStatus(), deviceId: robot.getActiveDevice()?.id, generation: 0, targetGeneration: 0,
  }));
  useLayoutEffect(() => robot.subscribeStatus((status, device) => setConnection((previous) => {
    const deviceId = device?.id ?? (previous.robot === robot ? previous.deviceId : undefined);
    const targetChanged = previous.robot !== robot || (previous.deviceId !== undefined && previous.deviceId !== deviceId);
    if (!targetChanged && previous.status === status && previous.deviceId === deviceId) return previous;
    return { robot, status, deviceId, generation: previous.generation + 1,
      targetGeneration: previous.targetGeneration + Number(targetChanged) };
  })), [robot]);

  if (connection.robot !== robot) return null;
  return <MapToolsSession key={connection.targetGeneration} robot={robot} connected={connection.status === 'connected'}
    generation={connection.generation} />;
}

function MapToolsSession({ robot, connected, generation }: { robot: RobotDataSource; connected: boolean; generation: number }) {
  const importer = useLocalMapSource();
  const { map, status, error } = useLocalMapSnapshot();
  const sceneView = useUiStore((state) => state.sceneView);
  const setSceneView = useUiStore((state) => state.setSceneView);
  const showImportedMap = useUiStore((state) => state.showImportedMap);
  const setTeleopEnabled = useUiStore((state) => state.setTeleopEnabled);
  const save = useMapSave(robot, connected, generation);
  const [modal, setModal] = useState<{ format: MapSaveFormat | null; previousJobId?: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [submenuOpen, setSubmenuOpen] = useState(false);
  const dropdownId = useId();
  const submenuId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const primaryRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const overlayPicker = useRef<HTMLInputElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>();
  const focusFirstChild = useRef(false);

  const closeMenu = useCallback(() => {
    clearTimeout(hoverTimer.current);
    focusFirstChild.current = false;
    setSubmenuOpen(false);
    setOpen(false);
  }, []);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: globalThis.PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && !triggerRef.current?.contains(target) && !menuRef.current?.contains(target)) closeMenu();
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [closeMenu, open]);
  useEffect(() => () => clearTimeout(hoverTimer.current), []);

  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    const primary = primaryRef.current;
    const submenu = submenuRef.current;
    const saveRow = saveButton.current;
    if (!open || !trigger || !primary || !submenu || !saveRow) return;
    const measure = () => {
      const { menuGapPx: gap, menuViewportPaddingPx: pad } = MAP_SAVE_CONFIG;
      const anchor = trigger.getBoundingClientRect();
      const { width: w1, height: h1, top: currentTop } = primary.getBoundingClientRect();
      const { width: w2, height: h2 } = submenu.getBoundingClientRect();
      const { innerWidth: width, innerHeight: height } = window;
      const stacked = width < w1 + gap + w2 + 2 * pad;
      const reservedWidth = stacked ? Math.max(w1, w2) : w1 + gap + w2;
      const reservedHeight = stacked && submenuOpen ? h1 + gap + h2 : h1;
      const left = Math.max(pad, Math.min(anchor.right - w1, width - pad - reservedWidth));
      const below = anchor.bottom + gap;
      const preferredTop = below + reservedHeight <= height - pad ? below : anchor.top - gap - reservedHeight;
      const top = Math.max(pad, Math.min(preferredTop, height - pad - reservedHeight));
      const submenuTop = stacked ? top + h1 + gap : top + saveRow.getBoundingClientRect().top - currentTop;
      primary.style.left = `${left}px`;
      primary.style.top = `${top}px`;
      submenu.style.left = `${stacked ? left : left + w1 + gap}px`;
      submenu.style.top = `${Math.max(pad, Math.min(submenuTop, height - pad - h2))}px`;
      submenu.dataset.stacked = String(stacked);
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(primary);
    observer?.observe(submenu);
    const toolbar = trigger.closest('[role="toolbar"]');
    if (toolbar) observer?.observe(toolbar);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [open, submenuOpen]);

  useLayoutEffect(() => { if (open) primaryRef.current?.querySelector('button')?.focus(); }, [open]);
  useLayoutEffect(() => {
    if (submenuOpen && focusFirstChild.current) {
      focusFirstChild.current = false;
      submenuRef.current?.querySelector('button')?.focus();
    }
  }, [submenuOpen]);

  const restoreFocus = () => triggerRef.current?.focus();
  const handleBlur = (event: FocusEvent) => {
    const next = event.relatedTarget;
    if (!(next instanceof Node) || (!triggerRef.current?.contains(next) && !menuRef.current?.contains(next))) closeMenu();
  };
  const revealSubmenu = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return;
    clearTimeout(hoverTimer.current);
    setSubmenuOpen(true);
  };
  const deferSubmenuClose = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return;
    clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(() => {
      if (!submenuRef.current?.contains(document.activeElement)) setSubmenuOpen(false);
    }, MAP_SAVE_CONFIG.hoverCloseDelayMs);
  };

  const handleMenuKey = (event: KeyboardEvent) => {
    const fromChild = submenuRef.current?.contains(event.target as Node);
    if (submenuOpen && (event.key === 'ArrowLeft' || event.key === 'Escape')) {
      clearTimeout(hoverTimer.current);
      setSubmenuOpen(false);
      saveButton.current?.focus();
    } else if (event.key === 'Escape') {
      closeMenu();
      restoreFocus();
    } else if ((event.key === 'ArrowRight' || event.key === 'Enter' || event.key === ' ') && event.target === saveButton.current) {
      clearTimeout(hoverTimer.current);
      if (submenuOpen) submenuRef.current?.querySelector('button')?.focus();
      else {
        focusFirstChild.current = true;
        setSubmenuOpen(true);
      }
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const menu = fromChild ? submenuRef.current : primaryRef.current;
      const items = Array.from(menu?.querySelectorAll('button') ?? []);
      const index = items.indexOf(event.target as HTMLButtonElement);
      const step = event.key === 'ArrowDown' ? 1 : -1;
      items[(index + step + items.length) % items.length]?.focus();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const stopTeleop = () => {
    if (robot.mode === 'mock') robot.demoControls.setTwist({ vx: 0, vy: 0, wz: 0 });
    setTeleopEnabled(false);
  };

  const showSave = (format: MapSaveFormat | 'progress') => {
    flushSync(closeMenu);
    stopTeleop();
    if (format !== 'progress' && !save.active) save.prepareForm();
    setModal({ format: save.active || format === 'progress' ? null : format, previousJobId: save.job?.jobId });
  };

  const chooseFiles = (input: HTMLInputElement | null) => {
    stopTeleop();
    closeMenu();
    restoreFocus();
    if (input) {
      input.value = '';
      input.click();
    }
  };

  const handleFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    if (!files.length) return;
    void importer.load(files).then((loaded) => {
      const { map } = importer.getSnapshot();
      if (loaded && map) showImportedMap(map.pcd ? 'pcd' : 'tomogram', false);
    });
  };

  const handleOverlay = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    if (!file) return;
    void importer.overlay(file).then((layer) => {
      if (layer) showImportedMap(layer, true);
    });
  };

  const saveDisabled = Boolean(save.reason) && !(connected && save.active);
  const progressLabel = save.expired ? '保存任务记录已过期' : save.job ? MAP_SAVE_STAGE_LABELS[save.job.status] :
    save.busy ? '正在提交保存任务' : '正在核对保存任务';
  const modalTracksJob = modal?.format === null || save.active || Boolean(save.job && save.job.jobId !== modal?.previousJobId);

  return (
    <>
      {map && <div className="wb-segmented wb-map-source" role="group" aria-label="场景来源">
        <button type="button" className="wb-segmented-btn" aria-pressed={sceneView === 'scene'}
          data-active={sceneView === 'scene'} onClick={() => setSceneView('scene')}>场景</button>
        <button type="button" className="wb-segmented-btn" aria-pressed={sceneView === 'local_map'}
          data-active={sceneView === 'local_map'} onClick={() => setSceneView('local_map')}>本地地图</button>
      </div>}
      <div className="wb-map-tools">
        <button type="button" className="wb-btn wb-btn-sm" ref={triggerRef}
          aria-haspopup="menu" aria-expanded={open} aria-controls={open ? dropdownId : undefined}
          onBlur={handleBlur} onKeyDown={(event) => {
            if (event.key === 'Escape' && open) handleMenuKey(event);
            if (event.key === 'ArrowDown' && !open) {
              event.preventDefault();
              setOpen(true);
              if (!save.active) save.probe();
            }
          }} onClick={() => {
            if (open) closeMenu();
            else {
              setOpen(true);
              if (!save.active) save.probe();
            }
          }}>
          <Map size={14} />地图工具<ChevronDown size={12} />
        </button>
        {open && createPortal(<div className="wb-map-menu" ref={menuRef} onBlur={handleBlur} onKeyDown={handleMenuKey}>
          <div id={dropdownId} className="wb-map-dropdown" ref={primaryRef} role="menu" aria-label="地图工具">
            <button type="button" role="menuitem" className="wb-btn wb-btn-sm" onClick={() => chooseFiles(picker.current)}>
              <FolderOpen size={14} />加载地图
            </button>
            {map && <button type="button" role="menuitem" className="wb-btn wb-btn-sm" onClick={() => chooseFiles(overlayPicker.current)}
              title="按文件坐标叠加。同格式文件会更新对应图层。"><Layers size={14} />叠加图层</button>}
            <button type="button" role="menuitem" className="wb-btn wb-btn-sm" ref={saveButton} aria-haspopup="menu"
              aria-expanded={submenuOpen} aria-controls={submenuId} onPointerEnter={revealSubmenu} onPointerLeave={deferSubmenuClose}
              onClick={() => { clearTimeout(hoverTimer.current); setSubmenuOpen(!submenuOpen); }}>
              <Save size={14} />保存地图<ChevronRight className="wb-map-menu-arrow" size={12} />
            </button>
          </div>
          <div id={submenuId} className="wb-map-submenu" ref={submenuRef} role="menu" aria-label="地图保存格式"
            aria-hidden={!submenuOpen} data-open={submenuOpen} onPointerEnter={revealSubmenu} onPointerLeave={deferSubmenuClose}>
            <div className="wb-map-dropdown wb-map-submenu-items">
              {(['pcd', 'pickle'] as const).map((format) => <button key={format} type="button" role="menuitem"
                tabIndex={submenuOpen ? 0 : -1} className="wb-btn wb-btn-sm" aria-disabled={saveDisabled}
                aria-describedby={saveDisabled ? `${submenuId}-reason` : undefined} title={saveDisabled ? save.reason : undefined}
                onClick={() => { if (!saveDisabled) showSave(format); }}>
                {format === 'pcd' ? '保存 PCD' : '保存 Pickle'}
              </button>)}
              {saveDisabled && <p className="wb-hint wb-map-menu-reason" id={`${submenuId}-reason`}>{save.reason}</p>}
            </div>
          </div>
        </div>, document.body)}
        <input type="file" ref={picker} multiple accept=".pcd,.pickle" hidden
          aria-label="选择本地地图文件" onChange={handleFiles} />
        {map && <input type="file" ref={overlayPicker} accept=".pcd,.pickle" hidden
          aria-label="选择叠加地图文件" onChange={handleOverlay} />}
      </div>
      {(status === 'loading' || status === 'error' || save.job || save.request) && <div className="wb-map-overlays">
        {(save.job || save.request) && <div className="wb-map-feedback wb-map-save-status" role="group" aria-label="地图保存任务">
          <button type="button" className="wb-btn wb-btn-sm" onClick={() => showSave('progress')}>
            <Save size={13} /><span>{save.job?.mapName ?? save.request?.mapName} · {progressLabel}{!connected && save.active ? ' · 等待重连' : ''}</span>
          </button>
          {!save.active && <button type="button" className="wb-icon-btn" aria-label="关闭地图保存状态"
            onClick={save.dismiss}><X size={13} /></button>}
        </div>}
        {status === 'loading' && <div className="wb-map-feedback" role="status">
          正在读取地图…
          <button type="button" className="wb-btn wb-btn-sm" onClick={() => importer.cancel()}>取消加载</button>
        </div>}
        {status === 'error' && <div className="wb-map-feedback" role="alert">{error}</div>}
      </div>}
      {modal && <MapSaveModal
        format={modal.format} progress={modalTracksJob} busy={save.busy}
        capability={save.capability} checking={save.checking} unavailable={save.reason} connected={connected}
        job={save.job} request={save.request} rejection={save.rejection} progressError={save.progressError}
        expired={save.expired} retryReady={save.retryReady}
        onSubmit={save.submit} onCancel={save.cancel} onClearRejection={save.resetRejection}
        onClose={() => setModal(null)} onRestoreFocus={restoreFocus} />}
    </>
  );
}
