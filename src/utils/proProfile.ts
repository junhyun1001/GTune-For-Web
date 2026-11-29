import { bindingKey, KeyBindMode, ParsedKeyBinding } from '../hid/gkProtocol';
import { HansungModelCode } from '../models/deviceRegistry';

export interface ImportedProProfile {
  modelCode?: string;
  keyCount?: number;
  bindings: Map<string, ParsedKeyBinding>;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function serializeProProfileXml(
  modelCode: HansungModelCode,
  keyCount: number,
  bindings: Map<string, ParsedKeyBinding>
): string {
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<KeyBoardProfile model="${escapeXml(modelCode)}" keyCount="${keyCount}" exportedAt="${new Date().toISOString()}">`,
  ];

  for (const [layerNum, tagName] of [
    [1, 'TopLayer'],
    [2, 'FnLayer'],
  ] as const) {
    lines.push(`  <${tagName}>`);
    for (let keyIndex = 1; keyIndex <= keyCount; keyIndex++) {
      const b = bindings.get(bindingKey(layerNum, keyIndex));
      if (!b || b.mode === 'default') continue;

      const attrs: string[] = [
        `index="${keyIndex}"`,
        `mode="${b.mode}"`,
        `codes="${b.hwCodes.join(',')}"`,
      ];
      if (b.mode === 'emulate' && b.emulateDelayMs !== undefined) {
        attrs.push(`delayMs="${b.emulateDelayMs}"`);
      }
      if (b.mode === 'macro') {
        attrs.push(`playMode="${b.macroPlayMode ?? 'times'}"`);
        attrs.push(`repeat="${b.macroRepeatCount ?? 1}"`);
      }

      if (b.mode === 'macro' && b.macroEvents && b.macroEvents.length > 0) {
        lines.push(`    <Key ${attrs.join(' ')}>`);
        for (const ev of b.macroEvents) {
          lines.push(
            `      <Event code="${ev.hwCode}" dir="${ev.isDown ? 'down' : 'up'}" delayMs="${ev.delayMs}" />`
          );
        }
        lines.push('    </Key>');
      } else {
        lines.push(`    <Key ${attrs.join(' ')} />`);
      }
    }
    lines.push(`  </${tagName}>`);
  }

  lines.push('</KeyBoardProfile>');
  return lines.join('\n');
}

export function parseProProfileXml(xmlText: string): ImportedProProfile {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  const parseErr = doc.querySelector('parsererror');
  if (parseErr) {
    throw new Error('올바른 XML(.pro) 파일 형식이 아닙니다.');
  }

  const root = doc.documentElement;
  const modelCode = root.getAttribute('model') ?? undefined;
  const keyCountAttr = root.getAttribute('keyCount');
  const keyCount = keyCountAttr ? Number(keyCountAttr) : undefined;
  const bindings = new Map<string, ParsedKeyBinding>();

  const parseLayer = (tagName: string, layer: 1 | 2) => {
    const layerEl = root.querySelector(tagName);
    if (!layerEl) return;
    const keyEls = Array.from(layerEl.querySelectorAll('Key'));
    for (const el of keyEls) {
      const idx = Number(el.getAttribute('index') ?? el.getAttribute('keyIndex') ?? 0);
      if (!Number.isInteger(idx) || idx < 1 || idx > 108) continue;

      const rawMode = (el.getAttribute('mode') ?? 'single') as KeyBindMode;
      const codesStr = el.getAttribute('codes') ?? '';
      const hwCodes = codesStr
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n > 0);

      if (rawMode === 'default' || (rawMode !== 'macro' && hwCodes.length === 0)) {
        continue;
      }

      if (rawMode === 'emulate') {
        const delayMs = Number(el.getAttribute('delayMs') ?? 20);
        bindings.set(bindingKey(layer, idx), {
          layer,
          keyIndex: idx,
          mode: 'emulate',
          hwCodes,
          emulateDelayMs: Number.isFinite(delayMs) ? delayMs : 20,
        });
      } else if (rawMode === 'macro') {
        const playModeAttr = el.getAttribute('playMode');
        const macroPlayMode =
          playModeAttr === 'hold' || playModeAttr === 'toggle' ? playModeAttr : 'times';
        const repeat = Number(el.getAttribute('repeat') ?? 1);
        const macroEvents = Array.from(el.querySelectorAll('Event')).map((evEl) => ({
          hwCode: Number(evEl.getAttribute('code') ?? 0),
          isDown: (evEl.getAttribute('dir') ?? 'down') !== 'up',
          delayMs: Number(evEl.getAttribute('delayMs') ?? 10),
        }));
        bindings.set(bindingKey(layer, idx), {
          layer,
          keyIndex: idx,
          mode: 'macro',
          hwCodes: macroEvents.map((e) => e.hwCode),
          macroPlayMode,
          macroRepeatCount: Number.isFinite(repeat) ? repeat : 1,
          macroEvents,
        });
      } else {
        bindings.set(bindingKey(layer, idx), {
          layer,
          keyIndex: idx,
          mode: hwCodes.length > 1 ? 'combo' : 'single',
          hwCodes,
        });
      }
    }
  };

  parseLayer('TopLayer', 1);
  parseLayer('FnLayer', 2);

  return { modelCode, keyCount, bindings };
}
