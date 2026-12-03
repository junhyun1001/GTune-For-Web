import { GK_MAX_SLOTS, GK_REPORT_SIZE } from '../models/deviceRegistry';
import { KeyboardLayoutDef } from '../models/layouts';
import { WebHidTransport } from './webHidTransport';

export type KeyBindMode = 'default' | 'disabled' | 'single' | 'combo' | 'emulate' | 'macro';

export interface ParsedKeyBinding {
  layer: 1 | 2; // 1 = TopLayer, 2 = FnLayer
  keyIndex: number; // 1..108
  mode: KeyBindMode;
  hwCodes: number[];
  emulateDelayMs?: number;
  macroPlayMode?: 'times' | 'hold' | 'toggle';
  macroRepeatCount?: number;
  macroEvents?: Array<{ hwCode: number; isDown: boolean; delayMs: number }>;
}

export interface RGBColor {
  r: number;
  g: number;
  b: number;
}

export interface WriteTimingOptions {
  startDelayMs?: number;
  packetDelayMs?: number;
  commitDelayMs?: number;
}

export interface KeyboardReadoutSnapshot {
  firmwareVersion: string;
  bindings: Map<string, ParsedKeyBinding>; // key: `${layer}:${keyIndex}`
  pressCounts: number[]; // length 108 (index 0 -> keyIndex 1)
  rgbColors: RGBColor[] | null; // length 108 if supported
}

