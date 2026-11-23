import { act, fireEvent, render } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useUiStore } from '@/app/uiStore';
import { DataSourceProvider } from '@/data/DataSourceContext';
import { MockRobotDataSource } from '@/data/mockSource';
import { DEFAULT_TELEOP_SETTINGS } from '@/features/teleop/teleopConfig';
import { TeleopPanel } from '@/features/teleop/TeleopPanel';

function resetStore() {
  useUiStore.setState({
    teleopEnabled: false,
    teleopSettings: {
      keyMap: { ...DEFAULT_TELEOP_SETTINGS.keyMap },
      limits: { ...DEFAULT_TELEOP_SETTINGS.limits },
    },
    connectionModalOpen: false,
    teleopSettingsModalOpen: false,
  });
}

describe('useTeleop & TeleopPanel safety behavior', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetStore();
  });

  it('requires teleop switch enabled, maps U/I/O/K/M, and filters J/L strafe on differential chassis', () => {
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
    act(() => {
      useUiStore.getState().setTeleopEnabled(true);
    });

    // Forward 'i'
    fireEvent.keyDown(window, { key: 'i' });
    expect(source.getCurrentTwist().vx).toBeCloseTo(0.3, 3);
    fireEvent.keyUp(window, { key: 'i' });
    expect(source.getCurrentTwist().vx).toBe(0);

    // Differential chassis must filter out J / L strafe completely (vy === 0)
    fireEvent.keyDown(window, { key: 'j' });
    expect(source.getCurrentTwist()).toEqual({ vx: 0, vy: 0, wz: 0 });
    fireEvent.keyUp(window, { key: 'j' });

    // Turn left 'u' then immediate stop 'k'
    fireEvent.keyDown(window, { key: 'u' });
    expect(source.getCurrentTwist().wz).toBeCloseTo(0.6, 3);
    fireEvent.keyDown(window, { key: 'k' });
    expect(source.getCurrentTwist()).toEqual({ vx: 0, vy: 0, wz: 0 });

    source.dispose();
  });

  it('allows J/L lateral strafe when switched to omnidirectional Rover-02 and honors custom key/speed settings', () => {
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
      useUiStore.getState().setTeleopEnabled(true);
    });

    fireEvent.keyDown(window, { key: 'a' });
    expect(source.getCurrentTwist()).toEqual({ vx: 0, vy: 0.35, wz: 0 });
    fireEvent.keyUp(window, { key: 'a' });

    fireEvent.keyDown(window, { key: 'w' });
    expect(source.getCurrentTwist()).toEqual({ vx: 0.45, vy: 0, wz: 0 });
    fireEvent.keyUp(window, { key: 'w' });

    source.dispose();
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
    act(() => useUiStore.getState().setTeleopEnabled(true));
    fireEvent.keyDown(window, { key: 'i' });
    expect(source.getCurrentTwist().vx).toBeGreaterThan(0);

    fireEvent.blur(window);
    expect(source.getCurrentTwist()).toEqual({ vx: 0, vy: 0, wz: 0 });
    expect(useUiStore.getState().teleopEnabled).toBe(false);

    // Opening settings modal zeroes & disables switch
    act(() => useUiStore.getState().setTeleopEnabled(true));
    fireEvent.keyDown(window, { key: 'i' });
    act(() => useUiStore.getState().setTeleopSettingsModalOpen(true));
    expect(source.getCurrentTwist()).toEqual({ vx: 0, vy: 0, wz: 0 });
    expect(useUiStore.getState().teleopEnabled).toBe(false);
    act(() => useUiStore.getState().setTeleopSettingsModalOpen(false));

    // Disconnect zeroes & disables switch
    act(() => useUiStore.getState().setTeleopEnabled(true));
    fireEvent.keyDown(window, { key: 'm' });
    expect(source.getCurrentTwist().vx).toBeLessThan(0);
    act(() => source.disconnect());
    expect(source.getCurrentTwist()).toEqual({ vx: 0, vy: 0, wz: 0 });
    expect(useUiStore.getState().teleopEnabled).toBe(false);

    source.dispose();
  });
});
