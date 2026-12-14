import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdmin } from '@/lib/wjf/auth';
import { verifyPassword } from '@/lib/wjf/crypto';
import { addNotification, getState, saveState } from '@/lib/wjf/store';
import { buildOtpAuthUri, generateTotpSecret, verifyTotpCode } from '@/lib/wjf/totp';

export async function POST(req: NextRequest) {
  const admin = authenticateAdmin(req);
  if (!admin) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const body = (await req.json().catch(() => null)) as {
    action?: 'init_mfa' | 'enable_mfa' | 'disable_mfa';
    secret?: string;
    code?: string;
    password?: string;
  } | null;

  if (!body?.action) {
    return NextResponse.json({ error: 'action is required' }, { status: 400 });
  }

  const state = getState();
  if (!state.admin) {
    return NextResponse.json({ error: 'Admin account not configured' }, { status: 400 });
  }

  if (body.action === 'init_mfa') {
    const secret = generateTotpSecret();
    const otpauthUri = buildOtpAuthUri(state.admin.email, secret, 'WJ_Fikiyubir');
    return NextResponse.json({
      ok: true,
      secret,
      otpauthUri,
    });
  }

  if (body.action === 'enable_mfa') {
    const secret = String(body.secret ?? '')
      .toUpperCase()
      .replace(/[^A-Z2-7]/g, '');
    const code = String(body.code ?? '').trim();

    if (secret.length < 16) {
      return NextResponse.json({ error: 'Valid Base32 TOTP secret is required' }, { status: 400 });
    }
    if (!verifyTotpCode(secret, code)) {
      return NextResponse.json(
        { error: 'Invalid 6-digit authenticator verification code' },
        { status: 400 }
      );
    }

    state.admin.mfa = {
      enabled: true,
      secret,
      enabledAt: new Date().toISOString(),
    };
    saveState(state);

    addNotification({
      category: 'security',
      severity: 'info',
      title: 'Admin MFA Enabled',
      message: `TOTP two-factor authentication enabled for ${state.admin.email}.`,
    });

    return NextResponse.json({ ok: true, mfaEnabled: true });
  }

  if (body.action === 'disable_mfa') {
    if (!state.admin.mfa?.enabled) {
      return NextResponse.json({ ok: true, mfaEnabled: false });
    }

    const code = String(body.code ?? '').trim();
    const password = String(body.password ?? '');
    const codeOk = code ? verifyTotpCode(state.admin.mfa.secret, code) : false;
    const passwordOk = password ? verifyPassword(password, state.admin.passwordHash) : false;

    if (!codeOk && !passwordOk) {
      return NextResponse.json(
        { error: 'Verify with a valid 6-digit TOTP code or your admin password to disable MFA' },
        { status: 401 }
      );
    }

    state.admin.mfa = undefined;
    saveState(state);

    addNotification({
      category: 'security',
      severity: 'warning',
      title: 'Admin MFA Disabled',
      message: `TOTP two-factor authentication was disabled for ${state.admin.email}.`,
    });

    return NextResponse.json({ ok: true, mfaEnabled: false });
  }

  return NextResponse.json({ error: 'Unsupported security action' }, { status: 400 });
}