export function bindingKey(layer: 1 | 2, keyIndex: number): string {
  return `${layer}:${keyIndex}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function serializeBindingPackets(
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

  // Preserve existing macro bindings without data loss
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
    const chunkPkt = new Uint8Array(GK_REPORT_SIZE);
    chunkPkt[0] = 0x00;
    chunkPkt[1] = 0xf0;
    chunkPkt[2] = layer;
    chunkPkt[3] = keyIndex;
    chunkPkt[4] = rawMode;
    chunkPkt[5] = repeatCount;
    chunkPkt[6] = 0x01;
    chunkPkt[7] = 0x00;
    chunkPkt[8] = 0x00;
    chunkPkt[9] = (totalBytes >> 8) & 0xff;
    chunkPkt[10] = totalBytes & 0xff;
    const slice = payload.subarray(c * 53, Math.min(totalBytes, (c + 1) * 53));
    chunkPkt.set(slice, 11);
    packets.push(chunkPkt);
  }
  return packets;
}

/**
 * GTune GK TunerHWI.dll HID 프로토콜 구현체 (읽기 + 0xF1/0xF0/0xF6 키 매핑 쓰기)
 * Win32 WriteFile 65B 버퍼 [0x00(ReportID), b0..b63] -> WebHID sendReport(0x00, Uint8Array(64)[b0..b63])
 */
export class GKProtocolClient {
  constructor(private readonly transport: WebHidTransport) {}

  /** 0xF9: ReadKeyboardVersion */
  async readFirmwareVersion(): Promise<string> {
    this.transport.clearQueues();
    const cmd = new Uint8Array(GK_REPORT_SIZE);
    cmd[0] = 0x00;
    cmd[1] = 0xf9;
    await this.transport.sendPacket64(cmd, '0xF9 펌웨어 버전 조회');

    const resp = await this.transport.receivePacket64(1500);
    // HWI.dll 0x10002530: [ebp-0x86] = resp[2..] (or resp[1..] if shifted) ASCII string
    const startOffset = resp[1] === 0xf9 || resp[0] === 0x00 ? 2 : 1;
    const chars: number[] = [];
    for (let i = startOffset; i < resp.length; i++) {
      const b = resp[i];
      if (b === 0) break;
      if (b >= 0x20 && b <= 0x7e) {
        chars.push(b);
      }
    }
    return chars.length > 0 ? String.fromCharCode(...chars).trim() : '알 수 없음 (응답 수신됨)';
  }

  /** 0xF2: readKeyDefinationFromDev */
  async readKeyDefinitions(): Promise<Map<string, ParsedKeyBinding>> {
    this.transport.clearQueues();
    const cmd = new Uint8Array(GK_REPORT_SIZE);
    cmd[0] = 0x00;
    cmd[1] = 0xf2;
    await this.transport.sendPacket64(cmd, '0xF2 전체 키 매핑 읽기');

    const map = new Map<string, ParsedKeyBinding>();
    const maxPackets = 512;

    for (let pktIdx = 0; pktIdx < maxPackets; pktIdx++) {
      const pkt = await this.transport.receivePacket64(2000);
      // HWI.dll 0x10001570: end marker 0xF6
      if (pkt[0] === 0xf6 || pkt[1] === 0xf6) {
        break;
      }
      if (pkt[1] !== 0xf0) {
        continue;
      }

      const rawLayer = pkt[2];
      const keyIndex = pkt[3];
      const rawMode = pkt[4];
      if ((rawLayer !== 1 && rawLayer !== 2) || keyIndex < 1 || keyIndex > GK_MAX_SLOTS) {
        continue;
      }

      if (rawMode === 0) {
        const count = pkt[5];
        const hwCodes = Array.from(pkt.subarray(6, 6 + Math.min(count, 58)));
        const mode: KeyBindMode =
          count === 0 ? 'disabled' : count === 1 ? 'single' : 'combo';
        map.set(bindingKey(rawLayer, keyIndex), {
          layer: rawLayer,
          keyIndex,
          mode,
          hwCodes,
        });
      } else if (rawMode === 1) {
        const emulateDelayMs = (pkt[5] << 8) | pkt[6];
        const count = pkt[7];
        const hwCodes = Array.from(pkt.subarray(8, 8 + Math.min(count, 56)));
        map.set(bindingKey(rawLayer, keyIndex), {
          layer: rawLayer,
          keyIndex,
          mode: 'emulate',
          hwCodes,
          emulateDelayMs,
        });
      } else if (rawMode >= 2 && rawMode <= 4) {
        const repeatCount = pkt[5];
        const hasPerEventDelay = pkt[6] === 1;
        const autoDelay = (pkt[7] << 8) | pkt[8];
        const totalPayloadBytes = (pkt[9] << 8) | pkt[10];

        // HWI.dll 0x10001750: if totalPayloadBytes > 0x35 (53), read extra 64B packets
        const chunks: Uint8Array[] = [pkt];
        if (totalPayloadBytes > 53) {
          const totalPackets = Math.floor((totalPayloadBytes + 52 + 63) / 64);
          for (let c = 1; c < totalPackets; c++) {
            chunks.push(await this.transport.receivePacket64(2000));
          }
        }

        const mergedPayload = new Uint8Array(chunks.length * 53);
        let offset = 0;
        for (const ch of chunks) {
          const slice = ch.subarray(11, 64);
          mergedPayload.set(slice, offset);
          offset += slice.length;
        }

        const macroEvents: Array<{ hwCode: number; isDown: boolean; delayMs: number }> = [];
        if (hasPerEventDelay) {
          for (let pos = 0; pos < totalPayloadBytes; pos += 4) {
            const rawKey = mergedPayload[pos];
            if (!rawKey) break;
            const delayMs =
              pos + 3 < totalPayloadBytes
                ? (mergedPayload[pos + 2] << 8) | mergedPayload[pos + 3]
                : 0;
            macroEvents.push({
              hwCode: rawKey & 0x7f,
              isDown: (rawKey & 0x80) === 0,
              delayMs,
            });
          }
        } else {
          for (let pos = 0; pos < totalPayloadBytes; pos++) {
            const rawKey = mergedPayload[pos];
            if (!rawKey) break;
            macroEvents.push({
              hwCode: rawKey & 0x7f,
              isDown: (rawKey & 0x80) === 0,
              delayMs: autoDelay,
            });
          }
        }

        const macroPlayMode =
          rawMode === 2 ? 'times' : rawMode === 3 ? 'hold' : 'toggle';
        map.set(bindingKey(rawLayer, keyIndex), {
          layer: rawLayer,
          keyIndex,
          mode: 'macro',
          hwCodes: macroEvents.map((e) => e.hwCode),
          macroPlayMode,
          macroRepeatCount: repeatCount,
          macroEvents,
        });
      }
    }

    return map;
  }

  /** 0xE3: getPressCounterFromDev (108 * uint32_le = 432 bytes) */
  async readPressCounters(): Promise<number[]> {
    this.transport.clearQueues();
    const cmd = new Uint8Array(GK_REPORT_SIZE);
    cmd[0] = 0x00;
    cmd[1] = 0xe3;
    await this.transport.sendPacket64(cmd, '0xE3 스위치별 타건 카운터 조회');

    const rawBytes = new Uint8Array(GK_MAX_SLOTS * 4);
    let writeOffset = 0;

    for (let pktIdx = 0; pktIdx < 32; pktIdx++) {
      const pkt = await this.transport.receivePacket64(1500);
      if (pkt[1] === 0xe6 || pkt[0] === 0xe6) {
        break;
      }
      if (pkt[1] === 0xe3) {
        const len = Math.min(pkt[2], 61, rawBytes.length - writeOffset);
        if (len > 0) {
          rawBytes.set(pkt.subarray(3, 3 + len), writeOffset);
          writeOffset += len;
        }
      }
    }

    const view = new DataView(rawBytes.buffer);
    const counts: number[] = [];
    for (let i = 0; i < GK_MAX_SLOTS; i++) {
      counts.push(view.getUint32(i * 4, true));
    }
    return counts;
  }

  /** 0xE2: readKeyLightFromDev (108 * 3 = 324 bytes RGB) */
  async readBacklight(): Promise<RGBColor[]> {
    this.transport.clearQueues();
    const cmd = new Uint8Array(GK_REPORT_SIZE);
    cmd[0] = 0x00;
    cmd[1] = 0xe2;
    await this.transport.sendPacket64(cmd, '0xE2 백라이트 색상 조회');

    const rawBytes = new Uint8Array(GK_MAX_SLOTS * 3);
    let writeOffset = 0;

    for (let pktIdx = 0; pktIdx < 32; pktIdx++) {
      const pkt = await this.transport.receivePacket64(1500);
      if (pkt[1] === 0xe6 || pkt[0] === 0xe6) {
        break;
      }
      if (pkt[1] === 0xe0) {
        const len = Math.min(pkt[2], 61, rawBytes.length - writeOffset);
        if (len > 0) {
          rawBytes.set(pkt.subarray(3, 3 + len), writeOffset);
          writeOffset += len;
        }
      }
    }

    const colors: RGBColor[] = [];
    for (let i = 0; i < GK_MAX_SLOTS; i++) {
      colors.push({
        r: rawBytes[i * 3],
        g: rawBytes[i * 3 + 1],
        b: rawBytes[i * 3 + 2],
      });
    }
    return colors;
  }

  async readAll(supportsRgb: boolean): Promise<KeyboardReadoutSnapshot> {
    const firmwareVersion = await this.readFirmwareVersion();
    const bindings = await this.readKeyDefinitions();
    const pressCounts = await this.readPressCounters();
    let rgbColors: RGBColor[] | null = null;
    if (supportsRgb) {
      try {
        rgbColors = await this.readBacklight();
      } catch {
        rgbColors = null;
      }
    }
    return { firmwareVersion, bindings, pressCounts, rgbColors };
  }

  /**
   * 0xF1 -> 0xF0 (layer 1..2, keyIndex 1..keyCount) -> 0xF6 (63B fill)
   * writeKeyConfigurationToDev (GTune GK TunerHWI.dll 0x10001860)
   */
  async writeKeyDefinitions(
    bindings: Map<string, ParsedKeyBinding>,
    keyCount: number,
    layout: KeyboardLayoutDef,
    onProgress?: (done: number, total: number) => void,
    timing?: WriteTimingOptions
  ): Promise<void> {
    this.transport.clearQueues();
    const clampedCount = Math.max(1, Math.min(GK_MAX_SLOTS, keyCount));
    const totalSlots = clampedCount * 2;
    let doneSlots = 0;

    const startDelayMs = timing?.startDelayMs ?? 250;
    const packetDelayMs = timing?.packetDelayMs ?? 20;
    const commitDelayMs = timing?.commitDelayMs ?? 1200;

    const defaultByIndex = new Map<number, { top: number; fn: number }>();
    for (const k of layout.keys) {
      defaultByIndex.set(k.keyIndex, { top: k.defaultTop, fn: k.defaultFn });
    }

    // 1. Start write session (0xF1) — wait for MCU flash sector prepare/erase
    const startCmd = new Uint8Array(GK_REPORT_SIZE);
    startCmd[0] = 0x00;
    startCmd[1] = 0xf1;
    await this.transport.sendPacket64(startCmd, '0xF1 키 매핑 쓰기 시작');
    await sleep(startDelayMs);

    // 2. Write every slot for TopLayer(1) and FnLayer(2)
    for (const layer of [1, 2] as const) {
      for (let keyIndex = 1; keyIndex <= clampedCount; keyIndex++) {
        const binding = bindings.get(bindingKey(layer, keyIndex));
        const def = defaultByIndex.get(keyIndex);
        const factoryDefaultCode = layer === 1 ? def?.top ?? 0 : def?.fn ?? 0;
        const packets = serializeBindingPackets(layer, keyIndex, binding, factoryDefaultCode);
        for (const pkt of packets) {
          await this.transport.sendPacket64(
            pkt,
            `0xF0 L${layer} Key#${keyIndex} (${binding?.mode ?? 'default'})`
          );
          await sleep(packetDelayMs);
        }
        doneSlots++;
        onProgress?.(doneSlots, totalSlots);
      }
    }

    // 3. Commit to MCU flash (0xF6 filled across bytes 1..63) + match GTune.exe Sleep(1000)
    const endCmd = new Uint8Array(GK_REPORT_SIZE);
    endCmd[0] = 0x00;
    endCmd.fill(0xf6, 1, GK_REPORT_SIZE);
    await this.transport.sendPacket64(endCmd, '0xF6 플래시 저장 커밋');
    await sleep(commitDelayMs);
  }

  /** 0xD9: 키보드 일반 키 입력 잠금(false -> 0x00) / 잠금 해제(true -> 0x01) */
  async setKeyInputEnabled(enabled: boolean): Promise<void> {
    const cmd = new Uint8Array(GK_REPORT_SIZE);
    cmd[0] = 0x00;
    cmd[1] = 0xd9;
    cmd[2] = enabled ? 0x01 : 0x00;
    await this.transport.sendPacket64(
      cmd,
      enabled ? '0xD9 키 입력 잠금 해제' : '0xD9 키 입력 일시 잠금'
    );
    if (enabled) {
      await sleep(50);
    }
  }

  private async waitForCommandAck(expectedByte: number, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(
          `보정 완료 응답(0x${expectedByte.toString(16).toUpperCase()}) 시간 초과 (${Math.round(timeoutMs / 1000)}초)`
        );
      }
      const pkt = await this.transport.receivePacket64(remaining);
      if (pkt[1] === expectedByte || pkt[0] === expectedByte) {
        return;
      }
    }
  }

  /** 0xDB -> 0xDA: 릴리즈 캘리브레이션 (전체 키 무부하 기준점 재보정) */
  async runReleaseCalibration(timeoutMs = 15000): Promise<void> {
    this.transport.clearQueues();
    const cmd = new Uint8Array(GK_REPORT_SIZE);
    cmd[0] = 0x00;
    cmd[1] = 0xdb;
    await this.transport.sendPacket64(cmd, '0xDB 릴리즈 캘리브레이션 시작');
    await this.waitForCommandAck(0xda, timeoutMs);
  }

  /** 0xDD -> 0xDE: 프레스 캘리브레이션 (눌린 키 입력 기준점 재보정) */
  async runPressCalibration(timeoutMs = 15000): Promise<void> {
    this.transport.clearQueues();
    const cmd = new Uint8Array(GK_REPORT_SIZE);
    cmd[0] = 0x00;
    cmd[1] = 0xdd;
    await this.transport.sendPacket64(cmd, '0xDD 프레스 캘리브레이션 시작');
    await this.waitForCommandAck(0xde, timeoutMs);
  }
}
