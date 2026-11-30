import { NextRequest, NextResponse } from 'next/server';
import { sql } from '@vercel/postgres';
import { addMatchesBatchAction } from '@/app/actions';
import { partitionBotMatches, verifyBotBearerToken } from '@/lib/bot-ingest';
import type { PlayerCandidate } from '@/lib/zalo-log-parser';

export const dynamic = 'force-dynamic';

async function loadActivePlayersAndRecentMatches(): Promise<{
  activeSeason: string;
  players: PlayerCandidate[];
  existingMatches: unknown[];
}> {
  const { rows: configRows } = await sql`
    SELECT value FROM config WHERE key = 'active_season' LIMIT 1
  `.catch(() => ({ rows: [] as Array<{ value?: string }> }));

  const activeSeason = configRows[0]?.value || 'Season 1';

  const [{ rows: playerRows }, { rows: matchRows }] = await Promise.all([
    sql`
      SELECT
        p.id,
        p.name,
        COALESCE(pss.active, p.active, true) AS active,
        COALESCE(pss.deleted_at, p.deleted_at) AS deleted_at
      FROM players p
      LEFT JOIN player_season_settings pss
        ON pss.player_id = p.id AND pss.season = ${activeSeason}
      WHERE p.deleted_at IS NULL
        AND pss.deleted_at IS NULL
        AND COALESCE(pss.active, p.active, true) = true
      ORDER BY p.name ASC
    `.catch(() =>
      sql`SELECT id, name, active, deleted_at FROM players WHERE deleted_at IS NULL ORDER BY name ASC`
    ),
    sql`
      SELECT id, date, win_1, win_2, lose_1, lose_2, win_score, lose_score, client_request_id
      FROM matches
      WHERE season = ${activeSeason}
        AND deleted_at IS NULL
      ORDER BY date DESC
      LIMIT 150
    `.catch(() => ({ rows: [] as unknown[] })),
  ]);

  const players: PlayerCandidate[] = playerRows.map((row) => ({
    id: String(row.id),
    name: String(row.name),
    active: row.active !== false,
    deleted_at: row.deleted_at,
  }));

  return { activeSeason, players, existingMatches: matchRows };
}

export async function POST(request: NextRequest) {
  if (!verifyBotBearerToken(request.headers.get('authorization'), process.env.ZALO_BOT_API_SECRET)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let body: { text?: string; senderName?: string; messageId?: string; dateMs?: number };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) {
    return NextResponse.json({ error: 'Missing text' }, { status: 400 });
  }

  try {
    const { activeSeason, players, existingMatches } = await loadActivePlayersAndRecentMatches();
    const partitioned = partitionBotMatches({
      text,
      senderName: body.senderName,
      messageId: body.messageId,
      dateMs: body.dateMs,
      players,
      existingMatches,
    });

    let insertedIds: string[] = [];
    let savedCount = 0;
    let skippedByDbCount = 0;
    let saveError: string | undefined;

    if (partitioned.autoSave.length > 0) {
      const res = await addMatchesBatchAction(partitioned.autoSave.map((m) => m.input));
      if ('error' in res && res.error) {
        saveError = res.error;
      } else if ('count' in res) {
        savedCount = res.count ?? 0;
        skippedByDbCount = res.skippedCount ?? 0;
        insertedIds = Array.isArray(res.insertedIds) ? res.insertedIds : [];
      }
    }

    return NextResponse.json({
      ok: !saveError,
      season: activeSeason,
      savedCount,
      skippedByDbCount,
      insertedIds,
      saveError,
      autoSaved: partitioned.autoSave.map((m) => ({
        summary: m.summary,
        confidence: m.confidence,
      })),
      needsConfirm: partitioned.needsConfirm.map((m) => ({
        summary: m.summary,
        confidence: m.confidence,
        rawLine: m.rawLine,
        input: m.input,
      })),
      duplicates: partitioned.duplicates.map((m) => ({
        summary: m.summary,
        reason: m.duplicateReason,
      })),
      invalid: partitioned.invalid,
      ignoredLinesCount: partitioned.ignoredLinesCount,
    });
  } catch (error) {
    console.error('API /bot/ingest error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
