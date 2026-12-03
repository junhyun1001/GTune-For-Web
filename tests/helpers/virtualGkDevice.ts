import { bindingKey, ParsedKeyBinding, RGBColor } from '../../src/hid/gkProtocol';
import {
  GK_CONFIG_USAGE,
  GK_CONFIG_USAGE_PAGE,
  GK_MAX_SLOTS,
  GK_REPORT_SIZE,
  STMICRO_VENDOR_ID,
} from '../../src/models/deviceRegistry';
import { KeyboardLayoutDef } from '../../src/models/layouts';

export interface VirtualGKDeviceOptions {
  productId?: number;
  productName?: string;
  firmwareVersion?: string;
  layout?: KeyboardLayoutDef;
  initialBindings?: Map<string, ParsedKeyBinding>;
  pressCounts?: number[];
  rgbColors?: RGBColor[];
  customModeEnabled?: boolean;
  dropSlotsOnWriteAttempt?: Map<number, Set<string>>;
  failReleaseCalibration?: boolean;
  failPressCalibration?: boolean;
}

function toBytes(data: BufferSource): Uint8Array {
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data.slice(0));
  }
  return new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
}

function buildSlotPacketsFromBinding(
  layer: 1 | 2,
  keyIndex: number,
  binding: ParsedKeyBinding | undefined,
  factoryDefaultCode: number
): Uint8Array[] {
  const pkt = new Uint8Array(GK_REPORT_SIZE);
  pkt[0] = 0x00;
  pkt[1] = 0xf0;
  pkt[2] = layer;
  pkt[3] = keyIndex;

  if (binding?.mode === 'disabled') {
    pkt[4] = 0x00;
    pkt[5] = 0x00;
    return [pkt];
  }

  if (!binding || binding.mode === 'default') {
    pkt[4] = 0x00;
    if (factoryDefaultCode > 0) {
      pkt[5] = 0x01;
      pkt[6] = factoryDefaultCode & 0xff;
    } else {
      pkt[5] = 0x00;
    }
    return [pkt];
  }

  if (binding.mode === 'single' || binding.mode === 'combo') {
    const codes = binding.hwCodes.filter((c) => c > 0).slice(0, 6);
    pkt[4] = 0x00;
    pkt[5] = codes.length;
    for (let i = 0; i < codes.length; i++) {
      pkt[6 + i] = codes[i] & 0xff;
    }
    return [pkt];
  }

  if (binding.mode === 'emulate') {
    const delay = Math.max(0, Math.min(65535, Math.round(binding.emulateDelayMs ?? 20)));
    const codes = binding.hwCodes.filter((c) => c > 0).slice(0, 6);
    pkt[4] = 0x01;
    pkt[5] = (delay >> 8) & 0xff;
    pkt[6] = delay & 0xff;
    pkt[7] = codes.length;
    for (let i = 0; i < codes.length; i++) {
      pkt[8 + i] = codes[i] & 0xff;
    }
    return [pkt];
  }

  const events = binding.macroEvents ?? [];
  const rawMode =
    binding.macroPlayMode === 'hold' ? 3 : binding.macroPlayMode === 'toggle' ? 4 : 2;
  const repeatCount = Math.max(1, Math.min(255, binding.macroRepeatCount ?? 1));
  const payload = new Uint8Array(events.length * 4);
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    payload[i * 4] = (ev.hwCode & 0x7f) | (ev.isDown ? 0x00 : 0x80);
    payload[i * 4 + 1] = 0x00;
    const d = Math.max(0, Math.min(65535, Math.round(ev.delayMs)));
    payload[i * 4 + 2] = (d >> 8) & 0xff;
    payload[i * 4 + 3] = d & 0xff;
  }

  const totalBytes = payload.length;
  const chunkCount = Math.max(1, Math.ceil(totalBytes / 53));
  const packets: Uint8Array[] = [];
  for (let c = 0; c < chunkCount; c++) {
    const chunk = new Uint8Array(GK_REPORT_SIZE);
    chunk[0] = 0x00;
    chunk[1] = 0xf0;
    chunk[2] = layer;
    chunk[3] = keyIndex;
    chunk[4] = rawMode;
    chunk[5] = repeatCount;
    chunk[6] = 0x01;
    chunk[7] = 0x00;
    chunk[8] = 0x00;
    chunk[9] = (totalBytes >> 8) & 0xff;
    chunk[10] = totalBytes & 0xff;
    chunk.set(payload.subarray(c * 53, Math.min(totalBytes, (c + 1) * 53)), 11);
    packets.push(chunk);
  }
  return packets;
}

