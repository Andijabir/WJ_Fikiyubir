import { NextRequest, NextResponse } from 'next/server';
import {
  authenticateAdmin,
  authenticateAdminCookie,
  extractBearerToken,
  hasAdminConfigured,
} from '@/lib/wjf/auth';
import {
  generateApiKey,
  hashPassword,
  signToken,
  verifyPassword,
  verifyToken,
} from '@/lib/wjf/crypto';
import { checkRateLimit, clearRateLimit, getClientIp, peekRateLimit } from '@/lib/wjf/rate-limit';
import { addNotification, getState, saveState } from '@/lib/wjf/store';
import { verifyTotpCode } from '@/lib/wjf/totp';
import { generateDeletionSeed, verifyDeletionSeed } from '@/lib/wjf/uninstall';

export const dynamic = 'force-dynamic';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function isHttpsRequest(req: NextRequest): boolean {
  const forwarded = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  return forwarded === 'https' || req.nextUrl.protocol === 'https:';
}

function attachSessionCookie(res: NextResponse, req: NextRequest, token: string): void {
  const maxAge = 60 * 60 * 24;
  if (isHttpsRequest(req)) {
    res.headers.append(
      'Set-Cookie',
      `wjf_admin_session=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=None; Partitioned`
    );
  } else {
    res.headers.append(
      'Set-Cookie',
      `wjf_admin_session=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax`
    );
  }
}

function clearSessionCookie(res: NextResponse, req: NextRequest): void {
  if (isHttpsRequest(req)) {
    res.headers.append(
      'Set-Cookie',
      'wjf_admin_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned'
    );
  } else {
    res.headers.append(
      'Set-Cookie',
      'wjf_admin_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax'
    );
  }
}

