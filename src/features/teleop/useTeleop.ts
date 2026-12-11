import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useUiStore } from '@/app/uiStore';
import { TELEOP_GATEWAY_CONFIG } from '@/config/teleopGatewayConfig';
import type {
  RobotTeleopContract, TeleopAck, TeleopActionId, TeleopActionParams, TeleopExtensionAction,
} from '@/data/contracts';
import { useDataSource } from '@/data/useDataSource';
import { computeTeleopTwist, effectiveTeleopLimits, TELEOP_ACTION_SPECS } from './teleopConfig';

interface ExtensionRequest {
  action: TeleopExtensionAction;
  params?: TeleopActionParams;
  confirmation?: { title: string; description: string };
}

interface MotionSegment {
  action: TeleopActionId;
  deadlineMs: number;
  firstFrame: boolean;
}

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement) return !['button', 'checkbox', 'radio', 'range', 'submit'].includes(target.type);
  const editable = target.closest('[contenteditable]');
  return target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement ||
    (editable !== null && editable.getAttribute('contenteditable') !== 'false');
}

export function useTeleopSnapshot(control: RobotTeleopContract | undefined) {
  const subscribe = useCallback((notify: () => void) => control?.subscribe(notify) ?? (() => undefined), [control]);
  const readSnapshot = useCallback(() => control?.getSnapshot() ?? null, [control]);
  return useSyncExternalStore(subscribe, readSnapshot);
}

