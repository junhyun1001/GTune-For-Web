export type LayoutKind = '68' | '82' | '87' | '108';

export type HansungModelCode =
  | 'GK868B'
  | 'GK888B'
  | 'GK893B'
  | 'GK898B'
  | 'GK998B';

export interface GKDeviceSpec {
  pid: number;
  deviceType: number;
  modelCode: HansungModelCode;
  displayName: string;
  layoutKind: LayoutKind;
  keyCount: number;
  supportsRgb: boolean;
}

export const STMICRO_VENDOR_ID = 0x0483;
export const GK_CONFIG_USAGE_PAGE = 0x008c;
export const GK_CONFIG_USAGE = 0x0001;
export const GK_REPORT_SIZE = 64;
export const GK_MAX_SLOTS = 108;

export const GK_DEVICE_SPECS: readonly GKDeviceSpec[] = [
  // DT 1..4: 82-key 75% Minicoup (GK888B)
  { pid: 0x502f, deviceType: 1, modelCode: 'GK888B', displayName: 'GK888B RGB (82키 75%)', layoutKind: '82', keyCount: 82, supportsRgb: true },
  { pid: 0x512f, deviceType: 2, modelCode: 'GK888B', displayName: 'GK888B (82키 75%)', layoutKind: '82', keyCount: 82, supportsRgb: false },
  { pid: 0x522f, deviceType: 3, modelCode: 'GK888B', displayName: 'GK888B Non-RGB Rev.B (82키 75%)', layoutKind: '82', keyCount: 82, supportsRgb: false },
  { pid: 0x532f, deviceType: 4, modelCode: 'GK888B', displayName: 'GK888B RGB Rev.B (82키 75%)', layoutKind: '82', keyCount: 82, supportsRgb: true },

  // DT 11..15: 108-key Fullsize (GK898B / GK998B)
  { pid: 0x5030, deviceType: 11, modelCode: 'GK898B', displayName: 'GK898B / GK998B RGB (108키 풀배열)', layoutKind: '108', keyCount: 108, supportsRgb: true },
  { pid: 0x5130, deviceType: 12, modelCode: 'GK898B', displayName: 'GK898B (108키 풀배열)', layoutKind: '108', keyCount: 108, supportsRgb: false },
  { pid: 0x5230, deviceType: 13, modelCode: 'GK898B', displayName: 'GK898B Office (108키 풀배열)', layoutKind: '108', keyCount: 108, supportsRgb: false },
  { pid: 0x5330, deviceType: 14, modelCode: 'GK998B', displayName: 'GK998B RGB 방수/Pro (108키 풀배열)', layoutKind: '108', keyCount: 108, supportsRgb: true },
  { pid: 0x5430, deviceType: 15, modelCode: 'GK998B', displayName: 'GK998B 방수/Pro (108키 풀배열)', layoutKind: '108', keyCount: 108, supportsRgb: false },

  // DT 21..26: 87-key Tenkeyless (GK893B)
  { pid: 0x5031, deviceType: 21, modelCode: 'GK893B', displayName: 'GK893B RGB (87키 텐키리스)', layoutKind: '87', keyCount: 87, supportsRgb: true },
  { pid: 0x5131, deviceType: 22, modelCode: 'GK893B', displayName: 'GK893B (87키 텐키리스)', layoutKind: '87', keyCount: 87, supportsRgb: false },
  { pid: 0x5231, deviceType: 23, modelCode: 'GK893B', displayName: 'GK893B Office (87키 텐키리스)', layoutKind: '87', keyCount: 87, supportsRgb: false },
  { pid: 0x5331, deviceType: 24, modelCode: 'GK893B', displayName: 'GK893B RGB Rev.B (87키 텐키리스)', layoutKind: '87', keyCount: 87, supportsRgb: true },
  { pid: 0x5431, deviceType: 25, modelCode: 'GK893B', displayName: 'GK893B V2 (87키 텐키리스)', layoutKind: '87', keyCount: 87, supportsRgb: false },
  { pid: 0x5531, deviceType: 26, modelCode: 'GK893B', displayName: 'GK893B V2 Pro (87키 텐키리스)', layoutKind: '87', keyCount: 87, supportsRgb: false },

  // DT 31..34: 68-key Mini (GK868B)
  { pid: 0x5032, deviceType: 31, modelCode: 'GK868B', displayName: 'GK868B RGB (68키 미니)', layoutKind: '68', keyCount: 68, supportsRgb: true },
  { pid: 0x5132, deviceType: 32, modelCode: 'GK868B', displayName: 'GK868B (68키 미니)', layoutKind: '68', keyCount: 68, supportsRgb: false },
  { pid: 0x5232, deviceType: 33, modelCode: 'GK868B', displayName: 'GK868B Office (68키 미니)', layoutKind: '68', keyCount: 68, supportsRgb: false },
  { pid: 0x5332, deviceType: 34, modelCode: 'GK868B', displayName: 'GK868B RGB Rev.B (68키 미니)', layoutKind: '68', keyCount: 68, supportsRgb: true },
];

