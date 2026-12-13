import { formatMapByteLimit, MAP_IMPORT_LIMITS } from '@/config/mapImportConfig';
import { mergeBounds } from './mapGeometry';
import type { LocalMap, LocalMapFiles, LocalMapLayer, LocalMapSnapshot, MapWorkerRequest, MapWorkerResponse } from './mapImportTypes';

export type { LocalMap, LocalMapBounds, LocalMapLayer, LocalMapSnapshot } from './mapImportTypes';

function mapStem(name: string): string {
  return name.slice(0, name.lastIndexOf('.')).normalize('NFC');
}

function readSingleFile(layer: LocalMapLayer, file: File): MapWorkerRequest {
  const dot = file.name.lastIndexOf('.');
  const stem = mapStem(file.name);
  const extension = dot >= 0 ? file.name.slice(dot + 1).toLowerCase() : '';
  const expected = layer === 'pcd' ? 'pcd' : 'pickle';
  if (extension !== expected) {
    throw new Error(`「${file.name}」的扩展名必须为 .${expected}。`);
  }
  if (stem.length === 0) throw new Error(`「${file.name}」的文件名缺少主体。`);
  if (file.size === 0) throw new Error(`「${file.name}」是空文件。`);
  const limit = layer === 'pcd' ? MAP_IMPORT_LIMITS.pcdBytes : MAP_IMPORT_LIMITS.pickleBytes;
  if (file.size > limit) throw new Error(`「${file.name}」超过 ${formatMapByteLimit(limit)} 文件上限。`);
  return layer === 'pcd' ? { pcd: file } : { tomogram: file };
}

function readSelection(files: readonly File[]): MapWorkerRequest {
  if (files.length > 2) throw new Error('一次最多选择两份地图文件。');
  let name = '';
  let pcd: File | undefined;
  let tomogram: File | undefined;
  for (const file of files) {
    const dot = file.name.lastIndexOf('.');
    const stem = mapStem(file.name);
    const extension = dot >= 0 ? file.name.slice(dot + 1).toLowerCase() : '';
    if (extension !== 'pcd' && extension !== 'pickle') {
      throw new Error(`「${file.name}」的扩展名必须为 .pcd 或 .pickle。`);
    }
    if (stem.length === 0) throw new Error(`「${file.name}」的文件名缺少主体。`);
    if (file.size === 0) throw new Error(`「${file.name}」是空文件。`);
    const limit = extension === 'pcd' ? MAP_IMPORT_LIMITS.pcdBytes : MAP_IMPORT_LIMITS.pickleBytes;
    if (file.size > limit) throw new Error(`「${file.name}」超过 ${formatMapByteLimit(limit)} 文件上限。`);
    if (extension === 'pcd' ? pcd : tomogram) throw new Error('一次最多各选择一份 PCD 和 pickle 文件。');
    if (name && stem !== name) {
      throw new Error(`同时加载时，PCD 和 pickle 的文件名（去掉扩展名后）必须一致。已选择「${files[0].name}」和「${file.name}」。`);
    }
    name = stem;
    if (extension === 'pcd') pcd = file;
    else tomogram = file;
  }
  if (pcd) return { pcd, tomogram };
  if (tomogram) return { tomogram };
  throw new Error('请选择地图文件。');
}

function buildMap(files: LocalMapFiles): LocalMap {
  const { pcd, tomogram } = files;
  if (pcd && tomogram) {
    const pcdName = mapStem(pcd.fileName);
    const tomogramName = mapStem(tomogram.fileName);
    const name = pcdName === tomogramName ? pcdName : `${pcdName} + ${tomogramName}`;
    return { ...files, name, bounds: mergeBounds(pcd.bounds, tomogram.bounds) };
  }
  const file = pcd ?? tomogram;
  return { ...files, name: mapStem(file.fileName), bounds: file.bounds };
}

function createMapWorker(): Worker {
  return new Worker(new URL('./mapImport.worker.ts', import.meta.url), { type: 'module' });
}

const IDLE: LocalMapSnapshot = { status: 'idle' };

interface ImportJob {
  worker: Worker;
  resolve: (files?: LocalMapFiles) => void;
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
    return files.length > 0 && Boolean(await this.importFiles(() => readSelection(files), false));
  }

  async overlay(file: File): Promise<LocalMapLayer | undefined> {
    const files = await this.importFiles(() => readSelection([file]), true);
    return files && (files.pcd ? 'pcd' : 'tomogram');
  }

  async loadSingleLayer(layer: LocalMapLayer, file: File): Promise<boolean> {
    return Boolean(await this.importFiles(() => readSingleFile(layer, file), true));
  }

  clearLayer(layer: LocalMapLayer): void {
    this.endJob(this.job);
    const map = this.snapshot.map;
    if (!map) {
      this.publish(IDLE);
      return;
    }
    const remaining = layer === 'pcd' ? map.tomogram : map.pcd;
    if (!remaining) {
      this.publish(IDLE);
      return;
    }
    const nextFiles: LocalMapFiles = layer === 'pcd' ? { tomogram: remaining } : { pcd: remaining };
    this.publish({ status: 'ready', map: buildMap(nextFiles) });
  }

  private async importFiles(prepare: () => MapWorkerRequest, overlay: boolean): Promise<LocalMapFiles | undefined> {
    this.endJob(this.job);
    const map = this.snapshot.map;
    const fail = (error: string) => this.publish({ status: 'error', error, ...(map && { map }) });
    let request: MapWorkerRequest;
    let worker: Worker;
    try {
      request = prepare();
      worker = this.createWorker();
    } catch (error) {
      fail(error instanceof Error ? error.message : '无法启动地图解析。');
      return;
    }

    return new Promise<LocalMapFiles | undefined>(resolve => {
      const job = { worker, resolve };
      this.job = job;

      const finish = (response: MapWorkerResponse) => {
        if (this.job !== job) return;
        if ('error' in response) {
          this.endJob(job);
          fail(response.error);
          return;
        }
        const { files } = response;
        const combined: LocalMapFiles = overlay && map
          ? files.pcd ? { pcd: files.pcd, tomogram: map.tomogram } : { pcd: map.pcd, tomogram: files.tomogram }
          : files;
        this.endJob(job, files);
        this.publish({ status: 'ready', map: buildMap(combined) });
      };

      const fileNames = [request.pcd?.name, request.tomogram?.name]
        .filter((name): name is string => Boolean(name))
        .map(name => `「${name}」`)
        .join('、');
      worker.onmessage = (event: MessageEvent<MapWorkerResponse>) => finish(event.data);
      worker.onerror = () => finish({ error: `${fileNames}地图解析进程异常退出，可能是大文件导致浏览器内存不足。` });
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
    this.endJob(this.job);
    const map = this.snapshot.map;
    this.publish(map ? { status: 'ready', map } : IDLE);
  }

  dispose(): void {
    this.endJob(this.job);
    this.listeners.clear();
    this.snapshot = IDLE;
  }

  private endJob(job: ImportJob | undefined, files?: LocalMapFiles) {
    if (!job) return;
    this.job = undefined;
    job.worker.onmessage = null;
    job.worker.onerror = null;
    job.worker.onmessageerror = null;
    job.worker.terminate();
    job.resolve(files);
  }

  private publish(snapshot: LocalMapSnapshot) {
    this.snapshot = snapshot;
    for (const listener of this.listeners) listener();
  }
}
