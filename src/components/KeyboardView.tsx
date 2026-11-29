import React from 'react';
import { bindingKey, ParsedKeyBinding, RGBColor } from '../hid/gkProtocol';
import { getHWKeyInfo } from '../models/keycodes';
import { KeyboardLayoutDef, PhysicalKeyDef } from '../models/layouts';

export type ViewMode = 'mapping' | 'heatmap' | 'rgb';

export interface KeyboardViewProps {
  layout: KeyboardLayoutDef;
  activeLayer: 1 | 2;
  macLabels: boolean;
  viewMode: ViewMode;
  bindings: Map<string, ParsedKeyBinding>;
  pressCounts: number[] | null;
  rgbColors: RGBColor[] | null;
  selectedKeyIndex: number | null;
  pressedKeyIndices?: ReadonlySet<number>;
  testedKeyIndices?: ReadonlySet<number>;
  onSelectKey: (keyIndex: number) => void;
}

const UNIT_PX = 54;
const GAP_PX = 5;

function formatCompactCount(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 10_000) return `${(count / 1_000).toFixed(1)}k`;
  return count.toLocaleString('ko-KR');
}

function getHeatmapBackground(count: number, maxCount: number): string {
  if (count <= 0 || maxCount <= 0) {
    return 'rgba(30, 41, 59, 0.85)';
  }
  const ratio = Math.min(1, Math.sqrt(count / maxCount));
  const hue = Math.round(210 - ratio * 195);
  const sat = Math.round(65 + ratio * 25);
  const light = Math.round(24 + ratio * 24);
  return `hsl(${hue}, ${sat}%, ${light}%)`;
}

function resolveKeyLabel(
  key: PhysicalKeyDef,
  activeLayer: 1 | 2,
  macLabels: boolean,
  liveBinding: ParsedKeyBinding | undefined
): { mainLabel: string; subLabel: string; isCustom: boolean; isDisabledSlot: boolean } {
  const defaultCode = activeLayer === 1 ? key.defaultTop : key.defaultFn;
  const topInfo = getHWKeyInfo(key.defaultTop);
  const defaultInfo = getHWKeyInfo(defaultCode);
  const pickLabel = (code: number): string => {
    const info = getHWKeyInfo(code);
    return macLabels ? info.macLabel : info.winLabel;
  };

  if (!liveBinding || liveBinding.mode === 'default') {
    return {
      mainLabel: macLabels ? defaultInfo.macLabel : defaultInfo.winLabel,
      subLabel: activeLayer === 2 ? (macLabels ? topInfo.macLabel : topInfo.winLabel) : `#${key.keyIndex}`,
      isCustom: false,
      isDisabledSlot: false,
    };
  }

  if (liveBinding.mode === 'disabled') {
    if (defaultCode > 0) {
      return {
        mainLabel: '비활성',
        subLabel: '입력없음',
        isCustom: true,
        isDisabledSlot: true,
      };
    }
    return {
      mainLabel: macLabels ? defaultInfo.macLabel : defaultInfo.winLabel,
      subLabel: activeLayer === 2 ? (macLabels ? topInfo.macLabel : topInfo.winLabel) : `#${key.keyIndex}`,
      isCustom: false,
      isDisabledSlot: false,
    };
  }

  if (liveBinding.mode === 'single') {
    const code = liveBinding.hwCodes[0] ?? 0;
    if (code === 0) {
      if (defaultCode > 0) {
        return {
          mainLabel: '비활성',
          subLabel: '입력없음',
          isCustom: true,
          isDisabledSlot: true,
        };
      }
      return {
        mainLabel: macLabels ? defaultInfo.macLabel : defaultInfo.winLabel,
        subLabel: activeLayer === 2 ? (macLabels ? topInfo.macLabel : topInfo.winLabel) : `#${key.keyIndex}`,
        isCustom: false,
        isDisabledSlot: false,
      };
    }
    const isCustom = code !== defaultCode;
    return {
      mainLabel: pickLabel(code),
      subLabel: isCustom ? '커스텀' : activeLayer === 2 ? (macLabels ? topInfo.macLabel : topInfo.winLabel) : `#${key.keyIndex}`,
      isCustom,
      isDisabledSlot: false,
    };
  }

  if (liveBinding.mode === 'combo') {
    const joined = liveBinding.hwCodes.map(pickLabel).join('+');
    return {
      mainLabel: joined.length <= 8 ? joined : `조합(${liveBinding.hwCodes.length})`,
      subLabel: '동시입력',
      isCustom: true,
      isDisabledSlot: false,
    };
  }

  if (liveBinding.mode === 'emulate') {
    const first = liveBinding.hwCodes[0] ? pickLabel(liveBinding.hwCodes[0]) : '연타';
    return {
      mainLabel: first,
      subLabel: `연타 ${liveBinding.emulateDelayMs ?? 0}ms`,
      isCustom: true,
      isDisabledSlot: false,
    };
  }

  return {
    mainLabel: `매크로`,
    subLabel: `${liveBinding.macroEvents?.length ?? 0}단계`,
    isCustom: true,
    isDisabledSlot: false,
  };
}

