import { describe, expect, it, vi } from 'vitest';
import { MAP_SAVE_CONFIG, MAP_SAVE_ERROR_MESSAGES, validateMapSaveName } from '@/config/mapSaveConfig';
import type { MapSaveCapabilityStatus, MapSaveJob, MapSaveRequest } from '@/data/contracts';
import type { FoxgloveSocket } from './foxgloveClient';
import { LiveRobotDataSource } from './liveSource';
import { MapSaveClient, MapSaveHttpError } from './mapSaveClient';

const prefix = '/api/a2w/map-save';
const timestamp = '2026-12-09T08:09:10.123456+00:00';
const jobId = '0123456789abcdef0123456789abcdef';
const input: MapSaveRequest = {
  clientRequestId: 'map-request-1', expectedRobotInstanceId: 'a2w-01', format: 'pcd',
  mapName: 'floor-1', source: 'live_mapping', overwrite: false,
};
const queued: MapSaveJob = {
  jobId, clientRequestId: input.clientRequestId, format: input.format, source: input.source, mapName: input.mapName,
  status: 'queued', cancelRequested: false, stageLabel: '等待保存', startedAt: timestamp, elapsedSec: 0, artifacts: [],
};
const capability: MapSaveCapabilityStatus = {
  supported: true, robotInstanceId: 'a2w-01', defaultPaths: { pcdDirLabel: '/maps', pickleDirLabel: '/tomogram' },
  pcdExport: { ready: true, activeStrategy: 'pointcloud_topic', sourceDescription: '滚动点云', requiresNodeSourceOverwriteConfirm: false },
  tomogram: { available: true, backend: 'cupy', defaultScene: 'default', scenes: ['default'], unavailableReason: null },
  activeJob: null, recentJobs: [],
};
const conflict = { relativePath: 'maps/floor-1.pcd', sizeBytes: 1234, mtimeIso: timestamp, versionToken: '1234:1796803750123456789' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8' },
});

describe('map save basenames', () => {
  it.each(['a', '_', '0', 'floor.v2-1', '_.abc', 'x'.repeat(128)])('accepts %s', (name) => {
    expect(validateMapSaveName(name)).toBeNull();
  });
  it.each(['', 'x'.repeat(129), '-h', '--help', '-a', '../evil', 'a..b', 'a/b', 'a\\b', '.hidden',
    'map.pcd', 'map.PiCkLe', 'map.META.JSON', 'a b', ' 地图', 'map\n'])('rejects %j with a Chinese message', (name) => {
    expect(validateMapSaveName(name)).toMatch(/[\u4e00-\u9fff]/);
  });
});

