import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PERSISTENCE_CONFIG } from '@/config/workbenchConfig';
import { DISPLAY_CONFIG_FILE } from '@/config/displayConfig';
import { loadPersistedPrefs, savePersistedPrefs } from '@/app/persistence';
import { useUiStore } from '@/app/uiStore';
import { DEFAULT_TELEOP_SETTINGS } from '@/features/teleop/teleopConfig';

describe('persistence', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('recovers gracefully to defaults when localStorage contains corrupted JSON', () => {
    window.localStorage.setItem(PERSISTENCE_CONFIG.storageKey, '{bad-json!!!');
    const prefs = loadPersistedPrefs();
    expect(prefs.fixedFrame).toBe('map');
    expect(prefs.teleopSettings.keyMap).toEqual(DEFAULT_TELEOP_SETTINGS.keyMap);
    expect(prefs.layers.length).toBe(8);
  });

  it('keeps display configuration usable when access to browser storage is blocked', () => {
    const initial = loadPersistedPrefs();
    const denied = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('Storage is blocked', 'SecurityError');
    });
    try {
      expect(() => savePersistedPrefs(initial)).not.toThrow();
      expect(loadPersistedPrefs().fixedFrame).toBe('map');
    } finally {
      denied.mockRestore();
    }
  });

  it('rejects conflicting persisted key maps and clamps out-of-range speed limits', () => {
    window.localStorage.setItem(
      PERSISTENCE_CONFIG.storageKey,
      JSON.stringify({
        version: 1,
        fixedFrame: 'odom',
        teleopSettings: {
          schemaVersion: 2,
          keyMap: { ...DEFAULT_TELEOP_SETTINGS.keyMap, forward: 'u' },
          limits: { maxVx: 99, maxVy: -5, maxWz: 0.8 },
        },
      }),
    );

    const prefs = loadPersistedPrefs();
    expect(prefs.fixedFrame).toBe('odom');
    expect(prefs.teleopSettings.keyMap).toEqual(DEFAULT_TELEOP_SETTINGS.keyMap);
    expect(prefs.teleopSettings.limits.maxVx).toBe(1.0);
    expect(prefs.teleopSettings.limits.maxVy).toBe(0.05);
    expect(prefs.teleopSettings.limits.maxWz).toBe(0.8);
  });

  it('migrates legacy key bindings and remembers acknowledgement of the upgrade', () => {
    window.localStorage.setItem(PERSISTENCE_CONFIG.storageKey, JSON.stringify({
      teleopSettings: {
        keyMap: { turnLeft: 'q', forward: 'w', turnRight: 'e', strafeLeft: 'a',
          stop: 's', strafeRight: 'd', backward: 'x' },
        limits: { maxVx: 0.4, maxVy: 0.3, maxWz: 0.8 },
      },
    }));
    const legacy = loadPersistedPrefs();
    expect(legacy.teleopSettings.keyMap).toEqual(DEFAULT_TELEOP_SETTINGS.keyMap);
    expect(legacy.teleopSettings.limits).toEqual({ maxVx: 0.4, maxVy: 0.3, maxWz: 0.8 });
    expect(legacy.teleopKeyUpgradePending).toBe(true);
    savePersistedPrefs(legacy);
    expect(loadPersistedPrefs().teleopKeyUpgradePending).toBe(true);
    useUiStore.setState({ teleopSettings: legacy.teleopSettings, teleopKeyUpgradePending: true });
    useUiStore.getState().dismissTeleopKeyUpgrade();
    expect(loadPersistedPrefs().teleopKeyUpgradePending).toBe(false);
  });

  it('starts each A2W preset from its own defaults and migrates legacy preferences into the general slot', () => {
    window.localStorage.setItem(PERSISTENCE_CONFIG.storageKey, JSON.stringify({
      fixedFrame: 'odom',
      layers: [{ id: 'pointcloud', kind: 'pointcloud', pointSize: 4 }],
    }));
    const legacy = loadPersistedPrefs();
    expect(legacy.presetId).toBe('default');
    expect(legacy.layersByPreset.default.fixedFrame).toBe('odom');
    expect(legacy.layersByPreset.default.layers.find(({ id }) => id === 'pointcloud')).toMatchObject({ pointSize: 4 });
    expect(legacy.layersByPreset.a2w_mapping.fixedFrame).toBe('camera_init');
    expect(legacy.layersByPreset.a2w_navigation.layers.filter(({ kind }) => kind === 'path')).toHaveLength(2);
    savePersistedPrefs({ ...legacy, presetId: 'a2w_mapping' });
    expect(loadPersistedPrefs().presetId).toBe('a2w_mapping');
  });

  it('round-trips safe preferences without storing teleop enabled or velocity fields', () => {
    const initial = loadPersistedPrefs();
    initial.teleopSettings.keyMap.forward = 'w';
    initial.teleopSettings.limits.maxVx = 0.45;
    savePersistedPrefs(initial);

    const raw = window.localStorage.getItem(PERSISTENCE_CONFIG.storageKey) ?? '';
    expect(raw).not.toContain('teleopEnabled');
    expect(raw).not.toContain('twist');
    expect(JSON.parse(raw).teleopSettings.schemaVersion).toBe(2);

    const loaded = loadPersistedPrefs();
    expect(loaded.teleopSettings.keyMap.forward).toBe('w');
    expect(loaded.teleopSettings.limits.maxVx).toBe(0.45);
  });

  it('keeps valid legacy layers when another legacy layer contains out-of-range properties', () => {
    window.localStorage.setItem(PERSISTENCE_CONFIG.storageKey, JSON.stringify({
      version: 2,
      layersByPreset: { default: { fixedFrame: 'odom', layers: [
        { id: 'pointcloud', kind: 'pointcloud', pointSize: 4 },
        { id: 'path', kind: 'path', lineWidth: 400, topic: 'file:///tmp/path' },
      ] } },
    }));
    savePersistedPrefs(loadPersistedPrefs());
    const loaded = loadPersistedPrefs();
    expect(loaded.fixedFrame).toBe('odom');
    expect(loaded.layers.find(({ id }) => id === 'pointcloud')).toMatchObject({ pointSize: 4 });
    expect(loaded.layers.find(({ id }) => id === 'path')).toMatchObject({ lineWidth: 3, topic: '/plan' });
  });

  it('remembers added and removed layers, topic remaps and names independently for each preset', () => {
    const { layersByPreset } = loadPersistedPrefs();
    useUiStore.setState({ presetId: 'default', layersByPreset, ...layersByPreset.default });
    const actions = useUiStore.getState();
    actions.setPresetId('custom');
    expect(useUiStore.getState().layers.map(({ kind }) => kind)).toEqual(['tf']);
    actions.addLayer('pointcloud', '/robot/lidar');
    const cloudId = useUiStore.getState().selectedLayerId;
    actions.updateLayer(cloudId, { label: '前向雷达', topic: '/robot/front/scan', opacity: 0.5 });
    actions.removeLayer('tf');
    actions.setFixedFrame('robot/world');
    actions.setPresetId('a2w_mapping');
    actions.updateLayer('a2w_lio_cloud', { topic: '/robot/registered' });
    actions.setPresetId('custom');

    const loaded = loadPersistedPrefs();
    expect(loaded.presetId).toBe('custom');
    expect(loaded.fixedFrame).toBe('robot/world');
    expect(loaded.layers).toEqual([expect.objectContaining({
      id: cloudId, kind: 'pointcloud', label: '前向雷达', topic: '/robot/front/scan', opacity: 0.5,
    })]);
    expect(loaded.layersByPreset.a2w_mapping.layers.find(({ id }) => id === 'a2w_lio_cloud'))
      .toMatchObject({ topic: '/robot/registered' });
  });

  it('exports a portable display configuration and applies it only to the active preset', () => {
    const { layersByPreset } = loadPersistedPrefs();
    useUiStore.setState({ presetId: 'default', layersByPreset, ...layersByPreset.default });
    const actions = useUiStore.getState();
    actions.setPresetId('custom');
    actions.addLayer('markers', '/robot/markers');
    actions.setFixedFrame('robot/map');
    actions.setViewMode('2d');
    const exported: string = actions.exportDisplayConfig();
    expect(JSON.parse(exported)).toMatchObject({
      format: 'ros2-workbench/display-config', version: 1, fixedFrame: 'robot/map', viewMode: '2d',
      layers: [{ kind: 'tf' }, { kind: 'markers', topic: '/robot/markers' }],
    });
    actions.setPresetId('go2_sim_mapping');
    expect(actions.importDisplayConfig(exported)).toEqual({ ok: true });
    const loaded = loadPersistedPrefs();
    expect(loaded.presetId).toBe('go2_sim_mapping');
    expect(loaded.fixedFrame).toBe('robot/map');
    expect(loaded.viewMode).toBe('2d');
    expect(loaded.layers).toEqual(loaded.layersByPreset.custom.layers);
    expect(loaded.layersByPreset.a2w_mapping.fixedFrame).toBe('camera_init');
  });

  it('rejects malformed display imports without replacing the current configuration', () => {
    const { layersByPreset } = loadPersistedPrefs();
    useUiStore.setState({ presetId: 'default', layersByPreset, ...layersByPreset.default });
    const { importDisplayConfig, exportDisplayConfig } = useUiStore.getState();
    const original = exportDisplayConfig();
    const contents = JSON.parse(original);
    expect(importDisplayConfig('{bad')).toMatchObject({ ok: false });
    expect(importDisplayConfig(JSON.stringify({ ...contents, version: 999 }))).toMatchObject({ ok: false });
    expect(importDisplayConfig(JSON.stringify({ ...contents, fixedFrame: '<html>' }))).toMatchObject({ ok: false });
    expect(importDisplayConfig(JSON.stringify({ ...contents, layers: [contents.layers[0], contents.layers[0]] })))
      .toMatchObject({ ok: false });
    expect(importDisplayConfig(JSON.stringify({ ...contents, layers: [{
      id: 'map', kind: 'occupancy_map', label: '地图', visible: true, topic: 'file:///etc/passwd', opacity: 0.5,
    }] }))).toMatchObject({ ok: false });
    expect(exportDisplayConfig()).toBe(original);
  });

  it('keeps an exported TF-heavy configuration within the import file size limit', () => {
    const { layersByPreset } = loadPersistedPrefs();
    useUiStore.setState({ presetId: 'custom', layersByPreset, ...layersByPreset.custom });
    const { importDisplayConfig, exportDisplayConfig } = useUiStore.getState();
    const frameWhitelist = Array.from({ length: 256 }, (_, index) => `frame_${String(index).padStart(3, '0')}`);
    const layers = Array.from({ length: 64 }, (_, index) => ({
      id: `tf_${index}`, kind: 'tf', label: '坐标系', visible: true, axisLength: 0.8, showLabels: true, frameWhitelist,
    }));
    const compact = JSON.stringify({ ...JSON.parse(exportDisplayConfig()), layers });
    expect(importDisplayConfig(compact)).toEqual({ ok: true });
    const exported = exportDisplayConfig();
    expect(new TextEncoder().encode(exported).length).toBeLessThanOrEqual(DISPLAY_CONFIG_FILE.maxBytes);
    expect(importDisplayConfig(exported)).toEqual({ ok: true });
  });
});
