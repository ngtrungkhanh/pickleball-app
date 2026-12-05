import { describe, it, expect } from 'vitest';
import { parseZaloLog, normalizeToken, resolveTeamPlayers } from '../zalo-log-parser';

describe('Zalo Log Parser & Fuzzy Matching', () => {
  const mockPlayers = [
    { id: 'P001', name: 'Nguyễn Trung Khánh' },
    { id: 'P002', name: 'Trần Hoàng Nam' },
    { id: 'P003', name: 'Lê Khắc Hiếu' },
    { id: 'P004', name: 'Nguyễn Thanh Tùng' },
    { id: 'P005', name: 'Lương Thành Chung' },
    { id: 'P006', name: 'Nguyễn Ngọc Văn' },
    { id: 'P007', name: 'Trần Ngọc Hà' },
    { id: 'PUC42OJX', name: 'Chiến' },
  ];

  it('normalizes typo tokens properly', () => {
    expect(normalizeToken('chubg')).toBe('chung');
    expect(normalizeToken('khasnh')).toBe('khanh');
    expect(normalizeToken('hieeu')).toBe('hieu');
    expect(normalizeToken('vawn')).toBe('van');
    expect(normalizeToken('haa')).toBe('ha');
    expect(normalizeToken('tugn')).toBe('tung');
  });

  it('resolves team players even with typo like "chubg"', () => {
    const res = resolveTeamPlayers('văn chubg', mockPlayers);
    expect(res.player1).toBe('P006'); // Văn
    expect(res.player2).toBe('P005'); // Chung
  });

  it('parses actual Zalo chat log correctly', () => {
    const rawChat = `
[23/11/2026 17:02:09] Ha Tran: Đâu rooit
[23/11/2026 17:24:19] Trần Hoàng Nam: Hà khánh 11 8 nam chung
[23/11/2026 17:24:33] Trần Hoàng Nam: Nam khánh 11 0 văn hà
[23/11/2026 17:41:34] Khánh: Chung hà 15 13 khánh văn
[23/11/2026 17:57:17] Khánh: Hà nam 11 8 văn chubg
[23/11/2026 18:13:17] Khánh: Văn nam 15 8 khánh chung
[25/11/2026 16:07:38] Nguyen Ngoc Van: @All nay ae thế nào nhỉ
[25/11/2026 16:08:01] Ha Tran: [Hình ảnh] 
[25/11/2026 16:08:09] Ha Tran: Đang cao. Tạm nghỉ
[25/11/2026 16:12:00] Nguyen Ngoc Van: Thế nay nghi nhé, a chung hopk chắc lâu
[27/11/2026 15:06:07] Nguyen Ngoc Van: @All anh em nay thế nào ý nhở
[27/11/2026 15:08:28] Le Hieu: Có em!
[27/11/2026 16:58:04] Trần Hoàng Nam: Ra đi các a @All
[27/11/2026 17:28:38] Khánh: Hiếu chung 12 15 văn nam
[27/11/2026 17:39:58] Trần Hoàng Nam: Nam chung 11 8 văn khánh
[27/11/2026 17:59:16] Khánh: Nam hiếu 11 6 văn khánh
[27/11/2026 17:59:36] Khánh: Khánh chung 11 8 văn hiếu
[27/11/2026 18:18:39] Khánh: Khánh hiếu 15 12 nam chung
`;

    const result = parseZaloLog(rawChat, mockPlayers);

    // Should find exactly 10 matches
    expect(result.matches.length).toBe(10);
    expect(result.matches.every(m => m.isValid)).toBe(true);

    // Check Match 1: Hà khánh 11 8 nam chung
    expect(result.matches[0].win1).toBe('P007'); // Hà
    expect(result.matches[0].win2).toBe('P001'); // Khánh
    expect(result.matches[0].lose1).toBe('P002'); // Nam
    expect(result.matches[0].lose2).toBe('P005'); // Chung
    expect(result.matches[0].winScore).toBe(11);
    expect(result.matches[0].loseScore).toBe(8);

    // Check Match 2: Nam khánh 11 0 văn hà (Trứng cút 0)
    expect(result.matches[1].win1).toBe('P002');
    expect(result.matches[1].win2).toBe('P001');
    expect(result.matches[1].lose1).toBe('P006');
    expect(result.matches[1].lose2).toBe('P007');
    expect(result.matches[1].winScore).toBe(11);
    expect(result.matches[1].loseScore).toBe(0);

    // Check Match 4: Hà nam 11 8 văn chubg (Typo chubg -> Chung P005)
    expect(result.matches[3].win1).toBe('P007'); // Hà
    expect(result.matches[3].win2).toBe('P002'); // Nam
    expect(result.matches[3].lose1).toBe('P006'); // Văn
    expect(result.matches[3].lose2).toBe('P005'); // Chung
    expect(result.matches[3].winScore).toBe(11);
    expect(result.matches[3].loseScore).toBe(8);

    // Check Match 6: Hiếu chung 12 15 văn nam (Inverted score: Văn Nam win 15-12)
    expect(result.matches[5].win1).toBe('P006'); // Văn
    expect(result.matches[5].win2).toBe('P002'); // Nam
    expect(result.matches[5].lose1).toBe('P003'); // Hiếu
    expect(result.matches[5].lose2).toBe('P005'); // Chung
    expect(result.matches[5].winScore).toBe(15);
    expect(result.matches[5].loseScore).toBe(12);

    // Check Match 10: Khánh hiếu 15 12 nam chung
    expect(result.matches[9].win1).toBe('P001'); // Khánh
    expect(result.matches[9].win2).toBe('P003'); // Hiếu
    expect(result.matches[9].lose1).toBe('P002'); // Nam
    expect(result.matches[9].lose2).toBe('P005'); // Chung
    expect(result.matches[9].winScore).toBe(15);
    expect(result.matches[9].loseScore).toBe(12);

    // Ignored conversation lines should be collected
    expect(result.ignoredLines.length).toBeGreaterThan(0);
  });

  it('detects duplicate matches against existing matches', () => {
    const rawChat = `
[23/11/2026 17:24:19] Nam: Hà khánh 11 8 nam chung
[23/11/2026 17:24:33] Nam: Nam khánh 11 0 văn hà
[23/11/2026 18:00:00] Nam: Tùng chiến 11 9 văn nam
`;
    // Existing matches simulating DB
    const existingMatches = [
      {
        id: 'M_EXISTING_1',
        date: '2026-11-23T10:24:19.000Z',
        client_request_id: 'CHAT-20261123-172419',
        win_1: 'P007',
        win_2: 'P001',
        lose_1: 'P002',
        lose_2: 'P005',
        win_score: 11,
        lose_score: 8,
      },
      {
        id: 'M_EXISTING_2',
        date: '2026-11-23T10:24:33.000Z',
        win_1: 'P001', // Order of partners flipped (Khánh/Nam vs Nam/Khánh)
        win_2: 'P002',
        lose_1: 'P007', // Order of partners flipped (Hà/Văn vs Văn/Hà)
        lose_2: 'P006',
        win_score: 11,
        lose_score: 0,
      }
    ];

    const result = parseZaloLog(rawChat, mockPlayers, existingMatches);

    expect(result.matches.length).toBe(3);

    // Match 1: duplicate by client_request_id
    expect(result.matches[0].isDuplicate).toBe(true);
    expect(result.matches[0].existingMatchId).toBe('M_EXISTING_1');

    // Match 2: duplicate by same flipped partners, scores and date
    expect(result.matches[1].isDuplicate).toBe(true);
    expect(result.matches[1].existingMatchId).toBe('M_EXISTING_2');

    // Match 3: new match, not duplicate
    expect(result.matches[2].isDuplicate).toBe(false);
  });

  it('strips @Bot 3D2 ngtrungkhanh mention and does not match ngtrungkhanh as Khánh', () => {
    const rawChat = `
@Bot 3D2 ngtrungkhanh văn chung 11 9 hà nam
khánh hiếu 11 7 văn hà @Bot 3D2 ngtrungkhanh
`;
    const result = parseZaloLog(rawChat, mockPlayers);
    expect(result.matches).toHaveLength(2);

    // Match 1: Văn + Chung beat Hà + Nam (Khánh must NOT be picked!)
    expect(result.matches[0].win1).toBe('P006'); // Văn
    expect(result.matches[0].win2).toBe('P005'); // Chung
    expect(result.matches[0].lose1).toBe('P007'); // Hà
    expect(result.matches[0].lose2).toBe('P002'); // Nam
    expect(result.matches[0].confidence).toBe(100);

    // Match 2: Khánh + Hiếu beat Văn + Hà
    expect(result.matches[1].win1).toBe('P001'); // Khánh
    expect(result.matches[1].win2).toBe('P003'); // Hiếu
    expect(result.matches[1].lose1).toBe('P006'); // Văn
    expect(result.matches[1].lose2).toBe('P007'); // Hà
    expect(result.matches[1].confidence).toBe(100);
  });
});
