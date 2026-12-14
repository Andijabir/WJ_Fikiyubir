import { NextRequest, NextResponse } from 'next/server';
import { authenticateApiKey } from '@/lib/wjf/auth';
import { signToken, verifyPassword } from '@/lib/wjf/crypto';
import { checkRateLimit, getClientIp } from '@/lib/wjf/rate-limit';
import { addNotification, getState, recordAnalytics, saveState } from '@/lib/wjf/store';

export async function POST(req: NextRequest) {
  const start = Date.now();
  const rl = checkRateLimit(`v1:auth:${getClientIp(req)}`, 20, 60_000);
  if (!rl.allowed) {
    addNotification({
      category: 'security',
      severity: 'warning',
      title: 'Auth Rate Limit Triggered',
      message: `Public /auth/login throttled after exceeding 20 req/min.`,
    });
    return NextResponse.json(
      { error: 'Too many authentication attempts. Try again shortly.' },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } }
    );
  }

  const auth = authenticateApiKey(req, ['public_anon']);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const email = String(body?.email ?? '').trim().toLowerCase();
  const password = String(body?.password ?? '');

  const state = getState();
  const user = state.appUsers.find((u) => u.email.toLowerCase() === email);
  if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
    recordAnalytics({
      method: 'POST',
      path: '/api/v1/auth/login',
      status: 401,
      latencyMs: Math.max(1, Date.now() - start),
      source: 'public_api',
    });
    return NextResponse.json({ error: 'Invalid credentials' }, { status: 401 });
  }

  if (user.status !== 'active') {
    return NextResponse.json({ error: 'Account is disabled' }, { status: 403 });
  }

  user.lastSignInAt = new Date().toISOString();
  saveState(state);

  const token = signToken(
    { sub: user.id, email: user.email, role: 'app_user' },
    state.authPolicy.jwtExpiryHours * 3600
  );

  recordAnalytics({
    method: 'POST',
    path: '/api/v1/auth/login',
    status: 200,
    latencyMs: Math.max(1, Date.now() - start),
    source: 'public_api',
  });

  return NextResponse.json({
    ok: true,
    token,
    user: { id: user.id, email: user.email, name: user.name, role: user.role },
  });
}
