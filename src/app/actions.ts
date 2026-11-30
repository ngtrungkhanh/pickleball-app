'use server';
import { normalizePlayerName, playerNameKey } from '@/lib/player-season-settings';
import { sql } from '@vercel/postgres';
import { del, put } from '@vercel/blob';
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { GUEST_ID, GUEST_NAME, isGuestId, matchHasGuest } from '@/lib/guest';
import { previewWriteBlockedResult, shouldBlockPreviewWrites } from '@/lib/environment';
import {
  APP_DATA_PARTS,
  bumpDataVersions,
  ensureConfigTable as ensureSharedConfigTable,
  getAppManifest,
  nextDataVersion,
} from '@/lib/data-version';
import {
  ensureDeltaLogAfterFallback,
  readAppDataChanges,
  recordAppDataReset,
} from '@/lib/data-delta';

async function ensureSeasonTable() {
  await sql`
    CREATE TABLE IF NOT EXISTS seasons (
      id VARCHAR(50) PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      start_date TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      end_date TIMESTAMP,
      active BOOLEAN DEFAULT FALSE,
      archived BOOLEAN DEFAULT FALSE,
      champion_image_url TEXT,
      champion_image_path TEXT,
      champion_image_updated_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `;
  await sql`ALTER TABLE seasons ADD COLUMN IF NOT EXISTS end_date TIMESTAMP`;
  await sql`ALTER TABLE seasons ADD COLUMN IF NOT EXISTS active BOOLEAN DEFAULT FALSE`;
  await sql`ALTER TABLE seasons ADD COLUMN IF NOT EXISTS archived BOOLEAN DEFAULT FALSE`;
  await sql`ALTER TABLE seasons ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`;
  await sql`UPDATE seasons SET active = FALSE WHERE active IS NULL`;
  await sql`UPDATE seasons SET archived = FALSE WHERE archived IS NULL`;
}

async function ensureChampionImageColumns() {
  await ensureSeasonTable();
  await sql`ALTER TABLE seasons ADD COLUMN IF NOT EXISTS champion_image_url TEXT`;
  await sql`ALTER TABLE seasons ADD COLUMN IF NOT EXISTS champion_image_path TEXT`;
  await sql`ALTER TABLE seasons ADD COLUMN IF NOT EXISTS champion_image_updated_at TIMESTAMP`;
}

async function ensureConfigTable() {
  await ensureSharedConfigTable();
}

async function ensurePlayerSeasonSettingsTable() {
  await ensureSeasonTable();
  await sql`
    CREATE TABLE IF NOT EXISTS player_season_settings (
      player_id VARCHAR(80) NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      season VARCHAR(80) NOT NULL,
      active BOOLEAN DEFAULT TRUE,
      pay_fine BOOLEAN DEFAULT TRUE,
      hidden BOOLEAN DEFAULT FALSE,
      PRIMARY KEY (player_id, season)
    )
  `;
  await sql`ALTER TABLE player_season_settings ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP`;
  await sql`ALTER TABLE seasons ADD COLUMN IF NOT EXISTS lose_money INT DEFAULT 5000`;
}

