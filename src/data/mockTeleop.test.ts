import { expect, it, vi } from 'vitest';
import { MockRobotDataSource } from './mockSource';

it('accepts demo commands directly while connected and expires a missing heartbeat', () => {
  vi.useFakeTimers();
  const source = new MockRobotDataSource('rover-01');
  try {
    const command = { vx: 0.3, vy: -0.3, wz: 0.2 };
    expect(source.teleop.getSnapshot().available).toBe(true);
    expect(source.teleop.sendVelocity(command)).toBe('sent');
    expect(source.getCurrentTwist()).toEqual({ ...command, vy: 0 });
    vi.advanceTimersByTime(400);
    expect(source.getCurrentTwist()).toEqual({ vx: 0, vy: 0, wz: 0 });
    source.disconnect();
    expect(source.teleop.getSnapshot().available).toBe(false);
    expect(source.teleop.sendVelocity(command)).toBe('blocked');
  } finally {
    source.dispose();
    vi.useRealTimers();
  }
});

it('simulates gated A2W controls and invalidates movement when HOLD arrives', async () => {
  const source = new MockRobotDataSource('rover-02');
  try {
    expect(source.teleop.getSnapshot().capabilities?.actions.body_height?.supported).toBe(false);
    await expect(source.teleop.dispatchAction('auto_recovery', { enabled: true })).resolves.toMatchObject({ ok: false });
    await expect(source.teleop.dispatchAction('switch_gait', { gait: 'climb' })).resolves.toMatchObject({ ok: true });
    source.teleop.simulateInterlock('relocalize_hold');
    expect(source.teleop.getSnapshot().motionReady).toBe(false);
    expect(source.teleop.getSnapshot().state?.navPreempted).toBe(true);
  } finally { source.dispose(); }
});
