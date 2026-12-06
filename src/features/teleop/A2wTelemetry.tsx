import { useEffect, useState } from 'react';
import { useDataSource } from '@/data/useDataSource';
import type { VelocityState } from '@/data/contracts';

const VELOCITY_LABEL: Record<VelocityState['status'], string> = {
  active: '在线',
  demo: '演示',
  stale: '速度反馈超时',
  unpublished: '等待速度反馈',
  disconnected: '网关断开',
};

const degrees = (radians: number) => radians * 180 / Math.PI;

function Value({ label, value, secondary }: { label: string; value: string; secondary?: string }) {
  return (
    <div className="wb-pose-cell">
      <div className="wb-pose-cell-label">{label}</div>
      <div className="wb-pose-cell-val">{value}</div>
      {secondary && <small className="wb-hint">{secondary}</small>}
    </div>
  );
}

export function A2wTelemetry() {
  const source = useDataSource();
  const [state, setState] = useState(() => ({ source, snapshot: source.getTelemetrySnapshot() }));
  useEffect(() => source.subscribeTelemetry((snapshot) => setState({ source, snapshot })), [source]);
  const { velocity, mapPose } = state.source === source ? state.snapshot : source.getTelemetrySnapshot();
  const pose = mapPose.status === 'ok' ? mapPose.pose : mapPose.fallbackPose;
  const twist = 'twist' in velocity ? velocity.twist : null;
  return (
    <div className="wb-panel-body">
      <section aria-label="地图位姿">
        <div className="wb-kv-row">
          <span className="wb-panel-title">地图位姿</span>
          {pose && <span className="wb-badge wb-mono">{pose.frameId} ← {pose.childFrameId}</span>}
        </div>
        {mapPose.status !== 'ok' && <p className="wb-hint">{mapPose.note}</p>}
        <div className="wb-pose-grid wb-map-pose-grid">
          <Value label="X / m" value={pose?.x.toFixed(2) ?? '—'} />
          <Value label="Y / m" value={pose?.y.toFixed(2) ?? '—'} />
          <Value label="Z / m" value={pose?.z.toFixed(2) ?? '—'} />
          <Value label="Yaw / °" value={pose ? degrees(pose.yawRad).toFixed(1) : '—'} />
        </div>
      </section>
      <section aria-label="实际速度">
        <div className="wb-kv-row">
          <span className="wb-panel-title">实际速度 · base</span>
          <span className="wb-badge">{VELOCITY_LABEL[velocity.status]}</span>
        </div>
        <div className="wb-pose-grid wb-measured-velocity-grid">
          <Value label="vx / m/s" value={twist?.vx.toFixed(2) ?? '—'} />
          <Value label="vy / m/s" value={twist?.vy.toFixed(2) ?? '—'} />
          <Value label="yaw / rad/s" value={twist?.wz.toFixed(2) ?? '—'}
            secondary={twist ? `${degrees(twist.wz).toFixed(1)} °/s` : undefined} />
        </div>
      </section>
      <p className="wb-hint">运动控制由机器人导航栈或物理遥控器执行。</p>
    </div>
  );
}
