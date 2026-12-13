import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useUiStore } from '@/app/uiStore';
import { useDataSource, useNavBaseMapSnapshot } from '@/data/useDataSource';
import { GO2_SIM_LIVE_CONFIG, GO2_SIM_TOPICS } from '@/config/go2SimConfig';
import { LIVE_PROFILES } from '@/config/presetRegistry';
import { SCENE_THEME } from '@/config/themeConfig';
import { A2W_LIVE_CONFIG, A2W_TOPICS } from '@/config/unitreeA2wConfig';
import type { LiveProfileId, PointCloudData, PointCloudLayerConfig, RobotDataSource, SceneSnapshot } from '@/data/contracts';
import { pickLiveGoalPoint, type PickablePointCloud } from './liveGoalPicking';
import { LivePointCloud, type PickablePointCloudHandle } from './renderers/LivePointCloud';
import { LivePath } from './renderers/LivePath';
import { LiveTf } from './renderers/LiveTf';
import { LiveMarkers } from './renderers/LiveMarkers';
import { LiveOccupancyGrid } from './renderers/LiveOccupancyGrid';
import { LivePlannerOverlays } from './renderers/LivePlannerOverlays';
import { LiveGoalMarker } from './renderers/LiveGoalMarker';

interface LiveSceneProps {
  profileId: LiveProfileId;
  active: boolean;
  connectedProfile: boolean;
}

const CLICK_MAX_TRAVEL_PX = 5;

function cloudPickPriority(layer: PointCloudLayerConfig): number {
  if (layer.id === 'a2w_tomogram' || layer.topic === A2W_TOPICS.tomogram ||
      layer.topic === A2W_TOPICS.tomogramRos || layer.topic === GO2_SIM_TOPICS.navLocalTomogram) {
    return 30;
  }
  if (layer.id === 'a2w_offline_pcd' || layer.topic === A2W_TOPICS.pcd ||
      layer.topic === A2W_TOPICS.pcdRos || layer.topic === GO2_SIM_TOPICS.navLocalPcd) {
    return 20;
  }
  return 10;
}

interface LiveGoalPickerProps {
  profileId: LiveProfileId;
  enabled: boolean;
  fixedFrame: string;
  resolve: NonNullable<RobotDataSource['getLiveTransform']>;
  pickRegistry: RefObject<Map<string, PickablePointCloudHandle>>;
}

