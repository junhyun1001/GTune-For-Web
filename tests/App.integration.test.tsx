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
      screen.getByText(/키보드 플래시 저장 및 0xF2 재검증을 모두 통과했습니다!/)
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '키보드에 저장' })).toBeDisabled();
  });

  it('automatically retries in 30ms safe mode when 1st write drops a slot, then succeeds', async () => {
    const device = new VirtualGKDevice({
      productId: 0x502f,
      layout: KEYBOARD_LAYOUTS['82'],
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
      screen.getByText(/키보드 플래시 저장 및 0xF2 재검증을 모두 통과했습니다!/)
    ).toBeInTheDocument();
  });

  it('reports verification failure and opens packet inspector when keyboard ignores writes (Standard Mode)', async () => {
    const device = new VirtualGKDevice({
      productId: 0x502f,
      layout: KEYBOARD_LAYOUTS['82'],
      standardModeIgnoreFlash: true,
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
      screen.getByText(/0xF2 재조회 결과 1개 슬롯이 플래시에 반영되지 않았습니다/)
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
});
