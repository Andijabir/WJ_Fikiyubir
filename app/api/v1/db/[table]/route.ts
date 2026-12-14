import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { authenticateApiKey } from '@/lib/wjf/auth';
import { sanitizeIdentifier } from '@/lib/wjf/crypto';
import { checkRateLimit, getClientIp } from '@/lib/wjf/rate-limit';
import {
  canBypassRls,
  enforceRlsRead,
  enforceRlsWrite,
  resolveAppUserFromRequest,
} from '@/lib/wjf/rls';
import { getState, recordAnalytics, saveState } from '@/lib/wjf/store';

function rateLimitDb(req: NextRequest) {
  const rl = checkRateLimit(`v1:db:${getClientIp(req)}`, 120, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'Rate limit exceeded on Data API. Slow down and retry.' },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } }
    );
  }
  return null;
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ table: string }> }
) {
  const limited = rateLimitDb(req);
  if (limited) return limited;

  const start = Date.now();
  const auth = authenticateApiKey(req, ['public_anon']);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  const { table: rawTable } = await context.params;
  const tableName = sanitizeIdentifier(rawTable);
  if (!tableName) {
    return NextResponse.json({ error: 'Invalid table name' }, { status: 400 });
  }

  const state = getState();
  const table = state.tables.find((t) => t.name === tableName);
  if (!table) {
    return NextResponse.json({ error: `Table "${tableName}" not found` }, { status: 404 });
  }

  const appUser = resolveAppUserFromRequest(req);
  const rls = enforceRlsRead(table, auth, appUser);
  if (!rls.ok) {
    recordAnalytics({
      method: 'GET',
      path: `/api/v1/db/${tableName}`,
      status: rls.status,
      latencyMs: Math.max(1, Date.now() - start),
      source: 'public_api',
    });
    return NextResponse.json({ error: rls.error }, { status: rls.status });
  }

  const limit = Math.min(200, Math.max(1, Number(req.nextUrl.searchParams.get('limit')) || 50));
  const rows = rls.rows.slice(0, limit);

  recordAnalytics({
    method: 'GET',
    path: `/api/v1/db/${tableName}`,
    status: 200,
    latencyMs: Math.max(1, Date.now() - start),
    source: 'public_api',
  });

  return NextResponse.json({ table: tableName, count: rows.length, data: rows });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ table: string }> }
) {
  const limited = rateLimitDb(req);
  if (limited) return limited;

  const start = Date.now();
  const auth = authenticateApiKey(req, ['public_anon']);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  const { table: rawTable } = await context.params;
  const tableName = sanitizeIdentifier(rawTable);
  if (!tableName) {
    return NextResponse.json({ error: 'Invalid table name' }, { status: 400 });
  }

  const state = getState();
  const table = state.tables.find((t) => t.name === tableName);
  if (!table) {
    return NextResponse.json({ error: `Table "${tableName}" not found` }, { status: 404 });
  }

  const appUser = resolveAppUserFromRequest(req);
  const rls = enforceRlsWrite(table, auth, appUser);
  if (!rls.ok) {
    recordAnalytics({
      method: 'POST',
      path: `/api/v1/db/${tableName}`,
      status: rls.status,
      latencyMs: Math.max(1, Date.now() - start),
      source: 'public_api',
    });
    return NextResponse.json({ error: rls.error }, { status: rls.status });
  }

  const payload = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!payload || typeof payload !== 'object') {
    return NextResponse.json({ error: 'JSON object body required' }, { status: 400 });
  }

  const row: Record<string, unknown> = {
    id: crypto.randomUUID(),
    created_at: new Date().toISOString(),
  };

  const bypass = canBypassRls(auth);
  const ownerCol = rls.ownerStamp?.column;

  for (const col of table.columns) {
    if (col.name === 'id' || col.name === 'created_at') continue;
    if (!bypass && ownerCol && col.name === ownerCol && rls.ownerStamp) {
      row[col.name] = rls.ownerStamp.value;
      continue;
    }
    if (payload[col.name] !== undefined) {
      row[col.name] = payload[col.name];
    } else if (!col.nullable) {
      return NextResponse.json(
        { error: `Missing required column "${col.name}"` },
        { status: 400 }
      );
    } else {
      row[col.name] = null;
    }
  }

  if (!bypass && ownerCol && rls.ownerStamp && row[ownerCol] === undefined) {
    row[ownerCol] = rls.ownerStamp.value;
  }

  table.rows.unshift(row);
  saveState(state);

  recordAnalytics({
    method: 'POST',
    path: `/api/v1/db/${tableName}`,
    status: 201,
    latencyMs: Math.max(1, Date.now() - start),
    source: 'public_api',
  });

  return NextResponse.json({ ok: true, data: row }, { status: 201 });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ table: string }> }
) {
  const limited = rateLimitDb(req);
  if (limited) return limited;

  const start = Date.now();
  const auth = authenticateApiKey(req, ['public_anon']);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  const { table: rawTable } = await context.params;
  const tableName = sanitizeIdentifier(rawTable);
  const id = req.nextUrl.searchParams.get('id');
  if (!tableName || !id) {
    return NextResponse.json({ error: 'Table name and ?id= query param are required' }, { status: 400 });
  }

  const state = getState();
  const table = state.tables.find((t) => t.name === tableName);
  if (!table) {
    return NextResponse.json({ error: `Table "${tableName}" not found` }, { status: 404 });
  }

  const appUser = resolveAppUserFromRequest(req);
  const row = table.rows.find((r) => r.id === id);
  const rls = enforceRlsWrite(table, auth, appUser, row);
  if (!rls.ok) {
    return NextResponse.json({ error: rls.error }, { status: rls.status });
  }
  if (!row) {
    return NextResponse.json({ error: 'Row not found' }, { status: 404 });
  }

  const updates = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!updates || typeof updates !== 'object') {
    return NextResponse.json({ error: 'JSON object body required' }, { status: 400 });
  }

  const bypass = canBypassRls(auth);
  const ownerCol = table.rls?.ownerColumn || 'owner_id';

  for (const col of table.columns) {
    if (col.name === 'id' || col.name === 'created_at') continue;
    if (!bypass && col.name === ownerCol) continue;
    if (updates[col.name] !== undefined) {
      row[col.name] = updates[col.name];
    }
  }
  saveState(state);

  recordAnalytics({
    method: 'PATCH',
    path: `/api/v1/db/${tableName}`,
    status: 200,
    latencyMs: Math.max(1, Date.now() - start),
    source: 'public_api',
  });

  return NextResponse.json({ ok: true, data: row });
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ table: string }> }
) {
  const limited = rateLimitDb(req);
  if (limited) return limited;

  const start = Date.now();
  const auth = authenticateApiKey(req, ['public_anon']);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  const { table: rawTable } = await context.params;
  const tableName = sanitizeIdentifier(rawTable);
  const id = req.nextUrl.searchParams.get('id');
  if (!tableName || !id) {
    return NextResponse.json({ error: 'Table name and ?id= query param are required' }, { status: 400 });
  }

  const state = getState();
  const table = state.tables.find((t) => t.name === tableName);
  if (!table) {
    return NextResponse.json({ error: `Table "${tableName}" not found` }, { status: 404 });
  }

  const appUser = resolveAppUserFromRequest(req);
  const row = table.rows.find((r) => r.id === id);
  const rls = enforceRlsWrite(table, auth, appUser, row);
  if (!rls.ok) {
    return NextResponse.json({ error: rls.error }, { status: rls.status });
  }

  const before = table.rows.length;
  table.rows = table.rows.filter((r) => r.id !== id);
  saveState(state);

  recordAnalytics({
    method: 'DELETE',
    path: `/api/v1/db/${tableName}`,
    status: 200,
    latencyMs: Math.max(1, Date.now() - start),
    source: 'public_api',
  });

  return NextResponse.json({ ok: true, deleted: before - table.rows.length });
}
