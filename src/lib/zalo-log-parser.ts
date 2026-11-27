/**
 * Utility for parsing Zalo chat logs into Pickleball match structures.
 * Features robust Vietnamese fuzzy name matching, typo tolerance (telex/vni slips),
 * inverted score handling (e.g. 12 15), and line-by-line validation.
 */

export type ParsedZaloMatch = {
  tempId: string;
  playedAt: string; // ISO string
  dateDisplay: string;
  sender: string;
  rawLine: string;
  win1: string; // Player ID
  win2: string; // Player ID
  lose1: string; // Player ID
  lose2: string; // Player ID
  winScore: number;
  loseScore: number;
  isValid: boolean;
  validationError?: string;
  clientRequestId: string;
};

export type ZaloLogParseResult = {
  matches: ParsedZaloMatch[];
  ignoredLines: { line: string; reason: string }[];
  totalLines: number;
};

export type PlayerCandidate = {
  id: string;
  name: string;
  active?: boolean;
  deleted_at?: unknown;
};

// Common typos and aliases for players
const KNOWN_TYPO_MAP: Record<string, string> = {
  // Chung
  chubg: 'chung',
  chugn: 'chung',
  chug: 'chung',
  chun: 'chung',
  cgung: 'chung',
  chubng: 'chung',
  cgubg: 'chung',
  chủng: 'chung',
  chúng: 'chung',

  // Khánh
  khasnh: 'khanh',
  khanhs: 'khanh',
  khnah: 'khanh',
  khang: 'khanh',
  kanh: 'khanh',
  khah: 'khanh',
  khan: 'khanh',

  // Nam
  nsm: 'nam',
  nsam: 'nam',
  namm: 'nam',
  namr: 'nam',

  // Hiếu
  hieeu: 'hieu',
  hieus: 'hieu',
  hiu: 'hieu',
  hieeuj: 'hieu',
  hieeux: 'hieu',
  heiu: 'hieu',

  // Văn
  vawn: 'van',
  vann: 'van',
  vawnj: 'van',
  vam: 'van',
  vab: 'van',

  // Hà
  haa: 'ha',
  has: 'ha',
  haj: 'ha',
  har: 'ha',

  // Tùng
  tugn: 'tung',
  tuwng: 'tung',
  tuwngf: 'tung',
  tun: 'tung',

  // Chiến
  chieen: 'chien',
  chiens: 'chien',
  chieens: 'chien',
  chen: 'chien',
};

function removeDiacritics(str: string): string {
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

function levenshtein(a: string, b: string): number {
  const matrix = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i++) matrix[i][0] = i;
  for (let j = 0; j <= b.length; j++) matrix[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] === b[j - 1]) {
        matrix[i][j] = matrix[i - 1][j - 1];
      } else {
        matrix[i][j] = Math.min(
          matrix[i - 1][j - 1] + 1,
          matrix[i][j - 1] + 1,
          matrix[i - 1][j] + 1
        );
      }
    }
  }
  return matrix[a.length][b.length];
}

/**
 * Normalizes a word token for matching (lowercase, strip punctuation, strip diacritics, apply typo map).
 */
export function normalizeToken(raw: string): string {
  const cleaned = raw.toLowerCase().trim().replace(/[^a-z0-9àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/g, '');
  if (!cleaned) return '';
  const noDiacritics = removeDiacritics(cleaned);
  return KNOWN_TYPO_MAP[noDiacritics] || noDiacritics;
}

/**
 * Extracts the given name (last word) of a player name.
 */
export function getGivenName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  return parts[parts.length - 1] || fullName;
}

/**
 * Matches a token or token sequence against available players.
 */
function findBestPlayerMatch(
  token: string,
  players: PlayerCandidate[],
  alreadyPickedIds: Set<string>
): { player: PlayerCandidate; score: number } | null {
  const normToken = normalizeToken(token);
  if (!normToken) return null;

  let bestMatch: PlayerCandidate | null = null;
  let bestScore = -1;

  for (const player of players) {
    if (!player.name) continue;
    const givenName = getGivenName(player.name);
    const normGiven = normalizeToken(givenName);
    const normFull = normalizeToken(player.name);

    let matchScore = 0;

    // 1. Exact match on given name (normalized)
    if (normToken === normGiven) {
      matchScore = 100;
    }
    // 2. Exact match on full name
    else if (normToken === normFull) {
      matchScore = 100;
    }
    // 3. Substring check if token contains given name (or vice versa for compound nicknames)
    else if (normToken.length >= 3 && normGiven.length >= 3 && (normToken.includes(normGiven) || normGiven.includes(normToken))) {
      matchScore = 75;
    }
    // 4. Levenshtein distance check on given name
    else {
      const dist = levenshtein(normToken, normGiven);
      if (normGiven.length >= 3 && dist === 1) {
        matchScore = 80;
      } else if (normGiven.length >= 5 && dist === 2) {
        matchScore = 65;
      }
    }

    if (matchScore > 0) {
      // Penalty if player is already picked in the same match
      if (alreadyPickedIds.has(player.id)) {
        matchScore -= 30;
      }

      if (matchScore > bestScore) {
        bestScore = matchScore;
        bestMatch = player;
      }
    }
  }

  if (bestMatch && bestScore >= 60) {
    return { player: bestMatch, score: bestScore };
  }
  return null;
}

