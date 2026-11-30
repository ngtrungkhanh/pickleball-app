import { timingSafeEqual } from 'node:crypto';
import type { BatchMatchInput } from '@/app/actions';
import {
  parseZaloLog,
  type ParsedZaloMatch,
  type PlayerCandidate,
} from '@/lib/zalo-log-parser';

export const BOT_AUTO_SAVE_CONFIDENCE = 90;

export type BotMatchSummary = {
  tempId: string;
  summary: string;
  confidence: number;
  playedAt: string;
  dateDisplay: string;
  duplicateReason?: string;
  validationError?: string;
  rawLine: string;
  input: BatchMatchInput;
};

export type PartitionedBotMatches = {
  autoSave: BotMatchSummary[];
  needsConfirm: BotMatchSummary[];
  duplicates: BotMatchSummary[];
  invalid: Array<{ rawLine: string; reason: string }>;
  ignoredLinesCount: number;
  totalLines: number;
};

/**
 * Verifies `Authorization: Bearer <token>` against `ZALO_BOT_API_SECRET`.
 * Fails closed if secret is unset or header is missing.
 */
export function verifyBotBearerToken(
  authHeader: string | null | undefined,
  expectedSecret: string | undefined
): boolean {
  if (!expectedSecret || !authHeader) return false;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return false;
  const provided = match[1].trim();
  const providedBuf = Buffer.from(provided, 'utf8');
  const expectedBuf = Buffer.from(expectedSecret, 'utf8');
  if (providedBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(providedBuf, expectedBuf);
}

function buildClientRequestId(
  parsed: ParsedZaloMatch,
  messageId: string | undefined,
  index: number
): string {
  if (parsed.clientRequestId && !parsed.clientRequestId.startsWith('CHAT-RAW-')) {
    return parsed.clientRequestId;
  }
  if (messageId) {
    return `ZBOT-${messageId}-${index}`.slice(0, 120);
  }
  return parsed.clientRequestId;
}

function formatSummary(match: ParsedZaloMatch, nameById: Map<string, string>): string {
  const nameOf = (id: string) => nameById.get(id) || id;
  return `${nameOf(match.win1)} + ${nameOf(match.win2)} (${match.winScore}) - (${match.loseScore}) ${nameOf(match.lose1)} + ${nameOf(match.lose2)}`;
}

/**
 * Parses raw Zalo text (single forwarded message or multi-line pasted chat log)
 * and partitions matches into auto-save (>90% confidence), needs-confirm (<=90%),
 * duplicates, and invalid lines.
 */
export function partitionBotMatches(params: {
  text: string;
  senderName?: string;
  messageId?: string;
  dateMs?: number;
  players: PlayerCandidate[];
  existingMatches?: unknown[];
}): PartitionedBotMatches {
  const {
    text,
    senderName = 'Zalo Bot',
    messageId,
    dateMs,
    players,
    existingMatches = [],
  } = params;

  const result = parseZaloLog(text, players, existingMatches);
  const nameById = new Map(players.map((p) => [p.id, p.name]));
  const playedAtFallback = dateMs ? new Date(dateMs).toISOString() : undefined;

  const autoSave: BotMatchSummary[] = [];
  const needsConfirm: BotMatchSummary[] = [];
  const duplicates: BotMatchSummary[] = [];
  const invalid: Array<{ rawLine: string; reason: string }> = [];

  result.matches.forEach((m, idx) => {
    const confidence = m.confidence ?? 0;
    const playedAt =
      m.dateDisplay === 'Vừa xong' && playedAtFallback ? playedAtFallback : m.playedAt;

    const item: BotMatchSummary = {
      tempId: m.tempId,
      summary: formatSummary(m, nameById),
      confidence,
      playedAt,
      dateDisplay: m.dateDisplay,
      duplicateReason: m.duplicateReason,
      validationError: m.validationError,
      rawLine: m.rawLine,
      input: {
        win1: m.win1,
        win2: m.win2,
        lose1: m.lose1,
        lose2: m.lose2,
        winScore: m.winScore,
        loseScore: m.loseScore,
        playedAt,
        createdBy: `${senderName} [Zalo Bot]`,
        clientRequestId: buildClientRequestId(m, messageId, idx),
      },
    };

    if (!m.isValid) {
      invalid.push({
        rawLine: m.rawLine,
        reason: m.validationError || 'Không hợp lệ',
      });
    } else if (m.isDuplicate) {
      duplicates.push(item);
    } else if (confidence > BOT_AUTO_SAVE_CONFIDENCE) {
      autoSave.push(item);
    } else {
      needsConfirm.push(item);
    }
  });

  return {
    autoSave,
    needsConfirm,
    duplicates,
    invalid,
    ignoredLinesCount: result.ignoredLines.length,
    totalLines: result.totalLines,
  };
}
