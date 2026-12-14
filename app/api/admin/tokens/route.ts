import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdmin } from '@/lib/wjf/auth';
import { generateApiKey } from '@/lib/wjf/crypto';
import { addNotification, getState, saveState } from '@/lib/wjf/store';
import type { ApiKeyScope } from '@/lib/wjf/types';

export async function POST(req: NextRequest) {
  const admin = authenticateAdmin(req);
  if (!admin) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
  }
  const state = getState();

  if (body.action === 'create_token') {
    const name = String(body.name ?? '').trim();
    if (!name) {
      return NextResponse.json({ error: 'Token name is required' }, { status: 400 });
    }
    const rawScope = String(body.scope ?? 'public_anon');
    const scope: ApiKeyScope =
      rawScope === 'public_anon' ||
      rawScope === 'service_role' ||
      rawScope === 'mcp_agent' ||
      rawScope === 'storage_rw'
        ? rawScope
        : 'public_anon';

    const generated = generateApiKey(scope);
    const tokenRecord = {
      id: `tok_${crypto.randomBytes(5).toString('hex')}`,
      name,
      scope,
      prefix: generated.prefix,
      keyHash: generated.keyHash,
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      revoked: false,
    };

    state.apiTokens.unshift(tokenRecord);
    saveState(state);
    addNotification({
      category: 'security',
      severity: 'info',
      title: 'API Token Created',
      message: `Issued ${scope} token "${name}" (${generated.prefix}...).`,
    });

    return NextResponse.json({
      ok: true,
      rawToken: generated.rawToken,
      token: {
        id: tokenRecord.id,
        name: tokenRecord.name,
        scope: tokenRecord.scope,
        prefix: tokenRecord.prefix,
        createdAt: tokenRecord.createdAt,
        lastUsedAt: tokenRecord.lastUsedAt,
        revoked: tokenRecord.revoked,
      },
    });
  }

  if (body.action === 'revoke_token') {
    const tok = state.apiTokens.find((t) => t.id === body.tokenId);
    if (!tok) return NextResponse.json({ error: 'Token not found' }, { status: 404 });
    tok.revoked = true;
    saveState(state);
    return NextResponse.json({ ok: true });
  }

  if (body.action === 'delete_token') {
    state.apiTokens = state.apiTokens.filter((t) => t.id !== body.tokenId);
    saveState(state);
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: 'Unsupported token action' }, { status: 400 });
}