async function ensureSoftDeleteColumns() {
  await sql`ALTER TABLE players ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP`;
  await sql`ALTER TABLE players ADD COLUMN IF NOT EXISTS delete_group_id VARCHAR(80)`;
  await sql`ALTER TABLE players ADD COLUMN IF NOT EXISTS pay_fine BOOLEAN DEFAULT TRUE`;
  await sql`ALTER TABLE players ADD COLUMN IF NOT EXISTS hidden BOOLEAN DEFAULT FALSE`;
  await sql`ALTER TABLE matches ADD COLUMN IF NOT EXISTS created_by TEXT DEFAULT 'SYSTEM'`;
  await sql`ALTER TABLE matches ALTER COLUMN created_by TYPE TEXT`;
  await sql`ALTER TABLE matches ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP`;
  await sql`ALTER TABLE matches ADD COLUMN IF NOT EXISTS delete_group_id VARCHAR(80)`;
  await sql`ALTER TABLE matches ADD COLUMN IF NOT EXISTS client_request_id VARCHAR(120)`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS matches_client_request_id_unique ON matches (client_request_id) WHERE client_request_id IS NOT NULL`;
  await ensurePlayerSeasonSettingsTable();
}

// Kept for one-off guest cleanup migrations; hot save path uses ensureGuestPlayerFast.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
async function ensureGuestPlayer() {
  await ensureSoftDeleteColumns();
  await sql`
    INSERT INTO players (id, name, active)
    VALUES (${GUEST_ID}, ${GUEST_NAME}, true)
    ON CONFLICT (id) DO UPDATE SET name = ${GUEST_NAME}, deleted_at = NULL
  `;

  const { rows } = await sql`
    SELECT id FROM players
    WHERE lower(name) IN ('khách mời', 'khach moi', 'guest')
      AND id <> ${GUEST_ID}
  `;

  for (const row of rows) {
    const oldId = String(row.id);
    await sql`UPDATE matches SET win_1 = ${GUEST_ID} WHERE win_1 = ${oldId}`;
    await sql`UPDATE matches SET win_2 = ${GUEST_ID} WHERE win_2 = ${oldId}`;
    await sql`UPDATE matches SET lose_1 = ${GUEST_ID} WHERE lose_1 = ${oldId}`;
    await sql`UPDATE matches SET lose_2 = ${GUEST_ID} WHERE lose_2 = ${oldId}`;
    await sql`DELETE FROM players WHERE id = ${oldId}`;
  }
}

async function ensureGuestPlayerFast(runner?: DbClient) {
  const query = getSqlRunner(runner);
  await query`
    INSERT INTO players (id, name, active)
    VALUES (${GUEST_ID}, ${GUEST_NAME}, true)
    ON CONFLICT (id) DO UPDATE SET name = ${GUEST_NAME}, deleted_at = NULL
  `;
}

async function getConfigValue(key: string, fallback: string) {
  try {
    const { rows } = await sql`SELECT value FROM config WHERE key = ${key} LIMIT 1`;
    return rows[0]?.value ?? fallback;
  } catch {
    return fallback;
  }
}

async function setConfigValue(key: string, value: string) {
  await ensureConfigTable();
  await sql`
    INSERT INTO config (key, value)
    VALUES (${key}, ${value})
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
  `;
}

type DbClient = any;
type AppManifestParts = Awaited<ReturnType<typeof getAppManifest>>['parts'];

function getSqlRunner(runner?: DbClient) {
  return runner?.sql ? runner.sql.bind(runner) as typeof sql : sql;
}

function getPostWriteVersions(fallbackDataVersion?: number | null): {
  dataVersion?: number;
  partVersions?: Partial<AppManifestParts>;
} {
  if (typeof fallbackDataVersion !== 'number') return {};
  return {
    dataVersion: fallbackDataVersion,
    partVersions: {
      matches: fallbackDataVersion,
      admin: fallbackDataVersion,
    },
  };
}

function revalidateAfterWrite(paths: string[]) {
  try {
    paths.forEach(path => revalidatePath(path));
  } catch (error) {
    console.error('Post-write revalidate failed:', error);
  }
}

async function bumpMatchWriteVersions(runner?: DbClient) {
  const query = getSqlRunner(runner);
  const nextVersion = await nextDataVersion(runner);
  const value = String(nextVersion);
  await query`
    INSERT INTO config (key, value)
    VALUES
      ('data_version', ${value}),
      ('version_global', ${value}),
      ('version_matches', ${value}),
      ('version_admin', ${value})
    ON CONFLICT (key) DO UPDATE SET value = (
      GREATEST(
        CASE
          WHEN config.value ~ '^[0-9]+$' THEN config.value::BIGINT
          ELSE 0
        END,
        EXCLUDED.value::BIGINT
      )
    )::TEXT
  `;
  return nextVersion;
}

async function commitMatchChangeVersion(
  operation: 'upsert' | 'delete',
  entityId: string,
  payload?: Record<string, unknown> | null,
) {
  const serializedPayload = payload ? JSON.stringify(payload) : null;

  try {
    const { rows } = await sql`
      WITH next_version AS (
        UPDATE app_version_counter
        SET value = GREATEST(
          value + 1,
          FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::BIGINT
        )
        WHERE id = 1
        RETURNING value
      ),
      version_updates AS (
        INSERT INTO config (key, value)
        SELECT version_key, next_version.value::TEXT
        FROM next_version
        CROSS JOIN (
          VALUES
            ('data_version'),
            ('version_global'),
            ('version_matches'),
            ('version_admin')
        ) AS version_keys(version_key)
        ON CONFLICT (key) DO UPDATE SET value = (
          GREATEST(
            CASE
              WHEN config.value ~ '^[0-9]+$' THEN config.value::BIGINT
              ELSE 0
            END,
            EXCLUDED.value::BIGINT
          )
        )::TEXT
        RETURNING key
      )
      INSERT INTO app_data_changes (version, part, operation, entity_id, payload)
      SELECT
        next_version.value,
        'matches',
        ${operation},
        ${entityId},
        ${serializedPayload}::jsonb
      FROM next_version
      CROSS JOIN (SELECT COUNT(*) FROM version_updates) AS committed_versions
      RETURNING version
    `;
    const nextVersion = Number(rows[0]?.version || 0);
    if (!Number.isSafeInteger(nextVersion) || nextVersion <= 0) {
      throw new Error('Match data version counter is unavailable');
    }
    return { dataVersion: nextVersion, deltaRecorded: true };
  } catch (error) {
    console.warn('Match delta commit unavailable; falling back to version-only sync:', error);
    return {
      dataVersion: await bumpMatchWriteVersions(),
      deltaRecorded: false,
    };
  }
}

function scheduleMatchPostWrite({
  auditType,
  auditDetails,
  paths,
  dataVersion,
  deltaRecorded,
}: {
  auditType: string;
  auditDetails: string;
  paths: string[];
  dataVersion?: number;
  deltaRecorded: boolean;
}) {
  after(async () => {
    const tasks: Promise<unknown>[] = [logAudit(auditType, auditDetails)];
    if (!deltaRecorded && typeof dataVersion === 'number') {
      tasks.push(ensureDeltaLogAfterFallback('matches', dataVersion));
    }
    await Promise.all(tasks);
    revalidateAfterWrite(paths);
  });
}

async function withTransaction<T>(work: (client: DbClient) => Promise<T>) {
  const client = await sql.connect();
  try {
    await client.sql`BEGIN`;
    const result = await work(client);
    await client.sql`COMMIT`;
    return result;
  } catch (error) {
    try {
      await client.sql`ROLLBACK`;
    } catch (rollbackError) {
      console.error('Transaction rollback failed:', rollbackError);
    }
    throw error;
  } finally {
    client.release();
  }
}

function normalizeTeam(a?: string | null, b?: string | null) {
  return [a || '', b || ''].filter(Boolean).sort().join('|');
}

function normalizeMatchRow(row: any, fallbackSeason = 'Season 1') {
  return {
    id: String(row.id || ''),
    date: row.date ? String(row.date) : new Date().toISOString(),
    win_1: String(row.win_1 || ''),
    win_2: row.win_2 ? String(row.win_2) : null,
    lose_1: String(row.lose_1 || ''),
    lose_2: row.lose_2 ? String(row.lose_2) : null,
    win_score: Number(row.win_score || 0),
    lose_score: Number(row.lose_score || 0),
    season: String(row.season || fallbackSeason),
    created_by: String(row.created_by || 'SYSTEM'),
    client_request_id: row.client_request_id ? String(row.client_request_id) : null,
    deleted_at: row.deleted_at ? String(row.deleted_at) : null,
    delete_group_id: row.delete_group_id ? String(row.delete_group_id) : null,
  };
}

function matchDeltaPayload(match: Record<string, unknown>) {
  return {
    id: String(match.id || ''),
    date: match.date ? String(match.date) : new Date().toISOString(),
    win_1: String(match.win_1 || ''),
    win_2: match.win_2 ? String(match.win_2) : null,
    lose_1: String(match.lose_1 || ''),
    lose_2: match.lose_2 ? String(match.lose_2) : null,
    win_score: Number(match.win_score || 0),
    lose_score: Number(match.lose_score || 0),
    season: String(match.season || 'Season 1'),
    created_by: String(match.created_by || 'SYSTEM'),
    client_request_id: match.client_request_id ? String(match.client_request_id) : null,
  };
}

export async function addMatchAction(formData: FormData) {
  if (shouldBlockPreviewWrites()) return previewWriteBlockedResult();

  let stage = 'read form';
  const id = `M${Date.now().toString(36).slice(-10)}`.toUpperCase();
  const win_1 = formData.get('win_1') as string;
  const win_2 = (formData.get('win_2') as string) || null;
  const lose_1 = formData.get('lose_1') as string;
  const lose_2 = (formData.get('lose_2') as string) || null;
  const win_score = parseInt(formData.get('win_score') as string);
  const lose_score = parseInt(formData.get('lose_score') as string);
  const season = (formData.get('season') as string) || await getConfigValue('active_season', 'Season 1');
  const created_by = (formData.get('created_by') as string) || 'SYSTEM';
  const duplicate_confirmed = String(formData.get('duplicate_confirmed') || '').toLowerCase() === 'true';
  const pending_retry = String(formData.get('pending_retry') || '').toLowerCase() === 'true';
  const rawClientRequestId = String(formData.get('client_request_id') || formData.get('temp_id') || '').trim();
  const client_request_id = rawClientRequestId ? rawClientRequestId.slice(0, 120) : null;
  const rawPlayedAt = String(formData.get('played_at') || '').trim();
  const parsedPlayedAt = rawPlayedAt ? new Date(rawPlayedAt) : null;
  const now = Date.now();
  const playedAt = parsedPlayedAt
    && Number.isFinite(parsedPlayedAt.getTime())
    && parsedPlayedAt.getTime() <= now + 5 * 60_000
    ? parsedPlayedAt
    : null;

  if (!win_1 || !win_2 || !lose_1 || !lose_2) {
    return { error: 'Thiếu người chơi. Cần đủ 4 người.' };
  }

  try {
    stage = 'prepare match';
    const selectedPlayerIds = Array.from(new Set([win_1, win_2, lose_1, lose_2].filter(Boolean)));
    const hasGuest = matchHasGuest({ win_1, win_2, lose_1, lose_2 });
    if (hasGuest) {
      stage = 'ensure guest';
      await ensureGuestPlayerFast();
    }
    stage = 'validate players';
    const { rows: selectedPlayers } = await sql`
      SELECT id FROM players
      WHERE deleted_at IS NULL
        AND id IN (${win_1}, ${win_2}, ${lose_1}, ${lose_2})
    `;
    const existingPlayerIds = new Set(selectedPlayers.map((player: any) => String(player.id)));
    const missingPlayerIds = selectedPlayerIds.filter(playerId => !existingPlayerIds.has(playerId));
    if (missingPlayerIds.length > 0) {
      return {
        error: `Dữ liệu local đã cũ. Server không còn thấy người chơi: ${missingPlayerIds.join(', ')}. App sẽ tải lại danh sách mới.`,
        debug: `validate players: missing/deleted players ${missingPlayerIds.join(', ')}`,
        staleClientData: true,
        missingPlayerIds,
      };
    }

    const currentWinTeam = normalizeTeam(win_1, win_2);
    const currentLoseTeam = normalizeTeam(lose_1, lose_2);
    const duplicateLockKey = `match:${season}:${currentWinTeam}>${currentLoseTeam}`;
    stage = 'transaction';
    const txResult = await withTransaction(async (client) => {
      if (client_request_id) {
        stage = 'request replay check';
        await client.sql`SELECT pg_advisory_xact_lock(hashtext(${`request:${client_request_id}`}))`;
        const { rows: replayRows } = await client.sql`
          SELECT * FROM matches
          WHERE client_request_id = ${client_request_id}
          LIMIT 1
        `;
        if (replayRows[0]) {
          return { success: true, match: normalizeMatchRow(replayRows[0], season), dataVersion: null as number | null, replay: true };
        }
      }

      stage = 'duplicate check';
      await client.sql`SELECT pg_advisory_xact_lock(hashtext(${duplicateLockKey}))`;
      const { rows: recent } = pending_retry && playedAt
        ? await client.sql`
            SELECT * FROM matches
            WHERE date BETWEEN ${new Date(playedAt.getTime() - 24 * 60 * 60_000).toISOString()}
              AND ${new Date(playedAt.getTime() + 24 * 60 * 60_000).toISOString()}
              AND season = ${season}
              AND deleted_at IS NULL
            ORDER BY date DESC
            LIMIT 100
          `
        : await client.sql`
            SELECT * FROM matches
            WHERE date > NOW() - INTERVAL '15 minutes'
              AND season = ${season}
              AND deleted_at IS NULL
            ORDER BY date DESC
            LIMIT 20
          `;

      const duplicate = recent.find((m: any) => {
        const winTeam = normalizeTeam(String(m.win_1 || ''), String(m.win_2 || ''));
        const loseTeam = normalizeTeam(String(m.lose_1 || ''), String(m.lose_2 || ''));
        const sameTeams = winTeam === currentWinTeam && loseTeam === currentLoseTeam;
        if (!sameTeams) return false;
        if (!pending_retry) return true;
        return Number(m.win_score || 0) === win_score && Number(m.lose_score || 0) === lose_score;
      });

      if (duplicate && !duplicate_confirmed) {
        return {
          duplicateConflict: true,
          duplicateMatch: normalizeMatchRow(duplicate, season),
          dataVersion: null as number | null,
        };
      }

      stage = 'insert match';
      const { rows: insertedRows } = await client.sql`
        INSERT INTO matches (id, date, win_1, win_2, lose_1, lose_2, win_score, lose_score, season, created_by, client_request_id)
        VALUES (${id}, ${playedAt ? playedAt.toISOString() : new Date().toISOString()}, ${win_1}, ${win_2}, ${lose_1}, ${lose_2}, ${win_score}, ${lose_score}, ${season}, ${created_by}, ${client_request_id})
        RETURNING *
      `;
      const inserted = insertedRows[0];

      return { success: true, match: normalizeMatchRow(inserted, season), dataVersion: null as number | null, replay: false };
    });

    if (txResult.duplicateConflict) {
      return {
        duplicateConflict: true,
        duplicateMatch: txResult.duplicateMatch,
      };
    }
    if (!txResult.match) {
      throw new Error('Saved match payload is missing');
    }

    stage = 'post-write version';
    let dataVersion = txResult.dataVersion;
    let syncWarning: string | undefined;
    let deltaRecorded = true;
    if (dataVersion === null && !txResult.replay) {
      try {
        const committed = await commitMatchChangeVersion('upsert', id, matchDeltaPayload(txResult.match));
        dataVersion = committed.dataVersion;
        deltaRecorded = committed.deltaRecorded;
      } catch (sideEffectError) {
        console.error('Post-match side effects failed:', sideEffectError);
        syncWarning = 'match_saved_version_not_bumped';
      }
    }

    const versions = getPostWriteVersions(dataVersion);

    if (!txResult.replay) {
      scheduleMatchPostWrite({
        auditType: 'ADD_MATCH',
        auditDetails: `Match ${id} by ${created_by}: ${win_1}${win_2 ? '/' + win_2 : ''} beat ${lose_1}${lose_2 ? '/' + lose_2 : ''} (${win_score}-${lose_score})`,
        paths: ['/', '/analysis'],
        dataVersion: versions.dataVersion,
        deltaRecorded,
      });
    }
    return {
      success: true,
      ...versions,
      syncWarning,
      match: txResult.match,
    };
  } catch (error) {
    console.error('Failed to add match:', error);
    const message = error instanceof Error ? error.message : String(error);
    const debug = `${stage}: ${message}`;
    const showDebug = process.env.VERCEL_ENV === 'preview' || process.env.NODE_ENV !== 'production';
    return {
      error: showDebug ? `Lỗi khi lưu trận đấu (${debug})` : 'Lỗi khi lưu trận đấu. Vui lòng thử lại.',
      debug,
    };
  }
}
export async function deleteMatchAction(matchId: string) {
  if (shouldBlockPreviewWrites()) return previewWriteBlockedResult();

  try {
    const txResult = await withTransaction(async (client) => {
      await client.sql`SELECT pg_advisory_xact_lock(hashtext(${`delete:${matchId}`}))`;
      const { rows } = await client.sql`SELECT * FROM matches WHERE id = ${matchId} LIMIT 1`;
      if (rows.length === 0) {
        return { success: true, deletedMatchId: matchId, dataVersion: null as number | null, changed: false };
      }
      if (rows[0].deleted_at) {
        return { success: true, deletedMatchId: matchId, dataVersion: null as number | null, changed: false };
      }

      const groupId = `delete-match-${matchId}-${Date.now().toString(36)}`;
      await client.sql`UPDATE matches SET deleted_at = NOW(), delete_group_id = ${groupId} WHERE id = ${matchId} AND deleted_at IS NULL`;

      return { success: true, deletedMatchId: matchId, dataVersion: null as number | null, changed: true };
    });

    let dataVersion = txResult.dataVersion;
    let syncWarning: string | undefined;
    let deltaRecorded = true;
    if (dataVersion === null && txResult.changed) {
      try {
        const committed = await commitMatchChangeVersion('delete', matchId);
        dataVersion = committed.dataVersion;
        deltaRecorded = committed.deltaRecorded;
      } catch (sideEffectError) {
        console.error('Post-delete side effects failed:', sideEffectError);
        syncWarning = 'match_deleted_version_not_bumped';
      }
    }
    const versions = getPostWriteVersions(dataVersion);

    if (txResult.changed) {
      scheduleMatchPostWrite({
        auditType: 'DELETE_MATCH',
        auditDetails: `Deleted Match ${matchId}`,
        paths: ['/', '/history', '/analysis'],
        dataVersion: versions.dataVersion,
        deltaRecorded,
      });
    }
    return {
      success: true,
      deletedMatchId: matchId,
      ...versions,
      syncWarning,
    };

  } catch (error) {
    console.error('Failed to delete match:', error);
    return { error: 'Lỗi khi xóa trận đấu' };
  }
}

export async function addPlayerAction(formData: FormData) {
  if (shouldBlockPreviewWrites()) return previewWriteBlockedResult();
  try {
    const name = normalizePlayerName(String(formData.get('name') || ''));
    const season = String(formData.get('season') || '').trim();
    if (!name || !season) return { error: 'Cần nhập tên và chọn mùa.' };
    await withTransaction(async client => {
      await client.sql`SELECT pg_advisory_xact_lock(720241)`;
      const { rows } = await client.sql`SELECT id, name FROM players`;
      if (rows.some((p: { name: string }) => playerNameKey(p.name) === playerNameKey(name))) throw new Error('Tên này đã tồn tại. Hãy khôi phục người đã xoá hoặc dùng tên khác.');
      const seasons = await client.sql`SELECT id FROM seasons WHERE name = ${season} AND archived = false`;
      if (!seasons.rows.length) throw new Error('Mùa không tồn tại.');
      const id = 'P' + crypto.randomUUID().replaceAll('-', '').slice(0, 9);
      await client.sql`INSERT INTO players (id, name, active) VALUES (${id}, ${name}, true)`;
      await client.sql`
        INSERT INTO player_season_settings (player_id, season, active, pay_fine, hidden)
        SELECT ${id}, s.name, true, true, false
        FROM seasons s
        WHERE s.archived = false
        ON CONFLICT (player_id, season) DO NOTHING
      `;
      await client.sql`
        INSERT INTO player_season_settings (player_id, season, active, pay_fine, hidden)
        VALUES (${id}, ${season}, true, true, false)
        ON CONFLICT (player_id, season) DO NOTHING
      `;
    });
    await logAudit('ADD_PLAYER', 'Added ' + name + ' to all seasons');
    await bumpDataVersions(['players', 'playerSeasonSettings', 'admin']);
    revalidatePath('/'); revalidatePath('/analysis');
    return { success: true };
  } catch (error) { return { error: error instanceof Error ? error.message : 'Lỗi khi thêm thành viên.' }; }
}

export async function updatePlayerAction(formData: FormData) {
  if (shouldBlockPreviewWrites()) return previewWriteBlockedResult();
  try {
    const id = String(formData.get('id') || '');
    const name = normalizePlayerName(String(formData.get('name') || ''));
    if (!id || !name || isGuestId(id)) return { error: 'Thông tin thành viên không hợp lệ.' };
    await withTransaction(async client => {
      await client.sql`SELECT pg_advisory_xact_lock(720241)`;
      const { rows } = await client.sql`SELECT id, name FROM players`;
      if (rows.some((p: { id: string; name: string }) => p.id !== id && playerNameKey(p.name) === playerNameKey(name))) throw new Error('Tên này đã tồn tại. Hãy dùng tên khác.');
      await client.sql`UPDATE players SET name = ${name} WHERE id = ${id}`;
    });
    await logAudit('UPDATE_PLAYER', 'Renamed ' + id + ' to ' + name);
    await bumpDataVersions(['players', 'admin']);
    revalidatePath('/'); revalidatePath('/analysis');
    return { success: true };
  } catch (error) { return { error: error instanceof Error ? error.message : 'Lỗi khi đổi tên.' }; }
}

export async function updatePlayersAction(formData: FormData) {
  if (shouldBlockPreviewWrites()) return previewWriteBlockedResult();

  try {
    const ids = formData.getAll('id').map(String);
    const names = formData.getAll('name').map(v => String(v).trim());
    const activeIds = new Set(formData.getAll('active').map(String));

    if (ids.length !== names.length) return { error: 'Danh sách thành viên không hợp lệ' };

    for (let i = 0; i < ids.length; i++) {
      if (!ids[i] || !names[i]) return { error: 'Tên thành viên không hợp lệ' };
      const nextName = isGuestId(ids[i]) ? GUEST_NAME : names[i];
      await sql`UPDATE players SET name = ${nextName}, active = ${activeIds.has(ids[i])} WHERE id = ${ids[i]}`;
    }

    await bumpDataVersions(['players', 'playerSeasonSettings', 'admin']);
    revalidatePath('/');
    revalidatePath('/analysis');
    return { success: true };
  } catch (error) {
    console.error('Failed to update players:', error);
    return { error: 'Lỗi khi lưu danh sách. Kiểm tra lại database/setup.' };
  }
}

async function ensureArchiveTable() {
  await sql`
    CREATE TABLE IF NOT EXISTS archives (
      id SERIAL PRIMARY KEY,
      type VARCHAR(20) NOT NULL,
      original_id VARCHAR(100) NOT NULL,
      name VARCHAR(100),
      data JSONB NOT NULL,
      deleted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `;
}

export async function deletePlayerAction(formData: FormData) {
  return setPlayerSeasonDeletedAction(String(formData.get('id') || ''), String(formData.get('season') || ''), true);
}

export async function setPlayerSeasonDeletedAction(playerId: string, season: string, deleted: boolean) {
  if (shouldBlockPreviewWrites()) return previewWriteBlockedResult();
  if (!season || !playerId || isGuestId(playerId)) return { error: 'Cần chọn thành viên và mùa hợp lệ.' };
  try {
    const { rowCount } = await sql`UPDATE player_season_settings SET deleted_at = CASE WHEN ${deleted} THEN CURRENT_TIMESTAMP ELSE NULL END WHERE player_id = ${playerId} AND season = ${season}`;
    if (!rowCount) return { error: 'Thành viên không thuộc mùa này.' };
    await logAudit(deleted ? 'DELETE_PLAYER_SEASON' : 'RESTORE_PLAYER_SEASON', playerId + ' in ' + season);
    await bumpDataVersions(['playerSeasonSettings', 'admin']);
    revalidatePath('/'); revalidatePath('/analysis'); revalidatePath('/admin');
    return { success: true };
  } catch { return { error: 'Không thể cập nhật trạng thái thành viên trong mùa.' }; }
}

export async function deleteSeasonAction(formData: FormData) {
  if (shouldBlockPreviewWrites()) return previewWriteBlockedResult();

  try {
    const name = String(formData.get('name') || '').trim();
    if (!name) return { error: 'Season không hợp lệ' };

    await ensureArchiveTable();

    // Get season info
    const { rows: seasons } = await sql`SELECT * FROM seasons WHERE name = ${name}`;
    
    // Get all matches in this season
    const { rows: matches } = await sql`SELECT * FROM matches WHERE season = ${name} AND deleted_at IS NULL`;

    // Archive
    const archiveData = { season: seasons[0] || { name }, matches };
    await sql`
      INSERT INTO archives (type, original_id, name, data)
      VALUES ('SEASON', ${name}, ${name}, ${JSON.stringify(archiveData)})
    `;

    const groupId = `delete-season-${name}-${Date.now().toString(36)}`;
    await sql`UPDATE matches SET deleted_at = NOW(), delete_group_id = ${groupId} WHERE season = ${name} AND deleted_at IS NULL`;
    await sql`UPDATE seasons SET archived = true WHERE name = ${name}`;
    
    // If we deleted the active season, we should probably set another one as active or clear config
    const activeSeason = await getConfigValue('active_season', '');
    if (activeSeason === name) {
      await sql`DELETE FROM config WHERE key = 'active_season'`;
    }

    const dataVersion = await bumpDataVersions(['seasons', 'matches', 'config', 'playerSeasonSettings', 'admin']);
    await recordAppDataReset('matches', dataVersion);
    revalidatePath('/');
    revalidatePath('/analysis');
    return { success: true };
  } catch (error) {
    console.error('Failed to delete season:', error);
    return { error: 'Lỗi khi xóa Season.' };
  }
}

export async function endSeasonAction() {
  if (shouldBlockPreviewWrites()) return previewWriteBlockedResult();

  try {
    await ensureSeasonTable();
    
    // Find current active season to determine next name
    const { rows: active } = await sql`SELECT name FROM seasons WHERE active = true LIMIT 1`;
    let nextName = 'Season 1';
    
    if (active.length > 0) {
      const currentName = active[0].name;
      const match = currentName.match(/\d+/);
      if (match) {
        const nextNum = parseInt(match[0]) + 1;
        nextName = currentName.replace(/\d+/, String(nextNum));
      } else {
        nextName = currentName + ' 2';
      }
    }

    // Deactivate all
    await sql`UPDATE seasons SET active = false, end_date = NOW() WHERE active = true`;
    await sql`UPDATE seasons SET active = false`;
    
    // Create new
    await sql`
      INSERT INTO seasons (id, name, start_date, active)
      VALUES (${nextName}, ${nextName}, NOW(), true)
      ON CONFLICT (id) DO UPDATE SET active = true, archived = false, end_date = NULL
    `;
    
    await setConfigValue('active_season', nextName);
    await bumpDataVersions(['seasons', 'config', 'admin']);
    
    revalidatePath('/');
    revalidatePath('/analysis');
    return { success: true };
  } catch (error) {
    console.error('Failed to end season:', error);
    return { error: 'Lỗi khi kết thúc Season.' };
  }
}

export async function createSeasonAction(formData: FormData) {
  if (shouldBlockPreviewWrites()) return previewWriteBlockedResult();
  try {
    const name = String(formData.get('name') || '').trim();
    if (!name) return { error: 'Tên mùa không hợp lệ.' };
    await withTransaction(async client => {
      await client.sql`SELECT pg_advisory_xact_lock(720242)`;
      const existing = await client.sql`SELECT id FROM seasons WHERE name = ${name} OR id = ${name}`;
      if (existing.rows.length) throw new Error('Tên mùa đã tồn tại.');

      const activeSeasonRow = await client.sql`SELECT name FROM seasons WHERE active = true AND archived = false LIMIT 1`;
      let previousSeasonName = activeSeasonRow.rows[0]?.name;
      if (!previousSeasonName) {
        const configRow = await client.sql`SELECT value FROM config WHERE key = 'active_season' LIMIT 1`;
        previousSeasonName = configRow.rows[0]?.value;
      }
      if (!previousSeasonName) {
        const latestRow = await client.sql`SELECT name FROM seasons WHERE archived = false ORDER BY start_date DESC NULLS LAST, created_at DESC NULLS LAST, id DESC LIMIT 1`;
        previousSeasonName = latestRow.rows[0]?.name;
      }

      await client.sql`UPDATE seasons SET active = false, end_date = NOW() WHERE active = true`;
      await client.sql`INSERT INTO seasons (id, name, start_date, active) VALUES (${name}, ${name}, NOW(), true)`;

      await client.sql`
        INSERT INTO player_season_settings (player_id, season, active, pay_fine, hidden, deleted_at)
        SELECT
          p.id,
          ${name},
          CASE WHEN p.id = '__GUEST__' THEN true ELSE COALESCE(prev.active, p.active, true) END,
          CASE WHEN p.id = '__GUEST__' THEN false ELSE COALESCE(prev.pay_fine, p.pay_fine, true) END,
          CASE WHEN p.id = '__GUEST__' THEN true ELSE COALESCE(prev.hidden, p.hidden, false) END,
          CASE WHEN p.id = '__GUEST__' THEN NULL ELSE prev.deleted_at END
        FROM players p
        LEFT JOIN player_season_settings prev
          ON prev.player_id = p.id AND prev.season = ${previousSeasonName || ''}
        WHERE p.deleted_at IS NULL
        ON CONFLICT (player_id, season) DO UPDATE SET
          active = EXCLUDED.active,
          pay_fine = EXCLUDED.pay_fine,
          hidden = EXCLUDED.hidden,
          deleted_at = EXCLUDED.deleted_at
      `;

      await client.sql`INSERT INTO config (key, value) VALUES ('active_season', ${name}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    });
    await bumpDataVersions(['seasons', 'config', 'playerSeasonSettings', 'admin']);
    revalidatePath('/'); revalidatePath('/analysis');
    return { success: true };
  } catch (error) { return { error: error instanceof Error ? error.message : 'Lỗi khi tạo mùa.' }; }
}

