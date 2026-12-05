import { describe, expect, it, vi } from 'vitest';
import { loadMapAssets } from './mapAssetClient';

const signal = new AbortController().signal;
const manifestPath = '/api/a2w/map';

const pcd = {
  name: 'warehouse.pcd',
  frameId: 'map',
  pointCount: 1,
  originalCount: 2,
  scalarKind: 'intensity',
  scalarRange: [4, 4],
  bounds: [[1, 2, 3], [1, 2, 3]],
};

const tomogram = {
  ...pcd,
  name: 'warehouse.pickle',
  scalarKind: 'cost',
  scalarRange: [0, 50],
  resolution: 0.1,
  slices: [{ index: 3, start: 0, count: 1, heightRange: [3, 3] }],
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function binary(version: string, values: number[] = [1, 2, 3, 4]): Response {
  const bytes = new ArrayBuffer(values.length * 4);
  const view = new DataView(bytes);
  values.forEach((value, index) => view.setFloat32(index * 4, value, true));
  return new Response(bytes, { headers: {
    'Content-Type': 'application/octet-stream',
    'X-A2W-Map-Version': version,
  } });
}

describe('A2W map assets', () => {
  it('unpacks bounded little-endian assets and retains slice metadata', async () => {
    const fetcher = vi.fn<typeof fetch>(async (url) => url === manifestPath
      ? json({ version: 'v1', pcd, tomogram })
      : binary('v1'));
    const assets = await loadMapAssets(signal, fetcher);
    expect(assets.version).toBe('v1');
    expect([...assets.clouds['asset://pcd'].positions]).toEqual([1, 2, 3]);
    expect([...assets.clouds['asset://pcd'].scalars!]).toEqual([4]);
    expect(assets.clouds['asset://tomogram'].slices).toEqual(tomogram.slices);
    expect(assets.topics.every((topic) => topic.status === 'active')).toBe(true);
    expect(fetcher).toHaveBeenCalledWith(manifestPath, expect.objectContaining({ signal, credentials: 'same-origin' }));
  });

  it('skips absent maps and discards unexpected binary lengths', async () => {
    const fetcher = vi.fn<typeof fetch>(async (url) => url === manifestPath
      ? json({ version: 'v1', pcd: null, tomogram })
      : binary('v1', [1, 2, 3, 4, 5]));
    const assets = await loadMapAssets(signal, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(assets.clouds).toEqual({});
    expect(assets.topics.map((topic) => topic.status)).toEqual(['no_data', 'no_data']);
  });

  it('discards a mixed snapshot and rereads the complete manifest', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ version: 'v1', pcd, tomogram: null }))
      .mockResolvedValueOnce(binary('v2'))
      .mockResolvedValueOnce(json({ version: 'v2', pcd, tomogram: null }))
      .mockResolvedValueOnce(binary('v2'));
    const assets = await loadMapAssets(signal, fetcher);
    expect(assets.version).toBe('v2');
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      manifestPath, manifestPath + '/pcd', manifestPath, manifestPath + '/pcd',
    ]);
  });

  it('reports an explicit navigation map name mismatch without discarding independent assets', async () => {
    const fetcher = vi.fn<typeof fetch>(async (url) => url === manifestPath
      ? json({ version: 'v1', pcd, tomogram, navigationTomogram: 'different_map' })
      : binary('v1'));
    const assets = await loadMapAssets(signal, fetcher);
    expect(assets.topics[0].warning).toBeUndefined();
    expect(assets.topics[1].warning).toContain('different_map');
    expect(assets.clouds['asset://pcd']).toBeDefined();
  });

  it('rejects authentication failures', async () => {
    const denied = vi.fn<typeof fetch>().mockResolvedValue(json({}, 401));
    await expect(loadMapAssets(signal, denied)).rejects.toThrow(/认证/);
  });

  it('retains valid PCD when the other map has invalid slice ranges', async () => {
    const bogus = { ...tomogram, slices: [{ index: 0, start: 1, count: 1, heightRange: [3, 3] }] };
    const invalid = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ version: 'v1', pcd, tomogram: bogus }))
      .mockResolvedValueOnce(binary('v1'));
    const assets = await loadMapAssets(signal, invalid);
    expect(assets.clouds['asset://pcd'].pointCount).toBe(1);
    expect(assets.clouds['asset://tomogram']).toBeUndefined();
    expect(assets.topics[1].note).toMatch(/切片/);
    expect(invalid).toHaveBeenCalledTimes(2);
  });
});