export async function GET(req: NextRequest) {
  const configured = hasAdminConfigured();
  const envPasswordActive = Boolean(process.env.WJF_ADMIN_PASSWORD?.trim());
  const session = authenticateAdmin(req) ?? authenticateAdminCookie(req);
  const state = getState();

  let token: string | null = null;
  if (session) {
    token = signToken(
      {
        sub: session.sub,
        email: session.email,
        role: 'wjf_admin',
        sv: state.sessionVersion ?? 1,
      },
      60 * 60 * 24
    );
  }

  return NextResponse.json(
    {
      configured,
      envPasswordActive,
      hasDeletionSeedRecovery: Boolean(state.admin?.deletionSeedHash) && !envPasswordActive,
      authenticated: Boolean(session),
      token,
      admin: session
        ? {
            email: session.email,
            username: state.admin?.username ?? 'admin',
            mfaEnabled: Boolean(state.admin?.mfa?.enabled),
          }
        : null,
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}

export async function POST(req: NextRequest) {
  let body: {
    action?: 'setup' | 'login' | 'logout' | 'revoke_all' | 'reset_password';
    email?: string;
    username?: string;
    password?: string;
    newPassword?: string;
    deletionSeed?: string;
    totpCode?: string;
  };

  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
  }

  const action = body.action ?? 'login';

  if (action === 'logout') {
    const rawBearer = extractBearerToken(req);
    const rawCookie = req.cookies.get('wjf_admin_session')?.value;
    const state = getState();
    let revokedAny = false;
    for (const candidate of [rawBearer, rawCookie]) {
      if (!candidate) continue;
      const verified = verifyToken(candidate);
      if (verified?.role === 'wjf_admin' && verified.jti) {
        state.revokedSessionIds = state.revokedSessionIds ?? [];
        if (!state.revokedSessionIds.includes(verified.jti)) {
          state.revokedSessionIds.push(verified.jti);
          if (state.revokedSessionIds.length > 100) {
            state.revokedSessionIds = state.revokedSessionIds.slice(-100);
          }
          revokedAny = true;
        }
      }
    }
    if (revokedAny) {
      saveState(state);
    }
    const res = NextResponse.json({ ok: true });
    clearSessionCookie(res, req);
    return res;
  }

  if (action === 'revoke_all') {
    const admin = authenticateAdmin(req);
    if (!admin) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const state = getState();
    state.sessionVersion = (state.sessionVersion ?? 1) + 1;
    state.revokedSessionIds = [];
    saveState(state);
    const res = NextResponse.json({ ok: true, sessionVersion: state.sessionVersion });
    clearSessionCookie(res, req);
    return res;
  }

  const state = getState();

  if (action === 'setup') {
    if (hasAdminConfigured()) {
      return NextResponse.json(
        { error: 'Admin account is already configured. Please sign in.' },
        { status: 409 }
      );
    }

    const email = (body.email ?? '').trim().toLowerCase();
    const rawUsername = (body.username ?? 'admin').trim();
    const username = (rawUsername || 'admin').replace(/\s+/g, '_').slice(0, 48);
    const password = String(body.password ?? '');

    if (!EMAIL_RE.test(email)) {
      return NextResponse.json(
        { error: 'Enter a valid admin email address (for example, you@domain.com)' },
        { status: 400 }
      );
    }
    if (password.length < 8 || password.trim().length === 0) {
      return NextResponse.json(
        { error: 'Admin password must be at least 8 non-empty characters' },
        { status: 400 }
      );
    }

    const now = new Date().toISOString();
    const deletionSeed = generateDeletionSeed();
    state.admin = {
      email,
      username,
      passwordHash: hashPassword(password),
      deletionSeedHash: hashPassword(deletionSeed),
      createdAt: now,
      lastLoginAt: now,
    };

    // Provision one initial public_anon API token so static-site embeds work immediately
    let starterApiKey: string | null = null;
    if (state.apiTokens.length === 0) {
      const generated = generateApiKey('public_anon');
      starterApiKey = generated.rawToken;
      state.apiTokens.push({
        id: `tok_${Date.now()}`,
        name: 'Default Public Key',
        scope: 'public_anon',
        prefix: generated.prefix,
        keyHash: generated.keyHash,
        createdAt: now,
        lastUsedAt: null,
        revoked: false,
      });
    }

    saveState(state);
    addNotification({
      category: 'security',
      severity: 'info',
      title: 'Admin Account Claimed',
      message: `Root admin account (${email}) was configured with an 8-word deletion seed.`,
    });

    const token = signToken(
      { sub: 'wjf_admin', email, role: 'wjf_admin', sv: state.sessionVersion ?? 1 },
      60 * 60 * 24
    );

    const res = NextResponse.json({
      ok: true,
      token,
      starterApiKey,
      deletionSeed,
      admin: { email, username },
    });
    attachSessionCookie(res, req, token);
    return res;
  }

  const emailInput = (body.email ?? '').trim().toLowerCase();
  const failBucketKey = `admin:session:fail:${getClientIp(req)}:${emailInput || 'default'}`;
  const rl = peekRateLimit(failBucketKey, 10, 5 * 60_000);
  if (!rl.allowed) {
    if (hasAdminConfigured()) {
      addNotification({
        category: 'security',
        severity: 'warning',
        title: 'Admin Login Rate Limit Triggered',
        message: 'Multiple failed admin authentication attempts were throttled.',
      });
    }
    return NextResponse.json(
      { error: 'Too many failed authentication attempts. Wait a few minutes before retrying.' },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } }
    );
  }

  const recordFailure = () => checkRateLimit(failBucketKey, 10, 5 * 60_000);

  if (action === 'reset_password') {
    const envOverride = process.env.WJF_ADMIN_PASSWORD?.trim();
    if (envOverride) {
      return NextResponse.json(
        { error: 'Password recovery is disabled while WJF_ADMIN_PASSWORD is set on the server.' },
        { status: 400 }
      );
    }
    if (!state.admin || !state.admin.deletionSeedHash) {
      return NextResponse.json(
        { error: 'No admin account with a Deletion Seed exists on this server.' },
        { status: 400 }
      );
    }
    const seed = String(body.deletionSeed ?? '');
    const nextPass = String(body.newPassword ?? body.password ?? '');
    if (nextPass.length < 8 || nextPass.trim().length === 0) {
      return NextResponse.json(
        { error: 'New admin password must be at least 8 non-empty characters' },
        { status: 400 }
      );
    }
    if (!verifyDeletionSeed(seed, state.admin.deletionSeedHash)) {
      recordFailure();
      return NextResponse.json(
        { error: 'Invalid 8-word Deletion Seed. Check word spacing and order.' },
        { status: 403 }
      );
    }

    const ip = getClientIp(req);
    clearRateLimit(failBucketKey);
    clearRateLimit(`admin:session:fail:${ip}:${state.admin.email.toLowerCase()}`);
    clearRateLimit(`admin:session:fail:${ip}:${state.admin.username.toLowerCase()}`);
    state.admin.passwordHash = hashPassword(nextPass);
    state.admin.lastLoginAt = new Date().toISOString();
    state.sessionVersion = (state.sessionVersion ?? 1) + 1;
    state.revokedSessionIds = [];
    saveState(state);
    addNotification({
      category: 'security',
      severity: 'warning',
      title: 'Admin Password Reset via Deletion Seed',
      message: `Password updated for ${state.admin.email}; prior sessions were revoked.`,
    });

    const token = signToken(
      {
        sub: 'wjf_admin',
        email: state.admin.email,
        role: 'wjf_admin',
        sv: state.sessionVersion,
      },
      60 * 60 * 24
    );
    const res = NextResponse.json({
      ok: true,
      token,
      admin: { email: state.admin.email, username: state.admin.username },
    });
    attachSessionCookie(res, req, token);
    return res;
  }

  // Login flow
  if (!hasAdminConfigured()) {
    return NextResponse.json(
      { error: 'No admin account configured yet. Complete initial setup first.' },
      { status: 400 }
    );
  }

  const password = body.password ?? '';
  if (!password) {
    return NextResponse.json({ error: 'Password is required' }, { status: 400 });
  }

  const envOverride = process.env.WJF_ADMIN_PASSWORD?.trim();
  if (envOverride) {
    if (password !== envOverride) {
      recordFailure();
      return NextResponse.json({ error: 'Invalid admin email/username or password' }, { status: 401 });
    }
    if (state.admin?.mfa?.enabled) {
      const code = (body.totpCode ?? '').trim();
      if (!code) {
        return NextResponse.json({ ok: false, mfaRequired: true });
      }
      if (!verifyTotpCode(state.admin.mfa.secret, code)) {
        recordFailure();
        return NextResponse.json(
          { ok: false, mfaRequired: true, error: 'Invalid 6-digit authenticator code' },
          { status: 401 }
        );
      }
    }
    clearRateLimit(failBucketKey);
    const adminEmail = emailInput || state.admin?.email || 'admin@wjf.local';
    const token = signToken(
      { sub: 'wjf_admin', email: adminEmail, role: 'wjf_admin', sv: state.sessionVersion ?? 1 },
      60 * 60 * 24
    );
    const res = NextResponse.json({
      ok: true,
      token,
      admin: { email: adminEmail, username: state.admin?.username ?? 'admin' },
    });
    attachSessionCookie(res, req, token);
    return res;
  }

  if (!state.admin) {
    return NextResponse.json({ error: 'Admin account missing' }, { status: 401 });
  }

  if (!emailInput) {
    return NextResponse.json({ error: 'Admin email or username is required' }, { status: 400 });
  }

  const emailMatches =
    emailInput === state.admin.email.toLowerCase() ||
    emailInput === state.admin.username.toLowerCase();

  if (!emailMatches || !verifyPassword(password, state.admin.passwordHash)) {
    recordFailure();
    return NextResponse.json({ error: 'Invalid admin email/username or password' }, { status: 401 });
  }

  if (state.admin.mfa?.enabled) {
    const code = (body.totpCode ?? '').trim();
    if (!code) {
      return NextResponse.json({ ok: false, mfaRequired: true });
    }
    if (!verifyTotpCode(state.admin.mfa.secret, code)) {
      recordFailure();
      return NextResponse.json(
        { ok: false, mfaRequired: true, error: 'Invalid 6-digit authenticator code' },
        { status: 401 }
      );
    }
  }

  clearRateLimit(failBucketKey);
  state.admin.lastLoginAt = new Date().toISOString();
  saveState(state);

  const token = signToken(
    { sub: 'wjf_admin', email: state.admin.email, role: 'wjf_admin', sv: state.sessionVersion ?? 1 },
    60 * 60 * 24
  );

  const res = NextResponse.json({
    ok: true,
    token,
    admin: { email: state.admin.email, username: state.admin.username },
  });
  attachSessionCookie(res, req, token);
  return res;
}
