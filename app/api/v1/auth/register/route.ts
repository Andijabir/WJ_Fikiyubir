import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { authenticateApiKey } from '@/lib/wjf/auth';
import { hashPassword, signToken } from '@/lib/wjf/crypto';
import { checkRateLimit, getClientIp } from '@/lib/wjf/rate-limit';
import { addNotification, getState, recordAnalytics, saveState } from '@/lib/wjf/store';

export async function POST(req: NextRequest) {
  const start = Date.now();
  const rl = checkRateLimit(`v1:auth:${getClientIp(req)}`, 20, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'Too many registration attempts. Try again shortly.' },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } }
    );
  }

  const auth = authenticateApiKey(req, ['public_anon']);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  const state = getState();
  if (!state.authPolicy.allowPublicSignup) {
    return NextResponse.json({ error: 'Public registration is disabled by admin' }, { status: 403 });
  }

  const body = await req.json().catch(() => null);
  const email = String(body?.email ?? '').trim().toLowerCase();
  const name = String(body?.name ?? '').trim();
  const password = String(body?.password ?? '');

  if (!email || !email.includes('@')) {
    return NextResponse.json({ error: 'Valid email is required' }, { status: 400 });
  }
  if (password.length < state.authPolicy.minPasswordLength) {
    return NextResponse.json(
      { error: `Password must be at least ${state.authPolicy.minPasswordLength} characters` },
      { status: 400 }
    );
  }
  if (state.appUsers.some((u) => u.email.toLowerCase() === email)) {
    return NextResponse.json({ error: 'Email already registered' }, { status: 409 });
  }

  const user = {
    id: `usr_${crypto.randomBytes(6).toString('hex')}`,
    email,
    name: name || email.split('@')[0],
    role: 'user' as const,
    status: 'active' as const,
    passwordHash: hashPassword(password),
    createdAt: new Date().toISOString(),
    lastSignInAt: new Date().toISOString(),
  };

  state.appUsers.unshift(user);
  saveState(state);

  addNotification({
    category: 'auth',
    severity: 'info',
    title: 'New End-User Registered',
    message: `${email} signed up via public Auth API.`,
  });

  const token = signToken(
    { sub: user.id, email: user.email, role: 'app_user' },
    state.authPolicy.jwtExpiryHours * 3600
  );

  recordAnalytics({
    method: 'POST',
    path: '/api/v1/auth/register',
    status: 201,
    latencyMs: Math.max(1, Date.now() - start),
    source: 'public_api',
  });

  return NextResponse.json(
    {
      ok: true,
      token,
      user: { id: user.id, email: user.email, name: user.name, role: user.role },
    },
    { status: 201 }
  );
}