export function useTeleop() {
  const control = useDataSource().teleop;
  const snapshot = useTeleopSnapshot(control);
  const requested = useUiStore((state) => state.teleopEnabled);
  const [activeAction, setActiveAction] = useState<TeleopActionId | null>(null);
  const [notice, setNotice] = useState('');
  const [confirmation, setConfirmation] = useState<ExtensionRequest | null>(null);
  const [actionPending, setActionPending] = useState(false);
  const segmentRef = useRef<MotionSegment | null>(null);
  const heartbeatRef = useRef<ReturnType<typeof setInterval>>();
  const confirmationRef = useRef<ExtensionRequest | null>(null);
  const actionPendingRef = useRef(false);
  const actionVersionRef = useRef(0);

  const endHeartbeat = useCallback(() => {
    segmentRef.current = null;
    clearInterval(heartbeatRef.current);
    heartbeatRef.current = undefined;
  }, []);

  const clearDirection = useCallback(() => {
    endHeartbeat();
    setActiveAction(null);
  }, [endHeartbeat]);

  const stop = useCallback((scope: 'session' | 'global') => {
    clearDirection();
    control?.stop(scope);
  }, [clearDirection, control]);

  const cancelConfirmation = useCallback(() => {
    confirmationRef.current = null;
    setConfirmation(null);
  }, []);

  const disable = useCallback(() => useUiStore.getState().setTeleopEnabled(false), []);

  const enable = () => {
    if (!control?.getSnapshot().canAcquire) return;
    setNotice('');
    useUiStore.getState().setTeleopEnabled(true);
    control.acquire();
    if (control.getSnapshot().lease === 'none') disable();
  };

  const tick = useCallback(() => {
    const segment = segmentRef.current;
    const current = control?.getSnapshot();
    if (!segment || !control || !current) return;

    if (performance.now() >= segment.deadlineMs) {
      stop('session');
      setNotice('已达单次持续上限，已自动停车');
      return;
    }

    const { capabilities, state } = current;
    const ui = useUiStore.getState();
    if (!ui.teleopEnabled || !current.motionReady || !capabilities || !state) {
      stop('session');
      return;
    }
    const limits = effectiveTeleopLimits(ui.teleopSettings.limits, capabilities, state.effectiveCaps);
    const result = control.sendVelocity(computeTeleopTwist(segment.action, limits), segment.firstFrame);
    if (result === 'sent') segment.firstFrame = false;
    if (result === 'blocked' && segmentRef.current === segment) stop('session');
  }, [control, stop]);

  const activate = useCallback((action: TeleopActionId) => {
    const current = control?.getSnapshot();
    if (!current || current.operatorConnection !== 'connected') return;
    if (action === 'stop') {
      cancelConfirmation();
      stop('global');
      return;
    }

    const ui = useUiStore.getState();
    if (!ui.teleopEnabled || ui.connectionModalOpen || ui.teleopSettingsModalOpen || ui.pipVideoExpandedModal ||
        !current.motionReady || current.lease !== 'held' || !current.capabilities ||
        confirmationRef.current || actionPendingRef.current) return;
    if (!current.capabilities.supportsStrafe && (action === 'strafeLeft' || action === 'strafeRight')) {
      stop('session');
      setNotice('差速底盘已过滤平移指令');
      return;
    }

    endHeartbeat();
    const segment: MotionSegment = {
      action,
      deadlineMs: performance.now() + current.capabilities.latchMaxDurationSec * 1_000,
      firstFrame: true,
    };
    segmentRef.current = segment;
    setActiveAction(action);
    setNotice('');
    tick();
    if (segmentRef.current === segment) heartbeatRef.current = setInterval(tick, TELEOP_GATEWAY_CONFIG.heartbeatMs);
  }, [cancelConfirmation, control, endHeartbeat, stop, tick]);

  useEffect(() => {
    if (!control) return;
    const unsubscribeUi = useUiStore.subscribe((next, previous) => {
      if (previous.teleopEnabled && !next.teleopEnabled) {
        clearDirection();
        cancelConfirmation();
        if (control.getSnapshot().lease !== 'none') control.release();
      }
    });
    let previousLease = control.getSnapshot().lease;
    const unsubscribeControl = control.subscribe(() => {
      const current = control.getSnapshot();
      const lostLease = previousLease !== 'none' && current.lease === 'none';
      previousLease = current.lease;
      if (lostLease) disable();
      if (segmentRef.current && !current.motionReady) stop('session');
      if (current.operatorConnection !== 'connected') cancelConfirmation();
    });
    const onKeyDown = (event: KeyboardEvent) => {
      const ui = useUiStore.getState();
      if (event.defaultPrevented || event.repeat || event.isComposing || event.ctrlKey || event.metaKey ||
          event.altKey || isEditable(event.target) || ui.connectionModalOpen ||
          ui.teleopSettingsModalOpen || ui.pipVideoExpandedModal) return;

      const key = event.key.toLowerCase();
      const shortcut = key === 'escape' || key === ' ';
      // Preserve native Space activation in dialogs and default Escape when the panel is idle.
      if (key === ' ' && confirmationRef.current) return;
      const operating = ui.teleopEnabled || confirmationRef.current !== null;
      if (shortcut && !operating) return;
      const action = shortcut ? 'stop' : TELEOP_ACTION_SPECS.find(({ id }) => ui.teleopSettings.keyMap[id] === key)?.id;
      if (!action || (action !== 'stop' && !operating) || control.getSnapshot().operatorConnection !== 'connected') return;

      event.preventDefault();
      activate(action);
    };
    const onBlur = () => { cancelConfirmation(); disable(); };
    const onVisibilityChange = () => { if (document.hidden) onBlur(); };
    const onFocusIn = (event: FocusEvent) => { if (isEditable(event.target)) onBlur(); };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('pagehide', onBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      unsubscribeUi();
      unsubscribeControl();
      endHeartbeat();
      if (useUiStore.getState().teleopEnabled) disable();
      if (control.getSnapshot().lease !== 'none') control.release();
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('pagehide', onBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      document.removeEventListener('focusin', onFocusIn);
    };
  }, [activate, cancelConfirmation, clearDirection, control, disable, endHeartbeat, stop]);

  const runAction = async (send: () => Promise<TeleopAck>) => {
    const version = ++actionVersionRef.current;
    actionPendingRef.current = true;
    setActionPending(true);
    setNotice('');
    try {
      const ack = await send();
      if (version === actionVersionRef.current) setNotice(ack.message);
    } catch (error) {
      if (version === actionVersionRef.current) {
        setNotice(error instanceof Error ? error.message : '未能收到动作回执');
      }
    } finally {
      if (version === actionVersionRef.current) {
        actionPendingRef.current = false;
        setActionPending(false);
      }
    }
  };

  const dispatch = (request: ExtensionRequest) => {
    const current = control?.getSnapshot();
    if (!control || current?.operatorConnection !== 'connected' ||
        (request.action !== 'damp' && current.lease !== 'held')) return;
    void runAction(() => control.dispatchAction(request.action, request.params));
  };

  const requestExtension = (request: ExtensionRequest) => {
    const current = control?.getSnapshot();
    if (!control || current?.operatorConnection !== 'connected' ||
        (actionPendingRef.current && request.action !== 'damp') || confirmationRef.current || (request.action !== 'damp' && current.lease !== 'held')) return;
    if (current.lease === 'held') stop('session');
    if (request.action !== 'damp' && control.getSnapshot().lease !== 'held') return;
    if (request.confirmation) {
      confirmationRef.current = request;
      setConfirmation(request);
    } else {
      dispatch(request);
    }
  };

  const confirm = () => {
    const request = confirmationRef.current;
    if (!request) return;
    cancelConfirmation();
    dispatch(request);
  };

  const engageEstop = () => {
    clearDirection();
    cancelConfirmation();
    control?.engageEstop();
  };

  const resetEstop = () => {
    if (control && !actionPendingRef.current) void runAction(() => control.resetEstop());
  };

  return {
    snapshot,
    enabled: requested && snapshot?.lease === 'held',
    acquiring: requested && snapshot?.lease === 'acquiring',
    activeAction,
    notice,
    confirmation,
    actionPending,
    enable,
    disable,
    activate,
    connectOperator: () => control?.connectOperator(),
    requestExtension,
    cancelConfirmation,
    confirm,
    engageEstop,
    resetEstop,
  };
}