/**
 * Resolves 2 player IDs from a text phrase representing a team (e.g. "Hà khánh" or "văn chubg").
 */
export function resolveTeamPlayers(
  teamText: string,
  players: PlayerCandidate[],
  excludeIds: Set<string> = new Set()
): { player1: string; player2: string; unmatchedWords: string[] } {
  const words = teamText.split(/\s+/).filter(Boolean);
  const pickedIds = new Set<string>(excludeIds);
  const picked: string[] = [];
  const unmatchedWords: string[] = [];

  for (const word of words) {
    if (picked.length >= 2) {
      unmatchedWords.push(word);
      continue;
    }
    const match = findBestPlayerMatch(word, players, pickedIds);
    if (match && !picked.includes(match.player.id)) {
      picked.push(match.player.id);
      pickedIds.add(match.player.id);
    } else {
      unmatchedWords.push(word);
    }
  }

  return {
    player1: picked[0] || '',
    player2: picked[1] || '',
    unmatchedWords,
  };
}

/**
 * Parses timestamp from Zalo header like:
 * [23/11/2026 17:24:19]
 * [23/11/2026, 17:24:19]
 * 23/11/2026 17:24:19:
 */
export function parseZaloTimestamp(dateStr: string, timeStr: string): { playedAt: string; clientRequestId: string; dateDisplay: string } | null {
  // Expected dateStr: dd/MM/yyyy, timeStr: HH:mm:ss or HH:mm
  const dateParts = dateStr.split(/[\/\-\.]/);
  if (dateParts.length !== 3) return null;

  const day = parseInt(dateParts[0], 10);
  const month = parseInt(dateParts[1], 10);
  const year = parseInt(dateParts[2], 10);

  if (isNaN(day) || isNaN(month) || isNaN(year)) return null;

  const timeParts = timeStr.split(':');
  const hours = parseInt(timeParts[0] || '0', 10);
  const minutes = parseInt(timeParts[1] || '0', 10);
  const seconds = parseInt(timeParts[2] || '0', 10);

  if (isNaN(hours) || isNaN(minutes) || isNaN(seconds)) return null;

  // Format into ISO with +07:00 (Vietnam timezone)
  const pad = (n: number) => String(n).padStart(2, '0');
  const isoDate = `${year}-${pad(month)}-${pad(day)}T${pad(hours)}:${pad(minutes)}:${pad(seconds)}+07:00`;
  const requestId = `CHAT-${year}${pad(month)}${pad(day)}-${pad(hours)}${pad(minutes)}${pad(seconds)}`;
  const display = `${pad(day)}/${pad(month)}/${year} ${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;

  return {
    playedAt: isoDate,
    clientRequestId: requestId,
    dateDisplay: display,
  };
}

/**
 * Main parser: takes full raw Zalo chat transcript and extracts candidate matches.
 */
export function parseZaloLog(
  rawLogText: string,
  players: PlayerCandidate[]
): ZaloLogParseResult {
  const lines = rawLogText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const matches: ParsedZaloMatch[] = [];
  const ignoredLines: { line: string; reason: string }[] = [];

  const activePlayers = players.filter(p => p.active !== false && !p.deleted_at && p.id && p.name);

  // Regex to extract [dd/MM/yyyy HH:mm:ss] Sender: Content
  // Handles:
  // [23/11/2026 17:24:19] Trần Hoàng Nam: Hà khánh 11 8 nam chung
  // [23/11/2026, 17:24:19] Ha Tran: [Hình ảnh]
  // 23/11/2026 17:24:19 - Trần Hoàng Nam: ...
  const headerRegex = /^(?:\[)?(\d{1,2}[\/\-\.]\d{1,2}[\/\-\.]\d{4})[,\s]+(\d{1,2}:\d{1,2}(?::\d{1,2})?)(?:\])?(?:\s*[-:]\s*|\s+)([^:]+):\s*(.+)$/i;

  // Fallback regex if line has no date/sender, just "Hà khánh 11 8 nam chung"
  const rawScoreLineRegex = /^(.*?)\s+(\d{1,2})\s*[-:\s]\s*(\d{1,2})\s+(.*?)$/i;

  let matchIndex = 0;

  for (const line of lines) {
    let dateStr = '';
    let timeStr = '';
    let sender = 'Zalo Log';
    let content = line;

    const headerMatch = line.match(headerRegex);
    if (headerMatch) {
      dateStr = headerMatch[1];
      timeStr = headerMatch[2];
      sender = headerMatch[3].trim();
      content = headerMatch[4].trim();
    }

    // Ignore known non-match messages
    if (
      content.startsWith('[Hình ảnh]') ||
      content.startsWith('[Sticker]') ||
      content.startsWith('[Video]') ||
      content.startsWith('@All') ||
      content.includes('Tạm nghỉ') ||
      content.includes('nghi nhé') ||
      content.includes('Đâu rooit') ||
      content.includes('Ra đi các a')
    ) {
      ignoredLines.push({ line, reason: 'Tin nhắn hội thoại thông thường' });
      continue;
    }

    // Try finding two scores separated by space or hyphen
    // Examples:
    // "Hà khánh 11 8 nam chung" -> Team 1: "Hà khánh", 11, 8, Team 2: "nam chung"
    // "Nam khánh 11 0 văn hà" -> Team 1: "Nam khánh", 11, 0, Team 2: "văn hà"
    // "Hiếu chung 12 15 văn nam" -> Team 1: "Hiếu chung", 12, 15, Team 2: "văn nam"
    // "Văn nam 15 - 8 khánh chung"
    const scoreMatch = content.match(rawScoreLineRegex);
    if (!scoreMatch) {
      ignoredLines.push({ line, reason: 'Không tìm thấy tỉ số trận đấu hợp lệ' });
      continue;
    }

    const rawTeam1 = scoreMatch[1].trim();
    const score1 = parseInt(scoreMatch[2], 10);
    const score2 = parseInt(scoreMatch[3], 10);
    const rawTeam2 = scoreMatch[4].trim();

    if (isNaN(score1) || isNaN(score2)) {
      ignoredLines.push({ line, reason: 'Tỉ số không hợp lệ' });
      continue;
    }

    // Resolve team 1 players
    const resTeam1 = resolveTeamPlayers(rawTeam1, activePlayers);
    const excludedTeam1 = new Set([resTeam1.player1, resTeam1.player2].filter(Boolean));
    const resTeam2 = resolveTeamPlayers(rawTeam2, activePlayers, excludedTeam1);

    // Determine Win vs Lose based on scores
    let win1 = resTeam1.player1;
    let win2 = resTeam1.player2;
    let lose1 = resTeam2.player1;
    let lose2 = resTeam2.player2;
    const winScore = Math.max(score1, score2);
    const loseScore = Math.min(score1, score2);

    // If team 1 scored fewer points than team 2 (e.g. "Hiếu chung 12 15 văn nam")
    if (score1 < score2) {
      win1 = resTeam2.player1;
      win2 = resTeam2.player2;
      lose1 = resTeam1.player1;
      lose2 = resTeam1.player2;
    }

    // Handle timestamp
    let playedAt = new Date().toISOString();
    let clientRequestId = `CHAT-RAW-${Date.now()}-${matchIndex}`;
    let dateDisplay = 'Vừa xong';

    if (dateStr && timeStr) {
      const parsedTime = parseZaloTimestamp(dateStr, timeStr);
      if (parsedTime) {
        playedAt = parsedTime.playedAt;
        clientRequestId = parsedTime.clientRequestId;
        dateDisplay = parsedTime.dateDisplay;
      }
    }

    const uniquePlayers = new Set([win1, win2, lose1, lose2].filter(Boolean));
    const isComplete = uniquePlayers.size === 4 && Boolean(win1 && win2 && lose1 && lose2);

    let validationError: string | undefined;
    if (!isComplete) {
      if (uniquePlayers.size < 4) {
        validationError = 'Thiếu hoặc trùng người chơi (chỉ nhận diện được ' + uniquePlayers.size + '/4 người)';
      }
    }

    matchIndex++;
    matches.push({
      tempId: `ZALO_${Date.now()}_${matchIndex}`,
      playedAt,
      dateDisplay,
      sender,
      rawLine: line,
      win1,
      win2,
      lose1,
      lose2,
      winScore,
      loseScore,
      isValid: isComplete,
      validationError,
      clientRequestId,
    });
  }

  return {
    matches,
    ignoredLines,
    totalLines: lines.length,
  };
}
