import { describe, expect, it } from 'vitest';
import { bindingKey, GKProtocolClient, ParsedKeyBinding } from '../src/hid/gkProtocol';
import { WebHidTransport } from '../src/hid/webHidTransport';
import { KEYBOARD_LAYOUTS } from '../src/models/layouts';
import { VirtualGKDevice } from './helpers/virtualGkDevice';

const FAST_TIMING = { startDelayMs: 0, packetDelayMs: 0, commitDelayMs: 0 };

async function createClient(device: VirtualGKDevice): Promise<GKProtocolClient> {
  const transport = new WebHidTransport();
  await transport.openDevice(device.asHIDDevice());
  return new GKProtocolClient(transport);
}

describe('GKProtocolClient — 64B HID packet contract', () => {
  it('reads firmware version (0xF9), press counters (0xE3), and RGB colors (0xE2)', async () => {
    const pressCounts = Array.from({ length: 108 }, (_, i) => i * 1000 + 7);
    const rgbColors = Array.from({ length: 108 }, (_, i) => ({
      r: (i * 2) % 256,
      g: (i * 3 + 10) % 256,
      b: (i * 7 + 20) % 256,
    }));
    const device = new VirtualGKDevice({
      firmwareVersion: 'GK888B;V2.10;HW3.1',
      layout: KEYBOARD_LAYOUTS['82'],
      pressCounts,
      rgbColors,
    });
    const client = await createClient(device);

    const snapshot = await client.readAll(true);

    expect(snapshot.firmwareVersion).toBe('GK888B;V2.10;HW3.1');
    expect(snapshot.pressCounts).toHaveLength(108);
    expect(snapshot.pressCounts[0]).toBe(7);
    expect(snapshot.pressCounts[107]).toBe(107007);
    expect(snapshot.rgbColors).toHaveLength(108);
    expect(snapshot.rgbColors?.[0]).toEqual({ r: 0, g: 10, b: 20 });
    expect(snapshot.rgbColors?.[81]).toEqual(rgbColors[81]);
  });

  it('round-trips single, disabled, combo (up to 6 keys), and emulate bindings with 0xF1/0xF0/0xF6 commit', async () => {
    const layout = KEYBOARD_LAYOUTS['82'];
    const device = new VirtualGKDevice({ layout });
    const client = await createClient(device);

    const draft = new Map<string, ParsedKeyBinding>([
      [bindingKey(1, 1), { layer: 1, keyIndex: 1, mode: 'single', hwCodes: [42] }],
      [bindingKey(1, 2), { layer: 1, keyIndex: 2, mode: 'disabled', hwCodes: [] }],
      [
        bindingKey(1, 3),
        { layer: 1, keyIndex: 3, mode: 'combo', hwCodes: [67, 55, 58, 59, 60, 61] },
      ],
      [
        bindingKey(2, 15),
        { layer: 2, keyIndex: 15, mode: 'emulate', hwCodes: [70, 54], emulateDelayMs: 320 },
      ],
    ]);

    const progressUpdates: Array<[number, number]> = [];
    await client.writeKeyDefinitions(
      draft,
      layout.keys.length,
      layout,
      (done, total) => progressUpdates.push([done, total]),
      FAST_TIMING
    );

    expect(progressUpdates[0]).toEqual([1, 164]);
    expect(progressUpdates[progressUpdates.length - 1]).toEqual([164, 164]);

    // Verify commit packet (0xF6 filled across bytes 1..63)
    const commitPkt = device.sentReports[device.sentReports.length - 1];
    expect(commitPkt[0]).toBe(0x00);
    for (let i = 1; i < 64; i++) {
      expect(commitPkt[i]).toBe(0xf6);
    }

    const readBack = await client.readKeyDefinitions();
    expect(readBack.get(bindingKey(1, 1))).toEqual({
      layer: 1,
      keyIndex: 1,
      mode: 'single',
      hwCodes: [42],
    });
    expect(readBack.get(bindingKey(1, 2))).toEqual({
      layer: 1,
      keyIndex: 2,
      mode: 'disabled',
      hwCodes: [],
    });
    expect(readBack.get(bindingKey(1, 3))).toEqual({
      layer: 1,
      keyIndex: 3,
      mode: 'combo',
      hwCodes: [67, 55, 58, 59, 60, 61],
    });
    expect(readBack.get(bindingKey(2, 15))).toEqual({
      layer: 2,
      keyIndex: 15,
      mode: 'emulate',
      hwCodes: [70, 54],
      emulateDelayMs: 320,
    });
  });

  it('preserves multi-chunk (>53 bytes) macro bindings without data loss when saving other keys', async () => {
    const layout = KEYBOARD_LAYOUTS['68'];
    // 20 events * 4 bytes = 80 bytes (> 53 bytes -> requires 2 64B packets)
    const macroEvents = Array.from({ length: 20 }, (_, i) => ({
      hwCode: 29 + (i % 10),
      isDown: i % 2 === 0,
      delayMs: 15 + i * 5,
    }));
    const macroBinding: ParsedKeyBinding = {
      layer: 2,
      keyIndex: 10,
      mode: 'macro',
      hwCodes: macroEvents.map((e) => e.hwCode),
      macroPlayMode: 'toggle',
      macroRepeatCount: 3,
      macroEvents,
    };

    const initialBindings = new Map<string, ParsedKeyBinding>([
      [bindingKey(2, 10), macroBinding],
    ]);
    const device = new VirtualGKDevice({ layout, initialBindings });
    const client = await createClient(device);

    const before = await client.readKeyDefinitions();
    expect(before.get(bindingKey(2, 10))).toEqual(macroBinding);

    // Edit an unrelated key and save all slots back
    before.set(bindingKey(1, 1), { layer: 1, keyIndex: 1, mode: 'single', hwCodes: [14] });
    await client.writeKeyDefinitions(before, layout.keys.length, layout, undefined, FAST_TIMING);

    const after = await client.readKeyDefinitions();
    expect(after.get(bindingKey(1, 1))).toEqual({
      layer: 1,
      keyIndex: 1,
      mode: 'single',
      hwCodes: [14],
    });
    expect(after.get(bindingKey(2, 10))).toEqual(macroBinding);
  });

  it('sends 0xD9 key input lock (0x00) and unlock (0x01) packets', async () => {
    const device = new VirtualGKDevice({ layout: KEYBOARD_LAYOUTS['82'] });
    const client = await createClient(device);

    await client.setKeyInputEnabled(false);
    expect(device.keyInputEnabled).toBe(false);
    expect(device.sentReports[0][1]).toBe(0xd9);
    expect(device.sentReports[0][2]).toBe(0x00);

    await client.setKeyInputEnabled(true);
    expect(device.keyInputEnabled).toBe(true);
    expect(device.sentReports[1][1]).toBe(0xd9);
    expect(device.sentReports[1][2]).toBe(0x01);
    expect(device.keyLockHistory).toEqual([false, true]);
  });

  it('runs release (0xDB -> 0xDA) and press (0xDD -> 0xDE) calibration handshakes', async () => {
    const device = new VirtualGKDevice({ layout: KEYBOARD_LAYOUTS['82'] });
    const client = await createClient(device);

    await client.runReleaseCalibration(500);
    await client.runPressCalibration(500);

    expect(device.sentReports[0][1]).toBe(0xdb);
    expect(device.sentReports[1][1]).toBe(0xdd);
  });

  it('rejects calibration with timeout error when MCU ack is missing', async () => {
    const device = new VirtualGKDevice({
      layout: KEYBOARD_LAYOUTS['82'],
      failReleaseCalibration: true,
      failPressCalibration: true,
    });
    const client = await createClient(device);

    await expect(client.runReleaseCalibration(30)).rejects.toThrow();
    await expect(client.runPressCalibration(30)).rejects.toThrow();
  });
});
