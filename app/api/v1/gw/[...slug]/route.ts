import { NextRequest, NextResponse } from 'next/server';
import { authenticateApiKey } from '@/lib/wjf/auth';
import { isSafeExternalUrl } from '@/lib/wjf/crypto';
import { runEdgeFunction } from '@/lib/wjf/function-runner';
import { checkRateLimit, getClientIp } from '@/lib/wjf/rate-limit';
import { getState, recordAnalytics } from '@/lib/wjf/store';

async function handleGateway(
  req: NextRequest,
  context: { params: Promise<{ slug: string[] }> }
) {
  const start = Date.now();
  const { slug } = await context.params;
  const incomingPath = `/${(slug ?? []).join('/')}`;
  const method = req.method.toUpperCase();

  const state = getState();
  const route = state.gatewayRoutes.find(
    (r) =>
      r.enabled &&
      (r.method === 'ALL' || r.method === method) &&
      incomingPath.startsWith(r.pathPrefix)
  );

  if (!route) {
    return NextResponse.json(
      { error: `No enabled gateway route matched "${method} ${incomingPath}"` },
      { status: 404 }
    );
  }

  const rl = checkRateLimit(
    `v1:gw:${route.id}:${getClientIp(req)}`,
    Math.max(1, route.rateLimitPerMin || 60),
    60_000
  );
  if (!rl.allowed) {
    recordAnalytics({
      method,
      path: `/api/v1/gw${incomingPath}`,
      status: 429,
      latencyMs: Math.max(1, Date.now() - start),
      source: 'gateway',
    });
    return NextResponse.json(
      { error: `Gateway route rate limit (${route.rateLimitPerMin}/min) exceeded` },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } }
    );
  }

  if (route.requireApiKey) {
    const auth = authenticateApiKey(req, ['public_anon']);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: 401 });
    }
  }

  if (route.targetType === 'table') {
    const table = state.tables.find((t) => t.name === route.targetValue);
    if (!table) {
      return NextResponse.json({ error: 'Target table not found' }, { status: 404 });
    }
    recordAnalytics({
      method,
      path: `/api/v1/gw${incomingPath}`,
      status: 200,
      latencyMs: Math.max(1, Date.now() - start),
      source: 'gateway',
    });
    return NextResponse.json({ gateway: route.pathPrefix, table: table.name, data: table.rows });
  }

  if (route.targetType === 'function') {
    const input = method === 'GET' ? Object.fromEntries(req.nextUrl.searchParams.entries()) : await req.json().catch(() => ({}));
    const out = await runEdgeFunction(route.targetValue, input);
    recordAnalytics({
      method,
      path: `/api/v1/gw${incomingPath}`,
      status: out.status,
      latencyMs: Math.max(1, Date.now() - start),
      source: 'gateway',
    });
    return NextResponse.json(out, { status: out.status });
  }

  // Upstream proxy with SSRF protection
  const urlCheck = isSafeExternalUrl(route.targetValue);
  if (!urlCheck.ok) {
    return NextResponse.json({ error: urlCheck.reason }, { status: 400 });
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const upstreamRes = await fetch(route.targetValue, {
      method,
      signal: controller.signal,
    });
    clearTimeout(timer);
    const text = await upstreamRes.text();
    recordAnalytics({
      method,
      path: `/api/v1/gw${incomingPath}`,
      status: upstreamRes.status,
      latencyMs: Math.max(1, Date.now() - start),
      source: 'gateway',
    });
    return new NextResponse(text, {
      status: upstreamRes.status,
      headers: { 'Content-Type': upstreamRes.headers.get('content-type') || 'application/json' },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Upstream gateway error' },
      { status: 502 }
    );
  }
}

export const GET = handleGateway;
export const POST = handleGateway;
export const PUT = handleGateway;
export const PATCH = handleGateway;
export const DELETE = handleGateway;
