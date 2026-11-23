import { useEffect, useRef } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Camera, Maximize2, Minimize2, Pause, Play, SwitchCamera, X } from 'lucide-react';
import { useUiStore } from '@/app/uiStore';
import { SCENE_THEME } from '@/config/themeConfig';
import { DEMO_CAMERA_SOURCES, SIMULATION_CONFIG } from '@/config/workbenchConfig';
import type { Pose2D } from '@/data/contracts';
import { useDataSource } from '@/data/useDataSource';

function drawSimulatedCameraFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  pose: Pose2D,
  cameraCode: string,
  yawOffsetRad: number,
  paused: boolean,
): void {
  const effectiveYaw = pose.yawRad + yawOffsetRad;
  // Perspective sway driven by real-time simulated robot yaw and forward progress
  const vxOffset = Math.sin(effectiveYaw) * width * 0.14;
  const horizonY = height * 0.38;
  const vanishX = width * 0.5 + vxOffset;
  const travelPhase = ((pose.x * Math.cos(effectiveYaw) + pose.y * Math.sin(effectiveYaw)) % 2 + 2) % 2;

  // Ceiling
  ctx.fillStyle = SCENE_THEME.cameraSky;
  ctx.fillRect(0, 0, width, horizonY);

  // Floor gradient
  const floorGrad = ctx.createLinearGradient(0, horizonY, 0, height);
  floorGrad.addColorStop(0, SCENE_THEME.cameraFloorFar);
  floorGrad.addColorStop(1, SCENE_THEME.cameraFloorNear);
  ctx.fillStyle = floorGrad;
  ctx.fillRect(0, horizonY, width, height - horizonY);

  // Perspective floor lanes
  ctx.strokeStyle = 'rgba(140, 155, 168, 0.35)';
  ctx.lineWidth = 1;
  for (let i = -3; i <= 3; i += 1) {
    ctx.beginPath();
    ctx.moveTo(vanishX + i * 16, horizonY);
    ctx.lineTo(width * 0.5 + i * (width * 0.24), height);
    ctx.stroke();
  }

  // Animated cross depth lines
  for (let k = 0; k < 5; k += 1) {
    const t = ((k + travelPhase * 0.5) % 5) / 5;
    const yy = horizonY + Math.pow(t, 1.7) * (height - horizonY);
    ctx.beginPath();
    ctx.moveTo(0, yy);
    ctx.lineTo(width, yy);
    ctx.stroke();
  }

  // Left & Right warehouse racks converging to vanishing point
  for (const side of [-1, 1] as const) {
    for (let i = 0; i < 4; i += 1) {
      const depth = (i + (travelPhase % 1) * 0.35) / 4.2;
      const clamped = Math.min(0.92, Math.max(0.05, depth));
      const outerX = side < 0 ? clamped * (vanishX - 24) : width - clamped * (width - vanishX - 24);
      const innerX = outerX + (side < 0 ? 1 : -1) * (1 - clamped) * (width * 0.14);
      const topY = height * 0.1 + clamped * (horizonY - height * 0.1);
      const botY = height * 0.96 - clamped * (height * 0.96 - horizonY - 4);

      ctx.fillStyle = SCENE_THEME.cameraRackBody;
      ctx.strokeStyle = SCENE_THEME.cameraRackEdge;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(outerX, topY);
      ctx.lineTo(innerX, topY + (1 - clamped) * 8);
      ctx.lineTo(innerX, botY - (1 - clamped) * 10);
      ctx.lineTo(outerX, botY);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Rack shelf orange/amber horizontal bars
      ctx.strokeStyle = SCENE_THEME.cameraRackShelf;
      ctx.lineWidth = Math.max(1, 2.2 * (1 - clamped));
      for (const band of [0.25, 0.55, 0.82]) {
        const y1 = topY + (botY - topY) * band;
        ctx.beginPath();
        ctx.moveTo(outerX, y1);
        ctx.lineTo(innerX, y1 + (band < 0.5 ? 3 : -3) * (1 - clamped));
        ctx.stroke();
      }
    }
  }

  // Center yellow guide tape
  ctx.fillStyle = 'rgba(191, 169, 96, 0.48)';
  ctx.beginPath();
  ctx.moveTo(vanishX - 3, horizonY + 2);
  ctx.lineTo(vanishX + 3, horizonY + 2);
  ctx.lineTo(width * 0.5 + 14, height);
  ctx.lineTo(width * 0.5 - 14, height);
  ctx.closePath();
  ctx.fill();

  // Crosshair reticle
  ctx.strokeStyle = 'rgba(219, 231, 232, 0.6)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(vanishX - 10, horizonY + 18);
  ctx.lineTo(vanishX + 10, horizonY + 18);
  ctx.moveTo(vanishX, horizonY + 8);
  ctx.lineTo(vanishX, horizonY + 28);
  ctx.stroke();

  // Top-left camera source badge
  ctx.fillStyle = SCENE_THEME.cameraHudBg;
  ctx.fillRect(8, 8, 128, 20);
  ctx.fillStyle = SCENE_THEME.cameraHudText;
  ctx.font = '600 10px monospace';
  ctx.fillText(`${cameraCode} · SIM${paused ? ' (PAUSED)' : ''}`, 14, 21);

  // Bottom-left timestamp & pose
  const timeStr = new Date().toTimeString().slice(0, 8);
  ctx.fillStyle = SCENE_THEME.cameraHudBg;
  ctx.fillRect(8, height - 24, 158, 18);
  ctx.fillStyle = SCENE_THEME.cameraHudText;
  ctx.font = '10px monospace';
  ctx.fillText(`${timeStr}  X:${pose.x.toFixed(1)} Y:${pose.y.toFixed(1)}`, 14, height - 11);

  // Bottom-right clear simulated watermark
  ctx.fillStyle = SCENE_THEME.cameraWarnBg;
  ctx.fillRect(width - 66, height - 24, 58, 18);
  ctx.fillStyle = SCENE_THEME.cameraWarnText;
  ctx.font = '600 10px sans-serif';
  ctx.fillText('模拟画面', width - 57, height - 11);
}

