import { useCallback, useEffect, useRef, useState } from 'react';
import { useUiStore } from '@/app/uiStore';
import type { TeleopActionId } from '@/data/contracts';
import { useDataSource } from '@/data/useDataSource';
import { useDeviceStatus } from '@/features/connection/useDeviceStatus';
import { computeTeleopTwist, TELEOP_ACTION_SPECS } from '@/features/teleop/teleopConfig';

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

export interface UseTeleopReturn {
  pressedActions: ReadonlySet<TeleopActionId>;
  filteredStrafeActive: boolean;
  pressVirtualAction: (action: TeleopActionId) => void;
  releaseVirtualAction: (action: TeleopActionId) => void;
  stopAll: (disableSwitch?: boolean) => void;
}

/**
 * Manages keyboard + virtual button teleop with deterministic safety zeroing and
 * differential-drive strafe filtering.
 */
export function useTeleop(): UseTeleopReturn {
  const source = useDataSource();
  const { status, device } = useDeviceStatus();
  const teleopEnabled = useUiStore((s) => s.teleopEnabled);
  const teleopSettings = useUiStore((s) => s.teleopSettings);
  const connectionModalOpen = useUiStore((s) => s.connectionModalOpen);
  const teleopSettingsModalOpen = useUiStore((s) => s.teleopSettingsModalOpen);
  const setTeleopEnabled = useUiStore((s) => s.setTeleopEnabled);

  const pressedRef = useRef<Set<TeleopActionId>>(new Set());
  const [pressedActions, setPressedActions] = useState<ReadonlySet<TeleopActionId>>(() => new Set());
  const [filteredStrafeActive, setFilteredStrafeActive] = useState(false);

  const anyModalOpen = connectionModalOpen || teleopSettingsModalOpen;
  const capabilities = status === 'connected' ? device?.capabilities ?? null : null;

  const syncTwist = useCallback(() => {
    if (!teleopEnabled || anyModalOpen || status !== 'connected' || !capabilities) {
      source.demoControls.setTwist({ vx: 0, vy: 0, wz: 0 });
      setFilteredStrafeActive(false);
      return;
    }
    const { twist, filteredStrafe } = computeTeleopTwist(
      pressedRef.current,
      teleopSettings.limits,
      capabilities,
    );
    setFilteredStrafeActive(filteredStrafe);
    source.demoControls.setTwist(twist);
  }, [anyModalOpen, capabilities, source, status, teleopEnabled, teleopSettings.limits]);

  const stopAll = useCallback(
    (disableSwitch = false) => {
      pressedRef.current.clear();
      setPressedActions(new Set());
      setFilteredStrafeActive(false);
      source.demoControls.setTwist({ vx: 0, vy: 0, wz: 0 });
      if (disableSwitch) {
        setTeleopEnabled(false);
      }
    },
    [setTeleopEnabled, source],
  );

  useEffect(() => useUiStore.subscribe((next, previous) => {
    if (previous.teleopEnabled && !next.teleopEnabled) stopAll();
  }), [stopAll]);

  // Immediately zero whenever disabled, disconnected, modal opens, or device switches
  useEffect(() => {
    if (!teleopEnabled || anyModalOpen || status !== 'connected') {
      pressedRef.current.clear();
      setPressedActions(new Set());
      setFilteredStrafeActive(false);
      source.demoControls.setTwist({ vx: 0, vy: 0, wz: 0 });
      if (status !== 'connected' && teleopEnabled) {
        setTeleopEnabled(false);
      }
      return;
    }
    syncTwist();
  }, [teleopEnabled, anyModalOpen, status, device?.id, setTeleopEnabled, source, syncTwist]);

  // Global keyboard & window safety listeners
  useEffect(() => {
    const keyToAction = new Map<string, TeleopActionId>();
    for (const spec of TELEOP_ACTION_SPECS) {
      keyToAction.set(teleopSettings.keyMap[spec.id].toLowerCase(), spec.id);
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!teleopEnabled || anyModalOpen || status !== 'connected') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (isEditableElement(e.target)) {
        if (pressedRef.current.size > 0) {
          stopAll(false);
        }
        return;
      }

      const action = keyToAction.get(e.key.toLowerCase());
      if (!action) return;

      e.preventDefault();
      if (action === 'stop') {
        stopAll(false);
        return;
      }

      if (!pressedRef.current.has(action)) {
        pressedRef.current.add(action);
        setPressedActions(new Set(pressedRef.current));
        syncTwist();
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      const action = keyToAction.get(e.key.toLowerCase());
      if (!action) return;
      if (pressedRef.current.delete(action)) {
        setPressedActions(new Set(pressedRef.current));
        syncTwist();
      }
    };

    const handleWindowBlur = () => {
      stopAll(true);
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        stopAll(true);
      }
    };

    const handleFocusIn = (e: FocusEvent) => {
      if (isEditableElement(e.target) && pressedRef.current.size > 0) {
        stopAll(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleWindowBlur);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    document.addEventListener('focusin', handleFocusIn);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleWindowBlur);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      document.removeEventListener('focusin', handleFocusIn);
      source.demoControls.setTwist({ vx: 0, vy: 0, wz: 0 });
    };
  }, [anyModalOpen, source, status, stopAll, syncTwist, teleopEnabled, teleopSettings.keyMap]);

  const pressVirtualAction = useCallback(
    (action: TeleopActionId) => {
      if (!teleopEnabled || status !== 'connected') return;
      if (action === 'stop') {
        stopAll(false);
        return;
      }
      pressedRef.current.add(action);
      setPressedActions(new Set(pressedRef.current));
      syncTwist();
    },
    [status, stopAll, syncTwist, teleopEnabled],
  );

  const releaseVirtualAction = useCallback(
    (action: TeleopActionId) => {
      if (pressedRef.current.delete(action)) {
        setPressedActions(new Set(pressedRef.current));
        syncTwist();
      }
    },
    [syncTwist],
  );

  return {
    pressedActions,
    filteredStrafeActive,
    pressVirtualAction,
    releaseVirtualAction,
    stopAll,
  };
}
