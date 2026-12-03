import { beforeEach, describe, expect, it } from 'vitest';
import { KEYBOARD_LAYOUTS } from '../src/models/layouts';
import {
  buildDeviceHistoryKey,
  clearPressHistory,
  computePressAnalytics,
  findBaselineSnapshot,
  loadPressHistory,
  savePressSnapshot,
} from '../src/utils/pressHistory';

describe('pressHistory', () => {
  const deviceKey = buildDeviceHistoryKey(0x0483, 0x512f, 'GK888B');
  const layout82 = KEYBOARD_LAYOUTS['82'];

  beforeEach(() => {
    clearPressHistory(deviceKey);
  });

  it('saves daily snapshots and deduplicates same-day records', () => {
    const day1Counts = new Array<number>(108).fill(0);
    day1Counts[0] = 100;
    day1Counts[75] = 500;

    savePressSnapshot({
      deviceKey,
      modelCode: 'GK888B',
      firmwareVersion: '1.0.32',
      counts: day1Counts,
      layoutKeyCount: 82,
      now: new Date('2026-11-28T10:00:00'),
    });

    day1Counts[0] = 150;
    const afterUpdate = savePressSnapshot({
      deviceKey,
      modelCode: 'GK888B',
      firmwareVersion: '1.0.32',
      counts: day1Counts,
      layoutKeyCount: 82,
      now: new Date('2026-11-28T18:00:00'),
    });

    expect(afterUpdate).toHaveLength(1);
    expect(afterUpdate[0].counts[0]).toBe(150);
    expect(afterUpdate[0].totalPresses).toBe(650);
  });

  it('computes delta counts, top keys, and hand balance from a prior baseline', () => {
    const prevCounts = new Array<number>(108).fill(0);
    prevCounts[0] = 100; // Key #1 (Esc, left)
    prevCounts[75] = 400; // Key #76 (Space, left-center)
    prevCounts[79] = 200; // Key #80 (ArrowLeft, right)

    savePressSnapshot({
      deviceKey,
      modelCode: 'GK888B',
      firmwareVersion: '1.0.32',
      counts: prevCounts,
      layoutKeyCount: 82,
      now: new Date('2026-11-25T10:00:00'),
    });

    const todayCounts = [...prevCounts];
    todayCounts[0] = 130; // +30
    todayCounts[75] = 500; // +100
    todayCounts[79] = 270; // +70

    const history = savePressSnapshot({
      deviceKey,
      modelCode: 'GK888B',
      firmwareVersion: '1.0.32',
      counts: todayCounts,
      layoutKeyCount: 82,
      now: new Date('2026-12-01T12:00:00'),
    });

    const baseline = findBaselineSnapshot(history, 'prev', new Date('2026-12-01T12:00:00'));
    expect(baseline?.dateKey).toBe('2026-11-25');

    const analytics = computePressAnalytics({
      counts: todayCounts,
      layout: layout82,
      macLabels: true,
      baseline,
      mode: 'prev',
      snapshotCount: history.length,
    });

    expect(analytics).not.toBeNull();
    expect(analytics!.totalPresses).toBe(200);
    expect(analytics!.effectiveCounts[75]).toBe(100);
    expect(analytics!.topKeys[0].keyIndex).toBe(76);
    expect(analytics!.topKeys[0].count).toBe(100);
    expect(analytics!.leftHandCount + analytics!.rightHandCount).toBe(200);
    expect(analytics!.isResetDetected).toBe(false);
    expect(loadPressHistory(deviceKey)).toHaveLength(2);
  });

  it('detects MCU counter reset safely without negative counts', () => {
    const prevCounts = new Array<number>(108).fill(1000);
    const history = savePressSnapshot({
      deviceKey,
      modelCode: 'GK888B',
      firmwareVersion: '1.0.32',
      counts: prevCounts,
      layoutKeyCount: 82,
      now: new Date('2026-11-30T10:00:00'),
    });

    const resetCounts = new Array<number>(108).fill(5);
    const analytics = computePressAnalytics({
      counts: resetCounts,
      layout: layout82,
      macLabels: false,
      baseline: history[0],
      mode: 'prev',
      snapshotCount: history.length,
    });

    expect(analytics?.isResetDetected).toBe(true);
    expect(analytics?.effectiveCounts[0]).toBe(5);
    expect(analytics?.deltaFromBaseline).toBeNull();
  });
});
