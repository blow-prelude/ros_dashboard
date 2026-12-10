import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { useUiStore } from '@/app/uiStore';
import { MAP_SAVE_CONFIG } from '@/config/mapSaveConfig';
import { DataSourceProvider } from '@/data/DataSourceContext';
import {
  MapSaveHttpError, type MapSaveCapabilityStatus, type MapSaveJob, type MapSaveRequest, type RobotDataSource,
} from '@/data/contracts';
import { MockRobotDataSource } from '@/data/mockSource';
import { MapTools } from './MapTools';

const stamp = '2026-12-09T08:09:10.000Z';
const jobId = '0123456789abcdef0123456789abcdef';
const capability: MapSaveCapabilityStatus = {
  supported: true, robotInstanceId: 'robot-1', defaultPaths: { pcdDirLabel: '/robot/maps', pickleDirLabel: '/robot/tomogram' },
  pcdExport: {
    ready: true, activeStrategy: 'pointcloud_topic', sourceDescription: '滚动点云话题', coverageNote: '120 秒内 184000 点',
    requiresNodeSourceOverwriteConfirm: false,
  },
  tomogram: { available: true, backend: 'cupy', defaultScene: 'default', scenes: ['default', 'Stair'], unavailableReason: null },
  activeJob: null, recentJobs: [],
};
const testSources: RobotDataSource[] = [];
const width = window.innerWidth;
const height = window.innerHeight;

