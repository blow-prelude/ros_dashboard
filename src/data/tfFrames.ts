import { TF_TREE_DISPLAY_LIMIT } from '@/config/displayConfig';
import type { TfEdge, TfLayerConfig } from './contracts';

export function getTfDisplayFrames(
  layer: Pick<TfLayerConfig, 'frameScope' | 'frameWhitelist'>,
  fixedFrame: string,
  edges: readonly Pick<TfEdge, 'parentFrame' | 'childFrame'>[],
): readonly string[] {
  const { frameScope = 'auto', frameWhitelist } = layer;
  if (frameWhitelist && (frameScope === 'preset' || (frameScope === 'auto' && frameWhitelist.includes(fixedFrame)))) {
    return frameWhitelist;
  }

  const neighbors = new Map<string, string[]>();
  const addNeighbor = (from: string, to: string) => {
    const entries = neighbors.get(from);
    if (entries) entries.push(to);
    else neighbors.set(from, [to]);
  };
  for (const { parentFrame, childFrame } of edges) {
    addNeighbor(parentFrame, childFrame);
    addNeighbor(childFrame, parentFrame);
  }
  if (!neighbors.has(fixedFrame)) return [];

  const connected = [fixedFrame];
  const seen = new Set(connected);
  for (let index = 0; index < connected.length; index += 1) {
    for (const neighbor of neighbors.get(connected[index]) ?? []) {
      if (seen.has(neighbor)) continue;
      seen.add(neighbor);
      connected.push(neighbor);
      if (connected.length === TF_TREE_DISPLAY_LIMIT) return connected;
    }
  }
  return connected;
}
