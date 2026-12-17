import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdmin } from '@/lib/wjf/auth';
import { generateApiKey } from '@/lib/wjf/crypto';
import { addNotification, getState, saveState } from '@/lib/wjf/store';
import type { ApiKeyScope, ApiToken } from '@/lib/wjf/types';

function toSafeToken(t: ApiToken) {
  return {
    id: t.id,
    name: t.name,
    scope: t.scope,
    prefix: t.prefix,
    createdAt: t.createdAt,
    lastUsedAt: t.lastUsedAt,
    expiresAt: t.expiresAt ?? null,
    usageCount: t.usageCount ?? 0,
    lastRotatedAt: t.lastRotatedAt ?? null,
    note: t.note ?? '',
    revoked: t.revoked,
  };
}

function parseExpiryIso(rawDays: unknown): { ok: true; expiresAt: string | null } | { ok: false; error: string } {
  if (rawDays === undefined || rawDays === null || rawDays === '' || rawDays === 0 || rawDays === '0') {
    return { ok: true, expiresAt: null };
  }
  const days = Number(rawDays);
  if (!Number.isFinite(days) || days < 0 || days > 3650) {
    return { ok: false, error: 'Expiration must be between 0 (never) and 3650 days' };
  }
  if (days === 0) {
    return { ok: true, expiresAt: null };
  }
  return {
    ok: true,
    expiresAt: new Date(Date.now() + Math.round(days) * 86_400_000).toISOString(),
  };
}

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
    if (!name || name.length > 80) {
      return NextResponse.json(
        { error: 'Token name is required (1 to 80 characters)' },
        { status: 400 }
      );
    }
    const rawScope = String(body.scope ?? 'public_anon');
    const scope: ApiKeyScope =
      rawScope === 'public_anon' ||
      rawScope === 'service_role' ||
      rawScope === 'mcp_agent' ||
      rawScope === 'storage_rw'
        ? rawScope
        : 'public_anon';

    const expiry = parseExpiryIso(body.expiresInDays);
    if (!expiry.ok) {
      return NextResponse.json({ error: expiry.error }, { status: 400 });
    }

    const note = String(body.note ?? '').trim().slice(0, 200);
    const generated = generateApiKey(scope);
    const tokenRecord: ApiToken = {
      id: `tok_${crypto.randomBytes(5).toString('hex')}`,
      name,
      scope,
      prefix: generated.prefix,
      keyHash: generated.keyHash,
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      expiresAt: expiry.expiresAt,
      usageCount: 0,
      lastRotatedAt: null,
      note: note || undefined,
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
      token: toSafeToken(tokenRecord),
    });
  }

  if (body.action === 'rotate_token') {
    const tok = state.apiTokens.find((t) => t.id === body.tokenId);
    if (!tok) {
      return NextResponse.json({ error: 'Token not found' }, { status: 404 });
    }
    if (tok.revoked) {
      return NextResponse.json(
        { error: 'Revoked tokens cannot be rotated; issue a new token instead.' },
        { status: 400 }
      );
    }

    if (body.expiresInDays !== undefined) {
      const expiry = parseExpiryIso(body.expiresInDays);
      if (!expiry.ok) {
        return NextResponse.json({ error: expiry.error }, { status: 400 });
      }
      tok.expiresAt = expiry.expiresAt;
    }

    const generated = generateApiKey(tok.scope);
    tok.prefix = generated.prefix;
    tok.keyHash = generated.keyHash;
    tok.lastRotatedAt = new Date().toISOString();
    saveState(state);
    addNotification({
      category: 'security',
      severity: 'info',
      title: 'API Token Rotated',
      message: `Rotated ${tok.scope} token "${tok.name}" to prefix ${generated.prefix}... (previous key invalidated).`,
    });

    return NextResponse.json({
      ok: true,
      rawToken: generated.rawToken,
      token: toSafeToken(tok),
    });
  }

  if (body.action === 'revoke_token') {
    const tok = state.apiTokens.find((t) => t.id === body.tokenId);
    if (!tok) return NextResponse.json({ error: 'Token not found' }, { status: 404 });
    tok.revoked = true;
    saveState(state);
    addNotification({
      category: 'security',
      severity: 'warning',
      title: 'API Token Revoked',
      message: `Revoked ${tok.scope} token "${tok.name}" (${tok.prefix}...).`,
    });
    return NextResponse.json({ ok: true });
  }

  if (body.action === 'delete_token') {
    state.apiTokens = state.apiTokens.filter((t) => t.id !== body.tokenId);
    saveState(state);
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: 'Unsupported token action' }, { status: 400 });
}