afterEach(() => {
  for (const source of testSources.splice(0)) source.dispose();
  useUiStore.setState({ teleopEnabled: false });
  window.innerWidth = width;
  window.innerHeight = height;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function savedJob(request: MapSaveRequest, patch: Partial<MapSaveJob> = {}): MapSaveJob {
  return {
    jobId, clientRequestId: request.clientRequestId, mapName: request.mapName, format: request.format, source: request.source,
    scene: request.scene, status: 'queued', stageLabel: '等待保存', startedAt: stamp, cancelRequested: false,
    elapsedSec: 0, artifacts: [], ...patch,
  };
}

function demoSource() {
  const source = new MockRobotDataSource('rover-01');
  testSources.push(source);
  return source;
}

function liveSource(status = capability) {
  const getMapSaveStatus = vi.fn<NonNullable<RobotDataSource['getMapSaveStatus']>>().mockResolvedValue(status);
  const startMapSave = vi.fn<NonNullable<RobotDataSource['startMapSave']>>().mockImplementation(async (request) => savedJob(request));
  const getMapSaveJob = vi.fn<NonNullable<RobotDataSource['getMapSaveJob']>>();
  const cancelMapSaveJob = vi.fn<NonNullable<RobotDataSource['cancelMapSaveJob']>>();
  const source = Object.assign<RobotDataSource, Partial<RobotDataSource>>(demoSource(), {
    mode: 'live', liveProfile: 'a2w', getMapSaveStatus, startMapSave, getMapSaveJob, cancelMapSaveJob,
  });
  return { source, getMapSaveStatus, startMapSave, getMapSaveJob, cancelMapSaveJob };
}

function workbench(source: RobotDataSource) {
  return <DataSourceProvider source={source}><div role="toolbar"><MapTools /></div><button>外部按钮</button></DataSourceProvider>;
}

function trigger() { return screen.getByRole('button', { name: '地图工具' }); }
function saveRow() { return screen.getByRole('menuitem', { name: '保存地图' }); }
function formatItem(name = '保存 PCD') { return screen.getByRole('menuitem', { name }); }

async function openSave(user: ReturnType<typeof userEvent.setup>, name = '保存 PCD') {
  await user.click(trigger());
  await user.hover(saveRow());
  await user.click(formatItem(name));
  return screen.getByRole('dialog');
}

it('keeps the shared Portal open while focus crosses the trigger and both menus', async () => {
  const user = userEvent.setup();
  const { container } = render(workbench(demoSource()));
  await user.click(trigger());
  const menu = screen.getByRole('menu', { name: '地图工具' });
  await user.hover(saveRow());
  const sub = screen.getByRole('menu', { name: '地图保存格式' });
  expect(menu.parentElement).toBe(sub.parentElement);
  expect(menu.parentElement?.parentElement).toBe(document.body);
  expect(container.contains(sub)).toBe(false);
  expect(formatItem()).toHaveAttribute('aria-disabled', 'true');
  expect(formatItem('保存 Pickle')).toHaveAccessibleDescription('演示模式不支持保存到被控端');
  act(() => saveRow().focus());
  act(() => formatItem().focus());
  act(() => trigger().focus());
  expect(sub).toBeInTheDocument();
  fireEvent.pointerDown(screen.getByRole('button', { name: '外部按钮' }));
  expect(menu).not.toBeInTheDocument();
});

it.each([[1920, 1080, 1902], [1440, 900, 1422], [1440, 900, 1165], [240, 900, 230]])(
  'positions the submenu inside a %sx%s viewport with the trigger at x=%s', async (viewportWidth, viewportHeight, right) => {
    window.innerWidth = viewportWidth;
    window.innerHeight = viewportHeight;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.textContent === '地图工具') return new DOMRect(right - 90, viewportHeight - 120, 90, 28);
      if (this.getAttribute('aria-label') === '地图工具') return new DOMRect(0, parseFloat(this.style.top) || 0, 128, 74);
      if (this.getAttribute('aria-label') === '地图保存格式') return new DOMRect(0, 0, 144, 96);
      if (this.getAttribute('aria-haspopup') === 'menu') {
        return new DOMRect(0, (parseFloat(this.parentElement?.style.top ?? '') || 0) + 34, 116, 28);
      }
      return new DOMRect();
    });
    const user = userEvent.setup();
    render(workbench(demoSource()));
    await user.click(trigger());
    await user.hover(saveRow());
    const primary = screen.getByRole('menu', { name: '地图工具' });
    const sub = screen.getByRole('menu', { name: '地图保存格式' });
    if (viewportWidth === 240) {
      expect(sub).toHaveAttribute('data-stacked', 'true');
      expect(parseFloat(sub.style.top)).toBeGreaterThanOrEqual(parseFloat(primary.style.top) + 74);
    } else {
      expect(parseFloat(sub.style.left)).toBe(parseFloat(primary.style.left) + 128 + MAP_SAVE_CONFIG.menuGapPx);
    }
    expect(parseFloat(sub.style.left) + 144).toBeLessThanOrEqual(viewportWidth - MAP_SAVE_CONFIG.menuViewportPaddingPx);
    expect(parseFloat(sub.style.top) + 96).toBeLessThanOrEqual(viewportHeight - MAP_SAVE_CONFIG.menuViewportPaddingPx);
  },
);

it('keeps the submenu open across the hover gap and delays closing after leaving both menus', async () => {
  vi.useFakeTimers();
  render(workbench(demoSource()));
  fireEvent.click(trigger());
  fireEvent.pointerOver(saveRow());
  const sub = screen.getByRole('menu', { name: '地图保存格式' });
  fireEvent.pointerOut(saveRow());
  act(() => { vi.advanceTimersByTime(MAP_SAVE_CONFIG.hoverCloseDelayMs - 1); });
  expect(sub).toHaveAttribute('data-open', 'true');
  fireEvent.pointerOver(sub);
  act(() => { vi.advanceTimersByTime(MAP_SAVE_CONFIG.hoverCloseDelayMs); });
  expect(sub).toHaveAttribute('data-open', 'true');
  fireEvent.pointerOut(sub);
  act(() => { vi.advanceTimersByTime(MAP_SAVE_CONFIG.hoverCloseDelayMs); });
  expect(sub).toHaveAttribute('data-open', 'false');
});

