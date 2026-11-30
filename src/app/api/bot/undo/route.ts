import { NextRequest, NextResponse } from 'next/server';
import { deleteMatchAction } from '@/app/actions';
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

  const deletedIds: string[] = [];
  const errors: string[] = [];

  for (const id of matchIds) {
    const res = await deleteMatchAction(id);
    if ('error' in res && res.error) {
      errors.push(`${id}: ${res.error}`);
    } else if ('success' in res && res.success) {
      deletedIds.push(id);
    }
  }

  if (deletedIds.length === 0 && errors.length > 0) {
    return NextResponse.json({ ok: false, error: errors.join('; ') }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    deletedCount: deletedIds.length,
    deletedIds,
  });
}
