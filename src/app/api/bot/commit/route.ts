import { NextRequest, NextResponse } from 'next/server';
import { addMatchesBatchAction, type BatchMatchInput } from '@/app/actions';
import { verifyBotBearerToken } from '@/lib/bot-ingest';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  if (!verifyBotBearerToken(request.headers.get('authorization'), process.env.ZALO_BOT_API_SECRET)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let body: { matches?: BatchMatchInput[] };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const matches = Array.isArray(body.matches) ? body.matches : [];
  if (matches.length === 0) {
    return NextResponse.json({ error: 'Missing matches' }, { status: 400 });
  }

  const res = await addMatchesBatchAction(matches);
  if ('error' in res && res.error) {
    return NextResponse.json({ ok: false, error: res.error }, { status: 400 });
  }

  return NextResponse.json({
    ok: true,
    count: 'count' in res ? res.count ?? 0 : 0,
    skippedCount: 'skippedCount' in res ? res.skippedCount ?? 0 : 0,
    insertedIds: 'insertedIds' in res && Array.isArray(res.insertedIds) ? res.insertedIds : [],
  });
}
