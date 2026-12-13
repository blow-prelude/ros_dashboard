import { useEffect, useMemo, type RefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import { useUiStore } from '@/app/uiStore';
import { A2W_PLANNER_SERVERS, type PlannerOverlayId, type PlannerOverlayStatus } from '@/config/a2wPlannerConfig';
import { GO2_SIM_SCAN_OVERLAYS } from '@/config/go2SimPlannerConfig';
import { LIVE_PROFILES } from '@/config/presetRegistry';
import type { LiveProfileId, PathData, RobotDataSource, RosParamMap, SceneSnapshot, Transform3D } from '@/data/contracts';
import { useDataSource } from '@/data/useDataSource';
import { sameTransform } from '../liveSceneMath';
import { buildPlannerOverlay } from '../plannerOverlayGeometry';
import { PlannerOverlayDrawing } from './plannerOverlayDrawing';

type Lookup = NonNullable<RobotDataSource['getLiveTransform']>;
type Geometry = ReturnType<typeof buildPlannerOverlay>;
type Statuses = Partial<Record<PlannerOverlayId, PlannerOverlayStatus>>;

interface GeometryInput {
  profileId: LiveProfileId;
  values: RosParamMap;
  path?: PathData;
  fixedFrame: string;
}

interface GeometryMemo extends GeometryInput {
  result: Geometry;
  dependencies: {
    target: string;
    source: string;
    transform: Transform3D | undefined;
  }[];
}

const a2wEntries = (['pct', 'scan'] as const).flatMap((server) =>
  A2W_PLANNER_SERVERS[server].overlays.map((overlay) => ({ ...overlay, server })));
const go2SimEntries = GO2_SIM_SCAN_OVERLAYS.map((overlay) => ({ ...overlay, server: 'scan' as const }));

function resolveGeometry(id: PlannerOverlayId, input: GeometryInput, lookup: Lookup, last?: GeometryMemo): GeometryMemo {
  if (last?.profileId === input.profileId && last?.values === input.values
      && last.fixedFrame === input.fixedFrame && last.path === input.path
      && last.dependencies.every(({ target, source, transform }) => sameTransform(lookup(target, source), transform))) {
    return last;
  }
  const dependencies: GeometryMemo['dependencies'] = [];
  const result = buildPlannerOverlay(id, input.values, {
    profileId: input.profileId,
    fixedFrame: input.fixedFrame,
    path: input.path,
    resolve: (target, source) => {
      const transform = lookup(target, source);
      dependencies.push({ target, source, transform });
      return transform;
    },
  });
  return { ...input, result, dependencies };
}

function sameShapes(left: Geometry, right: Geometry): boolean {
  if (left === right) return true;
  const first = left.shapes[0];
  const second = right.shapes[0];
  // Large route samples only need an upload when the path or map-axis displacement changes.
  return first?.kind === 'drop' && second?.kind === 'drop' && first.points === second.points
    && first.displacement.every((value, index) => value === second.displacement[index]);
}

interface Entry {
  drawing: PlannerOverlayDrawing;
  geometry?: GeometryMemo;
  drawn?: { result: Geometry; is2d: boolean };
}

const overlayIds = a2wEntries.map(({ id }) => id);

function publishStatuses(statuses: Statuses) {
  const previous = useUiStore.getState().plannerOverlayStatuses;
  if (overlayIds.some((id) => previous[id] !== statuses[id])) {
    useUiStore.getState().setPlannerOverlayStatuses(statuses);
  }
}

function applyGeometry(entry: Entry, result: Geometry, is2d: boolean, transform: Transform3D) {
  const { drawing, drawn } = entry;
  if (!drawn || drawn.is2d !== is2d || !sameShapes(result, drawn.result)) {
    drawing.draw(result.shapes, is2d, result.status === 'disabled');
  }
  if (!drawn || drawn.is2d !== is2d || !sameTransform(transform, drawn.result.transform)) {
    drawing.setTransform(transform, is2d);
  }
  entry.drawn = { result, is2d };
}

interface LivePlannerOverlaysProps {
  profileId: LiveProfileId;
  scene: RefObject<SceneSnapshot>;
  fixedFrame: string;
  resolve: Lookup;
}

export function LivePlannerOverlays({ profileId, scene, fixedFrame, resolve }: LivePlannerOverlaysProps) {
  const source = useDataSource();
  const overlays = useMemo(() => {
    const list = profileId === 'go2_sim' ? go2SimEntries : a2wEntries;
    return list.map((overlay) => ({
      ...overlay, entry: { drawing: new PlannerOverlayDrawing(overlay.color) } as Entry,
    }));
  }, [profileId]);
  const globalPathTopic = LIVE_PROFILES[profileId].globalPathTopic;

  useEffect(() => () => {
    for (const { entry } of overlays) entry.drawing.dispose();
    publishStatuses({});
  }, [overlays]);

  useFrame(() => {
    const { plannerInspector, viewMode } = useUiStore.getState();
    const path = scene.current?.paths[globalPathTopic];
    const connected = source.getStatus() === 'connected';
    const statuses: Statuses = {};
    const transforms = new Map<string, Transform3D | undefined>();
    const lookup: Lookup = (target, source) => {
      const key = target + ':' + source;
      if (!transforms.has(key)) transforms.set(key, resolve(target, source));
      return transforms.get(key);
    };

    for (const { entry, id, server, defaultVisible } of overlays) {
      const preferences = plannerInspector[server];
      const drawn = connected && preferences.selected && preferences.draw && (preferences.visible[id] ?? defaultVisible);
      if (!drawn || !preferences.result) {
        entry.drawing.group.visible = false;
        entry.geometry = undefined;
        continue;
      }

      entry.geometry = resolveGeometry(
        id,
        { profileId, fixedFrame, path, values: preferences.result.values },
        lookup,
        entry.geometry,
      );
      const { result } = entry.geometry;
      if (result.status) statuses[id] = result.status;
      const visible = Boolean(result.transform && result.shapes.length);
      entry.drawing.group.visible = visible;
      if (visible && result.transform) applyGeometry(entry, result, viewMode === '2d', result.transform);
    }
    publishStatuses(statuses);
  }, -1);

  return <>{overlays.map(({ id, entry }) => <primitive key={id} object={entry.drawing.group} />)}</>;
}