describe('map save HTTP client', () => {
  it.each([
    [401, '认证失败'], [403, '没有地图保存权限'], [404, '未部署地图保存服务'], [413, '超过网关上限'],
    [502, '不可达'], [504, '响应超时'],
  ] as const)('classifies a non-JSON gateway response (%s) before reading the body', async (status, message) => {
    const response = new Response('<html>gateway error</html>', { status, headers: { 'Content-Type': 'text/html' } });
    const read = vi.spyOn(response.body!, 'getReader');
    const client = new MapSaveClient(prefix, vi.fn<typeof fetch>().mockResolvedValue(response));
    await expect(client.status(new AbortController().signal)).rejects.toMatchObject({ status, message: expect.stringContaining(message) });
    expect(read).not.toHaveBeenCalled();
  });

  it('invokes fetcher without binding MapSaveClient as this (avoids Window Illegal invocation)', async () => {
    const strictFetcher = vi.fn(function (this: unknown) {
      if (this !== undefined) throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
      return Promise.resolve(json(capability));
    }) as unknown as typeof fetch;
    const client = new MapSaveClient(prefix, strictFetcher);
    await expect(client.status(new AbortController().signal)).resolves.toEqual(capability);
  });
  it('cancels a streaming response immediately after 65536 bytes without Content-Length', async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(new Uint8Array(MAP_SAVE_CONFIG.maxResponseBytes).fill(32));
      controller.enqueue(Uint8Array.of(32));
    }, cancel });
    const response = new Response(stream, { headers: { 'Content-Type': 'application/json' } });
    const client = new MapSaveClient(prefix, vi.fn<typeof fetch>().mockResolvedValue(response));
    expect(response.headers.has('Content-Length')).toBe(false);
    await expect(client.status(new AbortController().signal)).rejects.toThrow('64 KiB');
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('accepts exactly 65536 bytes and checks UTF-8 length on the null-body test fallback', async () => {
    const serialized = JSON.stringify(capability);
    const body = serialized + ' '.repeat(MAP_SAVE_CONFIG.maxResponseBytes - new TextEncoder().encode(serialized).byteLength);
    const fallback = json(null);
    vi.spyOn(fallback, 'body', 'get').mockReturnValue(null);
    vi.spyOn(fallback, 'text').mockResolvedValue(`"${'图'.repeat(22000)}"`);
    const client = new MapSaveClient(prefix, vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(body, { headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(fallback));
    await expect(client.status(new AbortController().signal)).resolves.toEqual(capability);
    await expect(client.status(new AbortController().signal)).rejects.toThrow('64 KiB');
  });

  it.each(['JOB_IN_PROGRESS', 'LOCK_BUSY', 'NO_MAP_SOURCE', 'ROBOT_MISMATCH', 'IDEMPOTENCY_CONFLICT', 'FILE_EXISTS',
    'CONFLICT_VERSION_CHANGED', 'NODE_SOURCE_CONFIRM_REQUIRED', 'EXISTING_PCD_NOT_FOUND', 'SOURCE_PCD_CHANGED', 'CANCEL_NOT_ALLOWED'])(
    'preserves structured 409 code %s and valid conflict metadata', async (code) => {
      const client = new MapSaveClient(prefix, vi.fn<typeof fetch>().mockResolvedValue(
        json({ error: { code, message: 'sidecar error', conflicts: [conflict], jobId } }, 409),
      ));
      const result = client.startJob(input, new AbortController().signal);
      await expect(result).rejects.toBeInstanceOf(MapSaveHttpError);
      await expect(result).rejects.toMatchObject({ status: 409, code, conflicts: [conflict], jobId,
        message: MAP_SAVE_ERROR_MESSAGES[code] });
    },
  );

  it('keeps the identical request for an idempotent replay and sends fixed JSON for cancellation', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json(queued, 202)).mockResolvedValueOnce(json(queued, 202))
      .mockResolvedValueOnce(json({ ...queued, cancelRequested: true, status: 'cancelled' }));
    const client = new MapSaveClient(prefix, fetcher);
    const { signal } = new AbortController();
    await expect(client.startJob(input, signal)).resolves.toEqual(queued);
    await expect(client.startJob(input, signal)).resolves.toEqual(queued);
    expect(fetcher.mock.calls.slice(0, 2)).toEqual([
      [`${prefix}/jobs`, expect.objectContaining({ method: 'POST', body: JSON.stringify(input) })],
      [`${prefix}/jobs`, expect.objectContaining({ method: 'POST', body: JSON.stringify(input) })],
    ]);
    await expect(client.cancelJob(jobId, signal)).resolves.toMatchObject({ status: 'cancelled' });
    expect(fetcher).toHaveBeenLastCalledWith(`${prefix}/jobs/${jobId}/cancel`, expect.objectContaining({
      method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
    }));
    await expect(client.getJob(`${jobId}\n`, signal)).rejects.toThrow('任务编号无效');
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('rejects invalid media type, malformed JSON and invalid nested values', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{}', { headers: { 'Content-Type': 'application/jsonp' } }))
      .mockResolvedValueOnce(new Response('{', { headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(json({ ...capability, recentJobs: [{ ...queued, artifacts: [{
        kind: 'pcd', relativePath: 'floor-1.pcd', sizeBytes: 1.5, sha256Prefix: '01abcdef',
      }] }] }))
      .mockResolvedValueOnce(json({ error: { code: 'FILE_EXISTS', message: 'Conflict', conflicts: [{
        ...conflict, versionToken: 'not-a-version',
      }] } }, 409));
    const client = new MapSaveClient(prefix, fetcher);
    const { signal } = new AbortController();
    await expect(client.status(signal)).rejects.toThrow('Content-Type');
    await expect(client.status(signal)).rejects.toThrow('无效的 JSON');
    await expect(client.status(signal)).rejects.toThrow('sizeBytes');
    await expect(client.startJob(input, signal)).rejects.toThrow('versionToken');
  });
});

class SaveSocket implements FoxgloveSocket {
  protocol = 'foxglove.sdk.v1';
  binaryType: BinaryType = 'arraybuffer';
  onopen: FoxgloveSocket['onopen'] = null;
  onclose: FoxgloveSocket['onclose'] = null;
  onerror: FoxgloveSocket['onerror'] = null;
  onmessage: FoxgloveSocket['onmessage'] = null;
  send() {}
  close() {}
  handshake() {
    this.onopen?.(new Event('open'));
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify({ op: 'serverInfo', capabilities: [], sessionId: 'test' }) }));
  }
}

it.each([['a2w', '/api/a2w/map-save'], ['go2_sim', '/api/go2-sim/map-save']] as const)(
  'uses the %s same-origin endpoint and discards an older connection response', async (profile, endpoint) => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { finish = resolve; });
    const fetcher = vi.fn<typeof fetch>().mockReturnValueOnce(pending)
      .mockResolvedValueOnce(new Response('gateway error', { status: 502 }));
    const socket = new SaveSocket();
    const source = new LiveRobotDataSource({ profile, socketFactory: () => socket, fetcher });
    const [device] = source.listDevices();
    try {
      source.connect(device.id);
      socket.handshake();
      const result = source.getMapSaveStatus();
      expect(fetcher).toHaveBeenCalledWith(`${endpoint}/status`, expect.objectContaining({ signal: expect.any(AbortSignal) }));
      const requestSignal = fetcher.mock.calls[0][1]?.signal;
      source.disconnect();
      expect(requestSignal?.aborted).toBe(true);
      source.connect(device.id);
      socket.handshake();
      finish(json(capability));
      await expect(result).rejects.toMatchObject({ name: 'AbortError' });
      await expect(source.getMapSaveStatus()).rejects.toMatchObject({ status: 502 });
      expect(source.getStatus()).toBe('connected');
      expect(fetcher.mock.calls.every(([, init]) => init?.method !== 'POST')).toBe(true);
    } finally {
      source.dispose();
    }
  },
);

it('never calls a same-origin map save endpoint in generic mode', async () => {
  const fetcher = vi.fn<typeof fetch>();
  const source = new LiveRobotDataSource({ profile: 'generic', fetcher });
  await expect(source.getMapSaveStatus()).rejects.toThrow('未绑定地图保存服务');
  expect(fetcher).not.toHaveBeenCalled();
  source.dispose();
});
