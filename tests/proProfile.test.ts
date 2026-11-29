import { describe, expect, it } from 'vitest';
import { bindingKey, ParsedKeyBinding } from '../src/hid/gkProtocol';
import { parseProProfileXml, serializeProProfileXml } from '../src/utils/proProfile';

describe('proProfile XML serialization and parsing', () => {
  it('round-trips single, combo, emulate, and macro bindings across TopLayer and FnLayer', () => {
    const bindings = new Map<string, ParsedKeyBinding>([
      [bindingKey(1, 1), { layer: 1, keyIndex: 1, mode: 'single', hwCodes: [42] }],
      [bindingKey(1, 5), { layer: 1, keyIndex: 5, mode: 'combo', hwCodes: [67, 58] }],
      [
        bindingKey(2, 12),
        { layer: 2, keyIndex: 12, mode: 'emulate', hwCodes: [70], emulateDelayMs: 45 },
      ],
      [
        bindingKey(2, 20),
        {
          layer: 2,
          keyIndex: 20,
          mode: 'macro',
          hwCodes: [43, 43],
          macroPlayMode: 'hold',
          macroRepeatCount: 2,
          macroEvents: [
            { hwCode: 43, isDown: true, delayMs: 12 },
            { hwCode: 43, isDown: false, delayMs: 18 },
          ],
        },
      ],
      // Default entries should be omitted cleanly on export
      [bindingKey(1, 2), { layer: 1, keyIndex: 2, mode: 'default', hwCodes: [2] }],
    ]);

    const xml = serializeProProfileXml('GK888B', 82, bindings);
    const parsed = parseProProfileXml(xml);

    expect(parsed.modelCode).toBe('GK888B');
    expect(parsed.keyCount).toBe(82);
    expect(parsed.bindings.size).toBe(4);
    expect(parsed.bindings.get(bindingKey(1, 1))).toEqual({
      layer: 1,
      keyIndex: 1,
      mode: 'single',
      hwCodes: [42],
    });
    expect(parsed.bindings.get(bindingKey(1, 5))).toEqual({
      layer: 1,
      keyIndex: 5,
      mode: 'combo',
      hwCodes: [67, 58],
    });
    expect(parsed.bindings.get(bindingKey(2, 12))).toEqual({
      layer: 2,
      keyIndex: 12,
      mode: 'emulate',
      hwCodes: [70],
      emulateDelayMs: 45,
    });
    expect(parsed.bindings.get(bindingKey(2, 20))).toEqual({
      layer: 2,
      keyIndex: 20,
      mode: 'macro',
      hwCodes: [43, 43],
      macroPlayMode: 'hold',
      macroRepeatCount: 2,
      macroEvents: [
        { hwCode: 43, isDown: true, delayMs: 12 },
        { hwCode: 43, isDown: false, delayMs: 18 },
      ],
    });
  });

  it('throws on malformed XML and safely ignores out-of-range key indices', () => {
    expect(() => parseProProfileXml('<KeyBoardProfile><broken>')).toThrow(
      '올바른 XML(.pro) 파일 형식이 아닙니다.'
    );

    const xmlWithInvalidSlots = `<?xml version="1.0" encoding="UTF-8"?>
<KeyBoardProfile model="GK893B" keyCount="87">
  <TopLayer>
    <Key index="0" mode="single" codes="1" />
    <Key index="109" mode="single" codes="1" />
    <Key index="10" mode="single" codes="42" />
  </TopLayer>
</KeyBoardProfile>`;

    const parsed = parseProProfileXml(xmlWithInvalidSlots);
    expect(parsed.bindings.size).toBe(1);
    expect(parsed.bindings.get(bindingKey(1, 10))).toEqual({
      layer: 1,
      keyIndex: 10,
      mode: 'single',
      hwCodes: [42],
    });
  });
});
