import { describe, it, expect } from 'vitest';
import {
  BOT_AUTO_SAVE_CONFIDENCE,
  partitionBotMatches,
  verifyBotBearerToken,
} from '../bot-ingest';

const mockPlayers = [
  { id: 'P001', name: 'Nguyễn Trung Khánh' },
  { id: 'P002', name: 'Trần Hoàng Nam' },
  { id: 'P005', name: 'Lương Thành Chung' },
  { id: 'P007', name: 'Trần Ngọc Hà' },
];

describe('Bot Ingest & Confidence Partitioning', () => {
  it('verifies bearer tokens securely', () => {
    expect(verifyBotBearerToken('Bearer secret123', 'secret123')).toBe(true);
    expect(verifyBotBearerToken('bearer secret123', 'secret123')).toBe(true);
    expect(verifyBotBearerToken('Bearer wrong', 'secret123')).toBe(false);
    expect(verifyBotBearerToken('secret123', 'secret123')).toBe(false);
    expect(verifyBotBearerToken(null, 'secret123')).toBe(false);
    expect(verifyBotBearerToken('Bearer secret123', undefined)).toBe(false);
  });

  it('auto-saves clean forwarded message and pasted Zalo log with >90% confidence', () => {
    const pasted = `
[23/11/2026 17:24:19] Trần Hoàng Nam: Hà khánh 11 8 nam chung
Hà khánh 11 0 nam chubg
`;
    const res = partitionBotMatches({
      text: pasted,
      senderName: 'Khánh',
      messageId: 'msg_1',
      players: mockPlayers,
    });

    expect(res.autoSave).toHaveLength(2);
    expect(res.autoSave[0].confidence).toBeGreaterThan(BOT_AUTO_SAVE_CONFIDENCE);
    expect(res.autoSave[1].confidence).toBeGreaterThan(BOT_AUTO_SAVE_CONFIDENCE);
    expect(res.needsConfirm).toHaveLength(0);
    expect(res.invalid).toHaveLength(0);
  });

  it('routes fuzzy/ambiguous match (<=90% confidence) to needsConfirm', () => {
    // "chng" has Levenshtein distance 1 from "chung" (score 80 <= 90)
    const res = partitionBotMatches({
      text: 'Hà khánh 11 8 nam chng',
      senderName: 'Khánh',
      messageId: 'msg_2',
      players: mockPlayers,
    });

    expect(res.autoSave).toHaveLength(0);
    expect(res.needsConfirm).toHaveLength(1);
    expect(res.needsConfirm[0].confidence).toBeLessThanOrEqual(BOT_AUTO_SAVE_CONFIDENCE);
  });

  it('partitions mixed lines into autoSave, duplicates, and invalid', () => {
    const existingMatches = [
      {
        id: 'M1',
        date: '2026-11-23T10:24:19.000Z',
        client_request_id: 'CHAT-20261123-172419',
        win_1: 'P007',
        win_2: 'P001',
        lose_1: 'P002',
        lose_2: 'P005',
        win_score: 11,
        lose_score: 8,
      },
    ];

    const res = partitionBotMatches({
      text: [
        '[23/11/2026 17:24:19] Nam: Hà khánh 11 8 nam chung',
        'Nam chung 11 5 hà khánh',
        'Hà ai_do 11 8 nam chung',
      ].join('\n'),
      players: mockPlayers,
      existingMatches,
    });

    expect(res.duplicates).toHaveLength(1);
    expect(res.autoSave).toHaveLength(1);
    expect(res.invalid).toHaveLength(1);
  });
});
