import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CalibrationFeedback,
  CalibrationMode,
  CalibrationPanel,
} from './components/CalibrationPanel';
import { KeyboardView, ViewMode } from './components/KeyboardView';
import { KeyMapperPanel } from './components/KeyMapperPanel';
import {
  bindingKey,
  GKProtocolClient,
  KeyboardReadoutSnapshot,
  ParsedKeyBinding,
} from './hid/gkProtocol';
import { PacketLogEntry, WebHidTransport } from './hid/webHidTransport';
import {
  findDeviceSpecByPid,
  getCustomModeHint,
  GKDeviceSpec,
  HansungModelCode,
  MODEL_PREVIEW_PRESETS,
} from './models/deviceRegistry';
import { getHWCodeFromBrowserCode, getHWKeyInfo } from './models/keycodes';
import { KEYBOARD_LAYOUTS, KeyboardLayoutDef } from './models/layouts';
import {
  copyHeatmapCardToClipboard,
  downloadHeatmapCardPng,
} from './utils/heatmapCardExporter';
import {
  buildDeviceHistoryKey,
  clearPressHistory,
  computePressAnalytics,
  findBaselineSnapshot,
  loadPressHistory,
  PressComparisonMode,
  PressSnapshotRecord,
  savePressSnapshot,
  SWITCH_LIFETIME_PRESSES,
} from './utils/pressHistory';
import { parseProProfileXml, serializeProProfileXml } from './utils/proProfile';

interface ConnectedDeviceState {
  productName: string;
  vid: number;
  pid: number;
  spec?: GKDeviceSpec;
}

function formatHex4(val: number): string {
  return `0x${val.toString(16).toUpperCase().padStart(4, '0')}`;
}

function parseFirmwareInfo(raw: string): {
  chipLabel: string;
  cardValue: string;
  modelName: string | null;
} {
  const parts = raw
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length >= 2) {
    const [modelName, fw, hw] = parts;
    return {
      chipLabel: fw,
      cardValue: hw ? `${fw} (HW ${hw})` : fw,
      modelName,
    };
  }
  const fallback = raw.trim() || '알 수 없음';
  return {
    chipLabel: fallback,
    cardValue: fallback,
    modelName: null,
  };
}

function cloneBindingsMap(src: Map<string, ParsedKeyBinding>): Map<string, ParsedKeyBinding> {
  const next = new Map<string, ParsedKeyBinding>();
  for (const [k, v] of src.entries()) {
    next.set(k, {
      ...v,
      hwCodes: [...v.hwCodes],
      macroEvents: v.macroEvents ? v.macroEvents.map((e) => ({ ...e })) : undefined,
    });
  }
  return next;
}

function bindingFingerprint(
  b: ParsedKeyBinding | undefined,
  factoryDefaultCode: number
): string {
  if (factoryDefaultCode === 0) {
    if (!b || b.mode === 'default' || b.mode === 'disabled') return 'empty';
    if (b.mode === 'single' && (b.hwCodes.length === 0 || b.hwCodes[0] === 0)) return 'empty';
    if (b.mode === 'combo' && b.hwCodes.length === 0) return 'empty';
  } else {
    if (!b || b.mode === 'default') return `default:${factoryDefaultCode}`;
    if (b.mode === 'disabled') return 'disabled';
    if (b.mode === 'combo' && b.hwCodes.length === 0) return 'disabled';
    if (b.mode === 'single') {
      const code = b.hwCodes[0] ?? 0;
      if (code === 0) return 'disabled';
      if (code === factoryDefaultCode) return `default:${factoryDefaultCode}`;
    }
  }
  if (b.mode === 'combo' && b.hwCodes.length === 1) {
    const code = b.hwCodes[0] ?? 0;
    if (code === 0) return factoryDefaultCode === 0 ? 'empty' : 'disabled';
    if (factoryDefaultCode > 0 && code === factoryDefaultCode) return `default:${factoryDefaultCode}`;
    return JSON.stringify({
      mode: 'single',
      hwCodes: [code],
      emulateDelayMs: null,
      macroPlayMode: null,
      macroRepeatCount: null,
      macroEvents: null,
    });
  }
  return JSON.stringify({
    mode: b.mode,
    hwCodes: b.hwCodes,
    emulateDelayMs: b.emulateDelayMs ?? null,
    macroPlayMode: b.macroPlayMode ?? null,
    macroRepeatCount: b.macroRepeatCount ?? null,
    macroEvents: b.macroEvents ?? null,
  });
}

function findBindingMismatches(
  actual: Map<string, ParsedKeyBinding>,
  expected: Map<string, ParsedKeyBinding>,
  keys: KeyboardLayoutDef['keys']
): Array<{ layer: 1 | 2; keyIndex: number; expectedDesc: string; actualDesc: string }> {
  const mismatches: Array<{
    layer: 1 | 2;
    keyIndex: number;
    expectedDesc: string;
    actualDesc: string;
  }> = [];
  for (const k of keys) {
    for (const [layer, defCode] of [
      [1, k.defaultTop],
      [2, k.defaultFn],
    ] as const) {
      const slot = bindingKey(layer, k.keyIndex);
      const exp = expected.get(slot);
      const act = actual.get(slot);
      if (bindingFingerprint(act, defCode) !== bindingFingerprint(exp, defCode)) {
        mismatches.push({
          layer,
          keyIndex: k.keyIndex,
          expectedDesc: exp ? `${exp.mode}[${exp.hwCodes.join(',')}]` : `default[${defCode}]`,
          actualDesc: act ? `${act.mode}[${act.hwCodes.join(',')}]` : `default[${defCode}]`,
        });
      }
    }
  }
  return mismatches;
}

function describeBinding(
  binding: ParsedKeyBinding | undefined,
  defaultCode: number,
  macLabels: boolean
): string {
  const labelOf = (code: number): string => {
    const info = getHWKeyInfo(code);
    return `${macLabels ? info.macLabel : info.winLabel} (${info.description}, 코드 ${code})`;
  };

  if (!binding || binding.mode === 'default') {
    return `공장 초기값 유지 — ${labelOf(defaultCode)}`;
  }

  if (binding.mode === 'disabled') {
    if (defaultCode > 0) {
      return `키 비활성화 (입력 없음) — 원래 초기값: ${labelOf(defaultCode)}`;
    }
    return '공장 초기값 유지 — 미할당 (—)';
  }

  if (binding.mode === 'single') {
    const code = binding.hwCodes[0] ?? 0;
    if (code === 0) {
      return defaultCode > 0
        ? `키 비활성화 (입력 없음) — 원래 초기값: ${labelOf(defaultCode)}`
        : '공장 초기값 유지 — 미할당 (—)';
    }
    if (code === defaultCode) {
      return `기본 매핑 — ${labelOf(defaultCode)}`;
    }
    return `단일 키 변경 — ${labelOf(code)}`;
  }

  if (binding.mode === 'combo') {
    const items = binding.hwCodes.map((c) => {
      const info = getHWKeyInfo(c);
      return macLabels ? info.macLabel : info.winLabel;
    });
    return `조합키 (${binding.hwCodes.length}키 동시입력) — ${items.join(' + ')}`;
  }

  if (binding.mode === 'emulate') {
    const first = binding.hwCodes[0] ?? 0;
    return `연타 에뮬레이션 (${binding.emulateDelayMs ?? 0}ms 간격) — ${labelOf(first)}`;
  }

  const modeKo =
    binding.macroPlayMode === 'hold'
      ? '누르는 동안 반복'
      : binding.macroPlayMode === 'toggle'
        ? '토글 반복'
        : `${binding.macroRepeatCount ?? 1}회 재생`;
  return `매크로 (${modeKo}, 총 ${binding.macroEvents?.length ?? 0}개 이벤트)`;
}

