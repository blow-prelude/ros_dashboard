import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from '@/App';
import { useUiStore } from '@/app/uiStore';
import { MockRobotDataSource } from '@/data/mockSource';
import { DEFAULT_TELEOP_SETTINGS } from '@/features/teleop/teleopConfig';
import { createDefaultLayers } from '@/features/layers/layerConfig';

describe('Workbench Phase 1 integration', () => {
  beforeEach(() => {
    window.localStorage.clear();
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1920 });
    useUiStore.setState({
      layoutTier: 'wide',
      taskPanelOpen: true,
      pipVideoOpen: true,
      topicInspectorOpen: false,
      connectionModalOpen: false,
      teleopSettingsModalOpen: false,
      teleopEnabled: false,
      teleopSettings: {
        keyMap: { ...DEFAULT_TELEOP_SETTINGS.keyMap },
        limits: { ...DEFAULT_TELEOP_SETTINGS.limits },
      },
      layers: createDefaultLayers(),
      fixedFrame: 'map',
    });
  });

  it('keeps "保存地图" unified solely in TaskPanel and separates PiP video from 3D image projection layer', () => {
    const source = new MockRobotDataSource('rover-01');
    render(<App dataSource={source} />);

    const toolbar = screen.getByRole('toolbar', { name: '场景视角与选点工具栏' });
    expect(within(toolbar).queryByText('保存地图')).toBeNull();

    const taskPanel = screen.getByRole('region', { name: '任务控制栏' });
    const saveMapBtn = within(taskPanel).getByRole('button', { name: /保存地图/ });
    expect(saveMapBtn).toBeDisabled();

    // PiP camera & calibrated-only 3D image layer coexist with distinct responsibilities
    expect(screen.getByLabelText('视频画中画监看窗口')).toBeInTheDocument();
    const layersPanel = screen.getByRole('region', { name: '显示图层栏' });
    expect(within(layersPanel).getByText('图像(3D投影)')).toBeInTheDocument();

    source.dispose();
  });

  it('validates IP & Domain in ConnectionModal, exposes mDNS/foxglove_bridge alternatives, and blocks agentless devices', async () => {
    const user = userEvent.setup();
    const source = new MockRobotDataSource('rover-01');
    render(<App dataSource={source} />);

    await user.click(screen.getByRole('button', { name: /连接管理/ }));

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('tab', { name: /mDNS 广播发现/ })).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/ROS 数据桥/)).toBeInTheDocument();

    // Agentless DepthCam-01 cannot be selected
    const depthCamBtn = within(dialog).getByRole('button', { name: /DepthCam-01/ });
    expect(depthCamBtn).toBeDisabled();

    // Invalid IP disables saving draft
    const ipInput = within(dialog).getByLabelText('机器人 / 网关 IP');
    await user.clear(ipInput);
    await user.type(ipInput, '999.1.1.1');
    expect(within(dialog).getByText(/0–255/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /保存地址草稿/ })).toBeDisabled();

    // Valid IP + Domain > 101 shows Linux recommendation warning but remains valid
    await user.clear(ipInput);
    await user.type(ipInput, '192.0.2.55');
    const domainInput = within(dialog).getByLabelText(/ROS Domain/);
    await user.clear(domainInput);
    await user.type(domainInput, '150');
    expect(within(dialog).getByText(/0–101/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /保存地址草稿/ })).toBeEnabled();

    source.dispose();
  });

  it('opens gear TeleopSettingsModal, catches duplicate key conflicts, and saves valid custom bindings', async () => {
    const user = userEvent.setup();
    const source = new MockRobotDataSource('rover-01');
    render(<App dataSource={source} />);

    await user.click(screen.getByRole('button', { name: '打开遥控键位与速度上限设置' }));
    const dialog = screen.getByRole('dialog');

    // Rebind "前进" to 'u' (conflicts with "左转")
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
    source.dispose();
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

    source.dispose();
  });
});
