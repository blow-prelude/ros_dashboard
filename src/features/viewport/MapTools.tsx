import { useEffect, useId, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import { ChevronDown, FolderOpen, Map, Save } from 'lucide-react';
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

  const chooseFiles = () => {
    if (robot.mode === 'mock') robot.demoControls.setTwist({ vx: 0, vy: 0, wz: 0 });
    setTeleopEnabled(false);
    close();
    if (picker.current) {
      picker.current.value = '';
      picker.current.click();
    }
  };

  const handleFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    if (!files.length) return;
    void importer.load(files).then((loaded) => {
      if (loaded) showImportedMap();
    });
  };

  return (
    <>
      {map && <div className="wb-segmented" role="group" aria-label="场景来源">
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
          <button type="button" className="wb-btn wb-btn-sm" ref={loadButton} onClick={chooseFiles}>
            <FolderOpen size={14} />加载地图
          </button>
          <button type="button" className="wb-btn wb-btn-sm" disabled>
            <Save size={14} />保存地图 <span className="wb-hint">暂未实现</span>
          </button>
        </div>
        <input type="file" ref={picker} multiple accept=".pcd,.pickle" hidden
          aria-label="选择本地地图文件" onChange={handleFiles} />
      </div>
      {status === 'loading' && <div className="wb-map-feedback" role="status">
        正在读取地图…
        <button type="button" className="wb-btn wb-btn-sm" onClick={() => importer.cancel()}>取消加载</button>
      </div>}
      {status === 'error' && <div className="wb-map-feedback" role="alert">{error}</div>}
    </>
  );
}
