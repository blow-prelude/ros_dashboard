import {
  Component,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
} from 'react';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { OrbitControls, OrthographicCamera, PerspectiveCamera } from '@react-three/drei';
import * as THREE from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { AlertTriangle, Crosshair, Map as MapIcon, MapPin, Minus, Plus, Target } from 'lucide-react';
import { useUiStore } from '@/app/uiStore';
import { SCENE_THEME } from '@/config/themeConfig';
import { CAMERA_PRESETS, LAYER_Z_OFFSETS } from '@/config/workbenchConfig';
import { A2W_CAMERA_PRESETS } from '@/config/a2wViewportConfig';
import { A2W_PRESETS } from '@/config/unitreeA2wConfig';
import type {
  CostmapLayerConfig,
  OccupancyMapLayerConfig,
  PathLayerConfig,
  PointCloudLayerConfig,
  Pose2D,
  RobotModelLayerConfig,
  SceneSnapshot,
  TfLayerConfig,
} from '@/data/contracts';
import { useDataSource } from '@/data/useDataSource';
import { useDeviceStatus } from '@/features/connection/useDeviceStatus';
import { evaluateLayerTopicBinding } from '@/features/layers/layerConfig';
import {
  computePathLength,
  computeYawFromDrag,
  invertTransform,
  resolveTfTransform,
} from '@/features/viewport/rosMath';
import { GridMapRenderer } from '@/features/viewport/renderers/GridMapRenderer';
import { PointCloudRenderer } from '@/features/viewport/renderers/PointCloudRenderer';
import {
  RobotModelRenderer,
  WarehouseGeometry,
} from '@/features/viewport/renderers/RobotModelRenderer';
import { TfRenderer } from '@/features/viewport/renderers/TfRenderer';
import { PathRenderer } from '@/features/viewport/renderers/PathRenderer';
import { PoseDraftMarker } from '@/features/viewport/renderers/PoseDraftMarker';
import { VideoPipWindow } from '@/features/video/VideoPipWindow';
import { LiveScene } from '@/features/viewport/LiveScene';

function detectWebGLSupport(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    return Boolean(
      window.WebGLRenderingContext &&
        (canvas.getContext('webgl2') || canvas.getContext('webgl')),
    );
  } catch {
    return false;
  }
}

class CanvasErrorBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) return this.props.fallback;
    return this.props.children;
  }
}

interface CameraRigProps {
  poseRef: MutableRefObject<Pose2D>;
  liveScene?: boolean;
}

