import { A2W_LIVE_CONFIG } from '@/config/unitreeA2wConfig';
import type { Quaternion, TfEdge, Transform3D } from '@/data/contracts';
import { rotate } from './rosDecoders';

const MAX_TF_EDGES = 512;
const MAX_HISTORY = 128;
const IDENTITY: Transform3D = { translation: [0, 0, 0], rotation: { x: 0, y: 0, z: 0, w: 1 } };

function product(a: Quaternion, b: Quaternion): Quaternion {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}

function compose(a: Transform3D, b: Transform3D): Transform3D {
  const [x, y, z] = rotate(b.translation, a.rotation);
  return { translation: [x + a.translation[0], y + a.translation[1], z + a.translation[2]], rotation: product(a.rotation, b.rotation) };
}

function invert(transform: Transform3D): Transform3D {
  const { x, y, z, w } = transform.rotation;
  const rotation = { x: -x, y: -y, z: -z, w };
  const [tx, ty, tz] = transform.translation;
  return { rotation, translation: rotate([-tx, -ty, -tz], rotation) };
}

function fromEdge(edge: TfEdge): Transform3D {
  return { translation: [edge.x, edge.y, edge.z],
    rotation: edge.rotation ?? { x: 0, y: 0, z: Math.sin(edge.yawRad / 2), w: Math.cos(edge.yawRad / 2) } };
}

function interpolate(a: TfEdge, b: TfEdge, fraction: number): Transform3D {
  const first = fromEdge(a);
  const second = fromEdge(b);
  const p = first.rotation;
  const q = second.rotation;
  const dot = p.x * q.x + p.y * q.y + p.z * q.z + p.w * q.w;
  const angle = Math.acos(Math.min(1, Math.abs(dot)));
  const sign = Math.sign(dot) || 1;
  const left = angle < 1e-6 ? 1 - fraction : Math.sin((1 - fraction) * angle) / Math.sin(angle);
  const right = sign * (angle < 1e-6 ? fraction : Math.sin(fraction * angle) / Math.sin(angle));
  const x = left * p.x + right * q.x;
  const y = left * p.y + right * q.y;
  const z = left * p.z + right * q.z;
  const w = left * p.w + right * q.w;
  const length = Math.hypot(x, y, z, w);
  return {
    translation: [
      a.x + (b.x - a.x) * fraction,
      a.y + (b.y - a.y) * fraction,
      a.z + (b.z - a.z) * fraction,
    ],
    rotation: { x: x / length, y: y / length, z: z / length, w: w / length },
  };
}

interface Track { recent: TfEdge[]; receivedAt: number }

interface TfPolicy {
  worldFrame: string;
  robotTfTimeoutMs: number;
  mapAlignmentTfTimeoutMs: number;
  tfInterpolationSpanNs: bigint;
}

const a2wTfPolicy: TfPolicy = { ...A2W_LIVE_CONFIG, worldFrame: 'camera_init' };

export class TfBuffer {
  private readonly tracks = new Map<string, Track>();
  private readonly knownFrames = new Set<string>();

  constructor(private readonly policy: TfPolicy = a2wTfPolicy) {}

  clear() {
    this.tracks.clear();
    this.knownFrames.clear();
  }

  getKnownFrames(): ReadonlySet<string> { return this.knownFrames; }

  clearDynamic() {
    this.knownFrames.clear();
    for (const [key, { recent }] of this.tracks) {
      const { parentFrame, childFrame, isStatic } = recent[0];
      if (isStatic) {
        this.knownFrames.add(parentFrame);
        this.knownFrames.add(childFrame);
      } else {
        this.tracks.delete(key);
      }
    }
  }

  ingest(edges: readonly TfEdge[], receivedAt: number) {
    for (const edge of edges) {
      const key = JSON.stringify([edge.parentFrame, edge.childFrame, edge.isStatic]);
      let track = this.tracks.get(key);
      if (!track) {
        if (this.tracks.size >= MAX_TF_EDGES) continue;
        track = { recent: [], receivedAt };
        this.tracks.set(key, track);
        this.knownFrames.add(edge.parentFrame);
        this.knownFrames.add(edge.childFrame);
      }
      const latest = track.recent.at(-1);
      if (!edge.isStatic && latest?.stampNs !== undefined && edge.stampNs !== undefined && edge.stampNs <= latest.stampNs) continue;
      track.receivedAt = receivedAt;
      track.recent.push(edge);
      if (track.recent.length > (edge.isStatic ? 1 : MAX_HISTORY)) track.recent.shift();
    }
  }

