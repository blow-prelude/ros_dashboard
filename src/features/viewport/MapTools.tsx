import { useEffect, useId, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import { ChevronDown, FolderOpen, Layers, Map, Save } from 'lucide-react';
import { useUiStore } from '@/app/uiStore';
import { useDataSource, useLocalMapSnapshot, useLocalMapSource } from '@/data/useDataSource';

export function MapTools() {
  const robot = useDataSource();
  const importer = useLocalMapSource();
  const { map, status, error } = useLocalMapSnapshot();
  const sceneView = useUiStore((state) => state.sceneView);
  const setSceneView = useUiStore((state) => state.setSceneView);
  const showImportedMap = useUiStore((state) => state.showImportedMap);
  const setTeleopEnabled = useUiStore((state) => state.setTeleopEnabled);
  const [open, setOpen] = useState(false);
  const dropdownId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const overlayPicker = useRef<HTMLInputElement>(null);
  const loadButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);

  useEffect(() => {
    if (open) loadButton.current?.focus();
  }, [open]);

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  const handleKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && open) {
      event.stopPropagation();
      close();
    }
  };

  const chooseFiles = (input: HTMLInputElement | null) => {
    if (robot.mode === 'mock') robot.demoControls.setTwist({ vx: 0, vy: 0, wz: 0 });
    setTeleopEnabled(false);
    close();
    if (input) {
      input.value = '';
      input.click();
    }
  };

  const handleFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    if (!files.length) return;
    void importer.load(files).then((loaded) => {
      const { map } = importer.getSnapshot();
      if (loaded && map) showImportedMap(map.pcd ? 'pcd' : 'tomogram', false);
    });
  };

  const handleOverlay = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    if (!file) return;
    void importer.overlay(file).then((layer) => {
      if (layer) showImportedMap(layer, true);
    });
  };

  return (
    <>
      {map && <div className="wb-segmented wb-map-source" role="group" aria-label="场景来源">
        <button type="button" className="wb-segmented-btn" aria-pressed={sceneView === 'scene'}
          data-active={sceneView === 'scene'} onClick={() => setSceneView('scene')}>场景</button>
        <button type="button" className="wb-segmented-btn" aria-pressed={sceneView === 'local_map'}
          data-active={sceneView === 'local_map'} onClick={() => setSceneView('local_map')}>本地地图</button>
      </div>}
      <div className="wb-map-tools" ref={root} onKeyDown={handleKey}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
        }}>
        <button type="button" className="wb-btn wb-btn-sm" ref={trigger}
          aria-expanded={open} aria-controls={dropdownId} onClick={() => setOpen(!open)}>
          <Map size={14} />地图工具<ChevronDown size={12} />
        </button>
        <div id={dropdownId} className="wb-map-dropdown" hidden={!open}>
          <button type="button" className="wb-btn wb-btn-sm" ref={loadButton} onClick={() => chooseFiles(picker.current)}>
            <FolderOpen size={14} />加载地图
          </button>
          {map && <button type="button" className="wb-btn wb-btn-sm" onClick={() => chooseFiles(overlayPicker.current)}
            title="按文件坐标叠加。同格式文件会更新对应图层。">
            <Layers size={14} />叠加图层
          </button>}
          <button type="button" className="wb-btn wb-btn-sm" disabled>
            <Save size={14} />保存地图 <span className="wb-hint">暂未实现</span>
          </button>
        </div>
        <input type="file" ref={picker} multiple accept=".pcd,.pickle" hidden
          aria-label="选择本地地图文件" onChange={handleFiles} />
        {map && <input type="file" ref={overlayPicker} accept=".pcd,.pickle" hidden
          aria-label="选择叠加地图文件" onChange={handleOverlay} />}
      </div>
      {status === 'loading' && <div className="wb-map-feedback" role="status">
        正在读取地图…
        <button type="button" className="wb-btn wb-btn-sm" onClick={() => importer.cancel()}>取消加载</button>
      </div>}
      {status === 'error' && <div className="wb-map-feedback" role="alert">{error}</div>}
    </>
  );
}