function CameraRig({ poseRef, liveScene = false }: CameraRigProps) {
  const source = useDataSource();
  const presets = liveScene ? A2W_CAMERA_PRESETS : CAMERA_PRESETS;
  const controlsRef = useRef<OrbitControlsImpl>(null);
  const { camera } = useThree();
  const viewMode = useUiStore((s) => s.viewMode);
  const activeTool = useUiStore((s) => s.activeTool);
  const followRobot = useUiStore((s) => s.followRobot);
  const fixedFrame = useUiStore((s) => s.fixedFrame);
  const cameraResetSeq = useUiStore((s) => s.cameraResetSeq);
  const cameraZoomDelta = useUiStore((s) => s.cameraZoomDelta);

  const isPicking = !liveScene && (activeTool === 'pick_initial' || activeTool === 'pick_goal');

  // Sync camera up vector & reset preset whenever viewMode or reset signal changes
  useEffect(() => {
    const controls = controlsRef.current;
    if (viewMode === '2d') {
      camera.up.set(0, 1, 0);
      const [px, py, pz] = presets.orthographic2d.position;
      const [tx, ty, tz] = presets.orthographic2d.target;
      camera.position.set(px, py, pz);
      if ('zoom' in camera) {
        (camera as THREE.OrthographicCamera).zoom = presets.orthographic2d.defaultZoom;
        camera.updateProjectionMatrix();
      }
      if (controls) {
        controls.target.set(tx, ty, tz);
        controls.update();
      }
    } else {
      camera.up.set(0, 0, 1);
      const [px, py, pz] = presets.perspective3d.position;
      const [tx, ty, tz] = presets.perspective3d.target;
      camera.position.set(px, py, pz);
      if (controls) {
        controls.target.set(tx, ty, tz);
        controls.update();
      }
    }
  }, [camera, viewMode, cameraResetSeq, presets]);

  // Apply toolbar +/- zoom button steps
  useEffect(() => {
    if (cameraZoomDelta.seq === 0) return;
    const controls = controlsRef.current;
    const factor =
      cameraZoomDelta.direction > 0
        ? presets.zoomStepFactor
        : 1 / presets.zoomStepFactor;

    if (viewMode === '2d' && 'zoom' in camera) {
      const ortho = camera as THREE.OrthographicCamera;
      ortho.zoom = Math.min(
        presets.orthographic2d.maxZoom,
        Math.max(presets.orthographic2d.minZoom, ortho.zoom * factor),
      );
      ortho.updateProjectionMatrix();
      controls?.update();
      return;
    }

    if (controls) {
      const offset = camera.position.clone().sub(controls.target);
      offset.multiplyScalar(1 / factor);
      const len = offset.length();
      if (len >= 3 && len <= 90) {
        camera.position.copy(controls.target).add(offset);
        controls.update();
      }
    }
  }, [camera, cameraZoomDelta, viewMode, presets]);

  useFrame(() => {
    if (!followRobot || !controlsRef.current) return;
    const body = liveScene && (source.getLiveTransform?.(fixedFrame, 'base')
      ?? source.getLiveTransform?.(fixedFrame, 'body'));
    if (liveScene && !body) return;
    const targetX = body ? body.translation[0] : fixedFrame === 'base_link' ? 0 : poseRef.current.x;
    const targetY = body ? body.translation[1] : fixedFrame === 'base_link' ? 0 : poseRef.current.y;
    const controls = controlsRef.current;
    const dx = (targetX - controls.target.x) * presets.followLerpFactor;
    const dy = (targetY - controls.target.y) * presets.followLerpFactor;
    controls.target.x += dx;
    controls.target.y += dy;
    camera.position.x += dx;
    camera.position.y += dy;
    controls.update();
  });

  const leftButtonAction =
    activeTool === 'pan' || viewMode === '2d'
      ? THREE.MOUSE.PAN
      : activeTool === 'zoom'
        ? THREE.MOUSE.DOLLY
        : THREE.MOUSE.ROTATE;

  return (
    <>
      {viewMode === '3d' ? (
        <PerspectiveCamera
          makeDefault
          position={[...presets.perspective3d.position]}
          fov={presets.perspective3d.fov}
          near={presets.perspective3d.near}
          far={presets.perspective3d.far}
          up={[0, 0, 1]}
        />
      ) : (
        <OrthographicCamera
          makeDefault
          position={[...presets.orthographic2d.position]}
          zoom={presets.orthographic2d.defaultZoom}
          near={0.1}
          far={liveScene ? A2W_CAMERA_PRESETS.orthographic2d.far : 200}
          up={[0, 1, 0]}
        />
      )}
      <OrbitControls
        ref={controlsRef}
        makeDefault
        enabled={!isPicking}
        enableRotate={viewMode === '3d'}
        enablePan
        enableZoom
        screenSpacePanning={viewMode === '2d'}
        mouseButtons={{
          LEFT: leftButtonAction,
          MIDDLE: THREE.MOUSE.DOLLY,
          RIGHT: viewMode === '3d' ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN,
        }}
        maxPolarAngle={viewMode === '2d' ? Math.PI : Math.PI * 0.48}
        minDistance={3}
        maxDistance={90}
      />
    </>
  );
}

interface RosSceneContentProps {
  poseRef: MutableRefObject<Pose2D>;
  sceneSnapshot: SceneSnapshot;
  isOmnidirectional: boolean;
}