  private activeTracks(now: number, alignmentCurrent: boolean) {
    const result: Track[] = [];
    for (const track of this.tracks.values()) {
      const edge = track.recent[track.recent.length - 1];
      const mapAlignment = this.isMapAlignment(edge);
      if (mapAlignment && !alignmentCurrent) continue;
      const threshold = mapAlignment ? this.policy.mapAlignmentTfTimeoutMs : this.policy.robotTfTimeoutMs;
      if (edge.isStatic || now - track.receivedAt <= threshold) result.push(track);
    }
    return result;
  }

  getEdges(now: number, alignmentCurrent = true) {
    return this.activeTracks(now, alignmentCurrent).map((track) => track.recent[track.recent.length - 1]);
  }

  getTransform(target: string, source: string, stamp: bigint | undefined, now: number, alignmentCurrent = true): Transform3D | undefined {
    const graph = new Map<string, { frame: string; track: Track; reverse: boolean }[]>();
    const parents = new Map<string, number>();
    for (const track of this.activeTracks(now, alignmentCurrent)) {
      const { parentFrame, childFrame } = track.recent[track.recent.length - 1];
      const parent = graph.get(parentFrame) ?? [];
      parent.push({ frame: childFrame, track, reverse: false });
      graph.set(parentFrame, parent);
      const child = graph.get(childFrame) ?? [];
      child.push({ frame: parentFrame, track, reverse: true });
      graph.set(childFrame, child);
      parents.set(childFrame, (parents.get(childFrame) ?? 0) + 1);
    }
    if (!graph.has(target) || !graph.has(source)) return undefined;

    // Reject ambiguous topology even if the first path found happens to reach the source.
    const topology = [target];
    const seen = new Set(topology);
    let degreeSum = 0;
    for (let i = 0; i < topology.length; i++) {
      const frame = topology[i];
      if ((parents.get(frame) ?? 0) > 1) return undefined;
      const neighbors = graph.get(frame) ?? [];
      degreeSum += neighbors.length;
      for (const neighbor of neighbors) {
        if (seen.has(neighbor.frame)) continue;
        seen.add(neighbor.frame);
        topology.push(neighbor.frame);
      }
    }
    if (!seen.has(source) || degreeSum / 2 >= topology.length) return undefined;

    const routes = [{ frame: target, transform: IDENTITY }];
    const visited = new Set([target]);
    for (let i = 0; i < routes.length; i++) {
      const route = routes[i];
      if (route.frame === source) return route.transform;
      for (const { frame, track, reverse } of graph.get(route.frame) ?? []) {
        if (visited.has(frame)) continue;
        visited.add(frame);
        const transform = this.transformAt(track, stamp);
        if (transform) routes.push({ frame, transform: compose(route.transform, reverse ? invert(transform) : transform) });
      }
    }
    return undefined;
  }

  private isMapAlignment({ parentFrame, childFrame }: TfEdge) {
    return (parentFrame === 'map' && childFrame === this.policy.worldFrame) ||
      (childFrame === 'map' && parentFrame === this.policy.worldFrame);
  }

  private transformAt(track: Track, stamp: bigint | undefined) {
    const latest = track.recent[track.recent.length - 1];
    if (stamp === undefined || latest.isStatic || this.isMapAlignment(latest)) return fromEdge(latest);
    const index = track.recent.findIndex((edge) => edge.stampNs !== undefined && edge.stampNs >= stamp);
    if (index < 0) return undefined;
    const upper = track.recent[index];
    if (upper.stampNs === stamp) return fromEdge(upper);
    const lower = track.recent[index - 1];
    if (!lower || lower.stampNs === undefined || upper.stampNs === undefined) return undefined;
    const span = upper.stampNs - lower.stampNs;
    if (span > this.policy.tfInterpolationSpanNs) return undefined;
    return interpolate(lower, upper, Number(stamp - lower.stampNs) / Number(span));
  }
}
