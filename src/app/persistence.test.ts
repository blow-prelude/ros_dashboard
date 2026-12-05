import { beforeEach, describe, expect, it } from 'vitest';
import { PERSISTENCE_CONFIG } from '@/config/workbenchConfig';
import { loadPersistedPrefs, savePersistedPrefs } from '@/app/persistence';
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

  it('rejects conflicting persisted key maps and clamps out-of-range speed limits', () => {
    window.localStorage.setItem(
      PERSISTENCE_CONFIG.storageKey,
      JSON.stringify({
        version: 1,
        fixedFrame: 'odom',
        teleopSettings: {
          keyMap: { ...DEFAULT_TELEOP_SETTINGS.keyMap, forward: 'u' }, // conflicts with turnLeft='u'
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

    const loaded = loadPersistedPrefs();
    expect(loaded.teleopSettings.keyMap.forward).toBe('w');
    expect(loaded.teleopSettings.limits.maxVx).toBe(0.45);
  });
});