export async function setActiveSeasonAction(formData: FormData) {
  if (shouldBlockPreviewWrites()) return previewWriteBlockedResult();

  try {
    await ensureSeasonTable();
    const name = String(formData.get('name') || '').trim();
    if (!name) return { error: 'Season không hợp lệ' };

    await withTransaction(async client => {
      await client.sql`SELECT pg_advisory_xact_lock(720242)`;
      await client.sql`UPDATE seasons SET active = false, end_date = NOW() WHERE active = true`;
      await client.sql`UPDATE seasons SET active = false`;
      await client.sql`
        INSERT INTO seasons (id, name, active)
        VALUES (${name}, ${name}, true)
        ON CONFLICT (id) DO UPDATE SET active = true, archived = false, end_date = NULL
      `;
      await client.sql`
        INSERT INTO player_season_settings (player_id, season, active, pay_fine, hidden, deleted_at)
        SELECT
          p.id,
          ${name},
          CASE WHEN p.id = '__GUEST__' THEN true ELSE COALESCE(p.active, true) END,
          CASE WHEN p.id = '__GUEST__' THEN false ELSE COALESCE(p.pay_fine, true) END,
          CASE WHEN p.id = '__GUEST__' THEN true ELSE COALESCE(p.hidden, false) END,
          NULL
        FROM players p
        WHERE p.deleted_at IS NULL
        ON CONFLICT (player_id, season) DO NOTHING
      `;
      await client.sql`INSERT INTO config (key, value) VALUES ('active_season', ${name}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    });
    await bumpDataVersions(['seasons', 'config', 'playerSeasonSettings', 'admin']);
    revalidatePath('/');
    revalidatePath('/analysis');
    return { success: true };
  } catch (error) {
    console.error('Failed to set active season:', error);
    return { error: 'Lỗi khi đặt Season kích hoạt.' };
  }
}

export async function updateFineAction(formData: FormData) {
  if (shouldBlockPreviewWrites()) return previewWriteBlockedResult();

  try {
    const value = String(formData.get('lose_money') || '').trim();
    const amount = Number(value);
    if (!Number.isFinite(amount) || amount < 0) return { error: 'Mức phạt không hợp lệ' };

    await setConfigValue('lose_money', String(Math.round(amount)));
    await bumpDataVersions(['config', 'seasons', 'admin']);
    revalidatePath('/');
    revalidatePath('/analysis');
    return { success: true };
  } catch (error) {
    console.error('Failed to update fine:', error);
    return { error: 'Lỗi khi lưu mức phạt.' };
  }
}

function blobSafeSeasonName(value: string) {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'season';
}

export async function uploadChampionImageAction(formData: FormData) {
  if (shouldBlockPreviewWrites()) return previewWriteBlockedResult();

  try {
    if (!process.env.BLOB_READ_WRITE_TOKEN) {
      return { error: 'Chưa cấu hình BLOB_READ_WRITE_TOKEN cho Vercel Blob.' };
    }

    await ensureChampionImageColumns();
    const seasonName = String(formData.get('seasonName') || '').trim();
    const file = formData.get('file');
    if (!seasonName) return { error: 'Season không hợp lệ.' };
    if (!(file instanceof File) || file.size <= 0) return { error: 'Ảnh tải lên không hợp lệ.' };

    const allowedTypes = new Set(['image/webp', 'image/jpeg', 'image/png']);
    if (!allowedTypes.has(file.type)) return { error: 'Chỉ hỗ trợ JPG, PNG hoặc WebP.' };
    if (file.size > 1.5 * 1024 * 1024) return { error: 'Ảnh sau xử lý phải nhỏ hơn 1.5MB.' };

    const { rows } = await sql`
      SELECT name, active, champion_image_path
      FROM seasons
      WHERE name = ${seasonName} AND archived = false
      LIMIT 1
    `;
    const season = rows[0];
    if (!season) return { error: 'Không tìm thấy Season.' };
    if (season.active) return { error: 'Season đang diễn ra chưa có ảnh vinh danh.' };

    const pathname = `hall-of-fame/${blobSafeSeasonName(seasonName)}-${Date.now()}.webp`;
    const uploaded = await put(pathname, file, {
      access: 'public',
      contentType: file.type || 'image/webp',
    });

    const oldPath = season.champion_image_path ? String(season.champion_image_path) : '';
    if (oldPath) {
      try {
        await del(oldPath);
      } catch (error) {
        console.warn('Failed to delete old champion image blob:', error);
      }
    }

    await sql`
      UPDATE seasons
      SET champion_image_url = ${uploaded.url},
          champion_image_path = ${uploaded.pathname},
          champion_image_updated_at = NOW()
      WHERE name = ${seasonName}
    `;

    await logAudit('UPLOAD_CHAMPION_IMAGE', `Uploaded Hall of Fame image for ${seasonName}`);
    await bumpDataVersions(['seasons', 'admin']);
    revalidatePath('/');
    revalidatePath('/analysis');
    return { success: true, url: uploaded.url };
  } catch (error) {
    console.error('Failed to upload champion image:', error);
    return { error: 'Lỗi khi tải ảnh vinh danh.' };
  }
}

export async function deleteChampionImageAction(formData: FormData) {
  if (shouldBlockPreviewWrites()) return previewWriteBlockedResult();

  try {
    if (!process.env.BLOB_READ_WRITE_TOKEN) {
      return { error: 'Chưa cấu hình BLOB_READ_WRITE_TOKEN cho Vercel Blob.' };
    }

    await ensureChampionImageColumns();
    const seasonName = String(formData.get('seasonName') || '').trim();
    if (!seasonName) return { error: 'Season không hợp lệ.' };

    const { rows } = await sql`
      SELECT name, active, champion_image_path
      FROM seasons
      WHERE name = ${seasonName} AND archived = false
      LIMIT 1
    `;
    const season = rows[0];
    if (!season) return { error: 'Không tìm thấy Season.' };
    if (season.active) return { error: 'Season đang diễn ra chưa có ảnh vinh danh.' };

    const oldPath = season.champion_image_path ? String(season.champion_image_path) : '';
    if (oldPath) {
      try {
        await del(oldPath);
      } catch (error) {
        console.warn('Failed to delete champion image blob:', error);
      }
    }

    await sql`
      UPDATE seasons
      SET champion_image_url = NULL,
          champion_image_path = NULL,
          champion_image_updated_at = NULL
      WHERE name = ${seasonName}
    `;

    await logAudit('DELETE_CHAMPION_IMAGE', `Deleted Hall of Fame image for ${seasonName}`);
    await bumpDataVersions(['seasons', 'admin']);
    revalidatePath('/');
    revalidatePath('/analysis');
    return { success: true };
  } catch (error) {
    console.error('Failed to delete champion image:', error);
    return { error: 'Lỗi khi xóa ảnh vinh danh.' };
  }
}

export async function logAudit(type: string, details: string, runner?: DbClient) {
  if (shouldBlockPreviewWrites()) return;
  const query = getSqlRunner(runner);

  try {
    await query`
      INSERT INTO audit_logs (action_type, details)
      VALUES (${type}, ${details})
    `;
  } catch (err) {
    console.warn('Audit log failed (table might be missing):', err);
  }
}

export async function getAuditLogs() {
  try {
    const { rows } = await sql`SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 100`;
    return rows;
  } catch (error) {
    console.warn('Could not fetch audit logs:', error);
    return [];
  }
}

export async function getArchives() {
  try {
    const { rows } = await sql`SELECT * FROM archives ORDER BY deleted_at DESC LIMIT 50`;
    return rows;
  } catch (error) {
    console.warn('Could not fetch archives:', error);
    return [];
  }
}

export async function restoreFromArchive(archiveId: number) {
  if (shouldBlockPreviewWrites()) return previewWriteBlockedResult();

  try {
    const { rows } = await sql`SELECT * FROM archives WHERE id = ${archiveId}`;
    if (rows.length === 0) return { error: 'Không tìm thấy dữ liệu lưu trữ' };
    
    const item = rows[0];
    const data = item.data;
    
    if (item.type === 'PLAYER') {
      const existing = await sql`SELECT id FROM players WHERE id = ${data.player.id}`;
      if (existing.rows.length) return { error: 'Hãy khôi phục thành viên tại Settings của mùa cần khôi phục.' };
      const p = data.player;
      await sql`INSERT INTO players (id, name, active) VALUES (${p.id}, ${p.name}, ${p.active})`;
      for (const m of data.matches) {
        await sql`
          INSERT INTO matches (id, date, win_1, win_2, lose_1, lose_2, win_score, lose_score, season)
          VALUES (${m.id}, ${m.date}, ${m.win_1}, ${m.win_2}, ${m.lose_1}, ${m.lose_2}, ${m.win_score}, ${m.lose_score}, ${m.season})
          ON CONFLICT (id) DO NOTHING
        `;
      }
    }
    
    await sql`DELETE FROM archives WHERE id = ${archiveId}`;
    await logAudit('RESTORE', `Restored ${item.type} ${item.name}`);
    const dataVersion = await bumpDataVersions(['players', 'matches', 'seasons', 'config', 'playerSeasonSettings', 'admin']);
    await recordAppDataReset('matches', dataVersion);
    
    revalidatePath('/');
    return { success: true };
  } catch (error) {
    console.error('Restore failed:', error);
    return { error: 'Lỗi khi khôi phục dữ liệu' };
  }
}

export async function verifyAdminAction(pass: string) {
  const adminPass = process.env.ADMIN_PASS || 'khanh'; // Fallback to 'khanh' if env not set
  if (pass === adminPass) {
    return { success: true };
  }
  return { success: false, error: 'Mật khẩu sai' };
}

export async function getAppDataManifestAction() {
  try {
    return await getAppManifest();
  } catch (error) {
    console.error('Fetch app data manifest failed:', error);
    return null;
  }
}

export async function getAppDataDeltaAction(part: string, sinceVersion: number) {
  if (part !== 'matches') {
    return {
      part,
      fromVersion: Number(sinceVersion || 0),
      toVersion: Number(sinceVersion || 0),
      changes: [],
      resetRequired: true,
      reason: 'unsupported_part',
    };
  }

  try {
    const manifest = await getAppManifest();
    const fromVersion = Math.max(0, Number(sinceVersion || 0) || 0);
    const toVersion = manifest.parts.matches;
    const result = await readAppDataChanges('matches', fromVersion, toVersion);
    return {
      part: 'matches',
      fromVersion,
      toVersion,
      changes: result.changes,
      resetRequired: result.resetRequired,
      reason: result.reason,
      checkedAt: manifest.checkedAt,
    };
  } catch (error) {
    console.error('Fetch app data delta failed:', error);
    return {
      part: 'matches',
      fromVersion: Number(sinceVersion || 0),
      toVersion: Number(sinceVersion || 0),
      changes: [],
      resetRequired: true,
      reason: 'delta_error',
    };
  }
}

function normalizeRequestedParts(parts?: string[]) {
  const requested = Array.isArray(parts) ? parts : [];
  const valid = APP_DATA_PARTS.filter((part) => requested.includes(part));
  return valid.length > 0 ? valid : [...APP_DATA_PARTS.filter((part) => part !== 'admin')];
}

function normalizePlayerRows(rows: any[]) {
  return rows.map((row) => ({
    id: String(row.id || ''),
    name: String(row.name || ''),
    active: row.active === null ? undefined : Boolean(row.active),
    pay_fine: row.pay_fine === null ? undefined : Boolean(row.pay_fine),
    hidden: row.hidden === null ? undefined : Boolean(row.hidden),
    deleted_at: row.deleted_at ? String(row.deleted_at) : null,
    delete_group_id: row.delete_group_id ? String(row.delete_group_id) : null,
  }));
}

function normalizeMatchRows(rows: any[]) {
  return rows.map((row) => ({
    id: String(row.id || ''),
    date: row.date ? String(row.date) : new Date().toISOString(),
    win_1: String(row.win_1 || ''),
    win_2: row.win_2 ? String(row.win_2) : null,
    lose_1: String(row.lose_1 || ''),
    lose_2: row.lose_2 ? String(row.lose_2) : null,
    win_score: Number(row.win_score || 0),
    lose_score: Number(row.lose_score || 0),
    season: String(row.season || 'Season 1'),
    created_by: String(row.created_by || 'SYSTEM'),
    client_request_id: row.client_request_id ? String(row.client_request_id) : null,
    deleted_at: row.deleted_at ? String(row.deleted_at) : null,
    delete_group_id: row.delete_group_id ? String(row.delete_group_id) : null,
  }));
}

function normalizeSeasonRows(rows: any[]) {
  return rows.map((row) => ({
    id: String(row.id),
    name: String(row.name),
    active: Boolean(row.active),
    start_date: row.start_date ? String(row.start_date) : undefined,
    end_date: row.end_date ? String(row.end_date) : undefined,
    champion_image_url: row.champion_image_url ? String(row.champion_image_url) : null,
    champion_image_path: row.champion_image_path ? String(row.champion_image_path) : null,
    champion_image_updated_at: row.champion_image_updated_at ? String(row.champion_image_updated_at) : null,
    lose_money: row.lose_money !== null && row.lose_money !== undefined ? Number(row.lose_money) : 5000,
  }));
}

function normalizePlayerSeasonSettingRows(rows: any[]) {
  return rows.map((row) => ({
    id: `${row.player_id}_${row.season}`,
    player_id: String(row.player_id),
    season: String(row.season),
    active: Boolean(row.active),
    pay_fine: Boolean(row.pay_fine),
    hidden: Boolean(row.hidden),
    deleted_at: row.deleted_at ? new Date(row.deleted_at).toISOString() : null,
  }));
}

export async function getAppDataPartsAction(parts?: string[]) {
  try {
    const requestedParts = normalizeRequestedParts(parts);
    const emptyPartVersions = {
      matches: 0,
      players: 0,
      seasons: 0,
      config: 0,
      playerSeasonSettings: 0,
      admin: 0,
    };
    const response: {
      players?: ReturnType<typeof normalizePlayerRows>;
      matches?: ReturnType<typeof normalizeMatchRows>;
      config?: Record<string, string>;
      seasons?: ReturnType<typeof normalizeSeasonRows>;
      playerSeasonSettings?: ReturnType<typeof normalizePlayerSeasonSettingRows>;
      manifest: Awaited<ReturnType<typeof getAppManifest>>;
      dataVersion: number;
      partVersions: Awaited<ReturnType<typeof getAppManifest>>['parts'];
    } = {
      manifest: {
        globalVersion: 0,
        parts: emptyPartVersions,
        counts: {
          matches: 0,
          players: 0,
          seasons: 0,
          playerSeasonSettings: 0,
        },
        checkedAt: Date.now(),
      },
      dataVersion: 0,
      partVersions: emptyPartVersions,
    };

    const queries: Array<Promise<void>> = [];

    if (requestedParts.includes('players')) {
      queries.push(
        sql`SELECT * FROM players WHERE deleted_at IS NULL ORDER BY active DESC, name ASC`
          .catch(() => sql`SELECT * FROM players ORDER BY active DESC, name ASC`)
          .then((result) => { response.players = normalizePlayerRows(result.rows); })
          .catch((error) => {
            console.error('Fetch players part failed:', error);
          })
      );
    }
    if (requestedParts.includes('matches')) {
      queries.push(
        sql`SELECT * FROM matches WHERE deleted_at IS NULL ORDER BY date DESC`
          .catch(() => sql`SELECT * FROM matches ORDER BY date DESC`)
          .then((result) => { response.matches = normalizeMatchRows(result.rows); })
          .catch((error) => {
            console.error('Fetch matches part failed:', error);
          })
      );
    }
    if (requestedParts.includes('config')) {
      queries.push(sql`SELECT key, value FROM config`
        .then((result) => {
          const config: Record<string, string> = {};
          result.rows.forEach((row) => {
            config[String(row.key)] = String(row.value);
          });
          response.config = config;
        })
        .catch((error) => {
          console.error('Fetch config part failed:', error);
        }));
    }
    if (requestedParts.includes('seasons')) {
      queries.push(
        sql`SELECT id, name, active, start_date, end_date, champion_image_url, champion_image_path, champion_image_updated_at, lose_money FROM seasons WHERE archived = false ORDER BY start_date DESC`
          .catch(() => sql`SELECT * FROM seasons ORDER BY start_date DESC`)
          .then((result) => { response.seasons = normalizeSeasonRows(result.rows); })
          .catch((error) => {
            console.error('Fetch seasons part failed:', error);
          })
      );
    }
    if (requestedParts.includes('playerSeasonSettings')) {
      queries.push(
        (async () => {
          if (!shouldBlockPreviewWrites()) {
            try {
              await sql`
                INSERT INTO player_season_settings (player_id, season, active, pay_fine, hidden, deleted_at)
                SELECT
                  p.id,
                  s.name,
                  CASE WHEN p.id = '__GUEST__' THEN true ELSE COALESCE(p.active, true) END,
                  CASE WHEN p.id = '__GUEST__' THEN false ELSE COALESCE(p.pay_fine, true) END,
                  CASE WHEN p.id = '__GUEST__' THEN true ELSE COALESCE(p.hidden, false) END,
                  NULL
                FROM players p
                CROSS JOIN seasons s
                WHERE s.archived = false
                  AND p.deleted_at IS NULL
                ON CONFLICT (player_id, season) DO NOTHING
              `;
            } catch (err) {
              console.error('Failed to ensure active season roster in getAppDataPartsAction:', err);
            }
          }
          const result = await sql`SELECT * FROM player_season_settings`;
          response.playerSeasonSettings = normalizePlayerSeasonSettingRows(result.rows);
        })().catch((error) => {
          console.error('Fetch player season settings part failed:', error);
        })
      );
    }

    await Promise.all(queries);
    try {
      response.manifest = await getAppManifest();
      response.dataVersion = response.manifest.globalVersion;
      response.partVersions = response.manifest.parts;
    } catch (error) {
      console.error('Fetch app data manifest after parts failed:', error);
      const configVersion = Number(response.config?.version_global || response.config?.data_version || 0) || 0;
      response.manifest = {
        ...response.manifest,
        globalVersion: configVersion,
        parts: {
          matches: configVersion,
          players: configVersion,
          seasons: configVersion,
          config: configVersion,
          playerSeasonSettings: configVersion,
          admin: configVersion,
        },
        counts: {
          matches: response.matches?.length ?? 0,
          players: response.players?.length ?? 0,
          seasons: response.seasons?.length ?? 0,
          playerSeasonSettings: response.playerSeasonSettings?.length ?? 0,
        },
        checkedAt: Date.now(),
      };
      response.dataVersion = configVersion;
      response.partVersions = response.manifest.parts;
    }

    return response;
  } catch (error) {
    console.error('Fetch app data parts failed:', error);
    return null;
  }
}

export async function getAppDataAction() {
  try {
    return await getAppDataPartsAction(['players', 'matches', 'config', 'seasons', 'playerSeasonSettings']);
  } catch (error) {
    console.error('Fetch app data failed:', error);
    return null;
  }
}

export async function getMatchesAfterAction(lastId: string) {
  try {
    // If no lastId, return nothing (safety) or all (initial sync)
    if (!lastId) {
      const { rows } = await sql`SELECT * FROM matches WHERE deleted_at IS NULL ORDER BY date ASC`;
      return rows;
    }
    
    // Fetch only matches created after the current lastId
    // We use the date of the lastId to find newer ones
    const { rows: lastMatch } = await sql`SELECT date FROM matches WHERE id = ${lastId} AND deleted_at IS NULL LIMIT 1`;
    if (lastMatch.length === 0) {
      const { rows } = await sql`SELECT * FROM matches WHERE deleted_at IS NULL ORDER BY date ASC`;
      return rows;
    }
    
    const { rows } = await sql`SELECT * FROM matches WHERE deleted_at IS NULL AND date > ${lastMatch[0].date} ORDER BY date ASC`;
    return rows;
  } catch (error) {
    console.error('Fetch incremental matches failed:', error);
    return [];
  }
}

export async function getPlayersAction() {
  try {
    const { rows } = await sql`SELECT * FROM players WHERE deleted_at IS NULL ORDER BY name ASC`;
    return rows;
  } catch (error) {
    console.error('Failed to fetch players:', error);
    return [];
  }
}

export async function getSeasonsAction() {
  try {
    await ensureChampionImageColumns();
    const { rows } = await sql`SELECT * FROM seasons ORDER BY start_date DESC`;
    return rows;
  } catch (error) {
    console.error('Failed to fetch seasons:', error);
    return [];
  }
}

export async function updateMatchAction(formData: FormData) {
  if (shouldBlockPreviewWrites()) return previewWriteBlockedResult();

  try {
    const id = String(formData.get('id') || '');
    const win_1 = String(formData.get('win_1') || '');
    const win_2 = (formData.get('win_2') as string) || null;
    const lose_1 = String(formData.get('lose_1') || '');
    const lose_2 = (formData.get('lose_2') as string) || null;
    const win_score = parseInt(formData.get('win_score') as string);
    const lose_score = parseInt(formData.get('lose_score') as string);
    const dateStr = String(formData.get('date') || '');

    if (!id || !win_1 || !lose_1) return { error: 'Thông tin trận đấu không hợp lệ' };

    const { rows } = await sql`SELECT * FROM matches WHERE id = ${id}`;
    if (rows.length === 0) return { error: 'Không tìm thấy trận đấu cũ' };
    const old = rows[0];

    let dateVal: Date;
    if (dateStr && dateStr.includes('T')) {
      // datetime-local gửi về dạng "YYYY-MM-DDTHH:mm" (local time của user)
      // Thêm timezone +07:00 để JavaScript parse đúng giờ Việt Nam, rồi convert sang UTC để lưu
      const [datePart, timePart] = dateStr.split('T');
      const [year, month, day] = datePart.split('-').map(Number);
      const [hour, minute] = timePart.split(':').map(Number);
      const isoString = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+07:00`;
      dateVal = new Date(isoString);
    } else {
      dateVal = new Date(old.date);
    }
    const { rows: updatedRows } = await sql`
      UPDATE matches 
      SET win_1 = ${win_1}, win_2 = ${win_2}, lose_1 = ${lose_1}, lose_2 = ${lose_2}, 
          win_score = ${win_score}, lose_score = ${lose_score}, date = ${dateVal.toISOString()}
      WHERE id = ${id}
      RETURNING *
    `;

    const updatedMatch = normalizeMatchRow(updatedRows[0], String(old.season || 'Season 1'));
    const committed = await commitMatchChangeVersion('upsert', id, matchDeltaPayload(updatedMatch));
    const versions = getPostWriteVersions(committed.dataVersion);
    scheduleMatchPostWrite({
      auditType: 'UPDATE_MATCH',
      auditDetails: `Updated Match ${id}: ${win_1}${win_2 ? '/' + win_2 : ''} vs ${lose_1}${lose_2 ? '/' + lose_2 : ''} (${win_score}-${lose_score})`,
      paths: ['/', '/analysis'],
      dataVersion: versions.dataVersion,
      deltaRecorded: committed.deltaRecorded,
    });
    return { success: true, match: updatedMatch, ...versions };
  } catch (error: unknown) {
    console.error('Update match failed:', error);
    const message = error instanceof Error ? error.message : String(error);
    return { error: `Lỗi khi sửa trận đấu: ${message}` };
  }
}

export async function updatePlayerSeasonSettingsAction(
  playerId: string, season: string, patch: { active?: boolean; pay_fine?: boolean; hidden?: boolean },
) {
  if (shouldBlockPreviewWrites()) return previewWriteBlockedResult();
  if (!season || !playerId || !Object.keys(patch).length || Object.entries(patch).some(([key, value]) => !['active', 'pay_fine', 'hidden'].includes(key) || typeof value !== 'boolean')) return { error: 'Tuỳ chọn không hợp lệ.' };
  try {
    const { rowCount } = await sql`UPDATE player_season_settings SET
      active = COALESCE(${patch.active ?? null}::boolean, active),
      pay_fine = COALESCE(${patch.pay_fine ?? null}::boolean, pay_fine),
      hidden = COALESCE(${patch.hidden ?? null}::boolean, hidden)
      WHERE player_id = ${playerId} AND season = ${season} AND deleted_at IS NULL`;
    if (!rowCount) return { error: 'Thành viên không thuộc mùa hoặc đã bị xoá. Hãy khôi phục trước.' };
    await logAudit('UPDATE_PLAYER_SEASON_SETTINGS', playerId + ' in ' + season + ': ' + JSON.stringify(patch));
    await bumpDataVersions(['playerSeasonSettings', 'admin']);
    revalidatePath('/'); revalidatePath('/analysis');
    return { success: true };
  } catch { return { error: 'Lỗi khi cập nhật tuỳ chọn.' }; }
}

export type PlayerSeasonBatchUpdateItem = {
  playerId: string;
  active?: boolean;
  pay_fine?: boolean;
  hidden?: boolean;
  deleted?: boolean;
};

export async function savePlayerSeasonSettingsBatchAction(
  season: string,
  updates: PlayerSeasonBatchUpdateItem[],
) {
  if (shouldBlockPreviewWrites()) return previewWriteBlockedResult();
  if (!season || !Array.isArray(updates) || updates.length === 0) {
    return { error: 'Dữ liệu lưu không hợp lệ.' };
  }

  try {
    await withTransaction(async client => {
      await client.sql`SELECT pg_advisory_xact_lock(720241)`;
      for (const item of updates) {
        if (!item.playerId || isGuestId(item.playerId)) continue;
        await client.sql`
          INSERT INTO player_season_settings (player_id, season, active, pay_fine, hidden, deleted_at)
          VALUES (
            ${item.playerId},
            ${season},
            COALESCE(${item.active ?? null}::boolean, true),
            COALESCE(${item.pay_fine ?? null}::boolean, true),
            COALESCE(${item.hidden ?? null}::boolean, false),
            CASE WHEN ${item.deleted === true} THEN CURRENT_TIMESTAMP ELSE NULL END
          )
          ON CONFLICT (player_id, season) DO UPDATE SET
            active = COALESCE(${item.active ?? null}::boolean, player_season_settings.active),
            pay_fine = COALESCE(${item.pay_fine ?? null}::boolean, player_season_settings.pay_fine),
            hidden = COALESCE(${item.hidden ?? null}::boolean, player_season_settings.hidden),
            deleted_at = CASE
              WHEN ${item.deleted === true} THEN COALESCE(player_season_settings.deleted_at, CURRENT_TIMESTAMP)
              WHEN ${item.deleted === false} THEN NULL
              ELSE player_season_settings.deleted_at
            END
        `;
      }
    });

    await logAudit('BATCH_UPDATE_PLAYER_SEASON_SETTINGS', `Updated ${updates.length} players in ${season}`);
    await bumpDataVersions(['playerSeasonSettings', 'admin']);
    revalidatePath('/');
    revalidatePath('/analysis');
    return { success: true };
  } catch (error) {
    console.error('Failed to batch save player season settings:', error);
    return { error: 'Lỗi khi lưu cài đặt thành viên.' };
  }
}

export async function updateSeasonFineAction(seasonId: string, loseMoney: number) {
  if (shouldBlockPreviewWrites()) return previewWriteBlockedResult();

  try {
    await sql`
      UPDATE seasons 
      SET lose_money = ${loseMoney}
      WHERE id = ${seasonId}
    `;
    await logAudit('UPDATE_SEASON_FINE', `Updated fine amount for season ${seasonId} to ${loseMoney}`);
    await bumpDataVersions(['seasons', 'config', 'admin']);
    revalidatePath('/');
    revalidatePath('/analysis');
    return { success: true };
  } catch (error) {
    console.error('Update season fine failed:', error);
    return { error: 'Lỗi khi cập nhật tiền phạt của mùa giải' };
  }
}

export type BatchMatchInput = {
  win1: string;
  win2: string;
  lose1: string;
  lose2: string;
  winScore: number;
  loseScore: number;
  playedAt?: string;
  createdBy?: string;
  clientRequestId?: string;
};

export async function addMatchesBatchAction(matches: BatchMatchInput[]) {
  if (shouldBlockPreviewWrites()) return previewWriteBlockedResult();
  if (!Array.isArray(matches) || matches.length === 0) {
    return { error: 'Danh sách trận đấu trống.' };
  }

  const season = await getConfigValue('active_season', 'Season 1');
  const insertedMatches: any[] = [];
  let insertedCount = 0;
  let skippedCount = 0;

  try {
    const txResult = await withTransaction(async (client) => {
      for (let i = 0; i < matches.length; i++) {
        const m = matches[i];
        if (!m.win1 || !m.win2 || !m.lose1 || !m.lose2) continue;

        // 1. Skip if clientRequestId already exists
        if (m.clientRequestId) {
          const { rows: existing } = await client.sql`
            SELECT id FROM matches 
            WHERE client_request_id = ${m.clientRequestId} AND deleted_at IS NULL
            LIMIT 1
          `;
          if (existing.length > 0) {
            skippedCount++;
            continue;
          }
        }

        // 2. Skip if soft-duplicate exists (same teams & scores within 12 hours)
        const currentWinTeam = normalizeTeam(m.win1, m.win2);
        const currentLoseTeam = normalizeTeam(m.lose1, m.lose2);
        const playedDate = m.playedAt ? new Date(m.playedAt) : new Date();
        const startWindow = new Date(playedDate.getTime() - 12 * 60 * 60_000).toISOString();
        const endWindow = new Date(playedDate.getTime() + 12 * 60 * 60_000).toISOString();

        const { rows: nearMatches } = await client.sql`
          SELECT win_1, win_2, lose_1, lose_2, win_score, lose_score
          FROM matches
          WHERE season = ${season}
            AND deleted_at IS NULL
            AND date BETWEEN ${startWindow} AND ${endWindow}
            AND win_score = ${m.winScore}
            AND lose_score = ${m.loseScore}
          LIMIT 50
        `;

        const isDuplicate = nearMatches.some((row: any) => {
          const wTeam = normalizeTeam(row.win_1, row.win_2);
          const lTeam = normalizeTeam(row.lose_1, row.lose_2);
          return wTeam === currentWinTeam && lTeam === currentLoseTeam;
        });

        if (isDuplicate) {
          skippedCount++;
          continue;
        }

        const id = `M${Date.now().toString(36).slice(-8)}${i}${Math.random().toString(36).slice(2, 4)}`.toUpperCase();
        const playedAt = m.playedAt ? new Date(m.playedAt).toISOString() : new Date().toISOString();
        const createdBy = m.createdBy || 'Zalo Log';
        const clientRequestId = m.clientRequestId ? m.clientRequestId.slice(0, 120) : null;

        const { rows: inserted } = await client.sql`
          INSERT INTO matches (
            id, date, win_1, win_2, lose_1, lose_2, win_score, lose_score, season, created_by, client_request_id
          )
          VALUES (
            ${id}, ${playedAt}, ${m.win1}, ${m.win2}, ${m.lose1}, ${m.lose2}, ${m.winScore}, ${m.loseScore}, ${season}, ${createdBy}, ${clientRequestId}
          )
          RETURNING *
        `;
        if (inserted[0]) {
          insertedMatches.push(normalizeMatchRow(inserted[0], season));
          insertedCount++;
        }
      }

      if (insertedCount === 0) {
        return { count: 0, skippedCount, insertedIds: [] as string[], dataVersion: null as number | null };
      }

      // Bump version counter
      const { rows: versionRows } = await client.sql`
        UPDATE app_version_counter
        SET value = GREATEST(
          value + 1,
          FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::BIGINT
        )
        WHERE id = 1
        RETURNING value
      `;
      const nextVersion = versionRows[0]?.value ? Number(versionRows[0].value) : Date.now();

      await client.sql`
        INSERT INTO config (key, value)
        VALUES 
          ('data_version', ${String(nextVersion)}),
          ('version_global', ${String(nextVersion)}),
          ('version_matches', ${String(nextVersion)})
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
      `;

      await client.sql`
        INSERT INTO app_data_changes (part, operation, entity_id, payload, version)
        VALUES ('matches', 'reset', NULL, NULL, ${nextVersion})
      `;

      return {
        count: insertedCount,
        skippedCount,
        insertedIds: insertedMatches.map((m) => String(m.id)),
        dataVersion: nextVersion,
      };
    });

    if (txResult.count > 0 && txResult.dataVersion) {
      after(async () => {
        await logAudit('ADD_MATCH_BATCH', `Imported ${txResult.count} matches via Zalo log (${txResult.skippedCount} skipped duplicates)`);
        revalidateAfterWrite(['/', '/analysis']);
      });
    }

    const versions = getPostWriteVersions(txResult.dataVersion);
    return {
      success: true,
      count: txResult.count,
      skippedCount: txResult.skippedCount,
      insertedIds: txResult.insertedIds,
      ...versions,
    };
  } catch (error: unknown) {
    console.error('Batch add matches failed:', error);
    const message = error instanceof Error ? error.message : String(error);
    return { error: `Lỗi khi lưu danh sách trận: ${message}` };
  }
}

