import React, { useMemo, useState } from 'react';
import { ParsedKeyBinding } from '../hid/gkProtocol';
import {
  ALL_HW_KEYS,
  getHWKeyInfo,
  KEY_CATEGORY_LABELS,
  KeyCategory,
} from '../models/keycodes';
import { PhysicalKeyDef } from '../models/layouts';

type EditorMode = 'single' | 'combo' | 'emulate' | 'disabled';

export interface KeyMapperPanelProps {
  selectedKey: PhysicalKeyDef;
  activeLayer: 1 | 2;
  macLabels: boolean;
  currentBinding: ParsedKeyBinding | undefined;
  isDisabled: boolean;
  onUpdateBinding: (nextBinding: ParsedKeyBinding | null) => void;
}

const FILTER_CATEGORIES: ReadonlyArray<'all' | KeyCategory> = [
  'all',
  'standard',
  'modifier',
  'navigation',
  'media',
  'mouse',
  'hardware',
  'lighting',
  'numpad',
  'power',
];

export const KeyMapperPanel: React.FC<KeyMapperPanelProps> = ({
  selectedKey,
  activeLayer,
  macLabels,
  currentBinding,
  isDisabled,
  onUpdateBinding,
}) => {
  const [category, setCategory] = useState<'all' | KeyCategory>('all');
  const [search, setSearch] = useState<string>('');
  const [lastClickedDisabledKey, setLastClickedDisabledKey] = useState<string | null>(null);

  const slotKey = `${activeLayer}:${selectedKey.keyIndex}`;
  const defaultCode = activeLayer === 1 ? selectedKey.defaultTop : selectedKey.defaultFn;
  const defaultInfo = getHWKeyInfo(defaultCode);

  const isDefaultBinding = useMemo(() => {
    if (defaultCode === 0) {
      return (
        !currentBinding ||
        currentBinding.mode === 'default' ||
        currentBinding.mode === 'disabled' ||
        (currentBinding.mode === 'single' && (currentBinding.hwCodes[0] ?? 0) === 0)
      );
    }
    return (
      !currentBinding ||
      currentBinding.mode === 'default' ||
      (currentBinding.mode === 'single' && currentBinding.hwCodes[0] === defaultCode)
    );
  }, [currentBinding, defaultCode]);

  const editorMode: EditorMode = useMemo(() => {
    if (!currentBinding || currentBinding.mode === 'default') {
      return defaultCode === 0 && lastClickedDisabledKey === slotKey ? 'disabled' : 'single';
    }
    if (currentBinding.mode === 'disabled') {
      if (defaultCode > 0) return 'disabled';
      return lastClickedDisabledKey === slotKey ? 'disabled' : 'single';
    }
    if (currentBinding.mode === 'combo') return 'combo';
    if (currentBinding.mode === 'emulate') return 'emulate';
    if (currentBinding.mode === 'single') {
      const code = currentBinding.hwCodes[0] ?? 0;
      if (code === 0) {
        if (defaultCode > 0) return 'disabled';
        return lastClickedDisabledKey === slotKey ? 'disabled' : 'single';
      }
      return 'single';
    }
    return 'single';
  }, [currentBinding, defaultCode, lastClickedDisabledKey, slotKey]);

  const activeCodes = currentBinding?.hwCodes ?? [];
  const emulateDelayMs = currentBinding?.emulateDelayMs ?? 30;
  const effectiveCodes =
    editorMode === 'disabled' || currentBinding?.mode === 'macro'
      ? []
      : editorMode === 'single' && (!currentBinding || currentBinding.mode === 'default')
        ? defaultCode > 0
          ? [defaultCode]
          : []
        : activeCodes;

  const filteredKeys = useMemo(() => {
    const q = search.trim().toLowerCase();
    return ALL_HW_KEYS.filter((k) => {
      if (category !== 'all' && k.category !== category) return false;
      if (!q) return true;
      return (
        k.winLabel.toLowerCase().includes(q) ||
        k.macLabel.toLowerCase().includes(q) ||
        k.description.toLowerCase().includes(q) ||
        String(k.code) === q
      );
    });
  }, [category, search]);

  const labelOf = (code: number): string => {
    const info = getHWKeyInfo(code);
    return macLabels ? info.macLabel : info.winLabel;
  };

  const restoreDefaultBinding = () => {
    setLastClickedDisabledKey(null);
    if (defaultCode > 0) {
      onUpdateBinding({
        layer: activeLayer,
        keyIndex: selectedKey.keyIndex,
        mode: 'single',
        hwCodes: [defaultCode],
      });
    } else {
      onUpdateBinding(null);
    }
  };

  const handleModeChange = (nextMode: EditorMode) => {
    if (nextMode === 'disabled') {
      setLastClickedDisabledKey(slotKey);
      onUpdateBinding({
        layer: activeLayer,
        keyIndex: selectedKey.keyIndex,
        mode: 'disabled',
        hwCodes: [],
      });
      return;
    }
    setLastClickedDisabledKey(null);
    if (nextMode === 'single') {
      const code = activeCodes[0] || defaultCode;
      if (code > 0) {
        onUpdateBinding({
          layer: activeLayer,
          keyIndex: selectedKey.keyIndex,
          mode: 'single',
          hwCodes: [code],
        });
      } else {
        onUpdateBinding(null);
      }
      return;
    }
    if (nextMode === 'combo') {
      if (editorMode === 'combo') return;
      onUpdateBinding({
        layer: activeLayer,
        keyIndex: selectedKey.keyIndex,
        mode: 'combo',
        hwCodes: [],
      });
      return;
    }
    const seedCode = activeCodes[0] || defaultCode || 70;
    onUpdateBinding({
      layer: activeLayer,
      keyIndex: selectedKey.keyIndex,
      mode: 'emulate',
      hwCodes: [seedCode],
      emulateDelayMs: emulateDelayMs || 30,
    });
  };

  const handlePickKey = (code: number) => {
    setLastClickedDisabledKey(null);
    if (editorMode === 'single' || editorMode === 'disabled') {
      if (code === defaultCode) {
        restoreDefaultBinding();
      } else {
        onUpdateBinding({
          layer: activeLayer,
          keyIndex: selectedKey.keyIndex,
          mode: 'single',
          hwCodes: [code],
        });
      }
      return;
    }

    if (editorMode === 'combo') {
      const exists = activeCodes.includes(code);
      const nextCodes = exists
        ? activeCodes.filter((c) => c !== code)
        : [...activeCodes, code].slice(0, 6);
      onUpdateBinding({
        layer: activeLayer,
        keyIndex: selectedKey.keyIndex,
        mode: 'combo',
        hwCodes: nextCodes,
      });
      return;
    }

    onUpdateBinding({
      layer: activeLayer,
      keyIndex: selectedKey.keyIndex,
      mode: 'emulate',
      hwCodes: [code],
      emulateDelayMs,
    });
  };

  const handleDelayChange = (nextDelay: number) => {
    const safeDelay = Math.max(5, Math.min(5000, Number.isFinite(nextDelay) ? nextDelay : 30));
    onUpdateBinding({
      layer: activeLayer,
      keyIndex: selectedKey.keyIndex,
      mode: 'emulate',
      hwCodes: activeCodes.length > 0 ? [activeCodes[0]] : [defaultCode || 70],
      emulateDelayMs: safeDelay,
    });
  };

  return (
    <div className="mapper-card">
      <div className="inspector-header">
        <div>
          <h3>
            키 매핑 편집 — <code>Key #{selectedKey.keyIndex}</code> (
            {activeLayer === 1 ? '일반 입력 Top' : 'FN 조합 레이어'})
          </h3>
          <p className="mapper-subtitle">
            공장 초기값: <strong>{macLabels ? defaultInfo.macLabel : defaultInfo.winLabel}</strong>{' '}
            ({defaultInfo.description}) · 아래에서 바꿀 키를 클릭한 뒤 상단{' '}
            <strong>키보드에 저장</strong>을 누르면 반영됩니다.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-small"
          disabled={isDisabled || isDefaultBinding}
          onClick={restoreDefaultBinding}
        >
          이 키 초기화
        </button>
      </div>

      {editorMode === 'disabled' && (
        <div className="banner banner-warning mapper-macro-warn">
          <span>
            {defaultCode > 0 ? (
              <>
                현재 이 슬롯은 키코드가 0개인 <strong>비활성(입력 없음)</strong> 상태입니다.{' '}
                <strong>[이 키 초기화]</strong>를 누른 뒤 <strong>[키보드에 저장]</strong>하면
                원래 키({macLabels ? defaultInfo.macLabel : defaultInfo.winLabel})로 복구됩니다.
              </>
            ) : (
              <>
                현재 이 슬롯은 <strong>미할당(입력 없음)</strong> 상태입니다. 키를 지정하려면{' '}
                <strong>[단일 키 변경]</strong> 등의 탭에서 원하는 키를 선택해 주세요.
              </>
            )}
          </span>
        </div>
      )}

      {currentBinding?.mode === 'macro' && (
        <div className="banner banner-warning mapper-macro-warn">
          <span>
            현재 이 슬롯에는 기존{' '}
            <strong>매크로({currentBinding.macroEvents?.length ?? 0}단계)</strong>가 저장되어
            있습니다. 아래에서 다른 키를 선택하면 매크로가 덮어씌워집니다.
          </span>
        </div>
      )}

      <div className="mapper-mode-bar">
        <button
          type="button"
          className={`seg-btn ${editorMode === 'single' ? 'active' : ''}`}
          disabled={isDisabled}
          onClick={() => handleModeChange('single')}
        >
          단일 키 변경
        </button>
        <button
          type="button"
          className={`seg-btn ${editorMode === 'combo' ? 'active' : ''}`}
          disabled={isDisabled}
          onClick={() => handleModeChange('combo')}
        >
          조합키 (단축키)
        </button>
        <button
          type="button"
          className={`seg-btn ${editorMode === 'emulate' ? 'active' : ''}`}
          disabled={isDisabled}
          onClick={() => handleModeChange('emulate')}
        >
          연타 (에뮬레이션)
        </button>
        <button
          type="button"
          className={`seg-btn ${editorMode === 'disabled' ? 'active' : ''}`}
          disabled={isDisabled}
          onClick={() => handleModeChange('disabled')}
        >
          키 입력 끄기
        </button>
      </div>

      {editorMode === 'combo' && (
        <div className="combo-bar">
          <span className="combo-label">선택된 조합키 (최대 6키, 클릭해 제거):</span>
          <div className="combo-chips">
            {activeCodes.length === 0 ? (
              <span className="combo-empty">아래 목록에서 조합할 키를 순서대로 선택하세요</span>
            ) : (
              activeCodes.map((c) => (
                <button
                  key={c}
                  type="button"
                  className="combo-chip"
                  disabled={isDisabled}
                  onClick={() => handlePickKey(c)}
                >
                  {labelOf(c)} ×
                </button>
              ))
            )}
          </div>
        </div>
      )}

      {editorMode === 'emulate' && (
        <div className="emulate-bar">
          <label className="emulate-field">
            <span>연타 간격 (ms):</span>
            <input
              type="number"
              min={5}
              max={5000}
              step={5}
              value={emulateDelayMs}
              disabled={isDisabled}
              onChange={(e) => handleDelayChange(Number(e.target.value))}
            />
          </label>
          <span className="emulate-hint">
            현재 연타 대상 키: <strong>{activeCodes[0] ? labelOf(activeCodes[0]) : '미선택'}</strong>
          </span>
        </div>
      )}

      <div className="picker-controls">
        <input
          type="search"
          className="picker-search"
          placeholder="키 검색 (예: Cmd, Ctrl, Esc, Vol, 한/영, 마우스, BT…)"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="category-pills">
          {FILTER_CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              className={`cat-pill ${category === cat ? 'active' : ''}`}
              onClick={() => setCategory(cat)}
            >
              {cat === 'all' ? '전체' : KEY_CATEGORY_LABELS[cat]}
            </button>
          ))}
        </div>
      </div>

      <div className="key-picker-grid">
        {filteredKeys.map((k) => {
          const isPicked = effectiveCodes.includes(k.code);
          return (
            <button
              key={k.code}
              type="button"
              disabled={isDisabled}
              className={`pick-key-btn ${isPicked ? 'picked' : ''}`}
              title={`${k.description} (하드웨어 코드 ${k.code})`}
              onClick={() => handlePickKey(k.code)}
            >
              <span className="pick-key-main">{macLabels ? k.macLabel : k.winLabel}</span>
              <span className="pick-key-desc">{k.description}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
};
