import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdmin } from '@/lib/wjf/auth';
import { isSafeExternalUrl } from '@/lib/wjf/crypto';
import { resolveAndValidateExternalUrl } from '@/lib/wjf/ssrf';
import { getState, saveState } from '@/lib/wjf/store';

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

  if (body.action === 'create_route') {
    let pathPrefix = String(body.pathPrefix ?? '').trim();
    if (!pathPrefix.startsWith('/')) pathPrefix = `/${pathPrefix}`;
    if (pathPrefix.length < 2) {
      return NextResponse.json({ error: 'Path prefix is required' }, { status: 400 });
    }

    const targetType =
      body.targetType === 'upstream' || body.targetType === 'table' ? body.targetType : 'function';
    const targetValue = String(body.targetValue ?? '').trim();
    if (!targetValue) {
      return NextResponse.json({ error: 'Target value is required' }, { status: 400 });
    }

    if (targetType === 'upstream') {
      const urlCheck = isSafeExternalUrl(targetValue);
      if (!urlCheck.ok) {
        return NextResponse.json({ error: urlCheck.reason }, { status: 400 });
      }
      try {
        await resolveAndValidateExternalUrl(targetValue);
      } catch (err) {
        return NextResponse.json(
          { error: err instanceof Error ? err.message : 'Unsafe upstream URL' },
          { status: 400 }
        );
      }
    }

    const rawMethod = String(body.method ?? 'GET').toUpperCase();
    const method: 'ALL' | 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' =
      rawMethod === 'ALL' ||
      rawMethod === 'GET' ||
      rawMethod === 'POST' ||
      rawMethod === 'PUT' ||
      rawMethod === 'PATCH' ||
      rawMethod === 'DELETE'
        ? rawMethod
        : 'GET';

    state.gatewayRoutes.unshift({
      id: `gw_${crypto.randomBytes(5).toString('hex')}`,
      pathPrefix,
      method,
      targetType,
      targetValue,
      requireApiKey: Boolean(body.requireApiKey),
      rateLimitPerMin: Math.max(10, Math.min(10000, Number(body.rateLimitPerMin) || 120)),
      enabled: true,
      createdAt: new Date().toISOString(),
    });
    saveState(state);
    return NextResponse.json({ ok: true });
  }

  if (body.action === 'toggle_route') {
    const route = state.gatewayRoutes.find((r) => r.id === body.routeId);
    if (!route) return NextResponse.json({ error: 'Route not found' }, { status: 404 });
    route.enabled = !route.enabled;
    saveState(state);
    return NextResponse.json({ ok: true });
  }

  if (body.action === 'delete_route') {
    state.gatewayRoutes = state.gatewayRoutes.filter((r) => r.id !== body.routeId);
    saveState(state);
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: 'Unsupported gateway action' }, { status: 400 });
}
