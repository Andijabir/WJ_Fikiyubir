import type { NextRequest } from 'next/server';
import { verifyToken, type SessionPayload } from './crypto';
import type { ApiToken, DbTable } from './types';

export function resolveAppUserFromRequest(req: NextRequest): SessionPayload | null {
  const explicitUserToken = req.headers.get('x-wjf-user-token')?.trim();
  if (explicitUserToken) {
    const payload = verifyToken(explicitUserToken);
    if (payload && payload.role === 'app_user') return payload;
  }

  const authHeader = req.headers.get('authorization');
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (!bearer.startsWith('wjf_')) {
      const payload = verifyToken(bearer);
      if (payload && payload.role === 'app_user') return payload;
    }
  }
  return null;
}

export function canBypassRls(auth: { viaAdmin: boolean; token: ApiToken | null }): boolean {
  return auth.viaAdmin || auth.token?.scope === 'service_role';
}

export function enforceRlsRead(
  table: DbTable,
  auth: { viaAdmin: boolean; token: ApiToken | null },
  user: SessionPayload | null
):
  | { ok: true; rows: Record<string, unknown>[] }
  | { ok: false; status: number; error: string } {
  if (!table.rls?.enabled || canBypassRls(auth)) {
    return { ok: true, rows: table.rows };
  }

  const policy = table.rls.readPolicy;
  if (policy === 'admin_only') {
    return {
      ok: false,
      status: 403,
      error: `RLS blocked read on "${table.name}": policy is admin_only (requires service_role or admin session)`,
    };
  }
  if (policy === 'public') {
    return { ok: true, rows: table.rows };
  }
  if (!user) {
    return {
      ok: false,
      status: 401,
      error: `RLS requires an authenticated user JWT (x-wjf-user-token) to read "${table.name}"`,
    };
  }
  if (policy === 'authenticated') {
    return { ok: true, rows: table.rows };
  }

  const ownerCol = table.rls.ownerColumn || 'owner_id';
  return {
    ok: true,
    rows: table.rows.filter((r) => String(r[ownerCol] ?? '') === user.sub),
  };
}

export function enforceRlsWrite(
  table: DbTable,
  auth: { viaAdmin: boolean; token: ApiToken | null },
  user: SessionPayload | null,
  targetRow?: Record<string, unknown>
):
  | { ok: true; ownerStamp?: { column: string; value: string } }
  | { ok: false; status: number; error: string } {
  if (!table.rls?.enabled || canBypassRls(auth)) {
    return { ok: true };
  }

  const policy = table.rls.writePolicy;
  if (policy === 'admin_only') {
    return {
      ok: false,
      status: 403,
      error: `RLS blocked write on "${table.name}": policy is admin_only`,
    };
  }
  if (!user) {
    return {
      ok: false,
      status: 401,
      error: `RLS requires an authenticated user JWT (x-wjf-user-token) to modify "${table.name}"`,
    };
  }

  const ownerCol = table.rls.ownerColumn || 'owner_id';
  if (policy === 'owner_only' && targetRow) {
    if (String(targetRow[ownerCol] ?? '') !== user.sub) {
      return {
        ok: false,
        status: 403,
        error: `RLS blocked mutation on "${table.name}": caller does not own this row`,
      };
    }
  }

  return {
    ok: true,
    ownerStamp: { column: ownerCol, value: user.sub },
  };
}
