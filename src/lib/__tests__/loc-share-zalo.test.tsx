// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  buildLocShareSummaryPayload,
  shareLocSummaryToZalo,
  type LocShareSummaryInput,
} from '@/lib/loc-share-image';
import { LocLiveSession } from '@/components/loc/LocLiveSession';
import type { LocRound, LocSession } from '@/lib/loc-core';
import * as locShareImage from '@/lib/loc-share-image';

const sampleSession: LocSession = {
  id: 'loc_1',
  title: 'Buổi Lốc Tối Thứ 6',
  players: [
    { id: 'p1', name: 'An' },
    { id: 'p2', name: 'Bình' },
    { id: 'p3', name: 'Cường' },
  ],
  version: 1,
  status: 'active',
  createdAt: '2026-11-03T12:00:00Z',
  updatedAt: '2026-11-03T13:30:00Z',
};

const sampleRounds: LocRound[] = [
  {
    id: 'r1',
    sessionId: 'loc_1',
    roundNumber: 1,
    winnerId: 'p1',
    debts: [
      { loserId: 'p2', cards: 5 },
      { loserId: 'p3', cards: 3 },
    ],
    createdAt: '2026-11-03T12:10:00Z',
  },
];

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('loc share Zalo image helper', () => {
  it('chuẩn hóa payload tổng hợp kết quả và bù trừ tối ưu đúng số ván/chặt 2', () => {
    const input: LocShareSummaryInput = {
      title: 'Buổi Lốc Tối Thứ 6',
      updatedAt: '2026-11-03T13:30:00Z',
      totalRounds: 4,
      adjustmentCount: 1,
      playerStats: [
        { id: 'p1', name: 'An', totalRounds: 3, wins: 2, losses: 1, winRate: 67, netCards: 10, owes: [], owedBy: [], tagsCount: {} },
        { id: 'p2', name: 'Bình', totalRounds: 3, wins: 1, losses: 2, winRate: 33, netCards: -4, owes: [], owedBy: [], tagsCount: {} },
        { id: 'p3', name: 'Cường', totalRounds: 3, wins: 0, losses: 3, winRate: 0, netCards: -6, owes: [], owedBy: [], tagsCount: {} },
      ],
      settlements: [
        { fromId: 'p2', fromName: 'Bình', toId: 'p1', toName: 'An', cards: 4 },
        { fromId: 'p3', fromName: 'Cường', toId: 'p1', toName: 'An', cards: 6 },
      ],
    };

    const payload = buildLocShareSummaryPayload(input);
    expect(payload.subtitle).toContain('3 ván · 1 chặt 2');
    expect(payload.playerRows).toHaveLength(1);
    expect(payload.playerRows[0]).toHaveLength(3);
    expect(payload.settlements).toHaveLength(2);
    expect(payload.fileName).toBe('ket-qua-buoi-loc-toi-thu-6.png');
  });

  it('ưu tiên navigator.share với file ảnh khi thiết bị hỗ trợ', async () => {
    const fakeFile = new File(['png'], 'ket-qua.png', { type: 'image/png' });
    const shareMock = vi.fn().mockResolvedValue(undefined);
    const canShareMock = vi.fn().mockReturnValue(true);
    Object.defineProperty(navigator, 'share', { value: shareMock, configurable: true });
    Object.defineProperty(navigator, 'canShare', { value: canShareMock, configurable: true });

    const res = await shareLocSummaryToZalo(
      {
        title: 'Test',
        totalRounds: 1,
        adjustmentCount: 0,
        playerStats: [],
        settlements: [],
      },
      async () => fakeFile,
    );

    expect(canShareMock).toHaveBeenCalledWith({ files: [fakeFile] });
    expect(shareMock).toHaveBeenCalledWith({
      files: [fakeFile],
      title: 'Tổng hợp & bù trừ: Test',
    });
    expect(res).toEqual({ status: 'shared', file: fakeFile });
  });

  it('trả cancelled nếu người dùng đóng bảng chia sẻ hệ điều hành', async () => {
    const fakeFile = new File(['png'], 'ket-qua.png', { type: 'image/png' });
    const abortErr = new Error('cancelled');
    abortErr.name = 'AbortError';
    Object.defineProperty(navigator, 'canShare', { value: vi.fn().mockReturnValue(true), configurable: true });
    Object.defineProperty(navigator, 'share', { value: vi.fn().mockRejectedValue(abortErr), configurable: true });

    const res = await shareLocSummaryToZalo(
      { title: 'Test', totalRounds: 1, adjustmentCount: 0, playerStats: [], settlements: [] },
      async () => fakeFile,
    );

    expect(res).toEqual({ status: 'cancelled' });
  });
});

describe('LocLiveSession nút chia sẻ sang Zalo', () => {
  it('hiển thị nút Gửi Zalo, gọi chia sẻ ảnh gồm tổng hợp kết quả & bù trừ tối ưu và hiện thông báo', async () => {
    const fakeFile = new File(['png'], 'ket-qua-buoi-loc-toi-thu-6.png', { type: 'image/png' });
    const spy = vi
      .spyOn(locShareImage, 'shareLocSummaryToZalo')
      .mockResolvedValue({ status: 'copied', file: fakeFile });

    render(
      <LocLiveSession
        initialSession={sampleSession}
        initialRounds={sampleRounds}
        onBackToLobby={vi.fn()}
        onAddRound={vi.fn().mockResolvedValue(undefined)}
        onDeleteRound={vi.fn().mockResolvedValue(undefined)}
        onRefreshData={vi.fn().mockResolvedValue({ session: sampleSession, rounds: sampleRounds })}
      />,
    );

    // Chuyển sang tab lịch sử vẫn phải chụp được đầy đủ tổng hợp + bù trừ
    fireEvent.click(screen.getByRole('button', { name: /Lịch sử/i }));

    const zaloBtn = screen.getByRole('button', { name: 'Chia sẻ ảnh kết quả sang Zalo' });
    fireEvent.click(zaloBtn);

    await waitFor(() => {
      expect(spy).toHaveBeenCalledTimes(1);
    });

    const calledArg = spy.mock.calls[0][0];
    expect(calledArg.title).toBe('Buổi Lốc Tối Thứ 6');
    expect(calledArg.playerStats).toHaveLength(3);
    expect(calledArg.settlements).toEqual([
      { fromId: 'p2', fromName: 'Bình', toId: 'p1', toName: 'An', cards: 5 },
      { fromId: 'p3', fromName: 'Cường', toId: 'p1', toName: 'An', cards: 3 },
    ]);

    expect((await screen.findByRole('status')).textContent).toContain('Đã chụp & copy ảnh');
    expect(screen.getByRole('button', { name: /Tải ảnh/i })).toBeTruthy();
  });
});