function LiveGoalPicker({ profileId, enabled, fixedFrame, resolve, pickRegistry }: LiveGoalPickerProps) {
  const source = useDataSource();
  const camera = useThree((s) => s.camera);
  const gl = useThree((s) => s.gl);

  useEffect(() => {
    if (!enabled) return undefined;
    const dom = gl.domElement;
    const activePointers = new Set<number>();
    let gesture: { pointerId: number; startX: number; startY: number; maxTravelSq: number } | null = null;
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const viewProj = new THREE.Matrix4();

    const cancelGesture = () => {
      gesture = null;
    };

    const onPointerDown = (event: PointerEvent) => {
      activePointers.add(event.pointerId);
      if (activePointers.size > 1 || !event.isPrimary || event.button !== 0 || event.target !== dom) {
        cancelGesture();
        return;
      }
      gesture = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        maxTravelSq: 0,
      };
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      const dx = event.clientX - gesture.startX;
      const dy = event.clientY - gesture.startY;
      const travelSq = dx * dx + dy * dy;
      if (travelSq > gesture.maxTravelSq) gesture.maxTravelSq = travelSq;
    };

    const onPointerCancel = (event: PointerEvent) => {
      activePointers.delete(event.pointerId);
      if (gesture?.pointerId === event.pointerId) cancelGesture();
    };

    const onPointerUp = (event: PointerEvent) => {
      activePointers.delete(event.pointerId);
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      const current = gesture;
      gesture = null;
      if (!event.isPrimary || event.button !== 0 || event.target !== dom) return;
      const dx = event.clientX - current.startX;
      const dy = event.clientY - current.startY;
      const maxTravelSq = Math.max(current.maxTravelSq, dx * dx + dy * dy);
      if (maxTravelSq > CLICK_MAX_TRAVEL_PX * CLICK_MAX_TRAVEL_PX) return;

      const rect = dom.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const ndcX = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      const ndcY = -((event.clientY - rect.top) / rect.height) * 2 + 1;

      camera.updateMatrixWorld();
      viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      ndc.set(ndcX, ndcY);
      raycaster.setFromCamera(ndc, camera);

      const clouds: PickablePointCloud[] = [];
      for (const handle of pickRegistry.current?.values() ?? []) {
        const { points, layerId, priority } = handle;
        if (!points.visible) continue;
        const posAttr = points.geometry.getAttribute('position');
        if (!posAttr || !(posAttr.array instanceof Float32Array)) continue;
        const { start, count } = points.geometry.drawRange;
        const effectiveCount = Math.min(count, posAttr.count - start);
        if (effectiveCount <= 0) continue;
        clouds.push({
          layerId,
          priority,
          positions: posAttr.array,
          start,
          count: effectiveCount,
          transform: {
            translation: [points.position.x, points.position.y, points.position.z],
            rotation: {
              x: points.quaternion.x,
              y: points.quaternion.y,
              z: points.quaternion.z,
              w: points.quaternion.w,
            },
          },
        });
      }

      const goalConfig = profileId === 'go2_sim' ? GO2_SIM_LIVE_CONFIG : A2W_LIVE_CONFIG;
      const store = useUiStore.getState();
      const mapPose = source.getTelemetrySnapshot().mapPose;
      const fallbackZ = mapPose.status === 'ok'
        ? mapPose.pose.z
        : (store.a2wGoalDraft?.z ?? 0);
      const targetFrame = goalConfig.goalFrameId;
      const targetFromFixed = fixedFrame === targetFrame ? undefined : resolve(targetFrame, fixedFrame);

      const result = pickLiveGoalPoint({
        clouds,
        camera: {
          viewProjectionMatrix: viewProj,
          rayOrigin: [raycaster.ray.origin.x, raycaster.ray.origin.y, raycaster.ray.origin.z],
          rayDirection: [raycaster.ray.direction.x, raycaster.ray.direction.y, raycaster.ray.direction.z],
          ndcX,
          ndcY,
          viewportWidthPx: rect.width,
          viewportHeightPx: rect.height,
        },
        fixedFrame,
        targetFrame,
        targetFromFixed,
        fallbackZInTarget: fallbackZ,
        maxHorizontalM: goalConfig.goalMaxHorizontalM,
        maxVerticalM: goalConfig.goalMaxVerticalM,
      });

      const nowMs = Date.now();
      if (!result.ok) {
        if (store.a2wGoalQuickSend) store.setActiveTool('pan');
        store.setA2wGoalFeedback({ tone: 'warning', text: result.reason, atMs: nowMs });
        return;
      }

      store.setA2wGoalDraft({
        ...result.goal,
        source: result.source,
        hitLayerId: result.hitLayerId,
      });

      if (store.a2wGoalQuickSend) {
        // Single-shot arm: disarm picking before attempting publication.
        store.setActiveTool('pan');
        if (result.source === 'plane') {
          store.setA2wGoalFeedback({
            tone: 'warning',
            text: `未命中点云表面，已按参考平面 Z=${result.goal.z.toFixed(2)} m 生成草稿，请核对后手动发送`,
            atMs: nowMs,
          });
          return;
        }
        const receipt = source.publishNavGoal?.(result.goal);
        if (receipt) {
          store.recordA2wGoalReceipt(receipt);
        } else {
          store.setA2wGoalFeedback({
            tone: 'danger',
            text: '当前数据源不支持目标点发布',
            atMs: nowMs,
          });
        }
        return;
      }

      const coords = `(${result.goal.x.toFixed(2)}, ${result.goal.y.toFixed(2)}, ${result.goal.z.toFixed(2)})`;
      store.setA2wGoalFeedback({
        tone: result.source === 'pointcloud' ? 'info' : 'warning',
        text: result.source === 'pointcloud'
          ? `已拾取点云目标 ${coords}，核对后点击「发送目标点」`
          : `未命中点云，已按参考平面生成草稿 ${coords}，请确认高度`,
        atMs: nowMs,
      });
    };

    dom.addEventListener('pointerdown', onPointerDown);
    dom.addEventListener('pointermove', onPointerMove);
    dom.addEventListener('pointerup', onPointerUp);
    dom.addEventListener('pointercancel', onPointerCancel);
    dom.addEventListener('wheel', cancelGesture, { passive: true });
    return () => {
      dom.removeEventListener('pointerdown', onPointerDown);
      dom.removeEventListener('pointermove', onPointerMove);
      dom.removeEventListener('pointerup', onPointerUp);
      dom.removeEventListener('pointercancel', onPointerCancel);
      dom.removeEventListener('wheel', cancelGesture);
    };
  }, [profileId, enabled, fixedFrame, resolve, pickRegistry, source, camera, gl]);

  return null;
}

