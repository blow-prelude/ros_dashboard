import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { useUiStore } from '@/app/uiStore';
import { DataSourceProvider } from '@/data/DataSourceContext';
import type { FoxgloveSocket } from '@/data/live/foxgloveClient';
import { saveManualGatewayProfiles } from '@/data/manualGateway';
import { ConnectionModal } from './ConnectionModal';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  useUiStore.setState({ connectionModalOpen: false, presetId: 'default' });
});

it('connects, disconnects, and switches to a different saved gateway only on request', async () => {
  const sockets: TestSocket[] = [];
  class TestSocket implements FoxgloveSocket {
    binaryType: BinaryType = 'arraybuffer';
    protocol = 'foxglove.sdk.v1';
    onopen: FoxgloveSocket['onopen'] = null;
    onclose: FoxgloveSocket['onclose'] = null;
    onerror: FoxgloveSocket['onerror'] = null;
    onmessage: FoxgloveSocket['onmessage'] = null;
    send = vi.fn();
    close = vi.fn();

    constructor(readonly url: string) { sockets.push(this); }

    announce() {
      this.onopen?.(new Event('open'));
      this.onmessage?.(new MessageEvent('message', {
        data: JSON.stringify({ op: 'serverInfo', capabilities: ['time'], sessionId: 'test' }),
      }));
    }
  }
  vi.stubGlobal('WebSocket', TestSocket);
  saveManualGatewayProfiles([
    { id: 'cart-1', name: 'Cart 1', host: 'localhost', port: 8765, domainId: 0, protocol: 'ws', path: '' },
    { id: 'cart-2', name: 'Cart 2', host: 'robot.local', port: 9443, domainId: 117, protocol: 'wss', path: '/api/foxglove' },
  ]);
  useUiStore.setState({ connectionModalOpen: true, presetId: 'default' });
  const user = userEvent.setup();
  render(<DataSourceProvider><ConnectionModal /></DataSourceProvider>);

  const dialog = await screen.findByRole('dialog');
  const savedGateway = within(dialog).getByLabelText('已保存的网关');
  await user.selectOptions(savedGateway, 'cart-1');
  await user.click(within(dialog).getByRole('button', { name: '保存网关' }));
  expect(sockets).toHaveLength(0);
  await user.click(within(dialog).getByRole('button', { name: '保存并连接' }));
  await waitFor(() => expect(sockets.map(({ url }) => url)).toEqual(['ws://localhost:8765/']));
  expect(useUiStore.getState().presetId).toBe('custom');

  const session = within(dialog).getByRole('region', { name: '当前网关会话' });
  expect(within(session).getByRole('status')).toHaveTextContent(/^正在连接/);
  act(() => sockets[0].announce());
  expect(within(session).getByRole('status')).toHaveTextContent(/ROS 2 · foxglove/);
  await user.click(within(session).getByRole('button', { name: '断开当前会话' }));
  expect(sockets[0].close).toHaveBeenCalledOnce();
  await user.click(within(session).getByRole('button', { name: '重新连接 Cart 1' }));
  expect(sockets[1].url).toBe('ws://localhost:8765/');

  await user.selectOptions(savedGateway, 'cart-2');
  expect(sockets).toHaveLength(2);
  expect(within(dialog).getByText('export ROS_DOMAIN_ID=117')).toBeInTheDocument();
  await user.click(within(dialog).getByRole('button', { name: '保存并连接' }));
  await waitFor(() => expect(sockets[2]?.url).toBe('wss://robot.local:9443/api/foxglove'));
  expect(sockets[1].close).toHaveBeenCalledOnce();
  expect(within(session).getByText('Cart 2')).toBeInTheDocument();
  expect(session).toHaveTextContent('配置 Domain 117');
});