export const App: React.FC = () => {
  const [connected, setConnected] = useState<ConnectedDeviceState | null>(null);
  const [selectedModel, setSelectedModel] = useState<HansungModelCode>('GK888B');
  const [activeLayer, setActiveLayer] = useState<1 | 2>(1);
  const [viewMode, setViewMode] = useState<ViewMode>('mapping');
  const [macLabels, setMacLabels] = useState<boolean>(true);
  const [selectedKeyIndex, setSelectedKeyIndex] = useState<number>(1);
  const [snapshot, setSnapshot] = useState<KeyboardReadoutSnapshot | null>(null);
  const [draftBindings, setDraftBindings] = useState<Map<string, ParsedKeyBinding>>(
    () => new Map()
  );
  const [isBusy, setIsBusy] = useState<boolean>(false);
  const [saveProgress, setSaveProgress] = useState<{ done: number; total: number } | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [warningMessage, setWarningMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [showPacketLog, setShowPacketLog] = useState<boolean>(false);
  const [packetLogs, setPacketLogs] = useState<PacketLogEntry[]>([]);
  const [isKeyTesterActive, setIsKeyTesterActive] = useState<boolean>(false);
  const [pressedKeyIndices, setPressedKeyIndices] = useState<Set<number>>(() => new Set());
  const [testedKeyIndices, setTestedKeyIndices] = useState<Set<number>>(() => new Set());
  const [lastTestedEvent, setLastTestedEvent] = useState<{
    label: string;
    code: string;
  } | null>(null);
  const [heatmapCompareMode, setHeatmapCompareMode] = useState<PressComparisonMode>('total');
  const [pressHistory, setPressHistory] = useState<PressSnapshotRecord[]>([]);
  const [isExportingCard, setIsExportingCard] = useState<boolean>(false);
  const [showCalibration, setShowCalibration] = useState<boolean>(false);
  const [calibrationPending, setCalibrationPending] = useState<CalibrationMode | null>(null);
  const [calibrationRunning, setCalibrationRunning] = useState<CalibrationMode | null>(null);
  const [isKeyInputLocked, setIsKeyInputLocked] = useState<boolean>(false);
  const [calibrationFeedback, setCalibrationFeedback] = useState<CalibrationFeedback | null>(null);

  const logSeqRef = useRef<number>(1);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pressedBrowserCodesRef = useRef<Map<string, number[]>>(new Map());
  const isKeyInputLockedRef = useRef<boolean>(false);

  const updateKeyInputLocked = useCallback((locked: boolean) => {
    isKeyInputLockedRef.current = locked;
    setIsKeyInputLocked(locked);
  }, []);

  const appendLog = useCallback((entry: Omit<PacketLogEntry, 'id' | 'timestamp'>) => {
    const now = new Date();
    const timestamp = `${now.toTimeString().slice(0, 8)}.${String(now.getMilliseconds()).padStart(3, '0')}`;
    const id = logSeqRef.current++;
    setPacketLogs((prev) => [{ id, timestamp, ...entry }, ...prev].slice(0, 600));
  }, []);

  const transportRef = useRef<WebHidTransport | null>(null);
  const clientRef = useRef<GKProtocolClient | null>(null);

  if (!transportRef.current) {
    transportRef.current = new WebHidTransport(appendLog);
    clientRef.current = new GKProtocolClient(transportRef.current);
  }

  const syncDeviceAndRead = useCallback(async (device: HIDDevice) => {
    const spec = findDeviceSpecByPid(device.productId);
    setConnected({
      productName: device.productName || 'Hansung GK Keyboard',
      vid: device.vendorId,
      pid: device.productId,
      spec,
    });
    if (spec) {
      setSelectedModel(spec.modelCode);
    }
    setSelectedKeyIndex(1);

    setIsBusy(true);
    setErrorMessage(null);
    setWarningMessage(null);
    setStatusMessage(null);
    try {
      const data = await clientRef.current!.readAll(spec?.supportsRgb ?? false);
      setSnapshot(data);
      setDraftBindings(cloneBindingsMap(data.bindings));
      const targetLayout = KEYBOARD_LAYOUTS[spec?.layoutKind ?? '82'];
      const targetModel = spec?.modelCode ?? 'GK888B';
      const devHistoryKey = buildDeviceHistoryKey(device.vendorId, device.productId, targetModel);
      const updatedHistory = savePressSnapshot({
        deviceKey: devHistoryKey,
        modelCode: targetModel,
        firmwareVersion: data.firmwareVersion,
        counts: data.pressCounts,
        layoutKeyCount: targetLayout.keys.length,
      });
      setPressHistory(updatedHistory);
      const loadedCustomCount = findBindingMismatches(
        data.bindings,
        new Map(),
        targetLayout.keys
      ).length;
      if (loadedCustomCount === 0) {
        const hint = getCustomModeHint(spec?.modelCode ?? 'GK888B');
        setWarningMessage(
          `키보드에서 모든 키가 기본값으로 읽혔습니다. 현재 일반(표준) 모드라면 기존에 저장해 둔 커스텀 키가 표시되지 않으며, 이 상태로 저장하면 기존 커스텀 키가 모두 기본값으로 초기화될 수 있습니다. ${hint.fullInstruction} 커스텀 모드 불빛을 켠 뒤 [다시 읽기]를 먼저 눌러 주세요.`
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMessage(`데이터 읽기 중 오류가 발생했습니다: ${msg}`);
    } finally {
      setIsBusy(false);
    }
  }, []);

  useEffect(() => {
    if (!WebHidTransport.isSupported()) return;

    let mounted = true;
    transportRef.current
      ?.tryReconnectAuthorized()
      .then((dev) => {
        if (mounted && dev) {
          void syncDeviceAndRead(dev);
        }
      })
      .catch(() => {
        // Ignore silent auto-reconnect errors before explicit user gesture
      });

    const onDisconnect = (ev: HIDConnectionEvent) => {
      if (transportRef.current?.currentDevice === ev.device) {
        void transportRef.current.close();
        setConnected(null);
        setCalibrationPending(null);
        setCalibrationRunning(null);
        updateKeyInputLocked(false);
        appendLog({
          direction: 'INFO',
          summary: 'USB 키보드 연결이 해제되었습니다.',
          hex: 'disconnect',
        });
      }
    };

    navigator.hid.addEventListener('disconnect', onDisconnect);
    return () => {
      mounted = false;
      navigator.hid.removeEventListener('disconnect', onDisconnect);
    };
  }, [appendLog, syncDeviceAndRead, updateKeyInputLocked]);

  useEffect(() => {
    const handleBeforeUnload = () => {
      if (isKeyInputLockedRef.current && transportRef.current?.currentDevice?.opened) {
        void clientRef.current?.setKeyInputEnabled(true);
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, []);

  const handleConnectClick = async () => {
    setErrorMessage(null);
    setWarningMessage(null);
    setStatusMessage(null);
    setIsBusy(true);
    try {
      const dev = await transportRef.current!.requestAndOpen();
      await syncDeviceAndRead(dev);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMessage(msg);
      setIsBusy(false);
    }
  };

  const handleRefreshClick = async () => {
    if (!connected || !clientRef.current) return;
    setErrorMessage(null);
    setWarningMessage(null);
    setStatusMessage(null);
    setIsBusy(true);
    try {
      const data = await clientRef.current.readAll(connected.spec?.supportsRgb ?? false);
      const targetLayout = connected.spec
        ? KEYBOARD_LAYOUTS[connected.spec.layoutKind]
        : activeLayout;
      const loadedCustomCount = findBindingMismatches(
        data.bindings,
        new Map(),
        targetLayout.keys
      ).length;
      const existingCustomCount = Math.max(
        snapshot
          ? findBindingMismatches(snapshot.bindings, new Map(), targetLayout.keys).length
          : 0,
        findBindingMismatches(draftBindings, new Map(), targetLayout.keys).length
      );

      if (loadedCustomCount === 0 && existingCustomCount > 0) {
        appendLog({
          direction: 'INFO',
          summary: `다시 읽기 결과가 전부 기본값으로 응답되어 기존 커스텀 설정 ${existingCustomCount}개 보호`,
          hex: `preserved=${existingCustomCount}`,
        });
        setWarningMessage(
          `키보드에서 기본값만 응답되어 기존 커스텀 설정(${existingCustomCount}개)을 보호하기 위해 화면을 덮어쓰지 않았습니다. 현재 일반(표준) 모드일 가능성이 높으니 ${customModeHint.fullInstruction} 커스텀 모드 불빛을 켠 뒤 [다시 읽기]를 다시 눌러 주세요.`
        );
      } else {
        setSnapshot(data);
        setDraftBindings(cloneBindingsMap(data.bindings));
        const targetModel = connected.spec?.modelCode ?? selectedModel;
        const devHistoryKey = buildDeviceHistoryKey(connected.vid, connected.pid, targetModel);
        const updatedHistory = savePressSnapshot({
          deviceKey: devHistoryKey,
          modelCode: targetModel,
          firmwareVersion: data.firmwareVersion,
          counts: data.pressCounts,
          layoutKeyCount: targetLayout.keys.length,
        });
        setPressHistory(updatedHistory);
        if (loadedCustomCount === 0) {
          setWarningMessage(
            `키보드에서 모든 키가 기본값으로 읽혔습니다. 현재 일반(표준) 모드라면 기존에 저장해 둔 커스텀 키가 표시되지 않으며, 이 상태로 저장하면 기존 커스텀 키가 모두 기본값으로 초기화될 수 있습니다. ${customModeHint.fullInstruction} 커스텀 모드 불빛을 켠 뒤 [다시 읽기]를 먼저 눌러 주세요.`
          );
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMessage(`새로고침 실패: ${msg}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleDisconnectClick = async () => {
    if (isKeyInputLockedRef.current && transportRef.current?.currentDevice?.opened) {
      try {
        await clientRef.current?.setKeyInputEnabled(true);
      } catch {
        // Ignore unlock failure during explicit disconnect
      }
    }
    await transportRef.current?.close();
    setConnected(null);
    setSnapshot(null);
    setDraftBindings(new Map());
    setCalibrationPending(null);
    setCalibrationRunning(null);
    updateKeyInputLocked(false);
    setCalibrationFeedback(null);
    setStatusMessage(null);
    setWarningMessage(null);
    setErrorMessage(null);
  };

  const closeCalibrationSafely = async () => {
    if (isKeyInputLockedRef.current && transportRef.current?.currentDevice?.opened) {
      setIsBusy(true);
      try {
        await clientRef.current?.setKeyInputEnabled(true);
      } catch {
        // Best-effort unlock when closing calibration panel
      } finally {
        updateKeyInputLocked(false);
        setCalibrationPending(null);
        setIsBusy(false);
      }
    } else {
      setCalibrationPending(null);
    }
    setShowCalibration(false);
  };

  const handleToggleCalibration = async () => {
    if (calibrationRunning !== null) return;
    if (showCalibration) {
      await closeCalibrationSafely();
    } else {
      setIsKeyTesterActive(false);
      setShowCalibration(true);
    }
  };

  const handleToggleKeyTester = async () => {
    if (calibrationRunning !== null) return;
    if (showCalibration) {
      await closeCalibrationSafely();
      setIsKeyTesterActive(true);
      return;
    }
    setIsKeyTesterActive((v) => !v);
  };

  const handlePrepareReleaseCalibration = () => {
    if (!connected || isBusy || calibrationRunning !== null) return;
    setCalibrationFeedback(null);
    setCalibrationPending('release');
  };

  const handlePreparePressCalibration = async () => {
    if (!connected || !clientRef.current || isBusy || calibrationRunning !== null) return;
    setCalibrationFeedback(null);
    setIsBusy(true);
    try {
      await clientRef.current.setKeyInputEnabled(false);
      updateKeyInputLocked(true);
      setCalibrationPending('press');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setCalibrationFeedback({
        kind: 'error',
        message: `키 입력 잠금 설정에 실패했습니다: ${msg}`,
      });
      setShowPacketLog(true);
    } finally {
      setIsBusy(false);
    }
  };

  const handleCancelCalibrationPending = async () => {
    if (isBusy || calibrationRunning !== null) return;
    if (isKeyInputLockedRef.current && transportRef.current?.currentDevice?.opened) {
      setIsBusy(true);
      try {
        await clientRef.current?.setKeyInputEnabled(true);
        updateKeyInputLocked(false);
        setCalibrationPending(null);
        setCalibrationFeedback({
          kind: 'warning',
          message: '보정을 취소했고 키 입력 잠금을 해제했습니다.',
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setCalibrationFeedback({
          kind: 'error',
          message: `키 입력 잠금 해제에 실패했습니다: ${msg}`,
        });
        setShowPacketLog(true);
      } finally {
        setIsBusy(false);
      }
    } else {
      setCalibrationPending(null);
      setCalibrationFeedback(null);
    }
  };

  const handleConfirmStartCalibration = async () => {
    if (!connected || !clientRef.current || !calibrationPending || isBusy || calibrationRunning !== null) {
      return;
    }
    const mode = calibrationPending;
    setCalibrationPending(null);
    setCalibrationRunning(mode);
    setCalibrationFeedback(null);
    setIsBusy(true);

    let locked = isKeyInputLockedRef.current;
    try {
      if (!locked) {
        await clientRef.current.setKeyInputEnabled(false);
        locked = true;
        updateKeyInputLocked(true);
      }
      if (mode === 'release') {
        await clientRef.current.runReleaseCalibration();
        setCalibrationFeedback({
          kind: 'success',
          message: '릴리즈 캘리브레이션이 완료되었습니다. 키 입력이 정상적으로 동작하는지 확인해 주세요.',
        });
      } else {
        await clientRef.current.runPressCalibration();
        setCalibrationFeedback({
          kind: 'success',
          message: '프레스 캘리브레이션이 완료되었습니다. 이제 키에서 손을 떼고 정상 입력 여부를 확인해 주세요.',
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const label = mode === 'release' ? '릴리즈 캘리브레이션' : '프레스 캘리브레이션';
      setCalibrationFeedback({
        kind: 'error',
        message: `${label} 실패: ${msg}`,
      });
      setShowPacketLog(true);
    } finally {
      if (locked && transportRef.current?.currentDevice?.opened) {
        try {
          await clientRef.current.setKeyInputEnabled(true);
        } catch (unlockErr) {
          const uMsg = unlockErr instanceof Error ? unlockErr.message : String(unlockErr);
          setCalibrationFeedback({
            kind: 'error',
            message: `키 입력 잠금 자동 해제에 실패했습니다: ${uMsg}. [키 잠금 해제] 버튼 또는 USB 재연결을 시도해 주세요.`,
          });
        }
      }
      updateKeyInputLocked(false);
      setCalibrationRunning(null);
      setIsBusy(false);
    }
  };

  const handleEmergencyUnlockKeyInput = async () => {
    if (!connected || !clientRef.current || calibrationRunning !== null) return;
    setIsBusy(true);
    try {
      await clientRef.current.setKeyInputEnabled(true);
      updateKeyInputLocked(false);
      setCalibrationPending(null);
      setCalibrationFeedback({
        kind: 'success',
        message: '키 입력 잠금 해제 명령(0xD9 0x01)을 전송했습니다.',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setCalibrationFeedback({
        kind: 'error',
        message: `키 잠금 해제 실패: ${msg}`,
      });
      setShowPacketLog(true);
    } finally {
      setIsBusy(false);
    }
  };

  const activePreset = useMemo(
    () =>
      MODEL_PREVIEW_PRESETS.find((p) => p.modelCode === selectedModel) ??
      MODEL_PREVIEW_PRESETS[0],
    [selectedModel]
  );

  const isPreviewingOtherModel = Boolean(
    connected?.spec && connected.spec.modelCode !== selectedModel
  );

  const activeLayout = KEYBOARD_LAYOUTS[activePreset.layoutKind];

  const activeBindings = useMemo(() => {
    if (isPreviewingOtherModel) {
      return new Map<string, ParsedKeyBinding>();
    }
    return draftBindings;
  }, [draftBindings, isPreviewingOtherModel]);

  const resolveKeyIndicesForHWCode = useCallback(
    (hwCode: number): number[] => {
      const customMatched: number[] = [];
      const fallbackMatched: number[] = [];
      for (const k of activeLayout.keys) {
        if (k.defaultTop === hwCode) {
          fallbackMatched.push(k.keyIndex);
        }
        const top = activeBindings.get(bindingKey(1, k.keyIndex));
        let effectiveCode = k.defaultTop;
        if (top && top.mode !== 'default') {
          effectiveCode = top.mode === 'single' ? (top.hwCodes[0] ?? 0) : 0;
        }
        if (effectiveCode === hwCode) {
          customMatched.push(k.keyIndex);
        }
      }
      return customMatched.length > 0 ? customMatched : fallbackMatched;
    },
    [activeBindings, activeLayout.keys]
  );

  useEffect(() => {
    pressedBrowserCodesRef.current.clear();
    setPressedKeyIndices(new Set());
    setTestedKeyIndices(new Set());
    setLastTestedEvent(null);
  }, [activeLayout.kind]);

  useEffect(() => {
    if (!isKeyTesterActive) {
      pressedBrowserCodesRef.current.clear();
      setPressedKeyIndices(new Set());
      return;
    }

    const syncPressedSet = () => {
      const next = new Set<number>();
      for (const indices of pressedBrowserCodesRef.current.values()) {
        for (const idx of indices) {
          next.add(idx);
        }
      }
      setPressedKeyIndices(next);
    };

    const isEditableTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      if (!(e.metaKey && e.code !== 'MetaLeft' && e.code !== 'MetaRight')) {
        e.preventDefault();
      }
      if (e.repeat) return;

      const hwCode = getHWCodeFromBrowserCode(e.code);
      const matched = hwCode ? resolveKeyIndicesForHWCode(hwCode) : [];
      if (matched.length > 0) {
        pressedBrowserCodesRef.current.set(e.code, matched);
        syncPressedSet();
        setTestedKeyIndices((prev) => {
          const next = new Set(prev);
          for (const idx of matched) next.add(idx);
          return next;
        });
      }
      const info = hwCode ? getHWKeyInfo(hwCode) : null;
      const label = info
        ? info[macLabels ? 'macLabel' : 'winLabel']
        : e.key === ' '
          ? 'Space'
          : e.key;
      setLastTestedEvent({ label, code: e.code });
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      if (!(e.metaKey && e.code !== 'MetaLeft' && e.code !== 'MetaRight')) {
        e.preventDefault();
      }
      if (pressedBrowserCodesRef.current.delete(e.code)) {
        syncPressedSet();
      }
    };

    const onBlur = () => {
      if (pressedBrowserCodesRef.current.size > 0) {
        pressedBrowserCodesRef.current.clear();
        setPressedKeyIndices(new Set());
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [isKeyTesterActive, macLabels, resolveKeyIndicesForHWCode]);

  const dirtyCount = useMemo(() => {
    if (isPreviewingOtherModel) return 0;
    const base = snapshot?.bindings ?? new Map<string, ParsedKeyBinding>();
    return findBindingMismatches(draftBindings, base, activeLayout.keys).length;
  }, [activeLayout.keys, draftBindings, isPreviewingOtherModel, snapshot]);

  const disabledTopKeys = useMemo(() => {
    if (!snapshot || isPreviewingOtherModel) return [];
    return activeLayout.keys.filter((k) => {
      if (k.defaultTop <= 0) return false;
      const b = draftBindings.get(bindingKey(1, k.keyIndex));
      return b?.mode === 'disabled' || (b?.mode === 'single' && (b.hwCodes[0] ?? 0) === 0);
    });
  }, [activeLayout.keys, draftBindings, isPreviewingOtherModel, snapshot]);

  const handleRestoreDisabledTopKeys = () => {
    if (disabledTopKeys.length === 0) return;
    setWarningMessage(null);
    setDraftBindings((prev) => {
      const next = cloneBindingsMap(prev);
      for (const k of disabledTopKeys) {
        next.set(bindingKey(1, k.keyIndex), {
          layer: 1,
          keyIndex: k.keyIndex,
          mode: 'single',
          hwCodes: [k.defaultTop],
        });
      }
      return next;
    });
    setStatusMessage(
      `${disabledTopKeys.length}개의 비활성 기본 키를 원래 키로 복구했습니다. 우측 상단의 [키보드에 저장] 버튼을 누르면 실제 키보드에 적용됩니다.`
    );
  };

  const handleUpdateSelectedBinding = (nextBinding: ParsedKeyBinding | null) => {
    const slotKey = bindingKey(activeLayer, selectedKeyIndex);
    setStatusMessage(null);
    setWarningMessage(null);
    setDraftBindings((prev) => {
      const next = cloneBindingsMap(prev);
      if (!nextBinding) {
        next.delete(slotKey);
      } else {
        next.set(slotKey, nextBinding);
      }
      return next;
    });
  };

  const handleDiscardChanges = () => {
    setDraftBindings(snapshot ? cloneBindingsMap(snapshot.bindings) : new Map());
    setWarningMessage(null);
    setStatusMessage('저장하지 않은 편집 내용을 취소했습니다.');
  };

  const handleSaveToKeyboard = async () => {
    if (!connected || !clientRef.current || isPreviewingOtherModel) return;
    const snapshotCustomCount = snapshot
      ? findBindingMismatches(snapshot.bindings, new Map(), activeLayout.keys).length
      : 0;
    if (snapshotCustomCount === 0) {
      const proceed = window.confirm(
        `현재 키보드에서 불러온 설정이 모두 기본값입니다 (일반 모드 상태일 수 있음).\n\n일반(표준) 모드에서 그대로 저장하면 기존에 커스텀 모드에 저장해 둔 다른 키 설정들이 모두 기본값으로 초기화될 수 있습니다.\n\n${customModeHint.fullInstruction} 커스텀 모드 불빛이 켜져 있는지 확인하셨다면 [확인]을 눌러 저장하세요.`
      );
      if (!proceed) {
        return;
      }
    }
    setErrorMessage(null);
    setWarningMessage(null);
    setStatusMessage(null);
    setIsBusy(true);
    const keyCount = connected.spec?.keyCount ?? activeLayout.keys.length;
    setSaveProgress({ done: 0, total: keyCount * 2 });
    try {
      await clientRef.current.writeKeyDefinitions(
        draftBindings,
        keyCount,
        activeLayout,
        (done, total) => {
          setSaveProgress({ done, total });
        },
        { startDelayMs: 250, packetDelayMs: 20, commitDelayMs: 1200 }
      );
      let verified = await clientRef.current.readAll(connected.spec?.supportsRgb ?? false);
      let mismatches = findBindingMismatches(
        verified.bindings,
        draftBindings,
        activeLayout.keys
      );

      const requestedCustomCount = findBindingMismatches(
        draftBindings,
        new Map(),
        activeLayout.keys
      ).length;
      const isAllFactoryDefaults =
        findBindingMismatches(verified.bindings, new Map(), activeLayout.keys).length === 0;

      if (mismatches.length > 0 && !(isAllFactoryDefaults && requestedCustomCount > 0)) {
        appendLog({
          direction: 'INFO',
          summary: `1차 검증에서 ${mismatches.length}개 슬롯 불일치 감지 — 30ms 저속 안전 모드로 자동 재전송`,
          hex: mismatches.map((m) => `L${m.layer}#${m.keyIndex}`).join(', '),
        });
        setSaveProgress({ done: 0, total: keyCount * 2 });
        await clientRef.current.writeKeyDefinitions(
          draftBindings,
          keyCount,
          activeLayout,
          (done, total) => {
            setSaveProgress({ done, total });
          },
          { startDelayMs: 350, packetDelayMs: 30, commitDelayMs: 1400 }
        );
        verified = await clientRef.current.readAll(connected.spec?.supportsRgb ?? false);
        mismatches = findBindingMismatches(
          verified.bindings,
          draftBindings,
          activeLayout.keys
        );
      }

      if (mismatches.length === 0) {
        setSnapshot(verified);
        setDraftBindings(cloneBindingsMap(verified.bindings));
        setStatusMessage(
          `키보드에 설정을 저장하고 정상 반영까지 확인했습니다! (${customModeHint.fullInstruction} 커스텀 모드 불빛이 켜진 상태에서 변경한 키가 작동합니다.)`
        );
      } else if (
        findBindingMismatches(verified.bindings, new Map(), activeLayout.keys).length === 0 &&
        requestedCustomCount > 0
      ) {
        appendLog({
          direction: 'INFO',
          summary: '0xF2 재조회 결과가 전부 공장 초기값으로 응답됨 — 일반(표준) 모드 가능성',
          hex: `custom=${requestedCustomCount}`,
        });
        setWarningMessage(
          `키보드로 저장 요청을 보냈습니다. 현재 일반(표준) 모드에서는 키보드 설정을 다시 읽어와도 기본값으로만 보이기 때문에 바로 확인이 어렵습니다. ${customModeHint.fullInstruction} 커스텀 모드 불빛을 켠 뒤 [다시 읽기]를 눌러 적용 여부를 확인해 주세요.`
        );
      } else {
        setSnapshot(verified);
        setShowPacketLog(true);
        const detail = mismatches
          .slice(0, 5)
          .map(
            (m) =>
              `${m.layer === 1 ? '일반(Top)' : 'FN 조합'} Key #${m.keyIndex} (요청:${m.expectedDesc} / 실제:${m.actualDesc})`
          )
          .join(', ');
        setErrorMessage(
          `저장 후 다시 확인한 결과 ${mismatches.length}개 키가 정상적으로 반영되지 않았습니다 [${detail}]. 아래 패킷 로그를 확인한 뒤 다시 저장해 주세요.`
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setShowPacketLog(true);
      setErrorMessage(`키보드 저장 중 오류가 발생했습니다: ${msg}`);
    } finally {
      setSaveProgress(null);
      setIsBusy(false);
    }
  };

  const handleExportPro = () => {
    const xml = serializeProProfileXml(
      selectedModel,
      activeLayout.keys.length,
      activeBindings
    );
    const blob = new Blob([xml], { type: 'application/xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    a.href = url;
    a.download = `GTune_${selectedModel}_${dateStamp}.pro`;
    a.click();
    URL.revokeObjectURL(url);
    setStatusMessage(`프로필 백업 파일(GTune_${selectedModel}_${dateStamp}.pro)을 다운로드했습니다.`);
  };

  const handleImportProFile = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    setErrorMessage(null);
    setWarningMessage(null);
    try {
      const text = await file.text();
      const parsed = parseProProfileXml(text);
      setDraftBindings(parsed.bindings);
      setStatusMessage(
        `"${file.name}" 프로필(${parsed.bindings.size}개 커스텀 슬롯)을 불러왔습니다. 상단의 [키보드에 저장]을 누르면 실제 키보드에 적용됩니다.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMessage(`프로필 불러오기 실패: ${msg}`);
    }
  };

  const activeDeviceHistoryKey = useMemo(() => {
    if (connected && !isPreviewingOtherModel) {
      return buildDeviceHistoryKey(
        connected.vid,
        connected.pid,
        connected.spec?.modelCode ?? selectedModel
      );
    }
    return buildDeviceHistoryKey(
      undefined,
      activePreset.defaultPid,
      selectedModel
    );
  }, [activePreset.defaultPid, connected, isPreviewingOtherModel, selectedModel]);

  useEffect(() => {
    setPressHistory(loadPressHistory(activeDeviceHistoryKey));
  }, [activeDeviceHistoryKey]);

  const rawPressCounts = !isPreviewingOtherModel && snapshot ? snapshot.pressCounts : null;

  const baselineSnapshot = useMemo(
    () => findBaselineSnapshot(pressHistory, heatmapCompareMode),
    [heatmapCompareMode, pressHistory]
  );

  const pressAnalytics = useMemo(
    () =>
      computePressAnalytics({
        counts: rawPressCounts,
        layout: activeLayout,
        macLabels,
        baseline: baselineSnapshot,
        mode: heatmapCompareMode,
        snapshotCount: pressHistory.length,
      }),
    [activeLayout, baselineSnapshot, heatmapCompareMode, macLabels, pressHistory.length, rawPressCounts]
  );

  const activePressCounts = pressAnalytics ? pressAnalytics.effectiveCounts : null;
  const activeRgbColors = !isPreviewingOtherModel && snapshot ? snapshot.rgbColors : null;

  const handleClearPressHistory = () => {
    clearPressHistory(activeDeviceHistoryKey);
    setPressHistory([]);
    setHeatmapCompareMode('total');
    setStatusMessage('이 브라우저에 저장된 타건 히스토리 기록을 초기화했습니다.');
  };

  const handleDownloadHeatmapCard = async () => {
    if (!pressAnalytics) return;
    setIsExportingCard(true);
    setErrorMessage(null);
    try {
      const filename = await downloadHeatmapCardPng({
        layout: activeLayout,
        modelTitle: activePreset.title,
        modelSubtitle: activePreset.subtitle,
        firmwareVersion: fwInfo?.chipLabel ?? snapshot?.firmwareVersion ?? 'N/A',
        macLabels,
        analytics: pressAnalytics,
      });
      setStatusMessage(`타건 히트맵 요약 카드(${filename})를 PNG로 저장했습니다.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMessage(`요약 카드 저장 실패: ${msg}`);
    } finally {
      setIsExportingCard(false);
    }
  };

  const handleCopyHeatmapCard = async () => {
    if (!pressAnalytics) return;
    setIsExportingCard(true);
    setErrorMessage(null);
    try {
      await copyHeatmapCardToClipboard({
        layout: activeLayout,
        modelTitle: activePreset.title,
        modelSubtitle: activePreset.subtitle,
        firmwareVersion: fwInfo?.chipLabel ?? snapshot?.firmwareVersion ?? 'N/A',
        macLabels,
        analytics: pressAnalytics,
      });
      setStatusMessage('타건 히트맵 요약 카드를 클립보드에 복사했습니다. (Cmd/Ctrl + V로 붙여넣기 가능)');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMessage(`클립보드 복사 실패: ${msg}`);
    } finally {
      setIsExportingCard(false);
    }
  };

  const selectedKeyDef = useMemo(
    () =>
      activeLayout.keys.find((k) => k.keyIndex === selectedKeyIndex) ??
      activeLayout.keys[0],
    [activeLayout.keys, selectedKeyIndex]
  );

  const customModeHint = getCustomModeHint(selectedModel);

  const stats = useMemo(() => {
    if (!snapshot || isPreviewingOtherModel) {
      return {
        totalPresses: 0,
        topPressedKey: null as { keyIndex: number; count: number } | null,
        customCount: 0,
      };
    }
    let totalPresses = 0;
    let topPressedKey: { keyIndex: number; count: number } | null = null;
    let customCount = 0;

    for (const k of activeLayout.keys) {
      const c = snapshot.pressCounts[k.keyIndex - 1] ?? 0;
      totalPresses += c;
      if (!topPressedKey || c > topPressedKey.count) {
        topPressedKey = { keyIndex: k.keyIndex, count: c };
      }

      const bTop = draftBindings.get(bindingKey(1, k.keyIndex));
      if (bTop && bTop.mode !== 'default') {
        if (
          bTop.mode === 'disabled' ||
          bTop.mode !== 'single' ||
          (bTop.hwCodes[0] !== 0 && bTop.hwCodes[0] !== k.defaultTop)
        ) {
          customCount++;
        }
      }
      const bFn = draftBindings.get(bindingKey(2, k.keyIndex));
      if (bFn && bFn.mode !== 'default') {
        const isDefaultEmpty = k.defaultFn === 0 && bFn.mode === 'disabled';
        if (
          !isDefaultEmpty &&
          (bFn.mode === 'disabled' ||
            bFn.mode !== 'single' ||
            (bFn.hwCodes[0] !== 0 && bFn.hwCodes[0] !== k.defaultFn))
        ) {
          customCount++;
        }
      }
    }

    return { totalPresses, topPressedKey, customCount };
  }, [activeLayout.keys, draftBindings, isPreviewingOtherModel, snapshot]);

  const webHidSupported = WebHidTransport.isSupported();
  const topBinding = activeBindings.get(bindingKey(1, selectedKeyDef.keyIndex));
  const fnBinding = activeBindings.get(bindingKey(2, selectedKeyDef.keyIndex));
  const currentLayerBinding = activeLayer === 1 ? topBinding : fnBinding;
  const selectedKeyPresses = activePressCounts
    ? activePressCounts[selectedKeyDef.keyIndex - 1] ?? 0
    : null;
  const selectedKeyRgb = activeRgbColors
    ? activeRgbColors[selectedKeyDef.keyIndex - 1] ?? null
    : null;
  const fwInfo = snapshot ? parseFirmwareInfo(snapshot.firmwareVersion) : null;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-block">
          <div className="brand-title-row">
            <h1>GTune For Web</h1>
            <span className="safety-pill">WebHID 통합 튜너 · 읽기 / 매핑 저장</span>
          </div>
          <p className="brand-subtitle">
            한성 무접점 BT 5.0 통합 웹 튜너 — GK868B · GK888B · GK893B · GK898B · GK998B
          </p>
        </div>

        <div className="connection-actions">
          {connected ? (
            <>
              <div className="device-chip connected">
                <span className="status-dot online" />
                <div>
                  <strong>{connected.spec?.displayName ?? connected.productName}</strong>
                  <span className="device-meta">
                    {formatHex4(connected.vid)}:{formatHex4(connected.pid)}
                    {connected.spec ? ` · Type ${connected.spec.deviceType}` : ''}
                    {fwInfo ? ` · FW ${fwInfo.chipLabel}` : ''}
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-save"
                onClick={handleSaveToKeyboard}
                disabled={isBusy || isPreviewingOtherModel || dirtyCount === 0}
              >
                {saveProgress
                  ? `저장 중 (${saveProgress.done}/${saveProgress.total})…`
                  : dirtyCount > 0
                    ? `키보드에 저장 (${dirtyCount}건 변경)`
                    : '키보드에 저장'}
              </button>
              {dirtyCount > 0 && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={handleDiscardChanges}
                  disabled={isBusy}
                >
                  변경 취소
                </button>
              )}
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleRefreshClick}
                disabled={isBusy}
              >
                {isBusy && !saveProgress ? '읽는 중…' : '다시 읽기'}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={handleDisconnectClick}
                disabled={isBusy}
              >
                연결 해제
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleConnectClick}
              disabled={!webHidSupported || isBusy}
            >
              {isBusy ? '연결 중…' : 'USB 키보드 연결 (WebHID)'}
            </button>
          )}
        </div>
      </header>

      {!webHidSupported && (
        <div className="banner banner-warning">
          현재 브라우저는 <strong>WebHID API</strong>를 지원하지 않습니다 (Safari 미지원).{' '}
          <strong>Google Chrome, Arc, Microsoft Edge, Brave</strong> 브라우저에서 접속해 주세요.
        </div>
      )}

      {!connected && webHidSupported && (
        <div className="banner banner-info">
          <span>
            <strong>연결 팁:</strong> USB 유선 연결 후에도 선택 창에 기기가 안 보이면, 키보드에서{' '}
            <strong>Fn + 왼쪽 Alt를 3초간 길게 눌러 Windows 모드로</strong> 전환한 뒤
            다시 연결해 주세요.
          </span>
        </div>
      )}

      {connected && !isPreviewingOtherModel && (
        <div className="banner banner-info">
          <span>
            <strong>커스텀 모드 안내:</strong> 일반(표준) 모드(불빛 꺼짐)에서는 원래 기본 키만
            작동하며 저장된 설정을 불러와도 기본값으로만 보입니다.{' '}
            <strong>변경한 키가 실제로 작동하고 저장 내용을 확인</strong>하려면 키보드의{' '}
            <strong>{customModeHint.shortcut}</strong>{customModeHint.action} 커스텀 모드 불빛을 켠 상태에서
            이용해 주세요.
          </span>
        </div>
      )}

      {errorMessage && <div className="banner banner-error">{errorMessage}</div>}
      {warningMessage && <div className="banner banner-warning">{warningMessage}</div>}
      {statusMessage && <div className="banner banner-success">{statusMessage}</div>}

      {disabledTopKeys.length > 0 && (
        <div className="banner banner-warning">
          <span>
            <strong>비활성 기본 키 감지:</strong> 현재 키보드에 저장된 설정에서 기본 레이어{' '}
            {disabledTopKeys
              .map((k) => {
                const info = getHWKeyInfo(k.defaultTop);
                return `Key #${k.keyIndex}(${macLabels ? info.macLabel : info.winLabel})`;
              })
              .join(', ')}{' '}
            키가 입력 없음(0개) 상태입니다.
          </span>
          <button
            type="button"
            className="btn btn-small"
            disabled={isBusy}
            onClick={handleRestoreDisabledTopKeys}
          >
            원래 키로 복구
          </button>
        </div>
      )}

      {isPreviewingOtherModel && connected?.spec && (
        <div className="banner banner-info">
          <span>
            현재 연결된 기기는 <strong>{connected.spec.displayName}</strong>이지만, 오프라인 배열
            미리보기로 <strong>{activePreset.title}</strong> ({activePreset.subtitle}) 레이아웃을
            표시하고 있습니다.
          </span>
          <button
            type="button"
            className="btn btn-small"
            onClick={() => {
              setSelectedModel(connected.spec!.modelCode);
              setSelectedKeyIndex(1);
            }}
          >
            내 키보드로 돌아가기
          </button>
        </div>
      )}

      <section className="toolbar-grid">
        <div className="control-card">
          <span className="control-label">통합 지원 모델 (배열 전환)</span>
          <div className="segmented-row">
            {MODEL_PREVIEW_PRESETS.map((preset) => {
              const isCurrent = preset.modelCode === selectedModel;
              const isHardwareMatch = connected?.spec?.modelCode === preset.modelCode;
              return (
                <button
                  key={preset.modelCode}
                  type="button"
                  className={`seg-btn ${isCurrent ? 'active' : ''}`}
                  onClick={() => {
                    setSelectedModel(preset.modelCode);
                    setSelectedKeyIndex(1);
                  }}
                >
                  <span>{preset.title}</span>
                  {isHardwareMatch && <span className="hw-dot" title="현재 연결된 키보드" />}
                </button>
              );
            })}
          </div>
        </div>

        <div className="control-card">
          <span className="control-label">커스텀 모드 레이어</span>
          <div className="segmented-row">
            <button
              type="button"
              className={`seg-btn ${activeLayer === 1 ? 'active' : ''}`}
              onClick={() => setActiveLayer(1)}
            >
              일반 입력 (Top)
            </button>
            <button
              type="button"
              className={`seg-btn ${activeLayer === 2 ? 'active' : ''}`}
              onClick={() => setActiveLayer(2)}
            >
              FN 조합 레이어
            </button>
          </div>
        </div>

        <div className="control-card">
          <span className="control-label">시각화 모드</span>
          <div className="segmented-row">
            <button
              type="button"
              className={`seg-btn ${viewMode === 'mapping' ? 'active' : ''}`}
              onClick={() => setViewMode('mapping')}
            >
              키 매핑
            </button>
            <button
              type="button"
              className={`seg-btn ${viewMode === 'heatmap' ? 'active' : ''}`}
              onClick={() => setViewMode('heatmap')}
            >
              타건 횟수 히트맵
            </button>
            <button
              type="button"
              className={`seg-btn ${viewMode === 'rgb' ? 'active' : ''}`}
              onClick={() => setViewMode('rgb')}
            >
              RGB 상태
            </button>
          </div>
        </div>

        <div className="control-card">
          <span className="control-label">키캡 표기 및 프로필 백업</span>
          <div className="segmented-row">
            <button
              type="button"
              className={`seg-btn ${macLabels ? 'active' : ''}`}
              onClick={() => setMacLabels(true)}
            >
              macOS
            </button>
            <button
              type="button"
              className={`seg-btn ${!macLabels ? 'active' : ''}`}
              onClick={() => setMacLabels(false)}
            >
              Win
            </button>
            <button type="button" className="seg-btn" onClick={handleExportPro}>
              .pro 백업
            </button>
            <button
              type="button"
              className="seg-btn"
              disabled={isPreviewingOtherModel}
              onClick={() => fileInputRef.current?.click()}
            >
              .pro 불러오기
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".pro,.xml"
              style={{ display: 'none' }}
              onChange={handleImportProFile}
            />
          </div>
        </div>
      </section>

      <section className="stats-strip">
        <div className="stat-box">
          <span className="stat-title">현재 배열 규격</span>
          <strong className="stat-value">
            {activePreset.title} · {activeLayout.keys.length}키
          </strong>
          <span className="stat-hint">{activePreset.subtitle}</span>
        </div>
        <div className="stat-box">
          <span className="stat-title">펌웨어 버전 (0xF9)</span>
          <strong className="stat-value">
            {fwInfo && !isPreviewingOtherModel ? fwInfo.cardValue : '미연결'}
          </strong>
          <span className="stat-hint">
            {connected
              ? fwInfo?.modelName && !isPreviewingOtherModel
                ? `${fwInfo.modelName} · USB Config (0x008C:0x0001)`
                : 'USB 유선 Config 채널 (0x008C:0x0001)'
              : '유선(USB) + Windows 모드 연결 후 조회 가능'}
          </span>
        </div>
        <div className="stat-box">
          <span className="stat-title">커스텀 매핑 슬롯</span>
          <strong className="stat-value">
            {snapshot && !isPreviewingOtherModel
              ? `${stats.customCount}개${dirtyCount > 0 ? ` (미저장 ${dirtyCount}건)` : ''}`
              : '—'}
          </strong>
          <span className="stat-hint">공장 초기값 대비 변경된 Top / FN 키 수</span>
        </div>
        <div className="stat-box">
          <span className="stat-title">누적 스위치 타건 수 (0xE3)</span>
          <strong className="stat-value">
            {snapshot && !isPreviewingOtherModel
              ? `${stats.totalPresses.toLocaleString('ko-KR')}회`
              : '—'}
          </strong>
          <span className="stat-hint">
            {stats.topPressedKey && stats.topPressedKey.count > 0
              ? `최다 입력: Key #${stats.topPressedKey.keyIndex} (${stats.topPressedKey.count.toLocaleString('ko-KR')}회)`
              : '키보드 MCU 내부 카운터 기준'}
          </span>
        </div>
      </section>

      <main className="workspace-main">
        <div className="keyboard-stage-card">
          <div className="stage-header">
            <div>
              <h2>
                {showCalibration
                  ? '스위치 보정 (무접점 캘리브레이션)'
                  : `${activePreset.title} (${activePreset.subtitle}) — ${
                      activeLayer === 1 ? '일반 입력 (Top)' : 'FN 조합 레이어'
                    }`}
              </h2>
              <p className="stage-caption">
                {showCalibration
                  ? '무접점 키보드의 정전용량 기준점(릴리즈)과 눌림 임계값(프레스)을 다시 측정해 입력 오류를 보정합니다.'
                  : isKeyTesterActive
                    ? '키 테스트 모드: Tab·Space·방향키 스크롤을 막고 입력 확인된 키를 초록색 점으로 기록합니다.'
                    : '변경하고 싶은 키캡을 클릭한 뒤, 아래 키 매핑 편집 패널에서 새 키를 선택하세요.'}
              </p>
            </div>
            <div className="stage-actions">
              <button
                type="button"
                className={`btn btn-small ${isKeyTesterActive ? 'btn-tester-active' : 'btn-secondary'}`}
                disabled={calibrationRunning !== null}
                onClick={(e) => {
                  e.currentTarget.blur();
                  void handleToggleKeyTester();
                }}
              >
                {isKeyTesterActive ? '키 테스트: 켜짐' : '키 테스트'}
              </button>
              {isKeyTesterActive && !showCalibration && testedKeyIndices.size > 0 && (
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={(e) => {
                    e.currentTarget.blur();
                    setTestedKeyIndices(new Set());
                    setLastTestedEvent(null);
                  }}
                >
                  기록 초기화
                </button>
              )}
              <button
                type="button"
                className={`btn btn-small ${showCalibration ? 'btn-calib-active' : 'btn-secondary'}`}
                disabled={calibrationRunning !== null}
                onClick={(e) => {
                  e.currentTarget.blur();
                  void handleToggleCalibration();
                }}
              >
                {showCalibration ? '스위치 보정: 열림' : '스위치 보정'}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-small"
                onClick={() => setShowPacketLog((v) => !v)}
              >
                {showPacketLog ? 'HID 패킷 로그 닫기' : `HID 패킷 로그 (${packetLogs.length})`}
              </button>
            </div>
          </div>

          {showCalibration ? (
            <CalibrationPanel
              isConnected={connected !== null}
              isBusy={isBusy}
              pendingMode={calibrationPending}
              runningMode={calibrationRunning}
              isKeyInputLocked={isKeyInputLocked}
              feedback={calibrationFeedback}
              onPrepareRelease={handlePrepareReleaseCalibration}
              onPreparePress={() => {
                void handlePreparePressCalibration();
              }}
              onConfirmStart={() => {
                void handleConfirmStartCalibration();
              }}
              onCancelPending={() => {
                void handleCancelCalibrationPending();
              }}
              onEmergencyUnlock={() => {
                void handleEmergencyUnlockKeyInput();
              }}
            />
          ) : (
            <>
              {isKeyTesterActive && (
            <div className="tester-status-bar">
              <span>
                실시간 키 테스트 중 — <strong>확인: {testedKeyIndices.size}/{activeLayout.keys.length}키</strong> · 동시 입력 {pressedKeyIndices.size}키
              </span>
              <span className="tester-last-code">
                {lastTestedEvent
                  ? `최근 입력: ${lastTestedEvent.label} (${lastTestedEvent.code})`
                  : '아무 키나 눌러보세요 (Fn · OS 단축키 제외)'}
              </span>
            </div>
          )}

          {viewMode === 'heatmap' && (
            <div className="heatmap-toolbar">
              <div className="heatmap-compare-group">
                <span className="heatmap-toolbar-label">히트맵 기준</span>
                <div className="segmented-row">
                  {([
                    ['total', '전체 누적'],
                    ['prev', '직전 기록 대비'],
                    ['7d', '7일 전 대비'],
                    ['30d', '30일 전 대비'],
                  ] as const).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      className={`seg-btn ${heatmapCompareMode === mode ? 'active' : ''}`}
                      disabled={mode !== 'total' && pressHistory.length < 2}
                      onClick={() => setHeatmapCompareMode(mode)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <span className="heatmap-history-meta">
                  {pressHistory.length > 0
                    ? `로컬 기록 ${pressHistory.length}일치 저장됨${baselineSnapshot && heatmapCompareMode !== 'total' ? ` (기준: ${baselineSnapshot.dateKey})` : ''}`
                    : '연결 후 0xE3 조회 시 자동 기록됩니다'}
                </span>
              </div>

              <div className="heatmap-export-actions">
                {pressHistory.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-small"
                    onClick={handleClearPressHistory}
                  >
                    기록 초기화
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-secondary btn-small"
                  disabled={!pressAnalytics || isExportingCard}
                  onClick={handleCopyHeatmapCard}
                >
                  이미지 복사
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-small"
                  disabled={!pressAnalytics || isExportingCard}
                  onClick={handleDownloadHeatmapCard}
                >
                  {isExportingCard ? '생성 중…' : '요약 카드 PNG 저장'}
                </button>
              </div>
            </div>
          )}

          <KeyboardView
            layout={activeLayout}
            activeLayer={activeLayer}
            macLabels={macLabels}
            viewMode={viewMode}
            bindings={activeBindings}
            pressCounts={activePressCounts}
            rgbColors={activeRgbColors}
            selectedKeyIndex={selectedKeyDef.keyIndex}
            pressedKeyIndices={pressedKeyIndices}
            testedKeyIndices={isKeyTesterActive ? testedKeyIndices : undefined}
            onSelectKey={setSelectedKeyIndex}
          />

          {viewMode === 'heatmap' && pressAnalytics && (
            <div className="heatmap-insights-grid">
              <div className="insight-card">
                <span className="insight-title">최다 입력 TOP 5</span>
                <div className="top-key-chips">
                  {pressAnalytics.topKeys.length > 0 ? (
                    pressAnalytics.topKeys.map((k, idx) => (
                      <span key={k.keyIndex} className="top-key-chip">
                        <strong>{idx + 1}. {k.label}</strong>
                        <span>{k.count.toLocaleString('ko-KR')}회 ({k.sharePercent.toFixed(1)}%)</span>
                      </span>
                    ))
                  ) : (
                    <span className="insight-muted">기간 내 추가 입력이 없습니다.</span>
                  )}
                </div>
              </div>

              <div className="insight-card">
                <span className="insight-title">왼손 / 오른손 타건 밸런스</span>
                <div className="balance-row">
                  <span>왼손 {pressAnalytics.leftHandPercent}% ({pressAnalytics.leftHandCount.toLocaleString('ko-KR')})</span>
                  <span>오른손 {pressAnalytics.rightHandPercent}% ({pressAnalytics.rightHandCount.toLocaleString('ko-KR')})</span>
                </div>
                <div className="balance-track">
                  <div
                    className="balance-fill-left"
                    style={{ width: `${pressAnalytics.leftHandPercent}%` }}
                  />
                </div>
                <span className="insight-muted">
                  {pressAnalytics.isResetDetected
                    ? '펌웨어 초기화로 카운터 리셋이 감지되어 현재 누적값으로 표시합니다.'
                    : `최다 키 스위치 수명 사용률: ${pressAnalytics.wearPercent.toFixed(3)}% (${(SWITCH_LIFETIME_PRESSES / 10_000).toLocaleString('ko-KR')}만 회 기준)`}
                </span>
              </div>
                </div>
              )}
            </>
          )}
        </div>

        {!isKeyTesterActive && !showCalibration && (
          <KeyMapperPanel
            selectedKey={selectedKeyDef}
            activeLayer={activeLayer}
            macLabels={macLabels}
            currentBinding={currentLayerBinding}
            isDisabled={isBusy || isPreviewingOtherModel}
            onUpdateBinding={handleUpdateSelectedBinding}
          />
        )}

        <section className="inspector-grid">
          <div className="inspector-card">
            <div className="inspector-header">
              <h3>
                선택된 스위치 상세 정보 — <code>Key #{selectedKeyDef.keyIndex}</code>
              </h3>
              <span className="unit-badge">
                {selectedKeyDef.w}u × {selectedKeyDef.h}u
              </span>
            </div>

            <div className="detail-rows">
              <div className="detail-row">
                <span className="detail-key">일반 입력 (TopLayer · 단독)</span>
                <span className="detail-val">
                  {describeBinding(topBinding, selectedKeyDef.defaultTop, macLabels)}
                </span>
              </div>
              <div className="detail-row">
                <span className="detail-key">FN 조합 레이어 (FnLayer)</span>
                <span className="detail-val">
                  {describeBinding(fnBinding, selectedKeyDef.defaultFn, macLabels)}
                </span>
              </div>
              <div className="detail-row">
                <span className="detail-key">누적 타건 횟수 (0xE3)</span>
                <span className="detail-val">
                  {selectedKeyPresses !== null
                    ? `${selectedKeyPresses.toLocaleString('ko-KR')}회${
                        stats.totalPresses > 0
                          ? ` (전체의 ${((selectedKeyPresses / stats.totalPresses) * 100).toFixed(2)}%)`
                          : ''
                      }`
                    : '키보드 연결 시 표시됩니다'}
                </span>
              </div>
              <div className="detail-row">
                <span className="detail-key">개별 RGB 상태 (0xE2)</span>
                <span className="detail-val">
                  {selectedKeyRgb
                    ? `R:${selectedKeyRgb.r} G:${selectedKeyRgb.g} B:${selectedKeyRgb.b}`
                    : connected?.spec && !connected.spec.supportsRgb
                      ? '단색 / Non-RGB 모델 (해당 없음)'
                      : 'RGB 지원 모델 연결 시 표시됩니다'}
                </span>
              </div>
            </div>

            {(topBinding?.mode === 'macro' || fnBinding?.mode === 'macro') && (
              <div className="macro-preview">
                <strong>매크로 이벤트 시퀀스</strong>
                <div className="macro-steps">
                  {(activeLayer === 1 ? topBinding?.macroEvents : fnBinding?.macroEvents)?.map(
                    (ev, i) => {
                      const info = getHWKeyInfo(ev.hwCode);
                      return (
                        <span key={i} className="macro-chip">
                          {ev.isDown ? '↓' : '↑'} {macLabels ? info.macLabel : info.winLabel} (
                          {ev.delayMs}ms)
                        </span>
                      );
                    }
                  )}
                </div>
              </div>
            )}
          </div>

          {showPacketLog && (
            <div className="packet-card">
              <div className="inspector-header">
                <h3>실시간 WebHID 64B 패킷 인스펙터</h3>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => setPacketLogs([])}
                >
                  로그 비우기
                </button>
              </div>
              <div className="packet-list">
                {packetLogs.length === 0 ? (
                  <p className="empty-log">수수신된 HID 패킷이 없습니다.</p>
                ) : (
                  packetLogs.map((log) => (
                    <div key={log.id} className={`packet-item dir-${log.direction.toLowerCase()}`}>
                      <span className="pkt-time">{log.timestamp}</span>
                      <span className="pkt-dir">{log.direction}</span>
                      <span className="pkt-sum">{log.summary}</span>
                      <code className="pkt-hex">{log.hex}</code>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </section>
      </main>
    </div>
  );
};
