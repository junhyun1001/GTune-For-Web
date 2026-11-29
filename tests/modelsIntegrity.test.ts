import { describe, expect, it } from 'vitest';
import {
  findDeviceSpecByPid,
  findDeviceSpecByType,
  getCustomModeHint,
  GK_DEVICE_SPECS,
  GK_MAX_SLOTS,
  MODEL_PREVIEW_PRESETS,
} from '../src/models/deviceRegistry';
import { ALL_HW_KEYS, getHWKeyInfo } from '../src/models/keycodes';
import { KEYBOARD_LAYOUTS } from '../src/models/layouts';

describe('Device registry, keyboard layouts, and keycode integrity', () => {
  it('has unique PIDs and deviceTypes matching valid layouts and key counts', () => {
    const pids = new Set<number>();
    const deviceTypes = new Set<number>();

    for (const spec of GK_DEVICE_SPECS) {
      expect(pids.has(spec.pid)).toBe(false);
      expect(deviceTypes.has(spec.deviceType)).toBe(false);
      pids.add(spec.pid);
      deviceTypes.add(spec.deviceType);

      expect(findDeviceSpecByPid(spec.pid)).toEqual(spec);
      expect(findDeviceSpecByType(spec.deviceType)).toEqual(spec);

      const layout = KEYBOARD_LAYOUTS[spec.layoutKind];
      expect(layout).toBeDefined();
      expect(layout.keys).toHaveLength(spec.keyCount);
      expect(spec.keyCount).toBeLessThanOrEqual(GK_MAX_SLOTS);
    }
  });

  it('has valid preview presets for all 5 Hansung BT 5.0 models', () => {
    const modelCodes = MODEL_PREVIEW_PRESETS.map((p) => p.modelCode);
    expect(modelCodes).toEqual(['GK888B', 'GK893B', 'GK868B', 'GK898B', 'GK998B']);

    for (const preset of MODEL_PREVIEW_PRESETS) {
      const spec = findDeviceSpecByPid(preset.defaultPid);
      expect(spec).toBeDefined();
      expect(spec?.modelCode).toBe(preset.modelCode);
      expect(spec?.deviceType).toBe(preset.defaultDeviceType);
      expect(spec?.layoutKind).toBe(preset.layoutKind);

      const hint = getCustomModeHint(preset.modelCode);
      expect(hint.shortcut).toContain('Fn +');
      expect(hint.fullInstruction).toContain(hint.shortcut);
    }
  });

  it('ensures every layout has contiguous 1..N keyIndex values, positive dimensions, and known keycodes', () => {
    const knownCodes = new Set<number>([0, ...ALL_HW_KEYS.map((k) => k.code)]);

    for (const [kind, layout] of Object.entries(KEYBOARD_LAYOUTS)) {
      const expectedCount = Number(kind);
      expect(layout.keys).toHaveLength(expectedCount);

      const indices = layout.keys.map((k) => k.keyIndex).sort((a, b) => a - b);
      expect(indices).toEqual(Array.from({ length: expectedCount }, (_, i) => i + 1));

      for (const key of layout.keys) {
        expect(key.w).toBeGreaterThan(0);
        expect(key.h).toBeGreaterThan(0);
        expect(key.x).toBeGreaterThanOrEqual(0);
        expect(key.y).toBeGreaterThanOrEqual(0);
        expect(key.x + key.w).toBeLessThanOrEqual(layout.widthU + 0.01);
        expect(key.y + key.h).toBeLessThanOrEqual(layout.heightU + 0.01);

        expect(knownCodes.has(key.defaultTop)).toBe(true);
        expect(knownCodes.has(key.defaultFn)).toBe(true);
        expect(getHWKeyInfo(key.defaultTop).code).toBe(key.defaultTop);
        expect(getHWKeyInfo(key.defaultFn).code).toBe(key.defaultFn);
      }
    }
  });
});