export interface ModelPreviewPreset {
  modelCode: HansungModelCode;
  title: string;
  subtitle: string;
  defaultDeviceType: number;
  defaultPid: number;
  layoutKind: LayoutKind;
}

export const MODEL_PREVIEW_PRESETS: readonly ModelPreviewPreset[] = [
  { modelCode: 'GK888B', title: 'GK888B', subtitle: '82키 75% 미니배열', defaultDeviceType: 2, defaultPid: 0x512f, layoutKind: '82' },
  { modelCode: 'GK893B', title: 'GK893B', subtitle: '87키 텐키리스', defaultDeviceType: 22, defaultPid: 0x5131, layoutKind: '87' },
  { modelCode: 'GK868B', title: 'GK868B', subtitle: '68키 68% 미니배열', defaultDeviceType: 32, defaultPid: 0x5132, layoutKind: '68' },
  { modelCode: 'GK898B', title: 'GK898B', subtitle: '108키 풀배열', defaultDeviceType: 12, defaultPid: 0x5130, layoutKind: '108' },
  { modelCode: 'GK998B', title: 'GK998B', subtitle: '108키 방수/Pro 풀배열', defaultDeviceType: 14, defaultPid: 0x5330, layoutKind: '108' },
];

export interface CustomModeHint {
  shortcut: string;
  action: string;
  fullInstruction: string;
}

export const MODEL_CUSTOM_MODE_HINTS: Record<HansungModelCode, CustomModeHint> = {
  GK868B: {
    shortcut: 'Fn + Insert',
    action: '를 2초간 눌러',
    fullInstruction: 'Fn + Insert를 2초간 눌러',
  },
  GK888B: {
    shortcut: 'Fn + Delete',
    action: '를 2초간 눌러',
    fullInstruction: 'Fn + Delete를 2초간 눌러',
  },
  GK893B: {
    shortcut: 'Fn + Pause(Ⓜ)',
    action: '를 한 번 눌러',
    fullInstruction: 'Fn + Pause(Ⓜ)를 한 번 눌러',
  },
  GK898B: {
    shortcut: 'Fn + Ⓜ(사용자 모드)',
    action: '를 한 번 눌러',
    fullInstruction: 'Fn + Ⓜ(사용자 모드)를 한 번 눌러',
  },
  GK998B: {
    shortcut: 'Fn + Cal(Ⓜ)',
    action: '를 한 번 눌러',
    fullInstruction: 'Fn + Cal(Ⓜ)를 한 번 눌러',
  },
};

export function getCustomModeHint(modelCode: HansungModelCode): CustomModeHint {
  return MODEL_CUSTOM_MODE_HINTS[modelCode];
}

export function findDeviceSpecByPid(pid: number): GKDeviceSpec | undefined {
  return GK_DEVICE_SPECS.find((spec) => spec.pid === pid);
}

export function findDeviceSpecByType(deviceType: number): GKDeviceSpec | undefined {
  return GK_DEVICE_SPECS.find((spec) => spec.deviceType === deviceType);
}
