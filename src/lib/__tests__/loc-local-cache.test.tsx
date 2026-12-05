// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LocPageClient } from '@/app/loc/LocPageClient';
import {
  appendLocRoundLocal,
  deleteLocRoundLocal,
  readLocSessionDetailCache,
  writeLocClubPlayersCache,
  writeLocSessionDetailCache,
  writeLocSessionsCache,
} from '@/lib/loc-local-cache';
import type { LocRound, LocSession } from '@/lib/loc-core';
import {
  addLocRoundAction,
  getLocSessionAction,
  getLocSessionsListAction,
} from '@/app/actions-loc';
import { getPlayersAction } from '@/app/actions';

vi.mock('next/link', () => ({
  default: ({ children, ...props }: React.ComponentProps<'a'>) => <a {...props}>{children}</a>,
  useLinkStatus: () => ({ pending: false }),
}));

vi.mock('@/lib/db', () => ({
  getAppCacheSnapshot: vi.fn(async () => ({
    players: [],
    matches: [],
    seasons: [],
    config: {},
    playerSeasonSettings: [],
    dataVersion: 0,
    partVersions: {},
    lastManifestCheck: 0,
  })),
}));

vi.mock('@/app/actions', () => ({
  getPlayersAction: vi.fn(async () => []),
}));

vi.mock('@/app/actions-loc', () => ({
  createLocSessionAction: vi.fn(),
  addLocRoundAction: vi.fn(),
  deleteLocRoundAction: vi.fn(),
  getLocSessionAction: vi.fn(),
  getLocSessionsListAction: vi.fn(async () => []),
  setLocSessionDeletedAction: vi.fn(async () => ({ success: true })),
}));

const sampleSession: LocSession = {
  id: 'loc_1',
  title: 'Buổi Lốc Cache',
  players: [
    { id: 'P1', name: 'An' },
    { id: 'P2', name: 'Bình' },
  ],
  version: 2,
  status: 'active',
  createdAt: '2026-11-03T10:00:00Z',
  updatedAt: '2026-11-03T11:00:00Z',
};

const sampleRounds: LocRound[] = [
  {
    id: 'r1',
    sessionId: 'loc_1',
    roundNumber: 1,
    winnerId: 'P1',
    debts: [{ loserId: 'P2', cards: 5 }],
    createdAt: '2026-11-03T10:15:00Z',
  },
];

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, '', '/loc');
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('loc-local-cache helpers', () => {
  it('cập nhật round vào cache chi tiết và danh sách session mà không cần fetch lại', () => {
    writeLocSessionDetailCache(sampleSession, sampleRounds);

    const newRound: LocRound = {
      id: 'r2',
      sessionId: 'loc_1',
      roundNumber: 2,
      winnerId: 'P2',
      debts: [{ loserId: 'P1', cards: 3 }],
      createdAt: '2026-11-03T11:05:00Z',
    };
    const appended = appendLocRoundLocal('loc_1', newRound, 3);
    expect(appended?.rounds).toHaveLength(2);
    expect(appended?.session.version).toBe(3);

    const deleted = deleteLocRoundLocal('loc_1', 'r1', 4);
    expect(deleted?.rounds.map(r => r.id)).toEqual(['r2']);
    expect(readLocSessionDetailCache('loc_1')?.session.version).toBe(4);
  });
});

describe('LocPageClient local-first navigation', () => {
  it('mở danh sách, mở buổi chơi và quay lại tức thì từ local cache mà không gọi API dư thừa', async () => {
    writeLocSessionsCache([sampleSession]);
    writeLocClubPlayersCache([
      { id: 'P1', name: 'An' },
      { id: 'P2', name: 'Bình' },
    ]);
    writeLocSessionDetailCache(sampleSession, sampleRounds);

    render(<LocPageClient />);

    // Hiển thị ngay từ local cache, không gọi API khi cache còn mới
    expect(await screen.findByRole('button', { name: /^Buổi Lốc Cache/ })).toBeTruthy();
    expect(getLocSessionsListAction).not.toHaveBeenCalled();
    expect(getPlayersAction).not.toHaveBeenCalled();

    // Bấm mở buổi chơi: chuyển ngay sang màn hình chi tiết mà không gọi getLocSessionAction
    fireEvent.click(screen.getByRole('button', { name: /^Buổi Lốc Cache/ }));
    expect(await screen.findByRole('heading', { name: 'Bù trừ tối ưu' })).toBeTruthy();
    expect(window.location.search).toBe('?session=loc_1');
    expect(getLocSessionAction).not.toHaveBeenCalled();

    // Quay lại danh sách: về ngay LocLobby mà không gọi lại getLocSessionsListAction
    fireEvent.click(screen.getByTitle('Về danh sách'));
    expect(await screen.findByRole('button', { name: /^Buổi Lốc Cache/ })).toBeTruthy();
    expect(window.location.pathname).toBe('/loc');
    expect(window.location.search).toBe('');
    expect(getLocSessionsListAction).not.toHaveBeenCalled();
  });

  it('cập nhật round local sau khi thêm ván mà không gọi lại getLocSessionAction', async () => {
    writeLocSessionsCache([sampleSession]);
    writeLocClubPlayersCache([
      { id: 'P1', name: 'An' },
      { id: 'P2', name: 'Bình' },
    ]);
    writeLocSessionDetailCache(sampleSession, sampleRounds);

    const createdRound: LocRound = {
      id: 'r2',
      sessionId: 'loc_1',
      roundNumber: 2,
      winnerId: 'P1',
      debts: [{ loserId: 'P2', cards: 4 }],
      createdAt: '2026-11-03T11:10:00Z',
    };
    vi.mocked(addLocRoundAction).mockResolvedValue({
      success: true,
      round: createdRound,
      version: 3,
    });

    render(<LocPageClient />);
    fireEvent.click(await screen.findByRole('button', { name: /^Buổi Lốc Cache/ }));
    await screen.findByRole('heading', { name: 'Bù trừ tối ưu' });

    fireEvent.click(screen.getByRole('button', { name: /Ván mới/i }));
    // Chọn An thắng -> chọn 4 điểm cho Bình -> xác nhận lưu
    fireEvent.click(screen.getByRole('button', { name: 'An' }));
    fireEvent.click(screen.getByRole('button', { name: '4' }));
    fireEvent.click(screen.getByRole('button', { name: /Xác nhận & Lưu ván/i }));

    await waitFor(() => {
      expect(addLocRoundAction).toHaveBeenCalledTimes(1);
    });
    expect(getLocSessionAction).not.toHaveBeenCalled();
    expect(readLocSessionDetailCache('loc_1')?.rounds).toHaveLength(2);
  });
});
