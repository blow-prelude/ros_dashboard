import { useEffect, useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Check, RotateCcw, Settings, Shield, X } from 'lucide-react';
import { useUiStore } from '@/app/uiStore';
import { TELEOP_LIMIT_BOUNDS } from '@/config/workbenchConfig';
import type { TeleopActionId, TeleopKeyMap, TeleopSpeedLimits } from '@/data/contracts';
import { useDataSource } from '@/data/useDataSource';
import { useTeleopSnapshot } from './useTeleop';
import {
  clampTeleopLimits,
  DEFAULT_TELEOP_KEY_MAP,
  DEFAULT_TELEOP_LIMITS,
  findConflictingActions,
  normalizeBindableKey,
  TELEOP_ACTION_SPECS,
} from '@/features/teleop/teleopConfig';

export function TeleopSettingsModal() {
  const open = useUiStore((s) => s.teleopSettingsModalOpen);
  const setOpen = useUiStore((s) => s.setTeleopSettingsModalOpen);
  const storedSettings = useUiStore((s) => s.teleopSettings);
  const saveTeleopSettings = useUiStore((s) => s.saveTeleopSettings);
  const source = useDataSource();
  const device = source.getActiveDevice();
  const capabilities = useTeleopSnapshot(open ? source.teleop : undefined)?.capabilities;

  const [draftKeyMap, setDraftKeyMap] = useState<TeleopKeyMap>(storedSettings.keyMap);
  const [draftLimits, setDraftLimits] = useState<TeleopSpeedLimits>(storedSettings.limits);
  const [capturingAction, setCapturingAction] = useState<TeleopActionId | null>(null);
  const [captureWarning, setCaptureWarning] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setDraftKeyMap({ ...storedSettings.keyMap });
      setDraftLimits({ ...storedSettings.limits });
      setCapturingAction(null);
      setCaptureWarning(null);
    }
  }, [open, storedSettings]);

  // Capture a single key press while rebinding an action
  useEffect(() => {
    if (!open || !capturingAction) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setCapturingAction(null);
        setCaptureWarning(null);
        return;
      }
      const normalized = normalizeBindableKey(e.key);
      if (!normalized) {
        setCaptureWarning('仅支持字母、数字或常用符号键作为快捷键');
        return;
      }
      setDraftKeyMap((prev) => ({ ...prev, [capturingAction]: normalized }));
      setCapturingAction(null);
      setCaptureWarning(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, capturingAction]);

  const conflicts = useMemo(() => findConflictingActions(draftKeyMap), [draftKeyMap]);
  const hasConflicts = conflicts.length > 0;
  const supportsStrafe = capabilities?.supportsStrafe ?? (source.mode === 'mock' ? device?.capabilities.supportsStrafe : undefined);

  const limitControls: Array<{
    key: keyof TeleopSpeedLimits;
    label: string;
    bounds: (typeof TELEOP_LIMIT_BOUNDS)['vx'] | (typeof TELEOP_LIMIT_BOUNDS)['vy'] | (typeof TELEOP_LIMIT_BOUNDS)['wz'];
    muted: boolean;
    hint: string;
  }> = [
    {
      key: 'maxVx',
      label: '前后线速度上限 (max_vx)',
      bounds: TELEOP_LIMIT_BOUNDS.vx,
      muted: false,
      hint: `设置范围 ${TELEOP_LIMIT_BOUNDS.vx.min.toFixed(2)} – ${TELEOP_LIMIT_BOUNDS.vx.max.toFixed(2)} ${TELEOP_LIMIT_BOUNDS.vx.unit}`,
    },
    {
      key: 'maxVy',
      label: '左右平移上限 (max_vy)',
      bounds: TELEOP_LIMIT_BOUNDS.vy,
      muted: supportsStrafe === false,
      hint: supportsStrafe === false
        ? '当前为差速底盘，运行时将强制过滤为 0'
        : `设置范围 ${TELEOP_LIMIT_BOUNDS.vy.min.toFixed(2)} – ${TELEOP_LIMIT_BOUNDS.vy.max.toFixed(2)} ${TELEOP_LIMIT_BOUNDS.vy.unit}`,
    },
    {
      key: 'maxWz',
      label: '旋转角速度上限 (max_ωz)',
      bounds: TELEOP_LIMIT_BOUNDS.wz,
      muted: false,
      hint: `设置范围 ${TELEOP_LIMIT_BOUNDS.wz.min.toFixed(2)} – ${TELEOP_LIMIT_BOUNDS.wz.max.toFixed(2)} ${TELEOP_LIMIT_BOUNDS.wz.unit}`,
    },
  ];

  const handleRestoreDefaults = () => {
    setDraftKeyMap({ ...DEFAULT_TELEOP_KEY_MAP });
    setDraftLimits({ ...DEFAULT_TELEOP_LIMITS });
    setCapturingAction(null);
    setCaptureWarning(null);
  };

  const handleSave = () => {
    if (hasConflicts) return;
    saveTeleopSettings({
      keyMap: { ...draftKeyMap },
      limits: clampTeleopLimits(draftLimits),
    });
    setOpen(false);
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && capturingAction) return;
        setOpen(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="wb-modal-overlay" />
        <Dialog.Content className="wb-modal-content" aria-describedby="teleop-settings-desc">
          <div className="wb-modal-header">
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <Settings size={22} color="var(--color-accent)" />
              <div>
                <Dialog.Title style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
                  键盘遥控设置（键位绑定与速度上限）
                </Dialog.Title>
                <Dialog.Description
                  id="teleop-settings-desc"
                  style={{ margin: '4px 0 0', fontSize: 11.5, color: 'var(--color-secondary)' }}
                >
                  点击任意动作右侧按键即可重新绑定；差速底盘会自动过滤左右平移指令
                </Dialog.Description>
              </div>
            </div>
            <Dialog.Close asChild>
              <button type="button" className="wb-icon-btn" aria-label="关闭遥控设置">
                <X size={16} />
              </button>
            </Dialog.Close>
          </div>

          <div className="wb-modal-body">
            <div className="wb-modal-cols">
              {/* Left: nine-key bindings */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <strong style={{ fontSize: 13.5 }}>键位绑定（{TELEOP_ACTION_SPECS.length} 个动作）</strong>
                    <span className="wb-badge" data-tone={hasConflicts ? 'danger' : 'accent'}>
                      {hasConflicts ? '存在按键冲突' : '✓ 无按键冲突'}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="wb-btn wb-btn-sm"
                    onClick={handleRestoreDefaults}
                  >
                    <RotateCcw size={13} />
                    恢复默认
                  </button>
                </div>

                {captureWarning && <div className="wb-warning-text">{captureWarning}</div>}

                <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                  {TELEOP_ACTION_SPECS.map((spec) => {
                    const isEditing = capturingAction === spec.id;
                    const isConflict = conflicts.includes(spec.id);
                    const isFiltered = spec.requiresStrafe && supportsStrafe === false;
                    return (
                      <div
                        key={spec.id}
                        className="wb-keybind-row"
                        data-editing={isEditing}
                        data-conflict={isConflict}
                      >
                        <div>
                          <div style={{ fontWeight: 600, fontSize: 12.5 }}>{spec.label}</div>
                          <div className="wb-mono wb-hint">{spec.commandDesc}</div>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          {isEditing && (
                            <span className="wb-badge" data-tone="accent">
                              请按新键… (Esc取消)
                            </span>
                          )}
                          {!isEditing && isFiltered && (
                            <span className="wb-badge">差速底盘自动过滤</span>
                          )}
                          {!isEditing && isConflict && (
                            <span className="wb-badge" data-tone="danger">
                              键位重复
                            </span>
                          )}
                          <button
                            type="button"
                            className="wb-btn wb-btn-sm wb-mono"
                            data-active={isEditing}
                            style={{ minWidth: 52, fontSize: 13, fontWeight: 700 }}
                            aria-label={`修改${spec.label}快捷键，当前 ${draftKeyMap[spec.id].toUpperCase()}`}
                            onClick={() => {
                              setCapturingAction(isEditing ? null : spec.id);
                              setCaptureWarning(null);
                            }}
                          >
                            {draftKeyMap[spec.id].toUpperCase()}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Right: Speed limits & safety notes */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <strong style={{ fontSize: 13.5 }}>速度上限设置</strong>
                  <span className="wb-badge">
                    当前: {device?.chassisLabel ?? '未连接'}
                  </span>
                </div>

                {limitControls.map((ctrl) => (
                  <div
                    key={ctrl.key}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      opacity: ctrl.muted ? 0.65 : 1,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <label htmlFor={`limit-${ctrl.key}`} style={{ fontSize: 11.5, fontWeight: 500 }}>
                        {ctrl.label}
                      </label>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <input
                          id={`limit-${ctrl.key}`}
                          type="number"
                          className="wb-input wb-input-mono"
                          style={{ width: 74, height: 26, textAlign: 'center' }}
                          min={ctrl.bounds.min}
                          max={ctrl.bounds.max}
                          step={ctrl.bounds.step}
                          value={draftLimits[ctrl.key]}
                          onChange={(e) => {
                            const next = Number(e.target.value);
                            if (Number.isFinite(next)) {
                              setDraftLimits((prev) => ({ ...prev, [ctrl.key]: next }));
                            }
                          }}
                        />
                        <span className="wb-mono wb-hint">{ctrl.bounds.unit}</span>
                      </div>
                    </div>
                    <input
                      type="range"
                      className="wb-range"
                      aria-label={`${ctrl.label} 滑块`}
                      min={ctrl.bounds.min}
                      max={ctrl.bounds.max}
                      step={ctrl.bounds.step}
                      value={draftLimits[ctrl.key]}
                      onChange={(e) =>
                        setDraftLimits((prev) => ({
                          ...prev,
                          [ctrl.key]: Number(e.target.value),
                        }))
                      }
                    />
                    <div className="wb-hint">{ctrl.hint}</div>
                  </div>
                ))}

                <div className="wb-card" style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 11.5 }}>
                    <Shield size={15} color="var(--color-accent)" />
                    底盘过滤与硬件安全约束
                  </div>
                  <div className="wb-hint">• 差速底盘直接过滤左右平移控制指令，确保 vy 始终为 0</div>
                  <div className="wb-hint">• 运行时按设备和当前档位进一步限制速度</div>
                  <div className="wb-hint">• 键位与限速保存在本地；遥控总开关刷新后始终默认关闭</div>
                </div>
              </div>
            </div>
          </div>

          <div className="wb-modal-footer">
            <span className="wb-hint">快捷键支持字母、数字与常见符号，自动屏蔽输入框冲突</span>
            <div style={{ display: 'flex', gap: 8 }}>
              <Dialog.Close asChild>
                <button type="button" className="wb-btn">
                  取消
                </button>
              </Dialog.Close>
              <button
                type="button"
                className="wb-btn wb-btn-primary"
                disabled={hasConflicts}
                onClick={handleSave}
              >
                <Check size={14} />
                保存设置
              </button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
