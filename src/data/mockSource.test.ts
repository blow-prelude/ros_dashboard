import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Ros2OdometryMessage } from '@/data/contracts';
import { MockRobotDataSource } from '@/data/mockSource';
import { degToRad, isNormalizedQuaternion } from '@/features/viewport/rosMath';

describe('MockRobotDataSource', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('rejects connecting to devices without an agent and freezes hardware metrics on disconnect', () => {
    const src = new MockRobotDataSource('rover-01');
    expect(src.getStatus()).toBe('connected');
    expect(src.connect('depthcam-01')).toBe(false);
    expect(src.getActiveDevice()?.id).toBe('rover-01');

    src.disconnect();
    expect(src.getStatus()).toBe('disconnected');
    expect(src.getHardwareSnapshot().freshness).toBe('stale');

    expect(src.connect('rover-02')).toBe(true);
    expect(src.getActiveDevice()?.id).toBe('rover-02');
    // Rover-02 demonstrates unavailable temperature gracefully (null -> UI shows "—")
    expect(src.getHardwareSnapshot().cpuTempC).toBeNull();
    src.dispose();
  });

  it('filters lateral strafe commands on differential chassis and allows them on omnidirectional chassis', () => {
    const src = new MockRobotDataSource('rover-01');
    src.demoControls.setTwist({ vx: 0.2, vy: 0.25, wz: 0 });
    expect(src.getCurrentTwist()).toEqual({ vx: 0.2, vy: 0, wz: 0 });

    src.connect('rover-02');
    src.demoControls.setTwist({ vx: 0.2, vy: 0.25, wz: 0 });
    expect(src.getCurrentTwist()).toEqual({ vx: 0.2, vy: 0.25, wz: 0 });
    src.dispose();
  });

  it('emits standard ROS 2 nav_msgs/msg/Odometry with normalized quaternion and updates on initial pose apply', () => {
    const src = new MockRobotDataSource('rover-01');
    src.demoControls.applyInitialPose({
      x: 5.5,
      y: 6.25,
      yawRad: degToRad(90),
      frameId: 'map',
    });

    const odom = src.getLatestTopicMessage('/odom') as Ros2OdometryMessage;
    expect(odom.header.frame_id).toBe('map');
    expect(odom.child_frame_id).toBe('base_link');
    expect(odom.pose.pose.position.x).toBeCloseTo(5.5, 3);
    expect(odom.pose.pose.position.y).toBeCloseTo(6.25, 3);
    expect(isNormalizedQuaternion(odom.pose.pose.orientation, 1e-3)).toBe(true);
    expect(odom.twist.twist.linear.x).toBe(0);
    src.dispose();
  });

  it('integrates pose on 20Hz timer and cleans up timers on dispose', () => {
    vi.useFakeTimers();
    const src = new MockRobotDataSource('rover-01');
    src.demoControls.applyInitialPose({ x: 10, y: 10, yawRad: 0, frameId: 'map' });
    src.demoControls.setTwist({ vx: 0.5, vy: 0, wz: 0 });

    vi.advanceTimersByTime(1000);
    expect(src.getCurrentPose().x).toBeCloseTo(10.5, 1);

    const afterMoveX = src.getCurrentPose().x;
    src.dispose();
    vi.advanceTimersByTime(1000);
    expect(src.getCurrentPose().x).toBe(afterMoveX);
  });
});