export const KeyboardView: React.FC<KeyboardViewProps> = ({
  layout,
  activeLayer,
  macLabels,
  viewMode,
  bindings,
  pressCounts,
  rgbColors,
  selectedKeyIndex,
  pressedKeyIndices,
  testedKeyIndices,
  onSelectKey,
}) => {
  const maxPressCount = React.useMemo(() => {
    if (!pressCounts) return 0;
    let max = 0;
    for (const k of layout.keys) {
      const val = pressCounts[k.keyIndex - 1] ?? 0;
      if (val > max) max = val;
    }
    return max;
  }, [layout.keys, pressCounts]);

  const plateWidth = Math.ceil(layout.widthU * UNIT_PX + 24);
  const plateHeight = Math.ceil(layout.heightU * UNIT_PX + 24);

  return (
    <div className="keyboard-scroll-wrap">
      <div
        className="keyboard-plate"
        style={{ width: `${plateWidth}px`, height: `${plateHeight}px` }}
      >
        {layout.keys.map((key) => {
          const left = Math.round(key.x * UNIT_PX + 12);
          const top = Math.round(key.y * UNIT_PX + 12);
          const width = Math.round(key.w * UNIT_PX - GAP_PX);
          const height = Math.round(key.h * UNIT_PX - GAP_PX);

          const liveBinding = bindings.get(bindingKey(activeLayer, key.keyIndex));
          const { mainLabel, subLabel, isCustom, isDisabledSlot } = resolveKeyLabel(
            key,
            activeLayer,
            macLabels,
            liveBinding
          );

          const pressCount = pressCounts ? pressCounts[key.keyIndex - 1] ?? 0 : null;
          const rgb = rgbColors ? rgbColors[key.keyIndex - 1] ?? null : null;
          const isSelected = selectedKeyIndex === key.keyIndex;
          const isPressed = pressedKeyIndices?.has(key.keyIndex) ?? false;
          const isTested = testedKeyIndices?.has(key.keyIndex) ?? false;
          const isFnEmpty = activeLayer === 2 && !isCustom && key.defaultFn === 0;

          const customStyle: React.CSSProperties = {
            left: `${left}px`,
            top: `${top}px`,
            width: `${width}px`,
            height: `${height}px`,
          };

          if (viewMode === 'mapping' && isDisabledSlot) {
            customStyle.borderColor = 'rgba(239, 68, 68, 0.85)';
            customStyle.background = 'linear-gradient(180deg, rgba(127, 29, 29, 0.55) 0%, rgba(30, 41, 59, 0.92) 100%)';
          }

          if (viewMode === 'heatmap' && pressCounts) {
            customStyle.background = getHeatmapBackground(pressCount ?? 0, maxPressCount);
          } else if (viewMode === 'rgb' && rgb) {
            const hasLight = rgb.r > 0 || rgb.g > 0 || rgb.b > 0;
            customStyle.borderColor = hasLight
              ? `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`
              : 'rgba(100, 116, 139, 0.35)';
            if (hasLight) {
              customStyle.boxShadow = `0 0 10px rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.45), inset 0 0 12px rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.22)`;
            }
          }

          const classNames = [
            'keycap',
            isSelected ? 'keycap-selected' : '',
            isCustom && viewMode === 'mapping' ? 'keycap-custom' : '',
            isFnEmpty && viewMode === 'mapping' ? 'keycap-dim' : '',
            isTested ? 'keycap-tested' : '',
            isPressed ? 'keycap-pressed' : '',
          ]
            .filter(Boolean)
            .join(' ');

          return (
            <button
              key={key.keyIndex}
              type="button"
              className={classNames}
              style={customStyle}
              onClick={() => onSelectKey(key.keyIndex)}
              title={`Key #${key.keyIndex} — ${mainLabel}`}
            >
              <span className="keycap-sub">{subLabel}</span>
              <span className="keycap-main">{mainLabel}</span>
              {viewMode === 'heatmap' && (
                <span className="keycap-metric">
                  {pressCount !== null ? formatCompactCount(pressCount) : '—'}
                </span>
              )}
              {viewMode === 'rgb' && (
                <span className="keycap-metric">
                  {rgb ? `${rgb.r},${rgb.g},${rgb.b}` : 'Non-RGB'}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};
