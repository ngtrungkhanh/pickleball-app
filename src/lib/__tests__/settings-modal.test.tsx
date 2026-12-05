// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SettingsModal } from '@/components/SettingsModal';
import { savePlayerSeasonSettingsBatchAction } from '@/app/actions';
import { GUEST_ID } from '@/lib/guest';

const mockRefresh = vi.fn();
const mockPush = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: mockRefresh,
    push: mockPush,
  }),
}));

vi.mock('@/app/actions', () => ({
  addPlayerAction: vi.fn(async () => ({ success: true })),
  createSeasonAction: vi.fn(async () => ({ success: true })),
  deleteChampionImageAction: vi.fn(async () => ({ success: true })),
  deleteSeasonAction: vi.fn(async () => ({ success: true })),
  endSeasonAction: vi.fn(async () => ({ success: true })),
  setActiveSeasonAction: vi.fn(async () => ({ success: true })),
  updatePlayerAction: vi.fn(async () => ({ success: true })),
  uploadChampionImageAction: vi.fn(async () => ({ success: true })),
  savePlayerSeasonSettingsBatchAction: vi.fn(async () => ({ success: true })),
  updateSeasonFineAction: vi.fn(async () => ({ success: true })),
}));

const baseProps = () => ({
  open: true,
  onClose: vi.fn(),
  canEdit: true,
  onUnlock: vi.fn(() => true),
  onLock: vi.fn(),
  players: [
    { id: 'p1', name: 'An', active: true, pay_fine: true, hidden: false },
    { id: 'p2', name: 'Bình', active: false, pay_fine: true, hidden: false },
    { id: GUEST_ID, name: 'Khách', active: true, pay_fine: false, hidden: true },
  ],
  matches: [],
  seasons: [
    { id: 's1', name: 'Season 1', active: false, lose_money: 5000 },
    { id: 's2', name: 'Season 2', active: true, lose_money: 10000 },
  ],
  config: { active_season: 'Season 2', lose_money: '10000' },
  playerSeasonSettings: [
    { id: 'Season 2:p1', player_id: 'p1', season: 'Season 2', active: true, pay_fine: true, hidden: false, deleted_at: null },
    { id: 'Season 2:p2', player_id: 'p2', season: 'Season 2', active: false, pay_fine: true, hidden: false, deleted_at: null },
  ],
  onDataChanged: vi.fn(async () => {}),
});

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('SettingsModal player settings UI', () => {
  it('toggles member flags without prematurely triggering confirm save on mouse drag or toggle', async () => {
    const props = baseProps();
    const { container } = render(<SettingsModal {...props} />);

    await waitFor(() => {
      expect(screen.getByDisplayValue('An')).toBeTruthy();
    });

    const checkboxes = screen.getAllByRole('checkbox');
    // p1 (An): [0] active, [1] pay_fine, [2] hidden
    // p2 (Bình): [3] active, [4] pay_fine, [5] hidden
    // Guest: [6] active (disabled)
    expect((checkboxes[6] as HTMLInputElement).disabled).toBe(true);

    // Toggle An's "Danh sách chọn" off
    fireEvent.click(checkboxes[0]);
    expect(screen.getByText('1 chưa lưu')).toBeTruthy();
    expect(screen.queryByText('Cài đặt chưa được lưu')).toBeNull();

    // Simulate mouse drag downward inside the member list (previously triggered trackMouse swipe-down!)
    const listArea = container.querySelector('.overflow-y-auto')!;
    fireEvent.mouseDown(listArea, { clientX: 120, clientY: 120 });
    fireEvent.mouseMove(listArea, { clientX: 120, clientY: 220 });
    fireEvent.mouseUp(listArea, { clientX: 120, clientY: 220 });

    expect(screen.queryByText('Cài đặt chưa được lưu')).toBeNull();
    expect(props.onClose).not.toHaveBeenCalled();

    // Clicking the currently active tab ("Thành viên") should not trigger discard dialog
    fireEvent.click(screen.getByRole('button', { name: /Thành viên/i }));
    expect(screen.queryByText('Cài đặt chưa được lưu')).toBeNull();

    // Toggling back to original state clears dirty state cleanly
    fireEvent.click(checkboxes[0]);
    expect(screen.queryByText('1 chưa lưu')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Đóng cài đặt' }));
    expect(screen.queryByText('Cài đặt chưa được lưu')).toBeNull();
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('prompts discard dialog only on real exit while dirty and waits for onDataChanged before clearing draft', async () => {
    let resolveSync: (() => void) | null = null;
    const props = baseProps();
    props.onDataChanged = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveSync = resolve;
        }),
    );

    render(<SettingsModal {...props} />);
    await waitFor(() => {
      expect(screen.getByDisplayValue('An')).toBeTruthy();
    });

    const checkboxes = screen.getAllByRole('checkbox');
    fireEvent.click(checkboxes[0]); // An active: true -> false
    expect((checkboxes[0] as HTMLInputElement).checked).toBe(false);

    // Clicking close button triggers confirm dialog
    fireEvent.click(screen.getByRole('button', { name: 'Đóng cài đặt' }));
    expect(screen.getByText('Cài đặt chưa được lưu')).toBeTruthy();

    // Cancel keeps editing
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục chỉnh sửa' }));
    expect(screen.queryByText('Cài đặt chưa được lưu')).toBeNull();

    // Switching to another tab triggers confirm dialog and "Lưu & Tiếp tục" awaits sync
    fireEvent.click(screen.getByRole('button', { name: /Season/i }));
    expect(screen.getByText('Cài đặt chưa được lưu')).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Lưu & Tiếp tục/i }));
    });

    expect(savePlayerSeasonSettingsBatchAction).toHaveBeenCalledWith('Season 2', [
      { playerId: 'p1', active: false, pay_fine: true, hidden: false, deleted: false },
    ]);
    // Still awaiting onDataChanged, so modal has not exited yet
    expect(screen.getByText('Cài đặt chưa được lưu')).toBeTruthy();

    await act(async () => {
      resolveSync?.();
    });

    expect(screen.queryByText('Cài đặt chưa được lưu')).toBeNull();
    expect(screen.getByText('Tạo Season mới')).toBeTruthy();
  });
});