function RosSceneContent({ poseRef, sceneSnapshot, isOmnidirectional }: RosSceneContentProps) {
  const source = useDataSource();
  const worldGroupRef = useRef<THREE.Group>(null);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);

  const viewMode = useUiStore((s) => s.viewMode);
  const activeTool = useUiStore((s) => s.activeTool);
  const fixedFrame = useUiStore((s) => s.fixedFrame);
  const layers = useUiStore((s) => s.layers);
  const initialPoseDraft = useUiStore((s) => s.initialPoseDraft);
  const goalPoseDraft = useUiStore((s) => s.goalPoseDraft);
  const setInitialPoseDraft = useUiStore((s) => s.setInitialPoseDraft);
  const setGoalPoseDraft = useUiStore((s) => s.setGoalPoseDraft);
  const setActiveTool = useUiStore((s) => s.setActiveTool);

  const topics = source.getTopics();
  const isPicking = activeTool === 'pick_initial' || activeTool === 'pick_goal';

  // Transform world root into selected fixedFrame (e.g. fixedFrame='base_link' pins robot at origin!)
  useFrame(() => {
    const group = worldGroupRef.current;
    if (!group) return;
    if (fixedFrame === 'base_link') {
      const inv = invertTransform({
        x: poseRef.current.x,
        y: poseRef.current.y,
        z: 0,
        yawRad: poseRef.current.yawRad,
      });
      group.position.set(inv.x, inv.y, 0);
      group.rotation.set(0, 0, inv.yawRad);
    } else {
      group.position.set(0, 0, 0);
      group.rotation.set(0, 0, 0);
    }
  });

  const robotLayer = layers.find((l): l is RobotModelLayerConfig => l.kind === 'robot_model');
  const tfLayer = layers.find((l): l is TfLayerConfig => l.kind === 'tf');
  const cloudLayer = layers.find((l): l is PointCloudLayerConfig => l.kind === 'pointcloud');
  const mapLayer = layers.find((l): l is OccupancyMapLayerConfig => l.kind === 'occupancy_map');
  const globalCostLayer = layers.find(
    (l): l is CostmapLayerConfig => l.kind === 'costmap' && l.variant === 'global',
  );
  const localCostLayer = layers.find(
    (l): l is CostmapLayerConfig => l.kind === 'costmap' && l.variant === 'local',
  );
  const pathLayer = layers.find((l): l is PathLayerConfig => l.kind === 'path');

  // Evaluate topic/TF validity so invalid or missing-TF topics never silently render stale data
  const tfEdges = sceneSnapshot.tfEdges;
  const cloudBinding = cloudLayer
    ? evaluateLayerTopicBinding(cloudLayer, topics, tfEdges, fixedFrame)
    : null;
  const mapBinding = mapLayer
    ? evaluateLayerTopicBinding(mapLayer, topics, tfEdges, fixedFrame)
    : null;
  const globalCostBinding = globalCostLayer
    ? evaluateLayerTopicBinding(globalCostLayer, topics, tfEdges, fixedFrame)
    : null;
  const localCostBinding = localCostLayer
    ? evaluateLayerTopicBinding(localCostLayer, topics, tfEdges, fixedFrame)
    : null;
  const pathBinding = pathLayer
    ? evaluateLayerTopicBinding(pathLayer, topics, tfEdges, fixedFrame)
    : null;

  const activeCloud =
    cloudLayer && cloudLayer.visible && cloudBinding?.ok
      ? sceneSnapshot.pointClouds[cloudLayer.topic]
      : undefined;
  const activeMap =
    mapLayer && mapLayer.visible && mapBinding?.ok
      ? sceneSnapshot.occupancyGrids[mapLayer.topic]
      : undefined;
  const activeGlobalCost =
    globalCostLayer && globalCostLayer.visible && globalCostBinding?.ok
      ? sceneSnapshot.occupancyGrids[globalCostLayer.topic]
      : undefined;
  const activeLocalCost =
    localCostLayer && localCostLayer.visible && localCostBinding?.ok
      ? sceneSnapshot.occupancyGrids[localCostLayer.topic]
      : undefined;
  const activePath =
    pathLayer && pathLayer.visible && pathBinding?.ok
      ? sceneSnapshot.paths[pathLayer.topic]
      : undefined;

  const toMapCoords = (worldPoint: THREE.Vector3): { x: number; y: number } => {
    const group = worldGroupRef.current;
    if (!group) return { x: worldPoint.x, y: worldPoint.y };
    const local = group.worldToLocal(worldPoint.clone());
    return { x: Number(local.x.toFixed(2)), y: Number(local.y.toFixed(2)) };
  };

  const commitDraftPose = (x: number, y: number, yawRad: number) => {
    const next: Pose2D = { x, y, yawRad, frameId: 'map' };
    if (activeTool === 'pick_initial') {
      setInitialPoseDraft(next);
    } else if (activeTool === 'pick_goal') {
      setGoalPoseDraft(next);
    }
  };

  const handlePointerDown = (e: ThreeEvent<PointerEvent>) => {
    if (!isPicking) return;
    e.stopPropagation();
    const pt = toMapCoords(e.point);
    dragStartRef.current = pt;
    const fallbackYaw =
      activeTool === 'pick_initial' ? initialPoseDraft.yawRad : goalPoseDraft.yawRad;
    commitDraftPose(pt.x, pt.y, fallbackYaw);
  };

  const handlePointerMove = (e: ThreeEvent<PointerEvent>) => {
    if (!isPicking || !dragStartRef.current) return;
    e.stopPropagation();
    const cur = toMapCoords(e.point);
    const start = dragStartRef.current;
    const fallbackYaw =
      activeTool === 'pick_initial' ? initialPoseDraft.yawRad : goalPoseDraft.yawRad;
    const yaw = computeYawFromDrag(start.x, start.y, cur.x, cur.y, fallbackYaw);
    commitDraftPose(start.x, start.y, yaw);
  };

  const handlePointerUp = (e: ThreeEvent<PointerEvent>) => {
    if (!isPicking || !dragStartRef.current) return;
    e.stopPropagation();
    dragStartRef.current = null;
    setActiveTool('pan');
  };

  // Validate TF for cloud before rendering
  const cloudTfOk =
    activeCloud && resolveTfTransform(tfEdges, fixedFrame, activeCloud.frameId).ok;

  return (
    <>
      <color attach="background" args={[SCENE_THEME.background]} />
      <ambientLight intensity={0.75} />
      <directionalLight position={[18, -10, 26]} intensity={0.95} />

      <CameraRig poseRef={poseRef} />

      <group ref={worldGroupRef}>
        {/* XY Ground Grid (rotated into XY plane for ROS Z-up) */}
        <gridHelper
          args={[48, 48, SCENE_THEME.gridMajor, SCENE_THEME.gridMinor]}
          position={[11, 8, LAYER_Z_OFFSETS.worldGrid]}
          rotation={[Math.PI / 2, 0, 0]}
        />

        {/* Invisible picking plane when pose picker is active */}
        <mesh
          position={[11, 8, 0.02]}
          visible={false}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
        >
          <planeGeometry args={[80, 80]} />
          <meshBasicMaterial transparent opacity={0} />
        </mesh>

        {activeMap && (
          <GridMapRenderer
            grid={activeMap}
            kind="occupancy"
            zOffset={LAYER_Z_OFFSETS.occupancyMap}
            opacity={mapLayer!.opacity}
          />
        )}

        {activeGlobalCost && (
          <GridMapRenderer
            grid={activeGlobalCost}
            kind="global_costmap"
            zOffset={LAYER_Z_OFFSETS.globalCostmap}
            opacity={globalCostLayer!.opacity}
          />
        )}

        {activeLocalCost && (
          <GridMapRenderer
            grid={activeLocalCost}
            kind="local_costmap"
            zOffset={LAYER_Z_OFFSETS.localCostmap}
            opacity={localCostLayer!.opacity}
          />
        )}

        <WarehouseGeometry obstacles={sceneSnapshot.obstacles} is2D={viewMode === '2d'} />

        {activeCloud && cloudTfOk && cloudLayer && (
          <PointCloudRenderer
            cloud={activeCloud}
            pointSize={cloudLayer.pointSize}
            color={cloudLayer.color}
            opacity={cloudLayer.opacity}
          />
        )}

        {activePath && pathLayer && (
          <PathRenderer
            globalPath={activePath}
            localPath={sceneSnapshot.localPath}
            lineWidth={pathLayer.lineWidth}
            showLocalPath={pathLayer.showLocalPath}
          />
        )}

        <RobotModelRenderer
          poseRef={poseRef}
          visible={robotLayer?.visible ?? true}
          opacity={robotLayer?.opacity ?? 1}
          isOmnidirectional={isOmnidirectional}
        />

        <TfRenderer
          poseRef={poseRef}
          visible={tfLayer?.visible ?? true}
          axisLength={tfLayer?.axisLength ?? 1.1}
          showLabels={tfLayer?.showLabels ?? true}
        />

        <PoseDraftMarker
          pose={initialPoseDraft}
          kind="initial"
          highlighted={activeTool === 'pick_initial'}
          showLabel={
            activeTool === 'pick_initial' ||
            Math.hypot(
              initialPoseDraft.x - poseRef.current.x,
              initialPoseDraft.y - poseRef.current.y,
            ) > 0.25
          }
        />
        <PoseDraftMarker
          pose={goalPoseDraft}
          kind="goal"
          highlighted={activeTool === 'pick_goal'}
        />
      </group>
    </>
  );
}

