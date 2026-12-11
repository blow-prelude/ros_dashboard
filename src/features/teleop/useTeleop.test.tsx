import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useUiStore } from '@/app/uiStore';
import type { RobotDataSource, RobotTeleopContract, TeleopSnapshot, Twist2D } from '@/data/contracts';
import { DataSourceProvider } from '@/data/DataSourceContext';
import { MockRobotDataSource } from '@/data/mockSource';
import { DEFAULT_TELEOP_SETTINGS } from '@/features/teleop/teleopConfig';
import { TeleopPanel } from '@/features/teleop/TeleopPanel';

function resetStore() {
  useUiStore.setState({
    teleopEnabled: false,
    teleopKeyUpgradePending: false,
    presetId: 'default',
    sceneView: 'scene',
    pipVideoExpandedModal: false,
    teleopSettings: {
      keyMap: { ...DEFAULT_TELEOP_SETTINGS.keyMap },
      limits: { ...DEFAULT_TELEOP_SETTINGS.limits },
    },
    connectionModalOpen: false,
    teleopSettingsModalOpen: false,
  });
}

function testOperator() {
  const limits = { maxVx: 0.3, maxVy: 0.25, maxWz: 0.6 };
  const zero = { vx: 0, vy: 0, wz: 0 };
  const callbacks = new Set<() => void>();
  let snapshot: TeleopSnapshot = {
    operatorConnection: 'connected', canAcquire: true, lease: 'none', motionReady: false, message: '',
    capabilities: {
      v: 1, robotId: 'test', adapterId: 'test', chassisType: 'omnidirectional', supportsStrafe: true,
      commandTimeoutSec: 0.4, leaseTimeoutSec: 3, latchMaxDurationSec: 15, allowRemoteForceTakeover: false,
      speedCaps: { defaultLimits: limits, hardMax: limits }, actions: {},
    },
    state: {
      v: 1, stampMs: 0, adapterOnline: true, controlOwner: 'idle', leaseEpoch: 0, minMotionEpoch: 1,
      holderTag: null, leaseRemainingMs: 0, latchRemainingMs: 0, relocalizeHoldActive: false,
      navPreempted: false, acks: [], requestedCmdVel: zero, effectiveCaps: limits,
      estop: { latched: false, epoch: 0, sources: [], stopRpcConfirmed: true, measuredStopped: true },
      robotState: {
        fresh: true, fsmId: 3, fsmName: 'DEFAULT_MODE', speedLevel: 0, autoRecovery: false,
        processState: 'idle', bodyHeight: { status: 'unknown', requested: null, measured: null },
      },
    },
  };
  const update = (patch: Partial<TeleopSnapshot>) => {
    snapshot = { ...snapshot, ...patch };
    for (const notify of callbacks) notify();
  };
  const sendVelocity = vi.fn<(_twist: Twist2D, _newSegment: boolean) => ReturnType<RobotTeleopContract['sendVelocity']>>()
    .mockReturnValue('sent');
  const release = vi.fn(() => update({ lease: 'none', motionReady: false }));
  const teleop: RobotTeleopContract & { disconnect: () => void } = {
    getSnapshot: () => snapshot,
    subscribe: (notify) => {
      callbacks.add(notify);
      return () => { callbacks.delete(notify); };
    },
    connectOperator: vi.fn(),
    disconnect: () => update({ lease: 'none', motionReady: false, operatorConnection: 'disconnected' }),
    acquire: () => update({ lease: 'acquiring', canAcquire: false }),
    release,
    stop: vi.fn(),
    sendVelocity,
    dispatchAction: async () => { throw new Error('no advertised extension'); },
    resetEstop: async () => { throw new Error('no estop'); },
    engageEstop: vi.fn(),
  };
  const source = Object.assign<RobotDataSource, Partial<RobotDataSource>>(new MockRobotDataSource('rover-02'), {
    mode: 'live', liveProfile: 'a2w', teleop,
  });
  return { source, update, sendVelocity, release };
}

