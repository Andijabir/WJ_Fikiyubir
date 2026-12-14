import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdmin } from '@/lib/wjf/auth';
import { checkRateLimit, getClientIp } from '@/lib/wjf/rate-limit';
import { getState } from '@/lib/wjf/store';
import {
  buildFullBackupArchive,
  getServerBackupDir,
  signUninstallToken,
  verifyDeletionSeed,
  verifyUninstallToken,
  wipeWjfInstance,
} from '@/lib/wjf/uninstall';

function isHttpsRequest(req: NextRequest): boolean {
  const forwarded = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  return forwarded === 'https' || req.nextUrl.protocol === 'https:';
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

export async function POST(req: NextRequest) {
  const admin = authenticateAdmin(req);
  if (!admin) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const rl = checkRateLimit(`admin:uninstall:${getClientIp(req)}`, 20, 5 * 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'Too many uninstall verification attempts. Try again shortly.' },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } }
    );
  }

  const body = (await req.json().catch(() => null)) as {
    action?: 'verify_seed' | 'verify_second_seed' | 'backup_and_download' | 'execute_wipe';
    seed?: string;
    uninstallToken?: string;
    waiverAccepted?: boolean;
    mode?: 'backup_completed' | 'wipe_clean';
  } | null;

  if (!body?.action) {
    return NextResponse.json({ error: 'action is required' }, { status: 400 });
  }

  const state = getState();
  if (!state.admin || !state.admin.deletionSeedHash) {
    return NextResponse.json(
      { error: 'Deletion seed is not initialized for this admin account.' },
      { status: 400 }
    );
  }

  if (body.action === 'verify_seed') {
    const seed = String(body.seed ?? '');
    if (!verifyDeletionSeed(seed, state.admin.deletionSeedHash)) {
      return NextResponse.json(
        { error: 'Invalid 8-word deletion seed. Check spacing and spelling.' },
        { status: 403 }
      );
    }
    const uninstallToken = signUninstallToken(1, state.admin.email);
    return NextResponse.json({
      ok: true,
      step: 1,
      uninstallToken,
      serverBackupDir: getServerBackupDir(),
    });
  }

  if (body.action === 'verify_second_seed') {
    const tokenPayload = verifyUninstallToken(String(body.uninstallToken ?? ''));
    if (!tokenPayload || tokenPayload.sub !== state.admin.email) {
      return NextResponse.json(
        { error: 'Uninstall session expired. Restart verification.' },
        { status: 401 }
      );
    }
    const seed = String(body.seed ?? '');
    if (!verifyDeletionSeed(seed, state.admin.deletionSeedHash)) {
      return NextResponse.json(
        { error: 'Second deletion seed verification failed.' },
        { status: 403 }
      );
    }
    const step2Token = signUninstallToken(2, state.admin.email);
    return NextResponse.json({
      ok: true,
      step: 2,
      uninstallToken: step2Token,
    });
  }

  if (body.action === 'backup_and_download') {
    const tokenPayload = verifyUninstallToken(String(body.uninstallToken ?? ''));
    if (!tokenPayload || tokenPayload.sub !== state.admin.email) {
      return NextResponse.json(
        { error: 'Valid first-step seed verification is required before backup download.' },
        { status: 401 }
      );
    }
    if (!body.waiverAccepted) {
      return NextResponse.json(
        { error: 'You must accept the deletion waiver before downloading and wiping.' },
        { status: 400 }
      );
    }

    const archive = buildFullBackupArchive(state);
    return new NextResponse(new Uint8Array(archive.buffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${archive.fileName}"`,
        'Cache-Control': 'no-store',
        'X-Wjf-Server-Backup-Dir': archive.serverDir,
        'X-Wjf-Server-Backup-Path': archive.serverFilePath,
      },
    });
  }

  if (body.action === 'execute_wipe') {
    const tokenPayload = verifyUninstallToken(String(body.uninstallToken ?? ''));
    if (!tokenPayload || tokenPayload.sub !== state.admin.email) {
      return NextResponse.json(
        { error: 'Uninstall authorization token expired or invalid.' },
        { status: 401 }
      );
    }
    if (!body.waiverAccepted) {
      return NextResponse.json(
        { error: 'Final responsibility waiver must be accepted prior to deletion.' },
        { status: 400 }
      );
    }

    if (body.mode === 'wipe_clean') {
      if (tokenPayload.step !== 2) {
        return NextResponse.json(
          { error: 'Wipe Clean requires entering the 8-word deletion seed a second time.' },
          { status: 403 }
        );
      }
    } else if (body.mode !== 'backup_completed') {
      return NextResponse.json({ error: 'Invalid wipe mode' }, { status: 400 });
    }

    wipeWjfInstance();
    const res = NextResponse.json({ ok: true, wiped: true });
    clearSessionCookie(res, req);
    return res;
  }

  return NextResponse.json({ error: 'Unsupported uninstall action' }, { status: 400 });
}
