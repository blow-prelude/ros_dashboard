import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { useUiStore } from '@/app/uiStore';
import type { RobotDataSource } from '@/data/contracts';
import { DataSourceProvider } from '@/data/DataSourceContext';
import { MockRobotDataSource } from '@/data/mockSource';
import { TopicInspector } from './TopicInspector';

it('selects a discovered non-preset ROS topic and displays its payload and status', async () => {
  const user = userEvent.setup();
  const mock = new MockRobotDataSource();
  const subscribe = vi.fn<RobotDataSource['subscribeTopicMessage']>();
  subscribe.mockImplementation((topic, notify) => {
    if (topic === '/robot/diagnostics') notify({ text: 'ready', queueDepth: 3 });
    return () => {};
  });
  const source = Object.assign<RobotDataSource, Partial<RobotDataSource>>(mock, {
    mode: 'live',
    liveProfile: 'generic',
    subscribeTopicMessage: subscribe,
    getTopics: () => catalog,
  });
  const catalog = [
    { name: '/tf', messageType: 'tf2_msgs/msg/TFMessage', hz: 10, status: 'active' as const },
    { name: '/robot/diagnostics', messageType: 'my_robot/msg/Diagnostics', hz: 2,
      note: '来自网关动态发现', status: 'active' as const },
  ];
  useUiStore.setState({ topicInspectorOpen: false });
  render(<DataSourceProvider source={source}><TopicInspector /></DataSourceProvider>);
  await user.click(screen.getByRole('button', { name: '展开话题与数据检查器' }));
  const inspector = screen.getByRole('region', { name: '话题与消息检查器' });
  await user.type(within(inspector).getByLabelText('筛选话题'), 'diagnostics');
  await user.click(within(inspector).getByRole('option', { name: /\/robot\/diagnostics/ }));
  expect(subscribe).toHaveBeenLastCalledWith('/robot/diagnostics', expect.any(Function));
  expect(within(inspector).getByText(/"queueDepth": 3/)).toBeInTheDocument();
  expect(within(inspector).getByText('来自网关动态发现')).toBeInTheDocument();
  source.dispose();
});
