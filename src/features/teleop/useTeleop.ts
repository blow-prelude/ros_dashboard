import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useUiStore } from '@/app/uiStore';
import { TELEOP_GATEWAY_CONFIG } from '@/config/teleopGatewayConfig';
import type {
  RobotTeleopContract, TeleopActionId, TeleopActionParams, TeleopExtensionAction, TeleopSnapshot,
} from '@/data/contracts';
import { useDataSource } from '@/data/useDataSource';
import { computeTeleopTwist, effectiveTeleopLimits, TELEOP_ACTION_SPECS } from './teleopConfig';

const UNAVAILABLE_SNAPSHOT: TeleopSnapshot = {
  available: false,
  capabilities: null,
  state: null,
  motionReady: false,
  message: '当前连接未接入键盘遥控',
};

interface ExtensionRequest {
  action: TeleopExtensionAction;
  params?: TeleopActionParams;
  confirmation?: { title: string; description: string };
}

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement) return !['button', 'checkbox', 'radio', 'range', 'submit'].includes(target.type);
  const editable = target.closest('[contenteditable]');
  return target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement ||
    (editable !== null && editable.getAttribute('contenteditable') !== 'false');
}

export function useTeleopSnapshot(control: RobotTeleopContract | undefined): TeleopSnapshot {
  const subscribe = useCallback((notify: () => void) => control?.subscribe(notify) ?? (() => undefined), [control]);
  const readSnapshot = useCallback(() => control?.getSnapshot() ?? UNAVAILABLE_SNAPSHOT, [control]);
  return useSyncExternalStore(subscribe, readSnapshot);
}

/**
 * Nine-key latch control without a lease handshake: a key or click starts a 20 Hz velocity heartbeat that the
 * next direction replaces. Blur, page hiding, modal focus and disconnects all stop the robot and disarm the switch.
 */
export function useTeleop() {
  const control = useDataSource().teleop;
  const snapshot = useTeleopSnapshot(control);
  const requested = useUiStore((state) => state.teleopEnabled);
  const [activeAction, setActiveAction] = useState<TeleopActionId | null>(null);
  const [notice, setNotice] = useState('');
  const [confirmation, setConfirmation] = useState<ExtensionRequest | null>(null);
  const [actionPending, setActionPending] = useState(false);
  const segmentRef = useRef<TeleopActionId | null>(null);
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

  const stop = useCallback(() => {
    clearDirection();
    control?.stop();
  }, [clearDirection, control]);

  const cancelConfirmation = useCallback(() => {
    confirmationRef.current = null;
    setConfirmation(null);
  }, []);

  const disable = useCallback(() => useUiStore.getState().setTeleopEnabled(false), []);

  const enable = () => {
    if (!control?.getSnapshot().available) return;
    setNotice('');
    useUiStore.getState().setTeleopEnabled(true);
  };

  const tick = useCallback(() => {
    const action = segmentRef.current;
    const current = control?.getSnapshot();
    if (action === null || !control || !current) return;

    const { capabilities, state } = current;
    const ui = useUiStore.getState();
    if (!ui.teleopEnabled || !current.motionReady || !capabilities || !state) {
      stop();
      return;
    }
    const limits = effectiveTeleopLimits(ui.teleopSettings.limits, capabilities, state.effectiveCaps);
    // A congested socket only skips this frame; the robot-side watchdog stops motion if skipping ever persists.
    if (control.sendVelocity(computeTeleopTwist(action, limits)) === 'blocked' && segmentRef.current === action) stop();
  }, [control, stop]);

  const activate = useCallback((action: TeleopActionId) => {
    const current = control?.getSnapshot();
    if (!current?.available) return;
    if (action === 'stop') {
      cancelConfirmation();
      stop();
      return;
    }

    const ui = useUiStore.getState();
    if (!ui.teleopEnabled || ui.connectionModalOpen || ui.teleopSettingsModalOpen || ui.pipVideoExpandedModal ||
        !current.motionReady || confirmationRef.current || actionPendingRef.current) return;
    if (!current.capabilities?.supportsStrafe && (action === 'strafeLeft' || action === 'strafeRight')) {
      stop();
      setNotice('差速底盘已过滤平移指令');
      return;
    }

    endHeartbeat();
    segmentRef.current = action;
    setActiveAction(action);
    setNotice('');
    tick();
    if (segmentRef.current === action) heartbeatRef.current = setInterval(tick, TELEOP_GATEWAY_CONFIG.heartbeatMs);
  }, [cancelConfirmation, control, endHeartbeat, stop, tick]);


  useEffect(() => {
    if (!control) return;
    const unsubscribeUi = useUiStore.subscribe((next, previous) => {
      if (previous.teleopEnabled && !next.teleopEnabled) {
        cancelConfirmation();
        if (segmentRef.current !== null) stop();
      }
    });
    let previousAvailable = control.getSnapshot().available;
    const unsubscribeControl = control.subscribe(() => {
      const current = control.getSnapshot();
      const lostGateway = previousAvailable && !current.available;
      previousAvailable = current.available;
      if (lostGateway) disable();
      if (segmentRef.current !== null && !current.motionReady) stop();
      if (!current.available) cancelConfirmation();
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
      if (!action || (action !== 'stop' && !operating) || !control.getSnapshot().available) return;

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
      // Unmounting while moving must stop the robot now instead of waiting for its watchdog.
      if (segmentRef.current !== null) stop();
      unsubscribeUi();
      unsubscribeControl();
      endHeartbeat();
      if (useUiStore.getState().teleopEnabled) disable();
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('pagehide', onBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      document.removeEventListener('focusin', onFocusIn);
    };
  }, [activate, cancelConfirmation, control, disable, endHeartbeat, stop]);

  const runAction = async (send: () => ReturnType<RobotTeleopContract['resetEstop']>) => {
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
    if (control?.getSnapshot().available) void runAction(() => control.dispatchAction(request.action, request.params));
  };

  const requestExtension = (request: ExtensionRequest) => {
    if (!control || actionPendingRef.current || confirmationRef.current) return;
    // Opening a confirmation or dispatching an action first brings the robot to a standstill.
    if (segmentRef.current !== null) stop();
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
  }

  const resetEstop = () => {
    if (control && !actionPendingRef.current) void runAction(() => control.resetEstop());
  };

  return {
    snapshot,
    enabled: requested && snapshot?.available === true,
    activeAction,
    notice,
    confirmation,
    actionPending,
    enable,
    disable,
    activate,
    requestExtension,
    cancelConfirmation,
    confirm,
    engageEstop,
    resetEstop,
  };
}