export function RobotViewport() {
  const source = useDataSource();
  const { device, status } = useDeviceStatus();
  const presetId = useUiStore((state) => state.presetId);
  const liveScene = source.mode === 'live' || presetId !== 'default';
  const poseRef = useRef<Pose2D>(source.getCurrentPose());
  const [webglLost, setWebglLost] = useState(false);

  const viewMode = useUiStore((s) => s.viewMode);
  const activeTool = useUiStore((s) => s.activeTool);
  const fixedFrame = useUiStore((s) => s.fixedFrame);
  const layers = useUiStore((s) => s.layers);
  const setActiveTool = useUiStore((s) => s.setActiveTool);
  const triggerCameraZoom = useUiStore((s) => s.triggerCameraZoom);
  const triggerCameraReset = useUiStore((s) => s.triggerCameraReset);

  const webglAvailable = useMemo(() => detectWebGLSupport(), []);
  const demoSnapshot = useMemo(() => source.mode === 'mock' ? source.getSceneSnapshot() : null, [source]);
  const sceneName = liveScene
    ? A2W_PRESETS[presetId === 'default' ? 'a2w_navigation' : presetId].label
    : demoSnapshot?.sceneName;

  // High-frequency pose subscription writes directly into poseRef (zero React re-renders!)
  useEffect(() => {
    if (liveScene) return undefined;
    poseRef.current = source.getCurrentPose();
    return source.subscribePose((nextPose) => {
      poseRef.current = nextPose;
    });
  }, [liveScene, source]);

  // Escape cancels pose picking
  useEffect(() => {
    const isPicking = activeTool === 'pick_initial' || activeTool === 'pick_goal';
    if (!isPicking || liveScene) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActiveTool('pan');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTool, liveScene, setActiveTool]);

  const pathLayer = layers.find((l): l is PathLayerConfig => l.kind === 'path');
  const activePath = pathLayer ? demoSnapshot?.paths[pathLayer.topic] : undefined;
  const pathLengthM = activePath ? computePathLength(activePath.points).toFixed(1) : '0.0';

  const isPicking = !liveScene && (activeTool === 'pick_initial' || activeTool === 'pick_goal');

  const fallbackView = (
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'grid',
        placeItems: 'center',
        padding: 24,
      }}
    >
      <div className="wb-card" style={{ maxWidth: 420, textAlign: 'center', padding: 20 }}>
        <AlertTriangle size={28} color="var(--color-warning)" style={{ marginBottom: 8 }} />
        <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 6 }}>
          当前环境不支持 WebGL 或渲染上下文已丢失
        </div>
        <div className="wb-hint">
          话题检查器仍可使用。请启用浏览器硬件加速并刷新页面以恢复三维预览。
        </div>
      </div>
    </div>
  );

  return (
    <div
      className="wb-viewport-shell"
      aria-label="机器人三维与二维可视化场景"
      style={{ cursor: isPicking ? 'crosshair' : 'grab' }}
    >
      {webglAvailable && !webglLost ? (
        <CanvasErrorBoundary fallback={fallbackView}>
          <Canvas
            dpr={[1, 2]}
            gl={{ antialias: true, powerPreference: 'high-performance' }}
            onCreated={({ gl }) => {
              const handleLost = (ev: Event) => {
                ev.preventDefault();
                setWebglLost(true);
              };
              gl.domElement.addEventListener('webglcontextlost', handleLost, false);
            }}
          >
            {liveScene ? (
              <>
                <CameraRig poseRef={poseRef} liveScene />
                <LiveScene key={presetId} />
              </>
            ) : demoSnapshot && (
              <RosSceneContent
                poseRef={poseRef}
                sceneSnapshot={demoSnapshot}
                isOmnidirectional={device?.chassisType === 'omnidirectional'}
              />
            )}
          </Canvas>
        </CanvasErrorBoundary>
      ) : (
        fallbackView
      )}

      {/* HUD: Top-left scene info */}
      <div className="wb-viewport-hud-tl">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 11.5 }}>
          <MapIcon size={14} color="var(--color-accent)" />
          <span>{sceneName}</span>
        </div>
        <div className="wb-mono wb-hint" style={{ marginTop: 2 }}>
          frame: {fixedFrame} · {liveScene ? 'ROS Z-up' : '0.10 m/px · Z-up 分层防闪烁'}
        </div>
      </div>

      {/* HUD: Picking banner */}
      {isPicking && (
        <div className="wb-viewport-pick-banner" role="status">
          {activeTool === 'pick_goal' ? (
            <MapPin size={15} color="var(--color-accent)" />
          ) : (
            <Target size={15} color="var(--color-accent)" />
          )}
          <span>
            {activeTool === 'pick_goal' ? '导航目标选点模式' : '初始位姿选点模式'}
            ：单击地图定位置，拖动拉出朝向，按 Esc 取消
          </span>
        </div>
      )}

      {/* HUD: Top-right view badges */}
      <div className="wb-viewport-hud-tr">
        <span className="wb-badge">{viewMode === '2d' ? '2D 俯视' : '3D 透视'}</span>
        <span className="wb-badge" data-tone="warning">
          {liveScene ? (source.mode === 'live' && status === 'connected' ? '真机只读' : '等待真机数据') : '示例数据'}
        </span>
      </div>

      {/* HUD: Right zoom buttons */}
      <div className="wb-viewport-zoom-stack">
        <button
          type="button"
          className="wb-icon-btn"
          aria-label="放大视角"
          onClick={() => triggerCameraZoom(1)}
        >
          <Plus size={14} />
        </button>
        <button
          type="button"
          className="wb-icon-btn"
          aria-label="缩小视角"
          onClick={() => triggerCameraZoom(-1)}
        >
          <Minus size={14} />
        </button>
        <button
          type="button"
          className="wb-icon-btn"
          aria-label="复位居中视角"
          onClick={triggerCameraReset}
        >
          <Crosshair size={14} />
        </button>
      </div>

      {/* HUD: Bottom-left legend */}
      {liveScene ? (
        <div className="wb-viewport-legend" style={{ maxWidth: 'calc(100% - 24px)' }}>
          <div className="wb-legend-row">
            {layers.map((layer) => layer.visible && (layer.kind === 'pointcloud' || layer.kind === 'path') && (
              <span key={layer.id} className="wb-legend-item">
                <span style={{ width: 9, height: 3, background: layer.kind === 'pointcloud' && layer.colorMode === 'traversability'
                  ? 'var(--color-ros-traversability-mid)' : layer.color }} />
                {layer.label}
              </span>
            ))}
          </div>
        </div>
      ) : <div className="wb-viewport-legend">
        <div className="wb-legend-row">
          <span className="wb-legend-item">
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: 'var(--color-ros-cloud)',
              }}
            />
            点云
          </span>
          <span className="wb-legend-item">
            <span style={{ width: 16, height: 2.5, background: 'var(--color-ros-global-path)' }} />
            全局路径 ({pathLengthM} m)
          </span>
          <span className="wb-legend-item">
            <span
              style={{
                width: 16,
                height: 0,
                borderTop: '2px dashed var(--color-ros-local-path)',
              }}
            />
            局部路径
          </span>
        </div>
        <div className="wb-legend-row">
          <span className="wb-legend-item">
            <span>代价</span>
            <span className="wb-cost-gradient" />
            <span>低 → 高</span>
          </span>
          <span className="wb-hint">未知区域透明不着色</span>
        </div>
      </div>}

      {/* Floating PiP Simulated Camera Window */}
      {!liveScene && <VideoPipWindow />}
    </div>
  );
}
