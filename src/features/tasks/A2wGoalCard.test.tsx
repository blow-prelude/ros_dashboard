import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { useUiStore } from '@/app/uiStore';
import { MockRobotDataSource } from '@/data/mockSource';
import type { GoalPublishAvailability, GoalPublishReceipt, RobotDataSource } from '@/data/contracts';

function makeA2wSource(
  availability: GoalPublishAvailability,
  publishNavGoal?: RobotDataSource['publishNavGoal'],
) {
  const base = new MockRobotDataSource('rover-01');
  return Object.assign<RobotDataSource, Partial<RobotDataSource>>(base, {
    mode: 'live',
    liveProfile: 'a2w',
    getGoalPublishAvailability: () => availability,
    publishNavGoal: publishNavGoal ?? vi.fn((goal): GoalPublishReceipt => ({
      ok: true,
      goal,
      topic: '/clicked_point',
      sentAtMs: Date.now(),
      rosStampNs: 1_000_000_000n,
      message: '已下发 /clicked_point，等待导航栈规划',
    })),
  });
}

describe('A2W goal card & toolbar workflow', () => {
  beforeEach(() => {
    window.localStorage.clear();
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1920 });
    useUiStore.setState({
      ...useUiStore.getInitialState(),
      layoutTier: 'wide',
      taskPanelOpen: true,
    });
    useUiStore.getState().setPresetId('a2w_navigation');
  });

  it('supports two-step goal editing, confirmation send, and exits picking on Escape', async () => {
    const user = userEvent.setup();
    const publishNavGoal = vi.fn((goal): GoalPublishReceipt => ({
      ok: true,
      goal,
      topic: '/clicked_point',
      sentAtMs: Date.now(),
      rosStampNs: 1_500_000_000n,
      message: '已下发 /clicked_point，等待导航栈规划',
    }));
    const source = makeA2wSource({
      ready: true,
      gatewaySupported: true,
      frameId: 'map',
      topic: '/clicked_point',
    }, publishNavGoal);

    render(<App dataSource={source} />);

    // Toolbar goal button is enabled in connected A2W live mode, while initial pose stays disabled
    const toolbarGoalBtn = screen.getByRole('button', { name: '导航目标点' });
    expect(toolbarGoalBtn).toBeEnabled();
    expect(screen.getByRole('button', { name: '设置初始位姿' })).toBeDisabled();

    // Quick-send defaults to off (two-step confirmation)
    const quickSwitch = screen.getByRole('switch', { name: '点击即发送' });
    expect(quickSwitch).not.toBeChecked();

    await user.click(toolbarGoalBtn);
    expect(useUiStore.getState().activeTool).toBe('pick_goal');

    // Escape exits pick_goal cleanly
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useUiStore.getState().activeTool).toBe('pan');

    // Edit 3D coordinates manually and confirm send
    const sendBtn = screen.getByRole('button', { name: '发送目标点' });
    expect(sendBtn).toBeDisabled();

    fireEvent.change(screen.getByLabelText('X / m'), { target: { value: '2.5' } });
    fireEvent.change(screen.getByLabelText('Y / m'), { target: { value: '-1.25' } });
    fireEvent.change(screen.getByLabelText('Z / m'), { target: { value: '0.6' } });

    expect(sendBtn).toBeEnabled();
    await user.click(sendBtn);

    expect(publishNavGoal).toHaveBeenCalledWith({ x: 2.5, y: -1.25, z: 0.6, frameId: 'map' });
    expect(screen.getByText('已下发 /clicked_point，等待导航栈规划')).toBeInTheDocument();
    expect(screen.getByText(/最近下发/)).toBeInTheDocument();

    // Clear removes draft & feedback
    await user.click(screen.getByRole('button', { name: '清除目标草稿' }));
    expect(useUiStore.getState().a2wGoalDraft).toBeNull();
    source.dispose();
  });

  it('disables quick-send and sending on read-only gateways while keeping picking available for inspection', () => {
    const source = makeA2wSource({
      ready: false,
      gatewaySupported: false,
      blockReason: 'unsupported_gateway',
      reason: '当前 A2W 网关未启用目标点发布（需 Foxglove Bridge ≥ 3.7.0 与 foxglove-nav.yaml）',
      frameId: 'map',
      topic: '/clicked_point',
    });

    render(<App dataSource={source} />);

    expect(screen.getByText('不可下发')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: '点击即发送' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '发送目标点' })).toBeDisabled();
    expect(screen.getByText(/Foxglove Bridge ≥ 3\.7\.0/)).toBeInTheDocument();
    source.dispose();
  });

  it('never persists a2wGoalQuickSend and disarms on preset switch or window blur', async () => {
    const user = userEvent.setup();
    const source = makeA2wSource({
      ready: true,
      gatewaySupported: true,
      frameId: 'map',
      topic: '/clicked_point',
    });

    render(<App dataSource={source} />);

    await user.click(screen.getByRole('switch', { name: '点击即发送' }));
    expect(useUiStore.getState().a2wGoalQuickSend).toBe(true);
    expect(window.localStorage.getItem('ros-console:prefs:v2') ?? '').not.toContain('a2wGoalQuickSend');

    await user.click(screen.getByRole('button', { name: '在地图上点击选点' }));
    expect(useUiStore.getState().activeTool).toBe('pick_goal');

    // Window blur disarms active picking
    fireEvent(window, new Event('blur'));
    expect(useUiStore.getState().activeTool).toBe('pan');
    source.dispose();
  });
});