interface SimulatedCameraCanvasProps {
  width: number;
  height: number;
  paused: boolean;
  cameraCode: string;
  yawOffsetRad: number;
}

function SimulatedCameraCanvas({
  width,
  height,
  paused,
  cameraCode,
  yawOffsetRad,
}: SimulatedCameraCanvasProps) {
  const source = useDataSource();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const poseRef = useRef<Pose2D>(source.getCurrentPose());

  useEffect(() => {
    return source.subscribePose((p) => {
      poseRef.current = p;
    });
  }, [source]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    // Render once immediately so paused view still displays frame
    drawSimulatedCameraFrame(ctx, width, height, poseRef.current, cameraCode, yawOffsetRad, paused);
    if (paused) return undefined;

    const frameIntervalMs = Math.round(1000 / SIMULATION_CONFIG.cameraFps);
    let rafId = 0;
    let lastDraw = 0;

    const loop = (ts: number) => {
      if (ts - lastDraw >= frameIntervalMs) {
        lastDraw = ts;
        drawSimulatedCameraFrame(ctx, width, height, poseRef.current, cameraCode, yawOffsetRad, false);
      }
      rafId = window.requestAnimationFrame(loop);
    };

    rafId = window.requestAnimationFrame(loop);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [cameraCode, height, paused, width, yawOffsetRad]);

  return <canvas ref={canvasRef} width={width} height={height} className="wb-pip-canvas" />;
}

/**
 * Floating Picture-in-Picture (PiP) camera monitor inside the viewport.
 * Strictly separated from the calibrated 3D image projection layer.
 */