export class VirtualGKDevice {
  readonly vendorId = STMICRO_VENDOR_ID;
  readonly productId: number;
  readonly productName: string;
  readonly collections = [
    {
      usagePage: GK_CONFIG_USAGE_PAGE,
      usage: GK_CONFIG_USAGE,
      type: 1,
      children: [],
      inputReports: [],
      outputReports: [],
      featureReports: [],
    },
  ];
  opened = false;

  firmwareVersion: string;
  customModeEnabled: boolean;
  dropSlotsOnWriteAttempt: Map<number, Set<string>>;
  pressCounts: number[];
  rgbColors: RGBColor[];

  readonly sentReports: Uint8Array[] = [];
  writeSessionCount = 0;
  keyInputEnabled = true;
  readonly keyLockHistory: boolean[] = [];
  failReleaseCalibration: boolean;
  failPressCalibration: boolean;

  private factoryDefaultSlots = new Map<string, Uint8Array[]>();
  private flashSlots = new Map<string, Uint8Array[]>();
  private stagingSlots: Map<string, Uint8Array[]> | null = null;
  private listeners = new Set<(event: HIDInputReportEvent) => void>();

  constructor(options: VirtualGKDeviceOptions = {}) {
    this.productId = options.productId ?? 0x502f;
    this.productName = options.productName ?? 'GK888B RGB Virtual';
    this.firmwareVersion = options.firmwareVersion ?? 'GK888B;V1.23;HW2.0';
    this.customModeEnabled = options.customModeEnabled ?? true;
    this.dropSlotsOnWriteAttempt = options.dropSlotsOnWriteAttempt ?? new Map();
    this.failReleaseCalibration = options.failReleaseCalibration ?? false;
    this.failPressCalibration = options.failPressCalibration ?? false;
    this.pressCounts =
      options.pressCounts ?? Array.from({ length: GK_MAX_SLOTS }, (_, i) => (i + 1) * 10);
    this.rgbColors =
      options.rgbColors ??
      Array.from({ length: GK_MAX_SLOTS }, (_, i) => ({
        r: (i * 3) % 256,
        g: (i * 5) % 256,
        b: (i * 7) % 256,
      }));

    if (options.layout) {
      for (const layer of [1, 2] as const) {
        for (const key of options.layout.keys) {
          const slot = bindingKey(layer, key.keyIndex);
          const custom = options.initialBindings?.get(slot);
          const defCode = layer === 1 ? key.defaultTop : key.defaultFn;
          this.factoryDefaultSlots.set(
            slot,
            buildSlotPacketsFromBinding(layer, key.keyIndex, undefined, defCode)
          );
          this.flashSlots.set(
            slot,
            buildSlotPacketsFromBinding(layer, key.keyIndex, custom, defCode)
          );
        }
      }
    } else if (options.initialBindings) {
      for (const [slot, binding] of options.initialBindings.entries()) {
        this.flashSlots.set(
          slot,
          buildSlotPacketsFromBinding(binding.layer, binding.keyIndex, binding, 0)
        );
      }
    }
  }

  async open(): Promise<void> {
    this.opened = true;
  }

  async close(): Promise<void> {
    this.opened = false;
  }

