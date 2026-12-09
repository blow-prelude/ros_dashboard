import { useId, useRef, useState, type ChangeEvent } from 'react';
import { Download, Upload } from 'lucide-react';
import { useUiStore } from '@/app/uiStore';
import { DISPLAY_CONFIG_FILE } from '@/config/displayConfig';

interface LayerRangeProps {
  label: string;
  value: number;
  format: (value: number) => string;
  bounds: { min: number; max: number; step: number };
  onChange: (value: number) => void;
}

export function LayerRange({ label, value, format, bounds, onChange }: LayerRangeProps) {
  return (
    <label>
      <span className="wb-kv-row">
        <span className="wb-hint">{label}</span>
        <span className="wb-mono" aria-hidden="true">{format(value)}</span>
      </span>
      <input type="range" className="wb-range" {...bounds} value={value}
        onChange={(event) => onChange(Number(event.target.value))} />
    </label>
  );
}

interface SettingProps {
  label: string;
  value: string;
  maxLength: number;
  errorMessage: string;
  onCommit: (value: string) => boolean;
}

export function TextSetting({ label, value, maxLength, errorMessage, onCommit }: SettingProps) {
  const id = useId();
  const [invalid, setInvalid] = useState(false);
  return (
    <div>
      <label className="wb-field-label" htmlFor={id}>{label}</label>
      <input key={value} id={id} className="wb-input" defaultValue={value} maxLength={maxLength}
        aria-invalid={invalid} aria-describedby={invalid ? `${id}-error` : undefined}
        onChange={() => setInvalid(false)}
        onBlur={({ currentTarget }) => {
          const next = currentTarget.value.trim();
          if (onCommit(next)) currentTarget.value = next;
          else setInvalid(true);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur();
          if (event.key === 'Escape') {
            event.currentTarget.value = value;
            setInvalid(false);
          }
        }} />
      {invalid && <div className="wb-error" id={`${id}-error`} role="alert">{errorMessage}</div>}
    </div>
  );
}

interface ChoiceProps extends SettingProps {
  choices: ReadonlyMap<string, string>;
  manualLabel: string;
  emptyLabel?: string;
}

export function EditableChoice({ choices, manualLabel, emptyLabel, ...setting }: ChoiceProps) {
  const id = useId();
  const [manual, setManual] = useState(false);
  const options = new Map(choices);
  if (setting.value !== '' && !options.has(setting.value)) options.set(setting.value, setting.value);
  return (
    <div>
      <label className="wb-field-label" htmlFor={id}>{setting.label}</label>
      <select id={id} className="wb-select wb-mono" value={manual ? ':manual:' : setting.value}
        onChange={({ currentTarget }) => {
          const value = currentTarget.value;
          setManual(value === ':manual:');
          if (value !== ':manual:') setting.onCommit(value);
        }}>
        {emptyLabel && <option value="">{emptyLabel}</option>}
        {[...options].map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        <option value=":manual:">手动输入…</option>
      </select>
      {manual && (
        <div style={{ marginTop: 6 }}>
          <TextSetting {...setting} label={manualLabel} onCommit={(value) => {
            const valid = setting.onCommit(value);
            if (valid) setManual(false);
            return valid;
          }} />
        </div>
      )}
    </div>
  );
}

function readConfigFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject();
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

export function DisplayConfigActions() {
  const input = useRef<HTMLInputElement>(null);
  const presetId = useUiStore((state) => state.presetId);
  const exportConfig = useUiStore((state) => state.exportDisplayConfig);
  const importConfig = useUiStore((state) => state.importDisplayConfig);
  const [reading, setReading] = useState(false);
  const [notice, setNotice] = useState<{ text: string; ok: boolean }>();

  async function load(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    if (file.size > DISPLAY_CONFIG_FILE.maxBytes) {
      setNotice({ ok: false, text: '配置文件超出大小限制' });
      return;
    }
    setReading(true);
    setNotice(undefined);
    try {
      const result = importConfig(await readConfigFile(file), presetId);
      setNotice({ ok: result.ok, text: result.ok ? '已应用显示配置' : result.message });
    } catch {
      setNotice({ ok: false, text: '无法读取配置文件' });
    } finally {
      setReading(false);
    }
  }

  function download() {
    const blob = new Blob([exportConfig()], { type: 'application/json' });
    if (blob.size > DISPLAY_CONFIG_FILE.maxBytes) {
      setNotice({ ok: false, text: '当前配置超出文件大小限制' });
      return;
    }
    setNotice(undefined);
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${presetId}.ros2-display.json`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button type="button" className="wb-btn wb-btn-sm" onClick={download}>
          <Download size={13} aria-hidden="true" /> 保存配置
        </button>
        <button type="button" className="wb-btn wb-btn-sm" disabled={reading} onClick={() => input.current?.click()}>
          <Upload size={13} aria-hidden="true" /> {reading ? '读取中' : '加载配置'}
        </button>
        <input ref={input} type="file" accept=".json,application/json" aria-label="选择显示配置文件" hidden onChange={load} />
      </div>
      {notice && <div className={notice.ok ? 'wb-hint' : 'wb-error'} role={notice.ok ? 'status' : 'alert'}>{notice.text}</div>}
    </div>
  );
}
