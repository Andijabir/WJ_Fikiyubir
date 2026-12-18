import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdmin } from '@/lib/wjf/auth';
import { hashPassword } from '@/lib/wjf/crypto';
import { addNotification, getState, saveState } from '@/lib/wjf/store';
import type { AppUser } from '@/lib/wjf/types';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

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

  if (body.action === 'create_user') {
    const email = String(body.email ?? '').trim().toLowerCase();
    const name = String(body.name ?? '').trim();
    const password = String(body.password ?? '');
    const role: AppUser['role'] =
      body.role === 'admin' || body.role === 'moderator' ? body.role : 'user';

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
      return NextResponse.json({ error: 'User with that email already exists' }, { status: 409 });
    }

    const user: AppUser = {
      id: `usr_${crypto.randomBytes(6).toString('hex')}`,
      email,
      name: name || email.split('@')[0],
      role,
      status: 'active',
      emailVerified: true,
      verificationTokenHash: null,
      passwordHash: hashPassword(password),
      createdAt: new Date().toISOString(),
      lastSignInAt: null,
    };
    state.appUsers.unshift(user);
    saveState(state);
    addNotification({
      category: 'auth',
      severity: 'info',
      title: 'New App User Provisioned',
      message: `Created user ${email} with role ${role}.`,
    });
    return NextResponse.json({ ok: true, id: user.id });
  }

  if (body.action === 'verify_user') {
    const user = state.appUsers.find((u) => u.id === body.userId);
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 });
    user.emailVerified = true;
    user.verificationTokenHash = null;
    saveState(state);
    return NextResponse.json({ ok: true, emailVerified: true });
  }

  if (body.action === 'toggle_status') {
    const user = state.appUsers.find((u) => u.id === body.userId);
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 });
    user.status = user.status === 'active' ? 'disabled' : 'active';
    saveState(state);
    return NextResponse.json({ ok: true, status: user.status });
  }

  if (body.action === 'delete_user') {
    state.appUsers = state.appUsers.filter((u) => u.id !== body.userId);
    saveState(state);
    return NextResponse.json({ ok: true });
  }

  if (body.action === 'update_policy') {
    state.authPolicy = {
      allowPublicSignup: Boolean(body.allowPublicSignup),
      requireEmailVerification: Boolean(body.requireEmailVerification),
      jwtExpiryHours: Math.max(1, Math.min(720, Number(body.jwtExpiryHours) || 24)),
      minPasswordLength: Math.max(6, Math.min(64, Number(body.minPasswordLength) || 8)),
    };
    saveState(state);
    return NextResponse.json({ ok: true, authPolicy: state.authPolicy });
  }

  return NextResponse.json({ error: 'Unsupported auth action' }, { status: 400 });
}