it('supports keyboard opening, arrow navigation, Escape, and touch selection', async () => {
  const user = userEvent.setup();
  render(workbench(demoSource()));
  trigger().focus();
  await user.keyboard('{ArrowDown}');
  expect(screen.getByRole('menuitem', { name: '加载地图' })).toHaveFocus();
  await user.keyboard('{ArrowDown}{ArrowRight}');
  expect(formatItem()).toHaveFocus();
  await user.keyboard('{ArrowDown}');
  expect(formatItem('保存 Pickle')).toHaveFocus();
  await user.keyboard('{ArrowUp}{ArrowLeft}');
  expect(saveRow()).toHaveFocus();
  expect(screen.queryByRole('menu', { name: '地图保存格式' })).toBeNull();
  await user.keyboard('{Enter}{Escape}');
  expect(saveRow()).toHaveFocus();
  await user.keyboard(' {Escape}{Escape}');
  expect(trigger()).toHaveFocus();
  expect(screen.queryByRole('menu')).toBeNull();
  await user.pointer([{ keys: '[TouchA]', target: trigger() }]);
  await user.pointer([{ keys: '[TouchA]', target: saveRow() }]);
  expect(formatItem()).toBeInTheDocument();
});

it('unmounts the Portal before sending zero twist and disabling teleop, then restores focus after the dialog', async () => {
  const user = userEvent.setup();
  const { source } = liveSource();
  const calls: string[] = [];
  const twist = vi.spyOn(source.demoControls, 'setTwist').mockImplementation(() => {
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    calls.push('zero');
  });
  render(workbench(source));
  await user.click(trigger());
  await user.hover(saveRow());
  const pcd = formatItem();
  // The demo menu is normally disabled. Exercise its transition-time stop branch using an enabled menu.
  Object.assign(source, { mode: 'mock' });
  useUiStore.setState({ teleopEnabled: true });
  const unsubscribe = useUiStore.subscribe((state) => { if (!state.teleopEnabled) calls.push('disable'); });
  try {
    fireEvent.click(pcd);
    expect(twist).toHaveBeenCalledWith({ vx: 0, vy: 0, wz: 0 });
    expect(calls).toEqual(['zero', 'disable']);
    expect(screen.getByRole('dialog', { name: '保存 PCD' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(trigger()).toHaveFocus());
  } finally {
    unsubscribe();
  }
});

it('binds confirmed conflicts to versions and polls serially through background completion', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const { source, startMapSave, getMapSaveJob } = liveSource();
  const item = { relativePath: 'maps/floor.pcd', sizeBytes: 128, mtimeIso: stamp, versionToken: '128:1796803750000000000' };
  startMapSave.mockRejectedValueOnce(new MapSaveHttpError('同名文件', 409, 'FILE_EXISTS', [item]));
  let finishPoll!: (job: MapSaveJob) => void;
  getMapSaveJob.mockReturnValueOnce(new Promise((resolve) => { finishPoll = resolve; }));
  render(workbench(source));
  const dialog = await openSave(user);
  const name = within(dialog).getByRole('textbox', { name: '地图名称' });
  fireEvent.change(name, { target: { value: 'floor.pcd' } });
  expect(name).toHaveAttribute('aria-invalid', 'true');
  expect(within(dialog).getByRole('button', { name: '开始保存' })).toBeDisabled();
  fireEvent.change(name, { target: { value: 'floor' } });
  expect(within(dialog).getByText('/robot/maps/floor.pcd')).toBeInTheDocument();
  expect(within(dialog).getByText('120 秒内 184000 点')).toBeInTheDocument();
  await user.click(within(dialog).getByRole('button', { name: '开始保存' }));
  expect(within(dialog).getByText(item.relativePath)).toBeInTheDocument();
  expect(within(dialog).getByText(stamp)).toBeInTheDocument();
  expect(within(dialog).getByRole('button', { name: '开始保存' })).toBeDisabled();
  await user.click(within(dialog).getByRole('checkbox', { name: '确认覆盖上述被控端文件' }));
  await user.click(within(dialog).getByRole('button', { name: '确认覆盖并保存' }));
  const [first, second] = startMapSave.mock.calls.map(([request]) => request);
  expect(first).toMatchObject({ expectedRobotInstanceId: 'robot-1', mapName: 'floor', format: 'pcd', overwrite: false });
  expect(second.clientRequestId).not.toBe(first.clientRequestId);
  expect(second).toMatchObject({ overwrite: true, expectedConflictVersions: { [item.relativePath]: item.versionToken } });
  expect(second).not.toHaveProperty('allowOverwriteNodeSource');
  await user.click(within(dialog).getByRole('button', { name: '后台运行' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  const bar = screen.getByRole('group', { name: '地图保存任务' });
  expect(within(bar).getByRole('button', { name: /floor.*等待保存/ })).toBeInTheDocument();
  await act(async () => { await vi.advanceTimersByTimeAsync(MAP_SAVE_CONFIG.pollIntervalMs * 3); });
  expect(getMapSaveJob).toHaveBeenCalledTimes(1);
  await act(async () => finishPoll(savedJob(second, { status: 'saving_pcd', stageLabel: '正在导出 PCD' })));
  const artifact = { kind: 'pcd' as const, relativePath: 'maps/floor.pcd', sizeBytes: 362, sha256Prefix: '0123abcd', pointCount: 15 };
  getMapSaveJob.mockResolvedValueOnce(savedJob(second, { status: 'succeeded', stageLabel: '保存完成', artifacts: [artifact] }));
  await act(async () => { await vi.advanceTimersByTimeAsync(MAP_SAVE_CONFIG.pollIntervalMs); });
  expect(getMapSaveJob).toHaveBeenCalledTimes(2);
  await user.click(within(bar).getByRole('button', { name: /floor.*保存完成/ }));
  const result = screen.getByRole('dialog', { name: '地图保存进度' });
  expect(within(result).getByText('362 字节 · 15 点')).toBeInTheDocument();
  expect(within(result).getByText('0123abcd')).toBeInTheDocument();
  await user.click(within(result).getByRole('button', { name: '关闭' }));
  await user.click(within(bar).getByRole('button', { name: '关闭地图保存状态' }));
  expect(bar).not.toBeInTheDocument();
});

it('requires explicit offline conversion when no live PCD source is ready', async () => {
  const user = userEvent.setup();
  const { source, startMapSave } = liveSource({ ...capability, pcdExport: { ...capability.pcdExport, ready: false, activeStrategy: null } });
  render(workbench(source));
  const dialog = await openSave(user, '保存 Pickle');
  fireEvent.change(within(dialog).getByRole('textbox', { name: '地图名称' }), { target: { value: 'stairs' } });
  expect(within(dialog).getByRole('button', { name: '开始保存' })).toBeDisabled();
  await user.selectOptions(within(dialog).getByLabelText('层析场景'), 'Stair');
  await user.click(within(dialog).getByRole('checkbox', { name: '从被控端已有 PCD 离线转换' }));
  expect(within(dialog).getByText('/robot/tomogram/stairs.pickle')).toBeInTheDocument();
  expect(within(dialog).getByText('/robot/maps/stairs.pcd')).toBeInTheDocument();
  await user.click(within(dialog).getByRole('button', { name: '开始保存' }));
  expect(startMapSave).toHaveBeenCalledWith(expect.objectContaining({
    format: 'pickle', source: 'existing_pcd', scene: 'Stair', overwrite: false,
  }), expect.any(AbortSignal));
});

it('confirms node-source overwrite separately and lets the user cancel an accepted job', async () => {
  const user = userEvent.setup();
  const { source, startMapSave, cancelMapSaveJob } = liveSource({ ...capability, pcdExport: {
    ...capability.pcdExport, activeStrategy: 'trigger_service', requiresNodeSourceOverwriteConfirm: true,
  } });
  render(workbench(source));
  const dialog = await openSave(user);
  fireEvent.change(within(dialog).getByRole('textbox', { name: '地图名称' }), { target: { value: 'floor' } });
  expect(within(dialog).getByRole('button', { name: '开始保存' })).toBeDisabled();
  await user.click(within(dialog).getByRole('checkbox', { name: '允许覆盖建图节点的固定源文件' }));
  await user.click(within(dialog).getByRole('button', { name: '开始保存' }));
  const [[request]] = startMapSave.mock.calls;
  expect(request).toMatchObject({ overwrite: false, allowOverwriteNodeSource: true });
  cancelMapSaveJob.mockResolvedValueOnce(savedJob(request, { status: 'cancelled', stageLabel: '已取消', cancelRequested: true }));
  await user.click(within(dialog).getByRole('button', { name: '取消任务' }));
  expect(cancelMapSaveJob).toHaveBeenCalledWith(jobId, expect.any(AbortSignal));
  expect(within(dialog).getByRole('status')).toHaveTextContent('已取消');
});

it('finds a job by client request ID after a lost 202 and clears it when switching targets', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const { source, startMapSave, getMapSaveStatus, getMapSaveJob, cancelMapSaveJob } = liveSource();
  let finishStart!: (job: MapSaveJob) => void;
  startMapSave.mockReturnValueOnce(new Promise((resolve) => { finishStart = resolve; }));
  const { rerender } = render(workbench(source));
  const dialog = await openSave(user);
  fireEvent.change(within(dialog).getByRole('textbox', { name: '地图名称' }), { target: { value: 'floor' } });
  await user.click(within(dialog).getByRole('button', { name: '开始保存' }));
  const [[request, signal]] = startMapSave.mock.calls;
  act(() => source.disconnect());
  expect(signal?.aborted).toBe(true);
  expect(within(dialog).getByText(/连接已断开/)).toBeInTheDocument();
  const completed = savedJob(request, { status: 'succeeded', stageLabel: '保存完成', elapsedSec: 9 });
  getMapSaveStatus.mockResolvedValue({ ...capability, recentJobs: [completed] });
  act(() => { source.connect('rover-01'); });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(within(dialog).getByRole('status')).toHaveTextContent('保存完成');
  await act(async () => finishStart(savedJob(request)));
  expect(within(dialog).getByRole('status')).toHaveTextContent('保存完成');
  expect(getMapSaveJob).not.toHaveBeenCalled();
  expect(cancelMapSaveJob).not.toHaveBeenCalled();
  rerender(workbench(liveSource({ ...capability, robotInstanceId: 'robot-2' }).source));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('group', { name: '地图保存任务' })).toBeNull();
});

it('queries the known job first after reconnect and ignores the obsolete poll', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const { source, startMapSave, getMapSaveStatus, getMapSaveJob } = liveSource();
  let finishOldPoll!: (job: MapSaveJob) => void;
  getMapSaveJob.mockReturnValueOnce(new Promise((resolve) => { finishOldPoll = resolve; }));
  render(workbench(source));
  const dialog = await openSave(user);
  fireEvent.change(within(dialog).getByRole('textbox', { name: '地图名称' }), { target: { value: 'floor' } });
  await user.click(within(dialog).getByRole('button', { name: '开始保存' }));
  const [[request]] = startMapSave.mock.calls;
  await act(async () => { await vi.advanceTimersByTimeAsync(MAP_SAVE_CONFIG.pollIntervalMs); });
  const [[firstJobId, signal]] = getMapSaveJob.mock.calls;
  expect(firstJobId).toBe(jobId);
  const previousStatusCalls = getMapSaveStatus.mock.calls.length;
  act(() => source.disconnect());
  expect(signal?.aborted).toBe(true);
  getMapSaveJob.mockResolvedValueOnce(savedJob(request, { status: 'succeeded', stageLabel: '保存完成' }));
  act(() => { source.connect('rover-01'); });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(getMapSaveJob).toHaveBeenNthCalledWith(2, jobId, expect.any(AbortSignal));
  const recoveredCallOrder = getMapSaveJob.mock.invocationCallOrder[1];
  expect(getMapSaveStatus.mock.invocationCallOrder.slice(previousStatusCalls).every((order) => order > recoveredCallOrder)).toBe(true);
  await act(async () => finishOldPoll(savedJob(request)));
  expect(within(dialog).getByRole('status')).toHaveTextContent('保存完成');
});