export function VideoPipWindow() {
  const pipOpen = useUiStore((s) => s.pipVideoOpen);
  const paused = useUiStore((s) => s.pipVideoPaused);
  const expandedModal = useUiStore((s) => s.pipVideoExpandedModal);
  const selectedCameraId = useUiStore((s) => s.selectedCameraId);

  const setPipOpen = useUiStore((s) => s.setPipVideoOpen);
  const setPaused = useUiStore((s) => s.setPipVideoPaused);
  const setExpandedModal = useUiStore((s) => s.setPipVideoExpandedModal);
  const setSelectedCameraId = useUiStore((s) => s.setSelectedCameraId);

  const activeCam =
    DEMO_CAMERA_SOURCES.find((c) => c.id === selectedCameraId) ?? DEMO_CAMERA_SOURCES[0];

  const handleCycleCamera = () => {
    const idx = DEMO_CAMERA_SOURCES.findIndex((c) => c.id === activeCam.id);
    const next = DEMO_CAMERA_SOURCES[(idx + 1) % DEMO_CAMERA_SOURCES.length];
    setSelectedCameraId(next.id);
  };

  return (
    <>
      {!pipOpen ? (
        <button
          type="button"
          className="wb-pip-pill"
          aria-label="展开视频画中画"
          onClick={() => setPipOpen(true)}
        >
          <span className="wb-status-dot" data-status="connected" />
          <Camera size={14} />
          <span>视频画中画 · 展开</span>
          <Maximize2 size={13} color="var(--color-accent)" />
        </button>
      ) : (
        <aside className="wb-pip-card" aria-label="视频画中画监看窗口">
          <div className="wb-pip-header">
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
              <span className="wb-status-dot" data-status={paused ? 'disconnected' : 'connected'} />
              <span style={{ fontSize: 11, fontWeight: 600, whiteSpace: 'nowrap' }}>
                视频画中画 · {activeCam.label}
              </span>
              <span className="wb-badge" data-tone="warning" style={{ height: 18, fontSize: 9 }}>
                模拟相机
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
              <button
                type="button"
                className="wb-icon-btn"
                style={{ width: 22, height: 22 }}
                aria-label={paused ? '恢复模拟相机' : '暂停模拟相机'}
                title={paused ? '恢复播放' : '暂停播放'}
                onClick={() => setPaused(!paused)}
              >
                {paused ? <Play size={11} /> : <Pause size={11} />}
              </button>
              <button
                type="button"
                className="wb-icon-btn"
                style={{ width: 22, height: 22 }}
                aria-label="切换示例相机源"
                title="切换前视/后视示例相机"
                onClick={handleCycleCamera}
              >
                <SwitchCamera size={11} />
              </button>
              <button
                type="button"
                className="wb-icon-btn"
                style={{ width: 22, height: 22 }}
                aria-label="放大查看模拟相机"
                title="放大查看"
                onClick={() => setExpandedModal(true)}
              >
                <Maximize2 size={11} />
              </button>
              <button
                type="button"
                className="wb-icon-btn"
                style={{ width: 22, height: 22 }}
                aria-label="收起视频画中画"
                title="收起为悬浮药丸"
                onClick={() => setPipOpen(false)}
              >
                <Minimize2 size={11} />
              </button>
            </div>
          </div>

          <div className="wb-pip-body">
            <SimulatedCameraCanvas
              width={320}
              height={180}
              paused={paused}
              cameraCode={activeCam.code}
              yawOffsetRad={activeCam.yawOffsetRad}
            />
            <div className="wb-kv-row">
              <span className="wb-mono wb-hint">
                {activeCam.code} · {activeCam.resolution} · {activeCam.fps} FPS
              </span>
              <span className="wb-hint">WebRTC / ROS 图像</span>
            </div>
          </div>
        </aside>
      )}

      {/* Expanded full-size camera inspection modal */}
      <Dialog.Root open={expandedModal} onOpenChange={setExpandedModal}>
        <Dialog.Portal>
          <Dialog.Overlay className="wb-modal-overlay" />
          <Dialog.Content
            className="wb-modal-content"
            style={{ width: 'min(760px, calc(100vw - 32px))' }}
          >
            <div className="wb-modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Camera size={20} color="var(--color-accent)" />
                <div>
                  <Dialog.Title style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>
                    {activeCam.label} ({activeCam.code}) · 模拟相机放大预览
                  </Dialog.Title>
                  <Dialog.Description id="camera-modal-desc" className="wb-mono wb-hint" style={{ margin: '3px 0 0' }}>
                    {activeCam.topic} · {activeCam.resolution} · 本地 Canvas 动态渲染（无外部 RTSP 请求）
                  </Dialog.Description>
                </div>
              </div>
              <Dialog.Close asChild>
                <button type="button" className="wb-icon-btn" aria-label="关闭放大预览">
                  <X size={16} />
                </button>
              </Dialog.Close>
            </div>
            <div className="wb-modal-body">
              <SimulatedCameraCanvas
                width={720}
                height={405}
                paused={paused}
                cameraCode={activeCam.code}
                yawOffsetRad={activeCam.yawOffsetRad}
              />
            </div>
            <div className="wb-modal-footer">
              <span className="wb-hint">二期支持主选 go2rtc WebRTC 或备选 ROS 压缩图像通道</span>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="wb-btn wb-btn-sm" onClick={handleCycleCamera}>
                  <SwitchCamera size={13} />
                  切换相机源
                </button>
                <button type="button" className="wb-btn wb-btn-sm" onClick={() => setPaused(!paused)}>
                  {paused ? <Play size={13} /> : <Pause size={13} />}
                  {paused ? '恢复' : '暂停'}
                </button>
              </div>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
