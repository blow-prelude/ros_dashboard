import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { useUiStore } from '@/app/uiStore';
import { MockRobotDataSource } from '@/data/mockSource';
import type { GoalPublishAvailability, GoalPublishReceipt, PlannerParameterUpdateResult, RobotDataSource } from '@/data/contracts';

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

  it('unifies TeleopPanel and TaskPanel in go2_sim_navigation and supports 5-group SCAN Planner batch editing', async () => {
    const user = userEvent.setup();
    const base = new MockRobotDataSource('rover-01');
    const queryParameters = vi.fn(async () => ({
      values: {
        '/scan_planner_interactive_node.obstacle.min_z': 0.2,
        '/scan_planner_interactive_node.map.inflate_radius': 0.4,
        '/scan_planner_interactive_node.planner.max_vel': 1.0,
        '/scan_planner_interactive_node.optimizer.dist0': 1.0,
        '/scan_planner_interactive_node.tracker.goal_tolerance': 0.35,
        '/scan_planner_interactive_node.frames.planning': 'map',
      },
      unavailableNodes: {},
    }));
    const setParameters = vi.fn(async (_id, updates): Promise<PlannerParameterUpdateResult> => ({
      values: {
        '/scan_planner_interactive_node.obstacle.min_z': 0.2,
        '/scan_planner_interactive_node.map.inflate_radius': Number(updates['/scan_planner_interactive_node.map.inflate_radius']),
        '/scan_planner_interactive_node.planner.max_vel': 1.0,
        '/scan_planner_interactive_node.optimizer.dist0': 1.0,
        '/scan_planner_interactive_node.tracker.goal_tolerance': 0.35,
        '/scan_planner_interactive_node.frames.planning': 'map',
      },
      appliedKeys: Object.keys(updates),
      rejectedKeys: [],
      message: '已应用 1 项参数',
    }));
    const source = Object.assign<RobotDataSource, Partial<RobotDataSource>>(base, {
      mode: 'live',
      liveProfile: 'go2_sim',
      teleop: undefined,
      queryParameters,
      setParameters,
      getGoalPublishAvailability: () => ({
        ready: true,
        gatewaySupported: true,
        frameId: 'map',
        topic: '/clicked_point',
      }),
    });

    useUiStore.getState().setPresetId('go2_sim_navigation');
    render(<App dataSource={source} />);

    // TeleopPanel keeps the unified 9-key layout & settings gear, with motion switch disabled
    const teleopRegion = screen.getByRole('region', { name: '键盘遥控栏' });
    expect(within(teleopRegion).getByRole('switch', { name: '启用键盘遥控总开关' })).toBeDisabled();
    expect(within(teleopRegion).getByRole('button', { name: '打开遥控键位与速度上限设置' })).toBeEnabled();

    // TaskPanel shows Goal card + single SCAN Planner card
    const taskRegion = screen.getByRole('region', { name: '任务控制栏' });
    expect(within(taskRegion).getByRole('region', { name: '导航目标下发' })).toBeInTheDocument();
    const scanSelect = within(taskRegion).getByLabelText('Controller Server');
    await user.selectOptions(scanSelect, 'scan');

    expect(await within(taskRegion).findByText('已读取 6 项参数')).toBeInTheDocument();
    expect(within(taskRegion).getByText('map · 局部地图与双圆柱碰撞')).toBeInTheDocument();

    const radiusInput = within(taskRegion).getByLabelText(/碰撞圆柱膨胀半径/);
    await user.clear(radiusInput);
    await user.type(radiusInput, '0.55');

    expect(within(taskRegion).getByText('包含局部地图参数，应用后将原地重建局部地图')).toBeInTheDocument();
    await user.click(within(taskRegion).getByRole('button', { name: '应用修改 (1)' }));

    expect(setParameters).toHaveBeenCalledWith(
      'scan',
      { '/scan_planner_interactive_node.map.inflate_radius': 0.55 },
      expect.any(AbortSignal),
    );
    expect(await within(taskRegion).findByText('已应用 1 项参数')).toBeInTheDocument();
  });

  it('does not crash when getGoalPublishAvailability returns drifting cooldownRemainingMs after sending', async () => {
    const user = userEvent.setup();
    let cooldownActive = false;
    let remaining = 500;
    const base = new MockRobotDataSource('rover-01');
    const source = Object.assign<RobotDataSource, Partial<RobotDataSource>>(base, {
      mode: 'live',
      liveProfile: 'go2_sim',
      getGoalPublishAvailability: () => {
        if (!cooldownActive) {
          return { ready: true, gatewaySupported: true, frameId: 'map', topic: '/clicked_point' };
        }
        remaining = Math.max(1, remaining - 0.1);
        return {
          ready: false,
          gatewaySupported: true,
          blockReason: 'cooldown',
          cooldownRemainingMs: remaining,
          reason: '发送过于频繁，请稍候',
          frameId: 'map',
          topic: '/clicked_point',
        };
      },
      publishNavGoal: (goal) => {
        cooldownActive = true;
        return {
          ok: true,
          goal,
          topic: '/clicked_point',
          sentAtMs: Date.now(),
          rosStampNs: 1_000_000_000n,
          message: '已下发 /clicked_point，等待导航栈规划',
        };
      },
    });

    useUiStore.getState().setPresetId('go2_sim_navigation');
    render(<App dataSource={source} />);

    await user.type(screen.getByLabelText('X / m'), '1.5');
    await user.click(screen.getByRole('button', { name: '发送目标点' }));

    expect(screen.getByText('已下发 /clicked_point，等待导航栈规划')).toBeInTheDocument();
    expect(screen.getByText('冷却中')).toBeInTheDocument();
    source.dispose();
  });

  it('uses the same grouped editable planner panel for A2W PCT/SCAN parameters', async () => {
    const user = userEvent.setup();
    const base = new MockRobotDataSource('rover-01');
    const queryParameters = vi.fn(async () => ({
      values: {
        '/pct_planner.tomogram': 'office.pickle',
        '/pct_planner.optimize_path': true,
        '/pct_planner.astar_cost_threshold': 50,
      },
      unavailableNodes: {},
    }));
    const setParameters = vi.fn(async (_id, updates): Promise<PlannerParameterUpdateResult> => ({
      values: {
        '/pct_planner.tomogram': 'office.pickle',
        '/pct_planner.optimize_path': Boolean(updates['/pct_planner.optimize_path']),
        '/pct_planner.astar_cost_threshold': 50,
      },
      appliedKeys: Object.keys(updates),
      rejectedKeys: [],
      message: '已应用 1 项参数',
    }));
    const source = Object.assign<RobotDataSource, Partial<RobotDataSource>>(base, {
      mode: 'live',
      liveProfile: 'a2w',
      queryParameters,
      setParameters,
      getGoalPublishAvailability: () => ({
        ready: true,
        gatewaySupported: true,
        frameId: 'map',
        topic: '/clicked_point',
      }),
    });

    render(<App dataSource={source} />);

    const taskRegion = screen.getByRole('region', { name: '任务控制栏' });
    await user.selectOptions(within(taskRegion).getByLabelText('Planner Server'), 'pct');
    expect(await within(taskRegion).findByText('已读取 3 项参数')).toBeInTheDocument();
    expect(within(taskRegion).getByText('office.pickle')).toBeInTheDocument();

    const optimizeCheckbox = within(taskRegion).getByLabelText('启用路径优化');
    await user.click(optimizeCheckbox);
    await user.click(within(taskRegion).getByRole('button', { name: '应用修改 (1)' }));

    expect(setParameters).toHaveBeenCalledWith(
      'pct',
      { '/pct_planner.optimize_path': false },
      expect.any(AbortSignal),
    );
    expect(await within(taskRegion).findByText('已应用 1 项参数')).toBeInTheDocument();
    source.dispose();
  });
});
