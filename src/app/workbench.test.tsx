import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { useUiStore } from '@/app/uiStore';
import { MockRobotDataSource } from '@/data/mockSource';
import type { PlannerParameterResult, RobotDataSource, TopicMeta } from '@/data/contracts';
import { DEFAULT_TELEOP_SETTINGS } from '@/features/teleop/teleopConfig';
import { createDefaultLayers } from '@/features/layers/layerConfig';

describe('Workbench Phase 1 integration', () => {
  beforeEach(() => {
    window.localStorage.clear();
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1920 });
    useUiStore.setState({
      layoutTier: 'wide',
      taskPanelOpen: true,
      teleopPanelOpen: true,
      activeDrawer: 'none',
      leftTab: 'layers',
      pipVideoOpen: true,
      topicInspectorOpen: false,
      connectionModalOpen: false,
      teleopSettingsModalOpen: false,
      teleopEnabled: false,
      teleopKeyUpgradePending: false,
      teleopSettings: {
        keyMap: { ...DEFAULT_TELEOP_SETTINGS.keyMap },
        limits: { ...DEFAULT_TELEOP_SETTINGS.limits },
      },
      presetId: 'default',
      layers: createDefaultLayers(),
      fixedFrame: 'map',
      plannerInspector: useUiStore.getInitialState().plannerInspector,
    });
  });

  it('closes and stops the wide demo teleop before it can be reopened', async () => {
    const user = userEvent.setup();
    const source = new MockRobotDataSource('rover-01');
    render(<App dataSource={source} />);
    await user.click(screen.getByRole('switch', { name: '启用键盘遥控总开关' }));
    fireEvent.keyDown(window, { key: 'i' });
    expect(source.getCurrentTwist().vx).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: '收起键盘遥控栏' }));
    expect(source.getCurrentTwist()).toEqual({ vx: 0, vy: 0, wz: 0 });
    expect(useUiStore.getState().teleopEnabled).toBe(false);
    await user.click(screen.getByRole('button', { name: '展开键盘遥控栏' }));
    expect(screen.getByRole('switch', { name: '启用键盘遥控总开关' })).not.toBeChecked();
    act(() => source.dispose());
  });

  it('queries SCAN once when selected and refreshes only on request', async () => {
    const user = userEvent.setup();
    const queryParameters = vi.fn().mockResolvedValue({
      values: { '/scan_planner_node.grid_map.double_cylinder_radius': 0.22 }, unavailableNodes: {},
    });
    const source = Object.assign<RobotDataSource, Partial<RobotDataSource>>(new MockRobotDataSource('rover-01'), {
      mode: 'live', liveProfile: 'a2w', queryParameters,
    });
    useUiStore.getState().setPresetId('a2w_navigation');
    render(<App dataSource={source} />);

    await user.selectOptions(screen.getByLabelText('Controller Server'), 'scan');
    await waitFor(() => expect(queryParameters).toHaveBeenCalledTimes(1));
    expect(queryParameters).toHaveBeenCalledWith('scan', expect.any(AbortSignal));
    expect(await screen.findByDisplayValue('0.22')).toBeInTheDocument();
    await user.click(screen.getByRole('switch', { name: '绘制 SCAN Planner' }));
    expect(queryParameters).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: '刷新 SCAN Planner 参数' }));
    expect(queryParameters).toHaveBeenCalledTimes(2);
    act(() => source.dispose());
  });

  it('shows the A2W global path as pending after receiving an empty path message', () => {
    const topics: TopicMeta[] = [{ name: '/pct_path', messageType: 'nav_msgs/msg/Path', hz: 0, status: 'active' }];
    const source = Object.assign<RobotDataSource, Partial<RobotDataSource>>(new MockRobotDataSource('rover-01'), {
      mode: 'live', liveProfile: 'a2w', getTopics: () => topics,
    });
    useUiStore.getState().setPresetId('a2w_navigation');
    render(<App dataSource={source} />);
    expect(screen.getByText(/全局路径 等待数据/)).toBeInTheDocument();
    act(() => source.dispose());
  });

  it('drops a planner response that arrives after the gateway disconnects', async () => {
    const user = userEvent.setup();
    let resolve!: (value: PlannerParameterResult) => void;
    const result = new Promise<PlannerParameterResult>((done) => { resolve = done; });
    const queryParameters = vi.fn(() => result);
    const source = Object.assign<RobotDataSource, Partial<RobotDataSource>>(new MockRobotDataSource('rover-01'), {
      mode: 'live', liveProfile: 'a2w', queryParameters,
    });
    useUiStore.getState().setPresetId('a2w_navigation');
    render(<App dataSource={source} />);
    await user.selectOptions(screen.getByLabelText('Controller Server'), 'scan');
    act(() => source.disconnect());
    await act(async () => resolve({
      values: { '/scan_planner_node.grid_map.double_cylinder_radius': 0.22 }, unavailableNodes: {},
    }));
    expect(useUiStore.getState().plannerInspector.scan.result).toBeNull();
    expect(screen.queryByText('0.22')).not.toBeInTheDocument();
    act(() => source.dispose());
  });

  it('stops teleop when switching laptop tabs or dismissing the narrow drawer', async () => {
    const user = userEvent.setup();
    const source = new MockRobotDataSource('rover-01');
    const resize = (width: number) => act(() => {
      window.innerWidth = width;
      window.dispatchEvent(new Event('resize'));
    });
    render(<App dataSource={source} />);
    resize(1440);
    await user.click(screen.getByRole('tab', { name: '键盘遥控' }));
    await user.click(screen.getByRole('switch', { name: '启用键盘遥控总开关' }));
    fireEvent.keyDown(window, { key: 'i' });
    expect(source.getCurrentTwist().vx).toBeGreaterThan(0);
    await user.click(screen.getByRole('tab', { name: '显示图层' }));
    expect(source.getCurrentTwist().vx).toBe(0);
    expect(useUiStore.getState().teleopEnabled).toBe(false);
    resize(1100);
    await user.click(screen.getByRole('button', { name: /^遥控$/ }));
    await user.click(screen.getByRole('switch', { name: '启用键盘遥控总开关' }));
    fireEvent.keyDown(window, { key: 'i' });
    expect(source.getCurrentTwist().vx).toBeGreaterThan(0);
    await user.keyboard('{Escape}');
    expect(source.getCurrentTwist().vx).toBe(0);
    expect(useUiStore.getState().teleopEnabled).toBe(true);
    await user.click(screen.getByRole('button', { name: '收起键盘遥控栏' }));
    expect(useUiStore.getState().teleopEnabled).toBe(false);
    act(() => source.dispose());
  });

  it('shows unavailable save formats in the scene menu and separates PiP from image projection', async () => {
    const user = userEvent.setup();
    const source = new MockRobotDataSource('rover-01');
    render(<App dataSource={source} />);

    const toolbar = screen.getByRole('toolbar', { name: '场景视角与选点工具栏' });
    const taskPanel = screen.getByRole('region', { name: '任务控制栏' });
    const mapTools = within(toolbar).getByRole('button', { name: '地图工具' });
    await user.click(mapTools);
    const menu = screen.getByRole('menu', { name: '地图工具' });
    expect(within(menu).getByRole('menuitem', { name: '加载地图' })).toBeEnabled();
    await user.hover(within(menu).getByRole('menuitem', { name: '保存地图' }));
    const formats = screen.getByRole('menu', { name: '地图保存格式' });
    expect(within(formats).getByRole('menuitem', { name: '保存 PCD' })).toHaveAttribute('aria-disabled', 'true');
    expect(within(formats).getByRole('menuitem', { name: '保存 Pickle' })).toHaveAccessibleDescription('演示模式不支持保存到被控端');
    expect(within(taskPanel).queryByRole('menuitem', { name: '保存地图' })).toBeNull();
    const picker = within(toolbar).getByLabelText('选择本地地图文件');
    expect(picker).toHaveAttribute('multiple');
    expect(picker).toHaveAttribute('accept', '.pcd,.pickle');
    await user.keyboard('{Escape}{Escape}');
    expect(mapTools).toHaveFocus();

    // PiP camera & calibrated-only 3D image layer coexist with distinct responsibilities
    expect(screen.getByLabelText('视频画中画监看窗口')).toBeInTheDocument();
    const layersPanel = screen.getByRole('region', { name: '显示图层栏' });
    expect(within(layersPanel).getByText('图像(3D投影)')).toBeInTheDocument();

    act(() => source.dispose());
  });

  it('validates and remembers a manual Foxglove gateway while retaining demo discovery', async () => {
    const user = userEvent.setup();
    const source = new MockRobotDataSource('rover-01');
    render(<App dataSource={source} />);

    await user.click(screen.getByRole('button', { name: /连接管理/ }));

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('tab', { name: /mDNS 广播发现/ })).toBeInTheDocument();

    // Agentless DepthCam-01 cannot be selected
    const depthCamBtn = within(dialog).getByRole('button', { name: /DepthCam-01/ });
    expect(depthCamBtn).toBeDisabled();

    await user.type(within(dialog).getByLabelText('网关名称'), '仓储机器人');
    const hostInput = within(dialog).getByLabelText('网关主机');
    await user.type(hostInput, '999.1.1.1');
    const save = within(dialog).getByRole('button', { name: '保存网关' });
    expect(within(dialog).getByText(/有效的主机名/)).toBeInTheDocument();
    expect(save).toBeDisabled();

    await user.clear(hostInput);
    await user.type(hostInput, 'warehouse.local');
    const domainInput = within(dialog).getByLabelText(/ROS Domain/);
    await user.clear(domainInput);
    expect(save).toBeDisabled();
    await user.type(domainInput, '117');
    expect(save).toBeEnabled();
    await user.click(save);
    expect(within(dialog).getByLabelText('已保存的网关')).toHaveDisplayValue('仓储机器人');
    await user.click(within(dialog).getByRole('button', { name: '关闭弹窗' }));
    await user.click(screen.getByRole('button', { name: /连接管理/ }));
    await user.selectOptions(screen.getByLabelText('已保存的网关'), screen.getByRole('option', { name: '仓储机器人' }));
    expect(screen.getByLabelText('网关主机')).toHaveValue('warehouse.local');
    expect(screen.getByLabelText(/ROS Domain/)).toHaveValue(117);

    act(() => source.dispose());
  });

  it('opens gear TeleopSettingsModal, catches duplicate key conflicts, and saves valid custom bindings', async () => {
    const user = userEvent.setup();
    const source = new MockRobotDataSource('rover-01');
    render(<App dataSource={source} />);

    await user.click(screen.getByRole('button', { name: '打开遥控键位与速度上限设置' }));
    const dialog = screen.getByRole('dialog');

    // Rebind "前进" to 'u' (conflicts with "左前进")
    await user.click(within(dialog).getByRole('button', { name: /修改前进快捷键/ }));
    fireEvent.keyDown(window, { key: 'u' });

    expect(within(dialog).getByText('存在按键冲突')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /保存设置/ })).toBeDisabled();

    // Rebind "前进" to 'w' -> conflict cleared
    await user.click(within(dialog).getByRole('button', { name: /修改前进快捷键/ }));
    fireEvent.keyDown(window, { key: 'w' });

    expect(within(dialog).getByText('✓ 无按键冲突')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /保存设置/ }));

    expect(useUiStore.getState().teleopSettings.keyMap.forward).toBe('w');
    act(() => source.dispose());
  });

  it('isolates A2W presets and forwards demand for visible live topics only', async () => {
    const user = userEvent.setup();
    const mock = new MockRobotDataSource('rover-01');
    const subscribeLayers = vi.fn();
    const source = Object.assign(mock, { setLayerTopics: subscribeLayers });
    render(<App dataSource={source} />);

    const presets = screen.getByLabelText('配置预设');
    await user.selectOptions(presets, 'a2w_mapping');
    expect(screen.getByLabelText('固定坐标系')).toHaveValue('camera_init');
    expect(subscribeLayers).toHaveBeenLastCalledWith(['/fast_lio/cloud_registered', '/path', '/pgo/loop_markers']);
    expect(screen.getByRole('button', { name: '设置初始位姿' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '导航目标点' })).toBeDisabled();

    await user.click(screen.getByLabelText('切换图层 FAST-LIO 去畸变点云 显隐'));
    expect(subscribeLayers).toHaveBeenLastCalledWith(['/path', '/pgo/loop_markers']);

    await user.selectOptions(presets, 'a2w_navigation');
    expect(screen.getByLabelText('固定坐标系')).toHaveValue('map');
    expect(subscribeLayers).toHaveBeenLastCalledWith([
      'asset://pcd', 'asset://tomogram', '/pct_path', '/local_planner/optimal_path',
    ]);
    await user.selectOptions(presets, 'a2w_mapping');
    expect(screen.getByLabelText('切换图层 FAST-LIO 去畸变点云 显隐')).not.toBeChecked();

    await user.selectOptions(presets, 'default');
    expect(screen.getByLabelText('切换图层 点云 显隐')).toBeChecked();
    act(() => source.dispose());
  });

  it('offers the Go2 gateway and restores its own topic and fixed-frame preferences', async () => {
    const user = userEvent.setup();
    const mock = new MockRobotDataSource('rover-01');
    const subscribeLayers = vi.fn();
    const source = Object.assign(mock, { setLayerTopics: subscribeLayers });
    render(<App dataSource={source} />);

    const presets = screen.getByLabelText('配置预设');
    await user.selectOptions(presets, 'go2_sim_mapping');
    expect(screen.getByLabelText('固定坐标系')).toHaveValue('lidar');
    expect(subscribeLayers).toHaveBeenLastCalledWith(['/fastlio2/world_cloud', '/fastlio2/lio_path', '/pgo/loop_markers']);
    expect(screen.getByText('等待仿真数据')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('固定坐标系'), 'map');
    await user.selectOptions(presets, 'a2w_mapping');
    expect(screen.getByLabelText('固定坐标系')).toHaveValue('camera_init');
    await user.selectOptions(presets, 'go2_sim_mapping');
    expect(screen.getByLabelText('固定坐标系')).toHaveValue('map');

    await user.click(screen.getByRole('button', { name: /连接管理/ }));
    expect(screen.getByRole('button', { name: /连接 Go2 \/ Go2w 仿真网关/ })).toBeInTheDocument();
    act(() => source.dispose());
  });

  it('labels the Go2 gateway as a simulation and summarizes its actual active topic', () => {
    const mock = new MockRobotDataSource('rover-01');
    const topics = [{
      name: '/fastlio2/world_cloud',
      messageType: 'sensor_msgs/msg/PointCloud2',
      status: 'active' as const,
      hz: 9.6,
    }];
    const source = Object.assign<RobotDataSource, Partial<RobotDataSource>>(mock, {
      mode: 'live', liveProfile: 'go2_sim', getTopics: () => topics,
    });
    useUiStore.getState().setPresetId('go2_sim_mapping');
    render(<App dataSource={source} />);
    const inspector = screen.getByRole('button', { name: '展开话题与数据检查器' });
    expect(within(inspector).getByText('1 个话题 · 仿真')).toBeInTheDocument();
    expect(within(inspector).getByText(/\/fastlio2\/world_cloud \(9.6 Hz\)/)).toBeInTheDocument();
    expect(within(inspector).queryByText(/活跃示例/)).toBeNull();
    expect(screen.getByRole('contentinfo')).toHaveTextContent('仿真 · 实时');
    act(() => source.dispose());
  });

  it('expands TopicInspector and displays standard ROS 2 nav_msgs/msg/Odometry JSON', async () => {
    const user = userEvent.setup();
    const source = new MockRobotDataSource('rover-01');
    render(<App dataSource={source} />);

    await user.click(screen.getByRole('button', { name: '展开话题与数据检查器' }));
    const inspector = screen.getByRole('region', { name: '话题与消息检查器' });

    expect(within(inspector).getAllByText(/nav_msgs\/msg\/Odometry/).length).toBeGreaterThanOrEqual(1);
    expect(inspector.textContent).toContain('"orientation"');
    expect(inspector.textContent).toContain('"twist"');

    // Applying initial pose updates live pose in data source
    act(() => {
      source.demoControls.applyInitialPose({ x: 4.2, y: 8.8, yawRad: 0, frameId: 'map' });
    });
    expect(source.getCurrentPose().x).toBeCloseTo(4.2, 2);

    act(() => source.dispose());
  });
});