  async forget(): Promise<void> {
    this.opened = false;
  }

  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    if (type !== 'inputreport') return;
    if (typeof listener === 'function') {
      this.listeners.add(listener as (event: HIDInputReportEvent) => void);
    }
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    if (type !== 'inputreport') return;
    if (typeof listener === 'function') {
      this.listeners.delete(listener as (event: HIDInputReportEvent) => void);
    }
  }

  private emitInputReport(payload: Uint8Array, reportId = 0x00): void {
    const copy = new Uint8Array(GK_REPORT_SIZE);
    copy.set(payload.subarray(0, GK_REPORT_SIZE));
    const event = {
      device: this as unknown as HIDDevice,
      reportId,
      data: new DataView(copy.buffer),
    } as HIDInputReportEvent;

    queueMicrotask(() => {
      for (const listener of this.listeners) {
        listener(event);
      }
    });
  }

  async sendReport(_reportId: number, data: BufferSource): Promise<void> {
    if (!this.opened) {
      throw new Error('Device is not opened');
    }
    const pkt = new Uint8Array(GK_REPORT_SIZE);
    pkt.set(toBytes(data).subarray(0, GK_REPORT_SIZE));
    this.sentReports.push(pkt);

    const cmd = pkt[1];

    if (cmd === 0xf9) {
      const resp = new Uint8Array(GK_REPORT_SIZE);
      resp[0] = 0x00;
      resp[1] = 0xf9;
      for (let i = 0; i < this.firmwareVersion.length && i + 2 < GK_REPORT_SIZE; i++) {
        resp[2 + i] = this.firmwareVersion.charCodeAt(i) & 0x7f;
      }
      this.emitInputReport(resp);
      return;
    }

    if (cmd === 0xf2) {
      const sourceSlots =
        !this.customModeEnabled && this.factoryDefaultSlots.size > 0
          ? this.factoryDefaultSlots
          : this.flashSlots;
      const entries = Array.from(sourceSlots.entries()).sort(([a], [b]) => {
        const [la, ka] = a.split(':').map(Number);
        const [lb, kb] = b.split(':').map(Number);
        return la !== lb ? la - lb : ka - kb;
      });
      for (const [, pkts] of entries) {
        for (const slotPkt of pkts) {
          this.emitInputReport(slotPkt);
        }
      }
      const endPkt = new Uint8Array(GK_REPORT_SIZE);
      endPkt[0] = 0x00;
      endPkt[1] = 0xf6;
      this.emitInputReport(endPkt);
      return;
    }

    if (cmd === 0xe3) {
      const raw = new Uint8Array(GK_MAX_SLOTS * 4);
      const view = new DataView(raw.buffer);
      for (let i = 0; i < GK_MAX_SLOTS; i++) {
        view.setUint32(i * 4, this.pressCounts[i] ?? 0, true);
      }
      for (let offset = 0; offset < raw.length; offset += 61) {
        const len = Math.min(61, raw.length - offset);
        const chunk = new Uint8Array(GK_REPORT_SIZE);
        chunk[0] = 0x00;
        chunk[1] = 0xe3;
        chunk[2] = len;
        chunk.set(raw.subarray(offset, offset + len), 3);
        this.emitInputReport(chunk);
      }
      const endPkt = new Uint8Array(GK_REPORT_SIZE);
      endPkt[0] = 0x00;
      endPkt[1] = 0xe6;
      this.emitInputReport(endPkt);
      return;
    }

    if (cmd === 0xe2) {
      const raw = new Uint8Array(GK_MAX_SLOTS * 3);
      for (let i = 0; i < GK_MAX_SLOTS; i++) {
        const c = this.rgbColors[i] ?? { r: 0, g: 0, b: 0 };
        raw[i * 3] = c.r;
        raw[i * 3 + 1] = c.g;
        raw[i * 3 + 2] = c.b;
      }
      for (let offset = 0; offset < raw.length; offset += 61) {
        const len = Math.min(61, raw.length - offset);
        const chunk = new Uint8Array(GK_REPORT_SIZE);
        chunk[0] = 0x00;
        chunk[1] = 0xe0;
        chunk[2] = len;
        chunk.set(raw.subarray(offset, offset + len), 3);
        this.emitInputReport(chunk);
      }
      const endPkt = new Uint8Array(GK_REPORT_SIZE);
      endPkt[0] = 0x00;
      endPkt[1] = 0xe6;
      this.emitInputReport(endPkt);
      return;
    }

    if (cmd === 0xf1) {
      this.writeSessionCount += 1;
      this.stagingSlots = new Map();
      return;
    }

    if (cmd === 0xf0 && this.stagingSlots) {
      const layer = pkt[2] as 1 | 2;
      const keyIndex = pkt[3];
      const slot = bindingKey(layer, keyIndex);
      const dropped = this.dropSlotsOnWriteAttempt.get(this.writeSessionCount);
      if (dropped?.has(slot)) {
        return;
      }
      const existing = this.stagingSlots.get(slot);
      if (existing) {
        existing.push(pkt);
      } else {
        this.stagingSlots.set(slot, [pkt]);
      }
      return;
    }

    if (cmd === 0xf6 && this.stagingSlots) {
      for (const [slot, pkts] of this.stagingSlots.entries()) {
        this.flashSlots.set(slot, pkts);
      }
      this.stagingSlots = null;
      return;
    }

    if (cmd === 0xd9) {
      this.keyInputEnabled = pkt[2] !== 0x00;
      this.keyLockHistory.push(this.keyInputEnabled);
      return;
    }

    if (cmd === 0xdb) {
      if (!this.failReleaseCalibration) {
        const ack = new Uint8Array(GK_REPORT_SIZE);
        ack[0] = 0x00;
        ack[1] = 0xda;
        this.emitInputReport(ack);
      }
      return;
    }

    if (cmd === 0xdd) {
      if (!this.failPressCalibration) {
        const ack = new Uint8Array(GK_REPORT_SIZE);
        ack[0] = 0x00;
        ack[1] = 0xde;
        this.emitInputReport(ack);
      }
    }
  }

  asHIDDevice(): HIDDevice {
    return this as unknown as HIDDevice;
  }
}

