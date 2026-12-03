import { GK_MAX_SLOTS, HansungModelCode } from '../models/deviceRegistry';
import { getHWKeyInfo } from '../models/keycodes';
import { KeyboardLayoutDef } from '../models/layouts';

export const SWITCH_LIFETIME_PRESSES = 50_000_000;
const STORAGE_PREFIX = 'gtune_press_history_v1:';
const MAX_RECORDS_PER_DEVICE = 365;
const ALPHA_SPLIT_X_U = 7.5;

export type PressComparisonMode = 'total' | 'prev' | '7d' | '30d';

export interface PressSnapshotRecord {
  dateKey: string; // YYYY-MM-DD (local date)
  recordedAt: string; // ISO timestamp
  deviceKey: string;
  modelCode: HansungModelCode;
  firmwareVersion: string;
  totalPresses: number;
  counts: number[];
}

export interface TopPressedKeyStat {
  keyIndex: number;
  label: string;
  count: number;
  sharePercent: number;
}

export interface PressAnalytics {
  mode: PressComparisonMode;
  baselineDateKey: string | null;
  effectiveCounts: number[];
  totalPresses: number;
  deltaFromBaseline: number | null;
  isResetDetected: boolean;
  maxKeyCount: number;
  topKeys: TopPressedKeyStat[];
  leftHandCount: number;
  rightHandCount: number;
  leftHandPercent: number;
  rightHandPercent: number;
  wearPercent: number;
  snapshotCount: number;
}

export function getLocalDateKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function buildDeviceHistoryKey(
  vid: number | undefined,
  pid: number | undefined,
  modelCode: HansungModelCode
): string {
  const vidHex = (vid ?? 0x0483).toString(16).toUpperCase().padStart(4, '0');
  const pidHex = (pid ?? 0).toString(16).toUpperCase().padStart(4, '0');
  return `${vidHex}:${pidHex}:${modelCode}`;
}

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function normalizeCounts(counts: number[]): number[] {
  const normalized = new Array<number>(GK_MAX_SLOTS).fill(0);
  for (let i = 0; i < Math.min(counts.length, GK_MAX_SLOTS); i++) {
    const v = Number(counts[i]);
    normalized[i] = Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
  }
  return normalized;
}

