import { NextRequest, NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { sql } from '@vercel/postgres';
import { shouldBlockPreviewWrites, previewWriteBlockedResult } from '@/lib/environment';
import { verifyBotBearerToken } from '@/lib/bot-ingest';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  if (!verifyBotBearerToken(request.headers.get('authorization'), process.env.ZALO_BOT_API_SECRET)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (shouldBlockPreviewWrites()) {
    return NextResponse.json({ ok: false, ...previewWriteBlockedResult() }, { status: 403 });
  }

  let body: { matchIds?: string[] };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const matchIds = Array.isArray(body.matchIds)
    ? body.matchIds.map((id) => String(id).trim()).filter(Boolean)
    : [];
  if (matchIds.length === 0) {
    return NextResponse.json({ error: 'Missing matchIds' }, { status: 400 });
  }

  const client = await sql.connect();
  try {
    await client.sql`BEGIN`;
    const deletedIds: string[] = [];

    for (const id of matchIds) {
      const { rows } = await client.sql`
        UPDATE matches
        SET deleted_at = NOW()
        WHERE id = ${id} AND deleted_at IS NULL
        RETURNING id
      `;
      if (rows[0]?.id) {
        deletedIds.push(String(rows[0].id));
      }
    }

    if (deletedIds.length > 0) {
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
    }

    await client.sql`COMMIT`;

    if (deletedIds.length > 0) {
      try {
        revalidatePath('/');
        revalidatePath('/analysis');
      } catch (err) {
        console.error('Revalidate after bot undo failed:', err);
      }
    }

    return NextResponse.json({
      ok: true,
      deletedCount: deletedIds.length,
      deletedIds,
    });
  } catch (error) {
    await client.sql`ROLLBACK`;
    console.error('API /bot/undo error:', error);
    return NextResponse.json({ error: 'Database error' }, { status: 500 });
  } finally {
    client.release();
  }
}