export interface InstalledMockHid {
  triggerDisconnect: () => void;
  restore: () => void;
}

export function installMockNavigatorHid(
  device: VirtualGKDevice | null,
  options: { authorized?: boolean } = {}
): InstalledMockHid {
  const originalDescriptor = Object.getOwnPropertyDescriptor(navigator, 'hid');
  const disconnectListeners = new Set<(ev: HIDConnectionEvent) => void>();

  if (device === null) {
    // Simulate unsupported browser (no 'hid' property on navigator)
    const protoDescriptor = Object.getOwnPropertyDescriptor(Navigator.prototype, 'hid');
    if (originalDescriptor) {
      delete (navigator as unknown as Record<string, unknown>).hid;
    }
    if (protoDescriptor) {
      delete (Navigator.prototype as unknown as Record<string, unknown>).hid;
    }
    return {
      triggerDisconnect: () => {},
      restore: () => {
        if (originalDescriptor) {
          Object.defineProperty(navigator, 'hid', originalDescriptor);
        }
        if (protoDescriptor) {
          Object.defineProperty(Navigator.prototype, 'hid', protoDescriptor);
        }
      },
    };
  }

  const hidDevice = device.asHIDDevice();
  const mockHid = {
    requestDevice: async () => [hidDevice],
    getDevices: async () => (options.authorized ? [hidDevice] : []),
    addEventListener: (type: string, cb: EventListenerOrEventListenerObject) => {
      if (type === 'disconnect' && typeof cb === 'function') {
        disconnectListeners.add(cb as (ev: HIDConnectionEvent) => void);
      }
    },
    removeEventListener: (type: string, cb: EventListenerOrEventListenerObject) => {
      if (type === 'disconnect' && typeof cb === 'function') {
        disconnectListeners.delete(cb as (ev: HIDConnectionEvent) => void);
      }
    },
  };

  Object.defineProperty(navigator, 'hid', {
    configurable: true,
    value: mockHid,
  });

  return {
    triggerDisconnect: () => {
      const ev = { device: hidDevice } as HIDConnectionEvent;
      for (const listener of disconnectListeners) {
        listener(ev);
      }
    },
    restore: () => {
      if (originalDescriptor) {
        Object.defineProperty(navigator, 'hid', originalDescriptor);
      } else {
        delete (navigator as unknown as Record<string, unknown>).hid;
      }
    },
  };
}
