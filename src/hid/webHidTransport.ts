import {
  GK_CONFIG_USAGE,
  GK_CONFIG_USAGE_PAGE,
  GK_REPORT_SIZE,
  STMICRO_VENDOR_ID,
} from '../models/deviceRegistry';

export interface PacketLogEntry {
  id: number;
  timestamp: string;
  direction: 'TX' | 'RX' | 'INFO';
  summary: string;
  hex: string;
}

export type PacketLogger = (entry: Omit<PacketLogEntry, 'id' | 'timestamp'>) => void;

function toHex(bytes: Uint8Array, limit = 24): string {
  const slice = bytes.subarray(0, limit);
  const body = Array.from(slice, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
  return bytes.length > limit ? `${body} … (${bytes.length}B)` : `${body} (${bytes.length}B)`;
}

export class WebHidTransport {
  private device: HIDDevice | null = null;
  private rxQueue: Uint8Array[] = [];
  private waiters: Array<{
    resolve: (pkt: Uint8Array) => void;
    reject: (err: Error) => void;
    timer: number;
  }> = [];
  private logger?: PacketLogger;

  constructor(logger?: PacketLogger) {
    this.logger = logger;
  }

  private handleInputReport = (event: HIDInputReportEvent): void => {
    const raw = new Uint8Array(
      event.data.buffer,
      event.data.byteOffset,
      event.data.byteLength
    );
    const copy = new Uint8Array(GK_REPORT_SIZE);
    copy.set(raw.subarray(0, GK_REPORT_SIZE));
    this.logger?.({
      direction: 'RX',
      summary: `InputReport (id=0x${event.reportId.toString(16).padStart(2, '0')})`,
      hex: toHex(copy),
    });

    const waiter = this.waiters.shift();
    if (waiter) {
      window.clearTimeout(waiter.timer);
      waiter.resolve(copy);
    } else {
      this.rxQueue.push(copy);
    }
  };

  static isSupported(): boolean {
    return typeof navigator !== 'undefined' && 'hid' in navigator;
  }

  get currentDevice(): HIDDevice | null {
    return this.device;
  }

  async requestAndOpen(): Promise<HIDDevice> {
    if (!WebHidTransport.isSupported()) {
      throw new Error(
        '현재 브라우저는 WebHID를 지원하지 않습니다. Chrome, Edge, Arc, Brave 브라우저로 접속해 주세요.'
      );
    }

    const devices = await navigator.hid.requestDevice({
      filters: [
        {
          vendorId: STMICRO_VENDOR_ID,
          usagePage: GK_CONFIG_USAGE_PAGE,
          usage: GK_CONFIG_USAGE,
        },
      ],
    });

    if (devices.length === 0) {
      throw new Error(
        '선택된 키보드가 없습니다. USB 유선 모드로 연결되어 있는지 확인해 주세요.'
      );
    }

    const target = devices[0];
    await this.openDevice(target);
    return target;
  }

  async tryReconnectAuthorized(): Promise<HIDDevice | null> {
    if (!WebHidTransport.isSupported()) return null;
    const devices = await navigator.hid.getDevices();
    const match = devices.find(
      (d) =>
        d.vendorId === STMICRO_VENDOR_ID &&
        d.collections.some(
          (c) => c.usagePage === GK_CONFIG_USAGE_PAGE && c.usage === GK_CONFIG_USAGE
        )
    );
    if (!match) return null;
    await this.openDevice(match);
    return match;
  }

  async openDevice(target: HIDDevice): Promise<void> {
    if (this.device && this.device !== target) {
      await this.close();
    }
    if (!target.opened) {
      await target.open();
    }
    target.removeEventListener('inputreport', this.handleInputReport);
    target.addEventListener('inputreport', this.handleInputReport);
    this.device = target;
    this.clearQueues();
    this.logger?.({
      direction: 'INFO',
      summary: `연결 완료: ${target.productName || 'GK Keyboard'} (VID 0x${target.vendorId.toString(16).padStart(4, '0')}, PID 0x${target.productId.toString(16).padStart(4, '0')})`,
      hex: `UsagePage=0x008C Usage=0x0001`,
    });
  }

  clearQueues(): void {
    this.rxQueue = [];
    while (this.waiters.length > 0) {
      const w = this.waiters.shift()!;
      window.clearTimeout(w.timer);
      w.reject(new Error('전송 큐가 초기화되었습니다.'));
    }
  }

  async sendPacket64(payload: Uint8Array, label = 'OutputReport'): Promise<void> {
    if (!this.device || !this.device.opened) {
      throw new Error('키보드가 연결되어 있지 않습니다.');
    }
    const buf = new Uint8Array(GK_REPORT_SIZE);
    buf.set(payload.subarray(0, GK_REPORT_SIZE));
    this.logger?.({
      direction: 'TX',
      summary: label,
      hex: toHex(buf),
    });
    await this.device.sendReport(0x00, buf);
  }

  receivePacket64(timeoutMs = 1500): Promise<Uint8Array> {
    if (this.rxQueue.length > 0) {
      return Promise.resolve(this.rxQueue.shift()!);
    }
    return new Promise<Uint8Array>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timer === timer);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error(`키보드 응답 대기 시간 초과 (${timeoutMs}ms)`));
      }, timeoutMs);
      this.waiters.push({ resolve, reject, timer });
    });
  }

  async close(): Promise<void> {
    this.clearQueues();
    if (this.device) {
      this.device.removeEventListener('inputreport', this.handleInputReport);
      if (this.device.opened) {
        await this.device.close();
      }
      this.device = null;
    }
  }
}