describe('useTeleop & TeleopPanel safety behavior', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetStore();
  });

  it('latches one direction, filters N strafe, and clears on K without disabling the switch', () => {
    const source = new MockRobotDataSource('rover-01');
    render(
      <DataSourceProvider source={source}>
        <TeleopPanel />
      </DataSourceProvider>,
    );

    // Disabled by default: pressing 'i' must produce zero velocity
    fireEvent.keyDown(window, { key: 'i' });
    expect(source.getCurrentTwist()).toEqual({ vx: 0, vy: 0, wz: 0 });
    fireEvent.keyUp(window, { key: 'i' });

    // Enable teleop switch
    fireEvent.click(screen.getByRole('switch', { name: '启用键盘遥控总开关' }));

    // Forward 'i'
    fireEvent.keyDown(window, { key: 'i' });
    expect(source.getCurrentTwist().vx).toBeCloseTo(0.3, 3);
    fireEvent.keyUp(window, { key: 'i' });
    expect(source.getCurrentTwist().vx).toBeCloseTo(0.3, 3);

    // A filtered direction replaces the previous motion with a stop.
    fireEvent.keyDown(window, { key: 'n' });
    expect(source.getCurrentTwist()).toEqual({ vx: 0, vy: 0, wz: 0 });
    fireEvent.keyUp(window, { key: 'n' });

    // Arc forward-left, then replace it with a stop.
    fireEvent.keyDown(window, { key: 'u' });
    expect(source.getCurrentTwist()).toEqual({ vx: 0.3, vy: 0, wz: 0.6 });
    fireEvent.keyDown(window, { key: 'k' });
    expect(source.getCurrentTwist()).toEqual({ vx: 0, vy: 0, wz: 0 });
    expect(screen.getByRole('switch', { name: '启用键盘遥控总开关' })).toBeChecked();

    act(() => source.dispose());
  });

  it('allows lateral strafe when switched to omnidirectional Rover-02 and honors custom key/speed settings', () => {
    const source = new MockRobotDataSource('rover-02');
    render(
      <DataSourceProvider source={source}>
        <TeleopPanel />
      </DataSourceProvider>,
    );

    act(() => {
      useUiStore.getState().saveTeleopSettings({
        keyMap: { ...DEFAULT_TELEOP_SETTINGS.keyMap, forward: 'w', strafeLeft: 'a' },
        limits: { maxVx: 0.45, maxVy: 0.35, maxWz: 0.8 },
      });
    });
    fireEvent.click(screen.getByRole('switch', { name: '启用键盘遥控总开关' }));

    fireEvent.keyDown(window, { key: 'a' });
    expect(source.getCurrentTwist()).toEqual({ vx: 0, vy: 0.35, wz: 0 });
    fireEvent.keyUp(window, { key: 'a' });

    fireEvent.keyDown(window, { key: 'w' });
    expect(source.getCurrentTwist()).toEqual({ vx: 0.45, vy: 0, wz: 0 });
    fireEvent.keyUp(window, { key: 'w' });

    act(() => source.dispose());
  });

  it('keeps click motion latched until timeout and requires a new explicit input to move', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
    const source = new MockRobotDataSource('rover-02');
    const result = render(<DataSourceProvider source={source}><TeleopPanel /></DataSourceProvider>);
    try {
      fireEvent.click(screen.getByRole('switch', { name: '启用键盘遥控总开关' }));
      const key = screen.getByRole('button', { name: 'O 右前进' });
      fireEvent.click(key);
      expect(key).toHaveAttribute('aria-pressed', 'true');
      expect(source.getCurrentTwist().wz).toBeLessThan(0);
      fireEvent.pointerLeave(key);
      act(() => vi.advanceTimersByTime(100));
      expect(source.getCurrentTwist().vx).toBeGreaterThan(0);

      act(() => vi.advanceTimersByTime(15_000));
      expect(source.getCurrentTwist()).toEqual({ vx: 0, vy: 0, wz: 0 });
      expect(screen.getByRole('switch', { name: '启用键盘遥控总开关' })).toBeChecked();
      fireEvent.keyDown(window, { key: 'o', repeat: true });
      expect(source.getCurrentTwist().vx).toBe(0);
    } finally {
      result.unmount();
      source.dispose();
      vi.useRealTimers();
    }
  });

  it('sends a 20Hz heartbeat and retries an unsent segment start after backpressure', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
    const { source, update, sendVelocity } = testOperator();
    const result = render(<DataSourceProvider source={source}><TeleopPanel /></DataSourceProvider>);
    try {
      fireEvent.click(screen.getByRole('switch', { name: '启用键盘遥控总开关' }));
      act(() => update({ lease: 'held', motionReady: true }));
      sendVelocity.mockReturnValueOnce('backpressure');
      fireEvent.keyDown(window, { key: 'i' });
      expect(sendVelocity).toHaveBeenCalledTimes(1);
      act(() => vi.advanceTimersByTime(49));
      expect(sendVelocity).toHaveBeenCalledTimes(1);
      act(() => vi.advanceTimersByTime(51));
      expect(sendVelocity.mock.calls).toEqual([
        [{ vx: 0.3, vy: 0, wz: 0 }, true],
        [{ vx: 0.3, vy: 0, wz: 0 }, true],
        [{ vx: 0.3, vy: 0, wz: 0 }, false],
      ]);
      act(() => update({ lease: 'none', motionReady: false, message: '控制连接拥塞，遥控已关闭' }));
      act(() => vi.advanceTimersByTime(150));
      expect(sendVelocity).toHaveBeenCalledTimes(3);
      expect(screen.getByRole('switch', { name: '启用键盘遥控总开关' })).not.toBeChecked();
      expect(screen.getByText('控制连接拥塞，遥控已关闭')).toBeInTheDocument();
    } finally {
      result.unmount();
      source.dispose();
      vi.useRealTimers();
    }
  });

  it('cancels an in-flight acquire when the window loses focus', () => {
    const { source, update, sendVelocity, release } = testOperator();
    const result = render(<DataSourceProvider source={source}><TeleopPanel /></DataSourceProvider>);
    fireEvent.click(screen.getByRole('switch', { name: '启用键盘遥控总开关' }));
    expect(screen.getByText('等待租约确认')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: '启用键盘遥控总开关' })).not.toBeChecked();
    fireEvent.blur(window);
    expect(release).toHaveBeenCalledOnce();
    act(() => update({ lease: 'held', motionReady: true }));
    fireEvent.keyDown(window, { key: 'i' });
    expect(sendVelocity).not.toHaveBeenCalled();
    expect(screen.getByRole('switch', { name: '启用键盘遥控总开关' })).not.toBeChecked();
    result.unmount();
    act(() => source.dispose());
  });

  it('shows and acknowledges a pending nine-key migration', () => {
    useUiStore.setState({ teleopKeyUpgradePending: true });
    const source = new MockRobotDataSource('rover-01');
    render(<DataSourceProvider source={source}><TeleopPanel /></DataSourceProvider>);
    expect(screen.getByText(/键位已升级为 9 键布局/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认新版键位' }));
    expect(screen.queryByText(/键位已升级为 9 键布局/)).toBeNull();
    act(() => source.dispose());
  });

  it('stops before a high-risk confirmation while retaining the lease', async () => {
    const source = new MockRobotDataSource('rover-02');
    render(<DataSourceProvider source={source}><TeleopPanel /></DataSourceProvider>);
    fireEvent.click(screen.getByRole('switch', { name: '启用键盘遥控总开关' }));
    fireEvent.keyDown(window, { key: 'i' });
    expect(source.getCurrentTwist().vx).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: '打开更多' }));
    expect(screen.getByRole('button', { name: '倒立' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '直立' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '应用高度' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '跑步' }));
    expect(screen.getByRole('dialog', { name: '切换到跑步步态' })).toBeInTheDocument();
    expect(source.getCurrentTwist().vx).toBe(0);
    expect(source.teleop?.getSnapshot().lease).toBe('held');
    fireEvent.keyDown(window, { key: 'i' });
    expect(source.getCurrentTwist().vx).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(source.getCurrentTwist().vx).toBe(0);
    expect(source.teleop?.getSnapshot().lease).toBe('held');

    fireEvent.click(screen.getByRole('button', { name: '跑步' }));
    fireEvent.click(screen.getByRole('button', { name: '确认执行' }));
    expect(await screen.findByText('演示动作已确认')).toBeInTheDocument();
    expect(screen.getByText('RUN')).toBeInTheDocument();
    expect(source.getCurrentTwist().vx).toBe(0);
    act(() => source.dispose());
  });

  it('keeps the reset button disabled while a local estop source is latched', async () => {
    const source = new MockRobotDataSource('rover-02');
    render(<DataSourceProvider source={source}><TeleopPanel /></DataSourceProvider>);
    fireEvent.click(screen.getByRole('button', { name: '打开更多' }));
    act(() => source.teleop.simulateInterlock('local_estop'));
    fireEvent.click(screen.getByRole('button', { name: '网页急停' }));
    const reset = screen.getByRole('button', { name: '复位网页急停' });
    expect(reset).toBeDisabled();

    act(() => source.teleop.simulateInterlock('local_estop', false));
    expect(reset).toBeEnabled();
    fireEvent.click(reset);
    expect(await screen.findByText('演示网页急停已复位')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '复位网页急停' })).toBeNull();
    act(() => source.dispose());
  });

  it('zeroes twist and disables teleop on blur, modal open, input focus, and disconnect', () => {
    const source = new MockRobotDataSource('rover-01');
    render(
      <DataSourceProvider source={source}>
        <input aria-label="test-input" />
        <TeleopPanel />
      </DataSourceProvider>,
    );

    // Blur zeroes & disables switch
    fireEvent.click(screen.getByRole('switch', { name: '启用键盘遥控总开关' }));
    fireEvent.keyDown(window, { key: 'i' });
    expect(source.getCurrentTwist().vx).toBeGreaterThan(0);

    fireEvent.blur(window);
    expect(source.getCurrentTwist()).toEqual({ vx: 0, vy: 0, wz: 0 });
    expect(useUiStore.getState().teleopEnabled).toBe(false);

    // Opening settings modal zeroes & disables switch
    fireEvent.click(screen.getByRole('switch', { name: '启用键盘遥控总开关' }));
    fireEvent.keyDown(window, { key: 'i' });
    act(() => useUiStore.getState().setTeleopSettingsModalOpen(true));
    expect(source.getCurrentTwist()).toEqual({ vx: 0, vy: 0, wz: 0 });
    expect(useUiStore.getState().teleopEnabled).toBe(false);
    act(() => useUiStore.getState().setTeleopSettingsModalOpen(false));

    // Editable focus releases the lease even without a key event.
    fireEvent.click(screen.getByRole('switch', { name: '启用键盘遥控总开关' }));
    fireEvent.keyDown(window, { key: 'm' });
    fireEvent.focusIn(screen.getByRole('textbox', { name: 'test-input' }));
    expect(source.getCurrentTwist()).toEqual({ vx: 0, vy: 0, wz: 0 });
    expect(useUiStore.getState().teleopEnabled).toBe(false);

    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    try {
      fireEvent.click(screen.getByRole('switch', { name: '启用键盘遥控总开关' }));
      fireEvent.keyDown(window, { key: 'i' });
      fireEvent(document, new Event('visibilitychange'));
      expect(source.getCurrentTwist().vx).toBe(0);
      expect(useUiStore.getState().teleopEnabled).toBe(false);
    } finally {
      hidden.mockRestore();
    }

    // Disconnect zeroes & disables switch
    fireEvent.click(screen.getByRole('switch', { name: '启用键盘遥控总开关' }));
    fireEvent.keyDown(window, { key: 'm' });
    expect(source.getCurrentTwist().vx).toBeLessThan(0);
    act(() => source.disconnect());
    expect(source.getCurrentTwist()).toEqual({ vx: 0, vy: 0, wz: 0 });
    expect(useUiStore.getState().teleopEnabled).toBe(false);

    act(() => source.dispose());
  });
});
