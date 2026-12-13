import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadPersistedPrefs } from '@/app/persistence';
import { useUiStore } from '@/app/uiStore';
import type { RobotDataSource, TopicMeta } from '@/data/contracts';
import { LocalMapSource } from '@/data/maps/localMapSource';
import { MockRobotDataSource } from '@/data/mockSource';
import { DataSourceContext, NavBaseMapContext } from '@/data/useDataSource';
import { LayerPanel } from './LayerPanel';

describe('editable scene layers', () => {
  let mock: MockRobotDataSource;
  let navBaseMaps: LocalMapSource;

  beforeEach(() => {
    window.localStorage.clear();
    const { layersByPreset } = loadPersistedPrefs();
    useUiStore.setState({ presetId: 'custom', layersByPreset, ...layersByPreset.custom, sceneView: 'scene' });
    mock = new MockRobotDataSource('rover-01');
    navBaseMaps = new LocalMapSource();
  });

  afterEach(() => {
    navBaseMaps.dispose();
    mock.dispose();
  });

  function renderPanel(topics: TopicMeta[] = [], liveProfile: RobotDataSource['liveProfile'] = 'generic') {
    const source = Object.assign<RobotDataSource, Partial<RobotDataSource>>(mock, {
      mode: 'live', liveProfile, getTopics: () => topics,
    });
    render(
      <DataSourceContext.Provider value={source}>
        <NavBaseMapContext.Provider value={navBaseMaps}>
          <LayerPanel />
        </NavBaseMapContext.Provider>
      </DataSourceContext.Provider>,
    );
  }

  it('offers discovered compatible topics and lets the user rename and remove a layer', async () => {
    const user = userEvent.setup();
    renderPanel([
      { name: '/camera/cloud', messageType: 'sensor_msgs/msg/PointCloud2', status: 'no_data', hz: 0 },
      { name: '/lidar/scan', messageType: 'sensor_msgs/LaserScan', status: 'no_data', hz: 0 },
      { name: '/planner/trajectory', messageType: 'nav_msgs/msg/Path', status: 'no_data', hz: 0 },
    ]);

    await user.selectOptions(screen.getByLabelText('图层类型'), 'pointcloud');
    await user.click(screen.getByRole('button', { name: '添加图层' }));

    const topics = screen.getByLabelText('话题来源');
    expect(within(topics).getByRole('option', { name: '/lidar/scan' })).toBeInTheDocument();
    expect(within(topics).queryByRole('option', { name: '/planner/trajectory' })).toBeNull();
    await user.selectOptions(topics, '/lidar/scan');
    expect(useUiStore.getState().layers.at(-1)).toMatchObject({ topic: '/lidar/scan' });

    const name = screen.getByLabelText('图层名称');
    await user.clear(name);
    await user.type(name, '前向激光{Enter}');
    expect(screen.getByLabelText('切换图层 前向激光 显隐')).toBeChecked();
    await user.click(screen.getByRole('button', { name: '移除图层 前向激光' }));
    expect(screen.queryByLabelText('切换图层 前向激光 显隐')).toBeNull();
  });

  it('recognizes the A2W local planner Marker as its decoded path', () => {
    useUiStore.getState().setPresetId('a2w_navigation');
    useUiStore.getState().setSelectedLayerId('a2w_scan_path');
    renderPanel([{
      name: '/local_planner/optimal_path', messageType: 'visualization_msgs/msg/Marker', status: 'active', hz: 10,
    }], 'a2w');
    expect(screen.getByText('10 Hz')).toBeInTheDocument();
    expect(screen.queryByText(/类型不匹配/)).toBeNull();
  });

  it('offers discovered TF frames and validates hand-entered frame names', async () => {
    const user = userEvent.setup();
    renderPanel();
    const fixedFrame = screen.getByLabelText('固定坐标系');
    expect(within(fixedFrame).getByRole('option', { name: 'laser_link' })).toBeInTheDocument();
    await user.selectOptions(fixedFrame, ':manual:');
    const manual = screen.getByLabelText('手动输入坐标系');
    await user.clear(manual);
    await user.type(manual, 'http://robot/map{Enter}');
    expect(manual).toBeInvalid();
    expect(useUiStore.getState().fixedFrame).toBe('map');
    await user.clear(manual);
    await user.type(manual, 'warehouse/map{Enter}');
    expect(fixedFrame).toHaveValue('warehouse/map');
  });

  it('keeps separately discovered TF roots selectable and edits the scope of a preset TF layer', async () => {
    const user = userEvent.setup();
    useUiStore.getState().setPresetId('go2_sim_mapping');
    useUiStore.getState().setSelectedLayerId('tf');
    Object.assign(mock, {
      getLiveTfFrames: () => new Set(['map', 'lidar', 'body', 'inspection/root', 'inspection/camera']),
    });
    renderPanel([], 'go2_sim');

    const frame = screen.getByLabelText('固定坐标系');
    expect(within(frame).getByRole('option', { name: 'inspection/root' })).toBeInTheDocument();
    await user.selectOptions(frame, 'inspection/root');
    expect(useUiStore.getState().fixedFrame).toBe('inspection/root');
    await user.selectOptions(screen.getByLabelText('显示范围'), 'tree');
    expect(useUiStore.getState().layers.find(({ id }) => id === 'tf')).toMatchObject({ frameScope: 'tree' });
    expect(loadPersistedPrefs().layersByPreset.go2_sim_mapping.layers.find(({ id }) => id === 'tf'))
      .toMatchObject({ frameScope: 'tree' });
  });

  it('checks grid transforms at the message timestamp', () => {
    const snapshot = mock.getSceneSnapshot();
    Object.assign<RobotDataSource, Partial<RobotDataSource>>(mock, {
      getSceneSnapshot: () => ({ ...snapshot, occupancyGrids: {
        '/warehouse/grid': { ...snapshot.occupancyGrids['/map'], stampNs: 10n, frameId: 'odom' },
      } }),
      getLiveTransform: (_target, _source, stamp) => stamp === 10n
        ? { translation: [0, 0, 0], rotation: { w: 1, x: 0, y: 0, z: 0 } } : undefined,
    });
    useUiStore.getState().addLayer('occupancy_map', '/warehouse/grid');
    renderPanel([{ name: '/warehouse/grid', messageType: 'nav_msgs/msg/OccupancyGrid', status: 'active', hz: 10 }]);
    expect(screen.getByText('10 Hz')).toBeInTheDocument();
  });

  it('loads a display configuration through the native file input', async () => {
    const user = userEvent.setup();
    renderPanel();
    const text = JSON.stringify({
      format: 'ros2-workbench/display-config', version: 1, fixedFrame: 'warehouse/map', viewMode: '2d',
      layers: [{
        id: 'warehouse-grid', kind: 'occupancy_map', label: '仓库地图', topic: '/warehouse/grid', opacity: 1, visible: true,
      }],
    });
    await user.upload(screen.getByLabelText('选择显示配置文件'), new File([text], 'display.json', { type: 'application/json' }));
    await waitFor(() => expect(screen.getByLabelText('固定坐标系')).toHaveValue('warehouse/map'));
    expect(useUiStore.getState().viewMode).toBe('2d');
    expect(screen.getByLabelText('切换图层 仓库地图 显隐')).toBeChecked();
    expect(screen.queryByLabelText('切换图层 TF 坐标系 显隐')).toBeNull();
  });

  it('renders go2_sim_navigation local base map controls isolated from MapTools', async () => {
    const user = userEvent.setup();
    const loadSpy = vi.spyOn(navBaseMaps, 'loadSingleLayer').mockResolvedValue(true);
    useUiStore.getState().setPresetId('go2_sim_navigation');
    useUiStore.getState().setSelectedLayerId('go2_sim_nav_pcd');
    renderPanel([
      { name: '/pct_path', messageType: 'nav_msgs/msg/Path', status: 'active', hz: 1 },
      { name: '/plan', messageType: 'nav_msgs/msg/Path', status: 'active', hz: 5 },
      { name: '/pct_marker', messageType: 'visualization_msgs/msg/Marker', status: 'active', hz: 1 },
    ], 'go2_sim');

    expect(screen.getByLabelText('切换图层 本地 PCD 底图 显隐')).toBeChecked();
    expect(screen.getByLabelText('切换图层 本地 PCT 层析地图 显隐')).toBeChecked();
    expect(screen.getByLabelText('切换图层 PCT 全局规划路径 显隐')).toBeChecked();
    expect(screen.getByLabelText('切换图层 SCAN 局部轨迹 显隐')).toBeChecked();
    expect(screen.getByLabelText('切换图层 PCT 起终点标记 显隐')).toBeChecked();
    expect(screen.getByLabelText('切换图层 FAST-LIO2 实时点云 显隐')).toBeChecked();

    const fileInput = screen.getByLabelText('选择导航底图 .pcd 文件');
    const pcd = new File(['VERSION .7\n'], 'map.pcd');
    await user.upload(fileInput, pcd);
    expect(loadSpy).toHaveBeenCalledWith('pcd', pcd);
  });
});
