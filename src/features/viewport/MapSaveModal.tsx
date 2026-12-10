import { useId, useRef, useState, type FormEvent } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { isMapSaveTerminal, MAP_SAVE_ERROR_MESSAGES, MAP_SAVE_STAGE_LABELS, validateMapSaveName } from '@/config/mapSaveConfig';
import type { MapSaveCapabilityStatus, MapSaveFormat, MapSaveHttpError, MapSaveJob, MapSaveRequest } from '@/data/contracts';

interface MapSaveModalProps {
  format: MapSaveFormat | null;
  progress: boolean;
  busy: boolean;
  capability: MapSaveCapabilityStatus | null;
  checking: boolean;
  unavailable: string;
  connected: boolean;
  job: MapSaveJob | undefined;
  request: MapSaveRequest | undefined;
  rejection: { request: MapSaveRequest; error: MapSaveHttpError } | null;
  progressError: string;
  expired: boolean;
  retryReady: boolean;
  onSubmit: (request: MapSaveRequest) => Promise<void>;
  onCancel: () => Promise<void>;
  onClearRejection: () => void;
  onClose: () => void;
  onRestoreFocus: () => void;
}

function targetPath(directory: string, filename: string): string {
  return `${directory.replace(/\/+$/, '')}/${filename}`;
}

function JobDetails({ job }: { job: MapSaveJob }) {
  return <>
    <p><strong>{job.mapName}</strong> · {job.format === 'pcd' ? 'PCD' : 'Pickle'}</p>
    <p role="status"><strong>{MAP_SAVE_STAGE_LABELS[job.status]}</strong>{job.stageLabel !== MAP_SAVE_STAGE_LABELS[job.status] &&
      <> · {job.stageLabel}</>} · 已耗时 {job.elapsedSec} 秒</p>
    {job.cancelRequested && !isMapSaveTerminal(job.status) && <p className="wb-hint">已请求取消，等待被控端确认。</p>}
    {job.status === 'indeterminate' && <p className="wb-warning-text">请先在被控端核实建图节点和产物状态。</p>}
    {job.warning && <p className="wb-warning-text">{job.warning}</p>}
    {job.error && <>
      <p role="alert" className="wb-map-save-error">{MAP_SAVE_ERROR_MESSAGES[job.error.code] ?? job.error.message}</p>
      {job.error.conflicts && <ul className="wb-map-save-files">
        {job.error.conflicts.map((item) => <li key={item.relativePath}>
          <code>{item.relativePath}</code> · {item.sizeBytes} 字节 · <time dateTime={item.mtimeIso}>{item.mtimeIso}</time>
        </li>)}
      </ul>}
    </>}
    {job.artifacts.length > 0 && <ul className="wb-map-save-files" aria-label="保存产物">
      {job.artifacts.map((item) => <li key={`${item.kind}:${item.relativePath}`}>
        <code>{item.relativePath}</code>
        <span>{item.sizeBytes} 字节{item.pointCount !== undefined && <> · {item.pointCount} 点</>}
          {item.resolution !== undefined && <> · 分辨率 {item.resolution} m</>}
          {item.sliceCount !== undefined && <> · {item.sliceCount} 个切片</>}</span>
        <span>SHA-256 <code>{item.sha256Prefix}</code></span>
      </li>)}
    </ul>}
  </>;
}

