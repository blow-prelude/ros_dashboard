import { expect, it, vi } from 'vitest';
import { MockRobotDataSource } from './mockSource';

it('keeps demo commands behind the shared lease and expires a missing heartbeat', () => {
  vi.useFakeTimers();
  const source = new MockRobotDataSource('rover-01');
  try {
    const command = { vx: 0.3, vy: -0.3, wz: 0.2 };
    expect(source.teleop.sendVelocity(command, true)).toBe('blocked');
    source.teleop.acquire();
    expect(source.teleop.sendVelocity(command, true)).toBe('sent');
    expect(source.getCurrentTwist()).toEqual({ ...command, vy: 0 });
    vi.advanceTimersByTime(400);
    expect(source.getCurrentTwist()).toEqual({ vx: 0, vy: 0, wz: 0 });
    expect(source.teleop.sendVelocity(command, false)).toBe('blocked');
    source.disconnect();
    expect(source.teleop.getSnapshot().lease).toBe('none');
  } finally {
    source.dispose();
    vi.useRealTimers();
  }
});

it('simulates gated A2W controls and invalidates movement when HOLD arrives', async () => {
  const source = new MockRobotDataSource('rover-02');
  try {
    source.teleop.acquire();
    expect(source.teleop.getSnapshot().capabilities?.actions.body_height?.supported).toBe(false);
    await expect(source.teleop.dispatchAction('auto_recovery', { enabled: true })).resolves.toMatchObject({ phase: 'failed' });
    await expect(source.teleop.dispatchAction('switch_gait', { gait: 'climb' })).resolves.toMatchObject({ phase: 'succeeded' });
    source.teleop.simulateInterlock('relocalize_hold');
    expect(source.teleop.getSnapshot().motionReady).toBe(false);
    expect(source.teleop.getSnapshot().state?.navPreempted).toBe(true);
  } finally { source.dispose(); }
});
