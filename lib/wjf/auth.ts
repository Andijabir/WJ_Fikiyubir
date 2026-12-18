import { NextRequest } from 'next/server';
import { hashApiKey, verifyToken, type SessionPayload } from './crypto';
import { getState, saveState } from './store';
import type { ApiKeyScope, ApiToken } from './types';

export function hasAdminConfigured(): boolean {
  const envPass = process.env.WJF_ADMIN_PASSWORD?.trim();
  if (envPass && envPass.length > 0) return true;
  const state = getState();
  return state.admin !== null;
}

export function extractBearerToken(req: NextRequest): string | null {
  const authHeader = req.headers.get('authorization');
  if (authHeader) {
    const trimmed = authHeader.trim();
    if (/^bearer(?:\s+|$)/i.test(trimmed)) {
      const token = trimmed.replace(/^bearer\s*/i, '').trim();
      if (token) return token;
    } else if (trimmed.length > 0 && !/\s/.test(trimmed) && !/^basic$/i.test(trimmed)) {
      // Allow raw API tokens / session tokens passed directly in Authorization header (e.g. OpenBot)
      return trimmed;
    }
  }
  const keyHeader = req.headers.get('x-wjf-key');
  if (keyHeader && keyHeader.trim()) {
    return keyHeader.trim();
  }
  return null;
}

function isAdminSessionActive(payload: SessionPayload | null): payload is SessionPayload {
  if (!payload || payload.role !== 'wjf_admin') {
    return false;
  }
  if (!hasAdminConfigured()) {
    return false;
  }
  const state = getState();
  const envPass = process.env.WJF_ADMIN_PASSWORD?.trim();
  if (!envPass && state.admin) {
    if (String(payload.email ?? '').trim().toLowerCase() !== state.admin.email.toLowerCase()) {
      return false;
    }
  }
  const activeVersion = state.sessionVersion ?? 1;
  if (typeof payload.sv === 'number' && payload.sv !== activeVersion) {
    return false;
  }
  if (payload.jti && state.revokedSessionIds?.includes(payload.jti)) {
    return false;
  }
  return true;
}

export function authenticateAdminCookie(req: NextRequest): SessionPayload | null {
  const cookieToken = req.cookies.get('wjf_admin_session')?.value;
  if (!cookieToken) return null;
  const payload = verifyToken(cookieToken);
  return isAdminSessionActive(payload) ? payload : null;
}

export function authenticateAdmin(req: NextRequest): SessionPayload | null {
  const bearer = extractBearerToken(req);
  if (bearer) {
    const payload = verifyToken(bearer);
    return isAdminSessionActive(payload) ? payload : null;
  }

  const cookieToken = req.cookies.get('wjf_admin_session')?.value;
  if (!cookieToken) return null;

  // Enforce same-origin CSRF check for cookie-authenticated mutations
  const method = req.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    const origin = req.headers.get('origin');
    const rawHost = req.headers.get('x-forwarded-host') || req.headers.get('host') || '';
    const host = rawHost.split(',')[0]?.trim();
    const requestedWith = req.headers.get('x-requested-with');
    let originMatches = false;
    if (origin && host) {
      try {
        originMatches = new URL(origin).host === host;
      } catch {
        originMatches = false;
      }
    }
    if (!originMatches && requestedWith !== 'WJF-Console') {
      return null;
    }
  }

  const payload = verifyToken(cookieToken);
  return isAdminSessionActive(payload) ? payload : null;
}

export function isTokenExpired(
  token: Pick<ApiToken, 'expiresAt'>,
  nowMs = Date.now()
): boolean {
  if (!token.expiresAt) return false;
  const expMs = Date.parse(token.expiresAt);
  return Number.isFinite(expMs) && expMs <= nowMs;
}

export function authenticateApiKey(
  req: NextRequest,
  allowedScopes?: ApiKeyScope[]
): { ok: true; token: ApiToken | null; viaAdmin: boolean } | { ok: false; error: string } {
  // Allow authenticated WJF dashboard admins to test public endpoints directly
  const admin = authenticateAdmin(req);
  if (admin) {
    return { ok: true, token: null, viaAdmin: true };
  }

  const rawKey = extractBearerToken(req);
  if (!rawKey) {
    return {
      ok: false,
      error: 'Missing API key (use Authorization: Bearer wjf_..., raw Authorization: wjf_..., or x-wjf-key)',
    };
  }

  const hashed = hashApiKey(rawKey);
  const state = getState();
  const matched = state.apiTokens.find((t) => t.keyHash === hashed);
  if (!matched) {
    return { ok: false, error: 'Invalid API key' };
  }
  if (matched.revoked) {
    return { ok: false, error: 'API key has been revoked' };
  }

  const nowMs = Date.now();
  if (isTokenExpired(matched, nowMs)) {
    return { ok: false, error: 'API token has expired' };
  }

  if (allowedScopes && !allowedScopes.includes(matched.scope) && matched.scope !== 'service_role') {
    return { ok: false, error: `Token scope "${matched.scope}" lacks permission for this endpoint` };
  }

  matched.usageCount = (matched.usageCount ?? 0) + 1;
  matched.lastUsedAt = new Date(nowMs).toISOString();
  saveState(state);
  return { ok: true, token: matched, viaAdmin: false };
}
