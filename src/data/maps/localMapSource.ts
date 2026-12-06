import { MAP_IMPORT_LIMITS } from '@/config/mapImportConfig';
import type { LocalMapSnapshot, MapWorkerRequest, MapWorkerResponse } from './mapImportTypes';

export type { LocalMap, LocalMapBounds, LocalMapSnapshot } from './mapImportTypes';

function readSelection(files: readonly File[]): MapWorkerRequest {
  if (files.length > 2) throw new Error('一次最多选择两份地图文件。');
  let name = '';
  let pcd: File | undefined;
  let tomogram: File | undefined;
  for (const file of files) {
    const dot = file.name.lastIndexOf('.');
    const stem = file.name.slice(0, dot).normalize('NFC');
    const extension = dot >= 0 ? file.name.slice(dot + 1).toLowerCase() : '';
    if (extension !== 'pcd' && extension !== 'pickle') {
      throw new Error(`「${file.name}」的扩展名必须为 .pcd 或 .pickle。`);
    }
    if (stem.length === 0) throw new Error(`「${file.name}」的文件名缺少主体。`);
    if (file.size === 0) throw new Error(`「${file.name}」是空文件。`);
    const limit = extension === 'pcd' ? MAP_IMPORT_LIMITS.pcdBytes : MAP_IMPORT_LIMITS.pickleBytes;
    if (file.size > limit) throw new Error(`「${file.name}」超过 ${limit / 1024 ** 2} MiB 文件上限。`);
    if (extension === 'pcd' ? pcd : tomogram) throw new Error('一次最多各选择一份 PCD 和 pickle 文件。');
    if (name && stem !== name) {
      throw new Error(`同时加载时，PCD 和 pickle 的文件名（去掉扩展名后）必须一致。已选择「${files[0].name}」和「${file.name}」。`);
    }
    name = stem;
    if (extension === 'pcd') pcd = file;
    else tomogram = file;
  }
  return { name, pcd, tomogram };
}

function createMapWorker(): Worker {
  return new Worker(new URL('./mapImport.worker.ts', import.meta.url), { type: 'module' });
}

const IDLE: LocalMapSnapshot = { status: 'idle' };

interface ImportJob {
  worker: Worker;
  resolve: (loaded: boolean) => void;
}

export class LocalMapSource {
  private snapshot = IDLE;
  private readonly listeners = new Set<() => void>();
  private job: ImportJob | undefined;

  constructor(private readonly createWorker = createMapWorker) {}

  getSnapshot = (): LocalMapSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  async load(files: readonly File[]): Promise<boolean> {
    if (files.length === 0) return false;
    this.endJob(this.job, false);
    const map = this.snapshot.map;
    const fail = (error: string) => this.publish({ status: 'error', error, ...(map && { map }) });
    let request: MapWorkerRequest;
    let worker: Worker;
    try {
      request = readSelection(files);
      worker = this.createWorker();
    } catch (error) {
      fail(error instanceof Error ? error.message : '无法启动地图解析。');
      return false;
    }

    return new Promise<boolean>(resolve => {
      const job = { worker, resolve };
      this.job = job;

      const finish = (response: MapWorkerResponse) => {
        if (this.job !== job) return;
        this.endJob(job, 'map' in response);
        if ('map' in response) this.publish({ status: 'ready', map: response.map });
        else fail(response.error);
      };

      worker.onmessage = (event: MessageEvent<MapWorkerResponse>) => finish(event.data);
      worker.onerror = () => finish({ error: '地图解析进程异常退出。' });
      worker.onmessageerror = () => finish({ error: '无法读取地图解析结果。' });
      this.publish({ status: 'loading', ...(map && { map }) });
      if (this.job !== job) return;
      try {
        worker.postMessage(request);
      } catch {
        finish({ error: '无法读取选中的地图文件。' });
      }
    });
  }

  cancel(): void {
    if (!this.job) return;
    this.endJob(this.job, false);
    const map = this.snapshot.map;
    this.publish(map ? { status: 'ready', map } : IDLE);
  }

  dispose(): void {
    this.endJob(this.job, false);
    this.listeners.clear();
    this.snapshot = IDLE;
  }

  private endJob(job: ImportJob | undefined, loaded: boolean) {
    if (!job) return;
    this.job = undefined;
    job.worker.onmessage = null;
    job.worker.onerror = null;
    job.worker.onmessageerror = null;
    job.worker.terminate();
    job.resolve(loaded);
  }

  private publish(snapshot: LocalMapSnapshot) {
    this.snapshot = snapshot;
    for (const listener of this.listeners) listener();
  }
}