export function loadPressHistory(deviceKey: string): PressSnapshotRecord[] {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(`${STORAGE_PREFIX}${deviceKey}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is PressSnapshotRecord =>
          Boolean(item) &&
          typeof item.dateKey === 'string' &&
          typeof item.recordedAt === 'string' &&
          Array.isArray(item.counts)
      )
      .map((item) => ({
        ...item,
        counts: normalizeCounts(item.counts),
      }))
      .sort((a, b) => a.dateKey.localeCompare(b.dateKey));
  } catch {
    return [];
  }
}

export function savePressSnapshot(params: {
  deviceKey: string;
  modelCode: HansungModelCode;
  firmwareVersion: string;
  counts: number[];
  layoutKeyCount: number;
  now?: Date;
}): PressSnapshotRecord[] {
  const storage = getStorage();
  const normalized = normalizeCounts(params.counts);
  let totalPresses = 0;
  for (let i = 0; i < Math.min(params.layoutKeyCount, normalized.length); i++) {
    totalPresses += normalized[i];
  }

  const now = params.now ?? new Date();
  const dateKey = getLocalDateKey(now);
  const record: PressSnapshotRecord = {
    dateKey,
    recordedAt: now.toISOString(),
    deviceKey: params.deviceKey,
    modelCode: params.modelCode,
    firmwareVersion: params.firmwareVersion,
    totalPresses,
    counts: normalized,
  };

  const existing = loadPressHistory(params.deviceKey).filter(
    (item) => item.dateKey !== dateKey
  );
  existing.push(record);
  existing.sort((a, b) => a.dateKey.localeCompare(b.dateKey));
  const trimmed = existing.slice(-MAX_RECORDS_PER_DEVICE);

  if (storage) {
    try {
      storage.setItem(`${STORAGE_PREFIX}${params.deviceKey}`, JSON.stringify(trimmed));
    } catch {
      // Ignore storage quota errors gracefully
    }
  }
  return trimmed;
}

export function clearPressHistory(deviceKey: string): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(`${STORAGE_PREFIX}${deviceKey}`);
  } catch {
    // Ignore storage errors
  }
}

export function findBaselineSnapshot(
  history: PressSnapshotRecord[],
  mode: PressComparisonMode,
  now: Date = new Date()
): PressSnapshotRecord | null {
  if (mode === 'total' || history.length === 0) return null;

  const todayKey = getLocalDateKey(now);
  const priorRecords = history.filter((r) => r.dateKey < todayKey);
  if (priorRecords.length === 0) {
    return history.length > 1 ? history[history.length - 2] : null;
  }

  if (mode === 'prev') {
    return priorRecords[priorRecords.length - 1];
  }

  const daysAgo = mode === '7d' ? 7 : 30;
  const targetDate = new Date(now);
  targetDate.setDate(targetDate.getDate() - daysAgo);
  const targetKey = getLocalDateKey(targetDate);

  // Pick the record closest to targetKey (preferring <= targetKey, fallback earliest prior)
  let candidate: PressSnapshotRecord | null = null;
  for (const rec of priorRecords) {
    if (rec.dateKey <= targetKey) {
      candidate = rec;
    } else {
      break;
    }
  }
  return candidate ?? priorRecords[0];
}

export function computePressAnalytics(params: {
  counts: number[] | null;
  layout: KeyboardLayoutDef;
  macLabels: boolean;
  baseline: PressSnapshotRecord | null;
  mode: PressComparisonMode;
  snapshotCount: number;
}): PressAnalytics | null {
  const { counts, layout, macLabels, baseline, mode, snapshotCount } = params;
  if (!counts) return null;

  const effectiveCounts = new Array<number>(GK_MAX_SLOTS).fill(0);
  let totalRaw = 0;
  let totalEffective = 0;
  let maxKeyCount = 0;
  let maxRawKeyCount = 0;
  let leftHandCount = 0;
  let rightHandCount = 0;
  let resetDropKeys = 0;

  const keyStats: TopPressedKeyStat[] = [];

  for (const key of layout.keys) {
    const idx = key.keyIndex - 1;
    const rawVal = Math.max(0, counts[idx] ?? 0);
    totalRaw += rawVal;
    if (rawVal > maxRawKeyCount) maxRawKeyCount = rawVal;

    let displayVal = rawVal;
    if (mode !== 'total' && baseline) {
      const baseVal = Math.max(0, baseline.counts[idx] ?? 0);
      if (rawVal < baseVal) {
        resetDropKeys++;
        displayVal = rawVal;
      } else {
        displayVal = rawVal - baseVal;
      }
    }

    effectiveCounts[idx] = displayVal;
    totalEffective += displayVal;
    if (displayVal > maxKeyCount) maxKeyCount = displayVal;

    const centerX = key.x + key.w / 2;
    if (centerX < ALPHA_SPLIT_X_U) {
      leftHandCount += displayVal;
    } else {
      rightHandCount += displayVal;
    }

    const hwInfo = getHWKeyInfo(key.defaultTop);
    keyStats.push({
      keyIndex: key.keyIndex,
      label: macLabels ? hwInfo.macLabel : hwInfo.winLabel,
      count: displayVal,
      sharePercent: 0,
    });
  }

  const isResetDetected = mode !== 'total' && baseline !== null && resetDropKeys >= 5;
  const handTotal = leftHandCount + rightHandCount;
  const leftHandPercent = handTotal > 0 ? Math.round((leftHandCount / handTotal) * 100) : 50;
  const rightHandPercent = handTotal > 0 ? 100 - leftHandPercent : 50;

  const topKeys = keyStats
    .filter((k) => k.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 5)
    .map((k) => ({
      ...k,
      sharePercent: totalEffective > 0 ? (k.count / totalEffective) * 100 : 0,
    }));

  const deltaFromBaseline =
    baseline && !isResetDetected ? Math.max(0, totalRaw - baseline.totalPresses) : null;

  const wearPercent = (maxRawKeyCount / SWITCH_LIFETIME_PRESSES) * 100;

  return {
    mode,
    baselineDateKey: baseline?.dateKey ?? null,
    effectiveCounts,
    totalPresses: totalEffective,
    deltaFromBaseline,
    isResetDetected,
    maxKeyCount,
    topKeys,
    leftHandCount,
    rightHandCount,
    leftHandPercent,
    rightHandPercent,
    wearPercent,
    snapshotCount,
  };
}