export function LiveScene({ profileId, active, connectedProfile }: LiveSceneProps) {
  const source = useDataSource();
  const navBaseMap = useNavBaseMapSnapshot();
  const layers = useUiStore((state) => state.layers);
  const fixedFrame = useUiStore((state) => state.fixedFrame);
  const activeTool = useUiStore((state) => state.activeTool);
  const a2wGoalDraft = useUiStore((state) => state.a2wGoalDraft);
  const a2wLastSentGoal = useUiStore((state) => state.a2wLastSentGoal);
  const scene = useRef<SceneSnapshot | null>(null);
  const epoch = useRef(0);
  const pickRegistry = useRef(new Map<string, PickablePointCloudHandle>());
  const profile = LIVE_PROFILES[profileId];
  const config = profile.scene;
  const resolve = useCallback((target: string, from: string, stamp?: bigint) =>
    connectedProfile ? source.getLiveTransform?.(target, from, stamp) : undefined, [source, connectedProfile]);

  const liveNavReady = (profileId === 'a2w' || profileId === 'go2_sim') && active && connectedProfile && source.liveProfile === profileId;
  const goalPicking = liveNavReady && activeTool === 'pick_goal';

  useFrame(() => {
    const baseSnapshot = connectedProfile ? source.getSceneSnapshot() : null;
    const localMap = navBaseMap.map;
    if (profileId === 'go2_sim' && (localMap?.pcd || localMap?.tomogram)) {
      const pointClouds: Record<string, PointCloudData> = { ...(baseSnapshot?.pointClouds ?? {}) };
      if (localMap.pcd) pointClouds[GO2_SIM_TOPICS.navLocalPcd] = { ...localMap.pcd.cloud, frameId: 'map' };
      if (localMap.tomogram) pointClouds[GO2_SIM_TOPICS.navLocalTomogram] = { ...localMap.tomogram.cloud, frameId: 'map' };
      scene.current = baseSnapshot
        ? { ...baseSnapshot, pointClouds }
        : {
          sceneName: profile.gateway,
          bounds: { width: config.gridSize, height: config.gridDivisions },
          obstacles: [],
          tfEdges: [],
          occupancyGrids: {},
          pointClouds,
          paths: {},
          localPath: { frameId: '', points: [] },
        };
    } else {
      scene.current = baseSnapshot;
    }
    epoch.current = source.getLiveSceneEpoch?.() ?? 0;
  }, -2);

  return (
    <group visible={active}>
      <gridHelper args={[config.gridSize, config.gridDivisions, SCENE_THEME.gridMajor, SCENE_THEME.gridMinor]}
        position={[0, 0, config.gridOffset]} rotation={[Math.PI / 2, 0, 0]} />
      {liveNavReady && <LivePlannerOverlays profileId={profileId} scene={scene} fixedFrame={fixedFrame} resolve={resolve} />}
      {liveNavReady && (
        <LiveGoalMarker
          draft={a2wGoalDraft}
          lastSent={a2wLastSentGoal}
          fixedFrame={fixedFrame}
          resolve={resolve}
          picking={goalPicking}
        />
      )}
      <LiveGoalPicker
        profileId={profileId}
        enabled={goalPicking}
        fixedFrame={fixedFrame}
        resolve={resolve}
        pickRegistry={pickRegistry}
      />
      {layers.filter((layer) => layer.visible).map((layer) => {
        const props = { scene, fixedFrame, resolve };
        switch (layer.kind) {
          case 'pointcloud':
            return (
              <LivePointCloud
                key={layer.id}
                layer={layer}
                profile={profile}
                active={active}
                epoch={epoch}
                pickRegistry={profileId === 'a2w' || profileId === 'go2_sim' ? pickRegistry : undefined}
                pickPriority={cloudPickPriority(layer)}
                {...props}
              />
            );
          case 'path':
            return active && <LivePath key={layer.id} layer={layer} {...props} />;
          case 'tf':
            return active && <LiveTf key={layer.id} layer={layer} labelOffsets={config.labelOffsets} {...props} />;
          case 'markers':
            return active && <LiveMarkers key={layer.id} layer={layer} {...props} />;
          case 'occupancy_map':
          case 'costmap':
            return active && <LiveOccupancyGrid key={layer.id} layer={layer} {...props} />;
          default:
            return null;
        }
      })}
    </group>
  );
}
