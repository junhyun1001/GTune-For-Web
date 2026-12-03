import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { bindingKey, ParsedKeyBinding } from '../src/hid/gkProtocol';
import { KEYBOARD_LAYOUTS } from '../src/models/layouts';
import {
  InstalledMockHid,
  installMockNavigatorHid,
  VirtualGKDevice,
} from './helpers/virtualGkDevice';

let mockHid: InstalledMockHid | null = null;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  mockHid?.restore();
  mockHid = null;
});

async function connectVirtualKeyboard(device: VirtualGKDevice): Promise<void> {
  mockHid = installMockNavigatorHid(device);
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: 'USB 키보드 연결 (WebHID)' }));
  await waitFor(() => {
    expect(screen.getByText(/GK888B RGB/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다시 읽기' })).toBeEnabled();
  });
}

describe('App integration — safety guards and full HID workflows', () => {
  it('shows WebHID unsupported warning and disables connect button when navigator.hid is absent', () => {
    mockHid = installMockNavigatorHid(null);
    render(<App />);

    expect(screen.getByText(/WebHID API/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'USB 키보드 연결 (WebHID)' })).toBeDisabled();
  });

  it('connects, edits a key, saves to flash, and passes 0xF2 read-back verification', async () => {
    const device = new VirtualGKDevice({
      productId: 0x502f,
      layout: KEYBOARD_LAYOUTS['82'],
    });
    await connectVirtualKeyboard(device);

    // Key #1 (Esc) is selected by default; remap it to Caps Lock (HWCode 42)
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByTitle('Caps Lock (하드웨어 코드 42)'));
    const saveBtn = screen.getByRole('button', { name: '키보드에 저장 (1건 변경)' });
    expect(saveBtn).toBeEnabled();

    vi.useFakeTimers();
    fireEvent.click(saveBtn);
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    vi.useRealTimers();

    expect(device.writeSessionCount).toBe(1);
    expect(
      screen.getByText(/키보드에 설정을 저장하고 정상 반영까지 확인했습니다!/)
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '키보드에 저장' })).toBeDisabled();
  });

  it('automatically retries in 30ms safe mode when 1st write drops a slot, then succeeds', async () => {
    const device = new VirtualGKDevice({
      productId: 0x502f,
      layout: KEYBOARD_LAYOUTS['82'],
      initialBindings: new Map([
        [bindingKey(1, 2), { layer: 1, keyIndex: 2, mode: 'single', hwCodes: [43] }],
      ]),
      dropSlotsOnWriteAttempt: new Map([[1, new Set([bindingKey(1, 1)])]]),
    });
    await connectVirtualKeyboard(device);

    fireEvent.click(screen.getByTitle('Caps Lock (하드웨어 코드 42)'));
    const saveBtn = screen.getByRole('button', { name: '키보드에 저장 (1건 변경)' });

    vi.useFakeTimers();
    fireEvent.click(saveBtn);
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    vi.useRealTimers();

    expect(device.writeSessionCount).toBe(2);
    expect(
      screen.getByText(/키보드에 설정을 저장하고 정상 반영까지 확인했습니다!/)
    ).toBeInTheDocument();
  });

  it('skips redundant 2nd flash write in Standard Mode, warns clearly, and reflects saved key after enabling Custom Mode + refresh', async () => {
    const device = new VirtualGKDevice({
      productId: 0x502f,
      layout: KEYBOARD_LAYOUTS['82'],
      customModeEnabled: false,
    });
    await connectVirtualKeyboard(device);

    vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByTitle('Caps Lock (하드웨어 코드 42)'));
    const saveBtn = screen.getByRole('button', { name: '키보드에 저장 (1건 변경)' });

    vi.useFakeTimers();
    fireEvent.click(saveBtn);
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    vi.useRealTimers();

    expect(device.writeSessionCount).toBe(1);
    expect(
      screen.getByText(/현재 일반\(표준\) 모드에서는 키보드 설정을 다시 읽어와도 기본값으로만 보이기 때문에/)
    ).toBeInTheDocument();

    // User enables Custom Mode (Fn + Del) and clicks [다시 읽기]
    device.customModeEnabled = true;
    fireEvent.click(screen.getByRole('button', { name: '다시 읽기' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '키보드에 저장' })).toBeDisabled();
      expect(screen.getByText(/단일 키 변경 — .*Caps Lock/)).toBeInTheDocument();
    });
  });

  it('preserves existing custom bindings on refresh when keyboard is switched to Standard Mode', async () => {
    const device = new VirtualGKDevice({
      productId: 0x502f,
      layout: KEYBOARD_LAYOUTS['82'],
      customModeEnabled: true,
      initialBindings: new Map([
        [bindingKey(1, 1), { layer: 1, keyIndex: 1, mode: 'single', hwCodes: [42] }],
        [bindingKey(1, 2), { layer: 1, keyIndex: 2, mode: 'single', hwCodes: [43] }],
      ]),
    });
    await connectVirtualKeyboard(device);

    // User switches keyboard to Standard Mode and clicks [다시 읽기]
    device.customModeEnabled = false;
    fireEvent.click(screen.getByRole('button', { name: '다시 읽기' }));

    await waitFor(() => {
      expect(
        screen.getByText(/기존 커스텀 설정\(2개\)을 보호하기 위해 화면을 덮어쓰지 않았습니다/)
      ).toBeInTheDocument();
    });

    // Existing custom key #1 (Caps Lock) is still preserved in UI
    expect(screen.getByText(/단일 키 변경 — .*Caps Lock/)).toBeInTheDocument();
  });

  it('blocks saving when initial read returned 0 custom slots and user cancels confirmation', async () => {
    const device = new VirtualGKDevice({
      productId: 0x502f,
      layout: KEYBOARD_LAYOUTS['82'],
      customModeEnabled: false,
    });
    await connectVirtualKeyboard(device);

    expect(
      screen.getByText(/키보드에서 모든 키가 기본값으로 읽혔습니다/)
    ).toBeInTheDocument();

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByTitle('Caps Lock (하드웨어 코드 42)'));
    fireEvent.click(screen.getByRole('button', { name: '키보드에 저장 (1건 변경)' }));

    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(device.writeSessionCount).toBe(0);
  });

  it('reports verification failure and opens packet inspector when partial slot writes keep failing after retry', async () => {
    const device = new VirtualGKDevice({
      productId: 0x502f,
      layout: KEYBOARD_LAYOUTS['82'],
      initialBindings: new Map([
        [bindingKey(1, 2), { layer: 1, keyIndex: 2, mode: 'single', hwCodes: [43] }],
      ]),
      dropSlotsOnWriteAttempt: new Map([
        [1, new Set([bindingKey(1, 1)])],
        [2, new Set([bindingKey(1, 1)])],
      ]),
    });
    await connectVirtualKeyboard(device);

    fireEvent.click(screen.getByTitle('Caps Lock (하드웨어 코드 42)'));
    const saveBtn = screen.getByRole('button', { name: '키보드에 저장 (1건 변경)' });

    vi.useFakeTimers();
    fireEvent.click(saveBtn);
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    vi.useRealTimers();

    expect(device.writeSessionCount).toBe(2);
    expect(
      screen.getByText(/저장 후 다시 확인한 결과 1개 키가 정상적으로 반영되지 않았습니다/)
    ).toBeInTheDocument();
    expect(screen.getByText('실시간 WebHID 64B 패킷 인스펙터')).toBeInTheDocument();
  });

  it('locks saving, editing, and .pro import while previewing another model', async () => {
    const device = new VirtualGKDevice({
      productId: 0x502f,
      layout: KEYBOARD_LAYOUTS['82'],
    });
    await connectVirtualKeyboard(device);

    // Switch preview tab to GK898B (108-key) while GK888B (82-key) is connected
    fireEvent.click(screen.getByRole('button', { name: 'GK898B' }));

    expect(screen.getByText(/오프라인 배열 미리보기로/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '키보드에 저장' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '.pro 불러오기' })).toBeDisabled();
    expect(screen.getByTitle('Caps Lock (하드웨어 코드 42)')).toBeDisabled();

    // Return to connected keyboard
    fireEvent.click(screen.getByRole('button', { name: '내 키보드로 돌아가기' }));
    expect(screen.queryByText(/오프라인 배열 미리보기로/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '.pro 불러오기' })).toBeEnabled();
  });

  it('detects disabled default top-layer keys and restores them via recovery button', async () => {
    const initialBindings = new Map<string, ParsedKeyBinding>([
      [bindingKey(1, 1), { layer: 1, keyIndex: 1, mode: 'disabled', hwCodes: [] }],
    ]);
    const device = new VirtualGKDevice({
      productId: 0x502f,
      layout: KEYBOARD_LAYOUTS['82'],
      initialBindings,
    });
    await connectVirtualKeyboard(device);

    expect(screen.getByText(/비활성 기본 키 감지:/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '원래 키로 복구' }));

    expect(screen.queryByText(/비활성 기본 키 감지:/)).not.toBeInTheDocument();
    expect(
      screen.getByText(/1개의 비활성 기본 키를 원래 키로 복구했습니다/)
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '키보드에 저장 (1건 변경)' })).toBeEnabled();
  });

  it('clears connected state when USB disconnect event fires', async () => {
    const device = new VirtualGKDevice({
      productId: 0x502f,
      layout: KEYBOARD_LAYOUTS['82'],
    });
    await connectVirtualKeyboard(device);

    act(() => {
      mockHid?.triggerDisconnect();
    });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'USB 키보드 연결 (WebHID)' })).toBeInTheDocument();
    });
  });

  it('replaces keyboard layout with calibration tab and hides key mapper panel while open', async () => {
    const device = new VirtualGKDevice({
      productId: 0x502f,
      layout: KEYBOARD_LAYOUTS['82'],
    });
    await connectVirtualKeyboard(device);

    expect(screen.getByTitle('Caps Lock (하드웨어 코드 42)')).toBeInTheDocument();
    expect(document.querySelector('.keyboard-plate')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '스위치 보정' }));

    expect(screen.getByRole('button', { name: '스위치 보정: 열림' })).toBeInTheDocument();
    expect(document.querySelector('.keyboard-plate')).toBeNull();
    expect(screen.queryByTitle('Caps Lock (하드웨어 코드 42)')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /1\. 릴리즈 캘리브레이션/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '스위치 보정: 열림' }));

    expect(document.querySelector('.keyboard-plate')).not.toBeNull();
    expect(screen.getByTitle('Caps Lock (하드웨어 코드 42)')).toBeInTheDocument();
  });

  it('runs release calibration 2-step flow and unlocks keyboard input afterwards', async () => {
    const device = new VirtualGKDevice({
      productId: 0x502f,
      layout: KEYBOARD_LAYOUTS['82'],
    });
    await connectVirtualKeyboard(device);

    fireEvent.click(screen.getByRole('button', { name: '스위치 보정' }));
    fireEvent.click(screen.getByRole('button', { name: /1\. 릴리즈 캘리브레이션/ }));

    expect(screen.getByText('릴리즈 캘리브레이션 실행 전 확인')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '보정 시작' }));

    await waitFor(() => {
      expect(
        screen.getByText(/릴리즈 캘리브레이션이 완료되었습니다/)
      ).toBeInTheDocument();
    });
    expect(device.sentReports.some((pkt) => pkt[1] === 0xdb)).toBe(true);
    expect(device.keyLockHistory).toEqual([false, true]);
    expect(device.keyInputEnabled).toBe(true);
  });

  it('locks key input before press calibration confirmation and unlocks after completion', async () => {
    const device = new VirtualGKDevice({
      productId: 0x502f,
      layout: KEYBOARD_LAYOUTS['82'],
    });
    await connectVirtualKeyboard(device);

    fireEvent.click(screen.getByRole('button', { name: '스위치 보정' }));
    fireEvent.click(screen.getByRole('button', { name: /2\. 프레스 캘리브레이션/ }));

    await waitFor(() => {
      expect(
        screen.getByText('프레스 캘리브레이션 실행 전 확인 (키 입력 일시 잠금됨)')
      ).toBeInTheDocument();
    });
    expect(device.keyInputEnabled).toBe(false);
    expect(screen.getByText('키 입력 일시 잠금 중')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '보정 시작' }));

    await waitFor(() => {
      expect(
        screen.getByText(/프레스 캘리브레이션이 완료되었습니다/)
      ).toBeInTheDocument();
    });
    expect(device.sentReports.some((pkt) => pkt[1] === 0xdd)).toBe(true);
    expect(device.keyLockHistory).toEqual([false, true]);
    expect(device.keyInputEnabled).toBe(true);
  });

  it('unlocks keyboard input when user cancels pending press calibration', async () => {
    const device = new VirtualGKDevice({
      productId: 0x502f,
      layout: KEYBOARD_LAYOUTS['82'],
    });
    await connectVirtualKeyboard(device);

    fireEvent.click(screen.getByRole('button', { name: '스위치 보정' }));
    fireEvent.click(screen.getByRole('button', { name: /2\. 프레스 캘리브레이션/ }));

    await waitFor(() => {
      expect(device.keyInputEnabled).toBe(false);
    });

    fireEvent.click(screen.getByRole('button', { name: '취소' }));

    await waitFor(() => {
      expect(
        screen.getByText('보정을 취소했고 키 입력 잠금을 해제했습니다.')
      ).toBeInTheDocument();
    });
    expect(device.keyLockHistory).toEqual([false, true]);
    expect(device.keyInputEnabled).toBe(true);
  });

  it('always unlocks keyboard input and opens packet inspector when calibration times out', async () => {
    const device = new VirtualGKDevice({
      productId: 0x502f,
      layout: KEYBOARD_LAYOUTS['82'],
      failPressCalibration: true,
    });
    await connectVirtualKeyboard(device);

    fireEvent.click(screen.getByRole('button', { name: '스위치 보정' }));
    fireEvent.click(screen.getByRole('button', { name: /2\. 프레스 캘리브레이션/ }));

    await waitFor(() => {
      expect(device.keyInputEnabled).toBe(false);
    });

    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: '보정 시작' }));
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    vi.useRealTimers();

    expect(device.keyInputEnabled).toBe(true);
    expect(device.keyLockHistory).toEqual([false, true]);
    expect(screen.getByText(/프레스 캘리브레이션 실패:/)).toBeInTheDocument();
    expect(screen.getByText('실시간 WebHID 64B 패킷 인스펙터')).toBeInTheDocument();
  });
});
