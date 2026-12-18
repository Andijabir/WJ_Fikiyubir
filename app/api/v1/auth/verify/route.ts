import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { authenticateApiKey } from '@/lib/wjf/auth';
import { hashApiKey, signToken } from '@/lib/wjf/crypto';
import { checkRateLimit, getClientIp } from '@/lib/wjf/rate-limit';
import { getState, recordAnalytics, saveState } from '@/lib/wjf/store';

export async function POST(req: NextRequest) {
  const start = Date.now();
  const rl = checkRateLimit(`v1:auth:verify:${getClientIp(req)}`, 30, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'Too many verification attempts. Try again shortly.' },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } }
    );
  }

  const auth = authenticateApiKey(req, ['public_anon']);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
  }

  const email = String(body?.email ?? '').trim().toLowerCase();
  const verificationToken = String(body?.token ?? '').trim();
  if (!email || !verificationToken) {
    return NextResponse.json(
      { error: 'Email and verification token are required' },
      { status: 400 }
    );
  }

  const state = getState();
  const user = state.appUsers.find((u) => u.email.toLowerCase() === email);
  if (!user || !user.verificationTokenHash) {
    return NextResponse.json({ error: 'Invalid or expired verification token' }, { status: 400 });
  }

  const providedBuf = Buffer.from(hashApiKey(verificationToken), 'utf8');
  const expectedBuf = Buffer.from(user.verificationTokenHash, 'utf8');
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return NextResponse.json({ error: 'Invalid or expired verification token' }, { status: 400 });
  }

  if (user.status !== 'active') {
    return NextResponse.json({ error: 'Account is disabled' }, { status: 403 });
  }

  user.emailVerified = true;
  user.verificationTokenHash = null;
  user.lastSignInAt = new Date().toISOString();
  saveState(state);

  const token = signToken(
    { sub: user.id, email: user.email, role: 'app_user' },
    state.authPolicy.jwtExpiryHours * 3600
  );

  recordAnalytics({
    method: 'POST',
    path: '/api/v1/auth/verify',
    status: 200,
    latencyMs: Math.max(1, Date.now() - start),
    source: 'public_api',
  });

  return NextResponse.json({
    ok: true,
    token,
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      emailVerified: true,
    },
  });
}