export function MapSaveModal({
  format, progress, busy, capability, checking, unavailable, connected, job, request, rejection,
  progressError, expired, retryReady, onSubmit, onCancel, onClearRejection, onClose, onRestoreFocus,
}: MapSaveModalProps) {
  const [mapName, setMapName] = useState('');
  const [selectedScene, setSelectedScene] = useState('');
  const [offline, setOffline] = useState(false);
  const [nodeConfirmation, setNodeConfirmation] = useState<string | null>(null);
  const [confirmedConflict, setConfirmedConflict] = useState<MapSaveHttpError | null>(null);
  const nameId = useId();
  const sceneId = useId();
  const formId = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const nameError = validateMapSaveName(mapName);
  const pickle = format === 'pickle';
  const liveReady = capability?.pcdExport.ready === true;
  const needsOffline = pickle && !liveReady;
  const source = needsOffline && offline ? 'existing_pcd' : 'live_mapping';
  const tomo = capability?.tomogram;
  const scene = pickle ? (tomo?.scenes.includes(selectedScene) ? selectedScene : tomo?.defaultScene ?? tomo?.scenes[0]) : undefined;
  const needsNodeConfirmation = source === 'live_mapping' && liveReady &&
    capability?.pcdExport.requiresNodeSourceOverwriteConfirm;
  const confirmationTarget = needsNodeConfirmation ? capability?.robotInstanceId ?? null : null;
  const nodeConfirmed = confirmationTarget !== null && nodeConfirmation === confirmationTarget;
  const error = rejection && rejection.request.mapName === mapName && rejection.request.format === format &&
    rejection.request.scene === scene && rejection.request.source === source &&
    rejection.request.expectedRobotInstanceId === capability?.robotInstanceId ? rejection.error : null;
  const conflicts = error?.status === 409 && (error.code === 'FILE_EXISTS' || error.code === 'CONFLICT_VERSION_CHANGED') ?
    error.conflicts : undefined;
  const hasConflicts = Boolean(conflicts?.length);
  const overwrite = hasConflicts && confirmedConflict === error;
  const canSubmit = Boolean(format && capability?.supported && !nameError && !checking && !unavailable && !busy &&
    (source === 'existing_pcd' || liveReady) && (!pickle || (tomo?.available && scene)) &&
    (!needsNodeConfirmation || nodeConfirmed) && (!hasConflicts || overwrite));
  const terminal = expired || (job && isMapSaveTerminal(job.status));
  const canCancel = connected && job && !terminal && !job.cancelRequested && job.status !== 'committing';
  const basename = nameError ? '<地图名>' : mapName;
  const pcdPath = capability && targetPath(capability.defaultPaths.pcdDirLabel, `${basename}.pcd`);
  const pickleDir = capability?.defaultPaths.pickleDirLabel;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit || !format || !capability) return;
    void onSubmit({
      clientRequestId: crypto.randomUUID(), expectedRobotInstanceId: capability.robotInstanceId,
      format, mapName, source, overwrite,
      ...(overwrite && conflicts ? { expectedConflictVersions: Object.fromEntries(conflicts.map((item) =>
        [item.relativePath, item.versionToken])) } : {}),
      ...(needsNodeConfirmation ? { allowOverwriteNodeSource: true } : {}),
      ...(scene ? { scene } : {}),
    });
  };

  return <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="wb-modal-overlay" />
      <Dialog.Content className="wb-modal-content wb-map-save-modal" onOpenAutoFocus={(event) => {
        if (!nameRef.current) return;
        event.preventDefault();
        nameRef.current.focus();
      }} onCloseAutoFocus={(event) => {
        event.preventDefault();
        onRestoreFocus();
      }}>
        <div className="wb-modal-header">
          <div>
            <Dialog.Title>{progress ? '地图保存进度' : pickle ? '保存 Pickle' : '保存 PCD'}</Dialog.Title>
            <Dialog.Description className="wb-hint">地图保存在被控端默认目录，浏览器不会下载文件。</Dialog.Description>
          </div>
          <Dialog.Close className="wb-icon-btn" aria-label="关闭地图保存弹窗"><X size={16} /></Dialog.Close>
        </div>
        <div className="wb-modal-body wb-map-save-body">
          {progress ? <>
            {job && (expired ? <p><strong>{job.mapName}</strong> · 保存任务记录已过期</p> : <JobDetails job={job} />)}
            {request && <p role="status"><strong>{request.mapName}</strong> · {busy ? '正在提交保存任务…' : '正在核对保存任务…'}</p>}
            {!connected && !terminal && <p className="wb-warning-text">连接已断开，重连后将恢复查询被控端任务。</p>}
            {progressError && <p role="alert" className="wb-map-save-error">{progressError}</p>}
            {retryReady && <p className="wb-hint">暂未找到原任务，可使用原提交编号重试。</p>}
          </> : <form id={formId} onSubmit={submit} className="wb-map-save-body">
            <div className="wb-map-save-field">
              <label htmlFor={nameId} className="wb-field-label">地图名称</label>
              <input id={nameId} ref={nameRef} className="wb-input wb-mono" required value={mapName} autoComplete="off" spellCheck={false}
                aria-invalid={Boolean(mapName && nameError)} aria-describedby={mapName && nameError ? `${nameId}-error` : undefined}
                onChange={(event) => { setMapName(event.target.value); onClearRejection(); }} />
              {mapName && nameError && <p id={`${nameId}-error`} className="wb-map-save-error">{nameError}</p>}
            </div>
            {checking && <p role="status" className="wb-hint">正在检查地图保存服务…</p>}
            {!checking && unavailable && <p role="alert" className="wb-map-save-error">{unavailable}</p>}
            {capability && <>
              <div className="wb-map-save-details">
                <p className="wb-field-label">被控端保存路径</p>
                {source === 'live_mapping' && <code>{pcdPath}</code>}
                {pickleDir && pickle && <>
                  <code>{targetPath(pickleDir, `${basename}.pickle`)}</code>
                  <code>{targetPath(pickleDir, `${basename}.meta.json`)} <span className="wb-hint">按被控端配置生成</span></code>
                </>}
              </div>
              <div className="wb-map-save-details">
                <p className="wb-field-label">地图来源</p>
                <p>{source === 'existing_pcd' ? <code>{pcdPath}</code> :
                  capability.pcdExport.sourceDescription || '暂无可用的实时地图源'}</p>
                {source === 'live_mapping' && capability.pcdExport.coverageNote && <p className="wb-hint">{capability.pcdExport.coverageNote}</p>}
                {needsOffline && <label className="wb-map-save-check">
                  <input type="checkbox" checked={offline} onChange={(event) => { setOffline(event.target.checked); onClearRejection(); }} />
                  <span>从被控端已有 PCD 离线转换</span>
                </label>}
              </div>
              {pickle && tomo && <div className="wb-map-save-field">
                <label htmlFor={sceneId} className="wb-field-label">层析场景</label>
                <select id={sceneId} className="wb-input" value={scene ?? ''} disabled={!tomo.available || !tomo.scenes.length}
                  onChange={(event) => { setSelectedScene(event.target.value); onClearRejection(); }}>
                  {!tomo.scenes.length && <option value="">无可用场景</option>}
                  {tomo.scenes.map((option) => <option key={option} value={option}>{option}</option>)}
                </select>
                <p className="wb-hint">{tomo.available ? (tomo.backend === 'cupy' ? 'GPU CuPy' : tomo.backend === 'numpy_cpu' ? 'CPU NumPy' :
                  '计算后端待确认') : tomo.unavailableReason ?? '层析计算不可用'}</p>
              </div>}
              {!liveReady && !pickle && <p className="wb-warning-text">当前没有可用于保存 PCD 的实时地图源。</p>}
              {needsNodeConfirmation && <label className="wb-map-save-check wb-warning-text">
                <input type="checkbox" checked={nodeConfirmed}
                  onChange={(event) => setNodeConfirmation(event.target.checked ? confirmationTarget : null)} />
                <span>允许覆盖建图节点的固定源文件</span>
              </label>}
              {format === 'pcd' && <p className="wb-hint">覆盖 PCD 可能导致同名 Pickle 的同源校验失效。</p>}
            </>}
            {error && <p role="alert" className="wb-map-save-error">{error.message}</p>}
            {progressError && <p role="alert" className="wb-map-save-error">{progressError}</p>}
            {hasConflicts && conflicts && <div className="wb-map-save-details">
              <ul className="wb-map-save-files" aria-label="同名文件">
                {conflicts.map((item) => <li key={item.relativePath}>
                  <code>{item.relativePath}</code>
                  <span>{item.sizeBytes} 字节 · <time dateTime={item.mtimeIso}>{item.mtimeIso}</time></span>
                </li>)}
              </ul>
              <label className="wb-map-save-check wb-warning-text">
                <input type="checkbox" checked={overwrite}
                  onChange={(event) => setConfirmedConflict(event.target.checked ? error : null)} />
                <span>确认覆盖上述被控端文件</span>
              </label>
            </div>}
          </form>}
        </div>
        <div className="wb-modal-footer wb-map-save-footer">
          <Dialog.Close className="wb-btn">{progress ? (terminal ? '关闭' : '后台运行') : '取消'}</Dialog.Close>
          {progress ? <>
            {canCancel && <button type="button" className="wb-btn wb-btn-danger" disabled={busy}
              onClick={() => void onCancel()}>取消任务</button>}
            {connected && request && retryReady && <button type="button" className="wb-btn wb-btn-primary" disabled={busy}
              onClick={() => void onSubmit(request)}>重试提交</button>}
          </> : <button type="submit" form={formId} className="wb-btn wb-btn-primary" disabled={!canSubmit}>
            {overwrite ? '确认覆盖并保存' : '开始保存'}
          </button>}
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
