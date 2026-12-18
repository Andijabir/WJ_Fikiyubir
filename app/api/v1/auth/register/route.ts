import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { authenticateApiKey } from '@/lib/wjf/auth';
import { hashApiKey, hashPassword, signToken } from '@/lib/wjf/crypto';
import { checkRateLimit, getClientIp } from '@/lib/wjf/rate-limit';
import { addNotification, getState, recordAnalytics, saveState } from '@/lib/wjf/store';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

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
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
  }

  const email = String(body?.email ?? '').trim().toLowerCase();
  const name = String(body?.name ?? '').trim();
  const password = String(body?.password ?? '');

  if (!EMAIL_RE.test(email)) {
    return NextResponse.json({ error: 'Valid email is required' }, { status: 400 });
  }
  if (password.length < state.authPolicy.minPasswordLength || password.trim().length === 0) {
    return NextResponse.json(
      { error: `Password must be at least ${state.authPolicy.minPasswordLength} non-empty characters` },
      { status: 400 }
    );
  }
  if (state.appUsers.some((u) => u.email.toLowerCase() === email)) {
    return NextResponse.json({ error: 'Email already registered' }, { status: 409 });
  }

  const requiresVerification = Boolean(state.authPolicy.requireEmailVerification);
  const verificationToken = requiresVerification
    ? crypto.randomBytes(24).toString('base64url')
    : null;

  const user = {
    id: `usr_${crypto.randomBytes(6).toString('hex')}`,
    email,
    name: name || email.split('@')[0],
    role: 'user' as const,
    status: 'active' as const,
    emailVerified: !requiresVerification,
    verificationTokenHash: verificationToken ? hashApiKey(verificationToken) : null,
    passwordHash: hashPassword(password),
    createdAt: new Date().toISOString(),
    lastSignInAt: requiresVerification ? null : new Date().toISOString(),
  };

  state.appUsers.unshift(user);
  saveState(state);

  addNotification({
    category: 'auth',
    severity: 'info',
    title: 'New End-User Registered',
    message: requiresVerification
      ? `${email} registered via public Auth API (pending email verification).`
      : `${email} signed up via public Auth API.`,
  });

  recordAnalytics({
    method: 'POST',
    path: '/api/v1/auth/register',
    status: 201,
    latencyMs: Math.max(1, Date.now() - start),
    source: 'public_api',
  });

  if (requiresVerification) {
    return NextResponse.json(
      {
        ok: true,
        requiresVerification: true,
        verificationToken,
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          emailVerified: false,
        },
      },
      { status: 201 }
    );
  }

  const token = signToken(
    { sub: user.id, email: user.email, role: 'app_user' },
    state.authPolicy.jwtExpiryHours * 3600
  );

  return NextResponse.json(
    {
      ok: true,
      token,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        emailVerified: true,
      },
    },
    { status: 201 }
  );
}
