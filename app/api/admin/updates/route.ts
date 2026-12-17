import fs from 'node:fs';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdmin } from '@/lib/wjf/auth';
import { getState, saveState } from '@/lib/wjf/store';
import { buildFullBackupArchive } from '@/lib/wjf/uninstall';
import {
  applyWjfUpdate,
  captureDataIntegritySnapshot,
  compareSemver,
  createPreUpdateAsIsBackup,
  ensureUpdateConfig,
  getShippedReleases,
  isValidUpdateBranch,
  mergeReleaseCatalog,
  parseGitHubRepoSlug,
  scanForUpdates,
} from '@/lib/wjf/updates';
import { WJF_RELEASE_STAGE, WJF_STUDIO_VERSION } from '@/lib/wjf/version';

export const dynamic = 'force-dynamic';

function buildUpdatesPayload(state: ReturnType<typeof getState>) {
  const config = ensureUpdateConfig(state);
  const releases = mergeReleaseCatalog(
    getShippedReleases(),
    config.lastKnownLatest ? [config.lastKnownLatest] : []
  );
  const filtered =
    config.channel === 'stable'
      ? releases.filter((r) => !/beta|alpha/i.test(r.stage))
      : releases;
  const activeReleases = filtered.length > 0 ? filtered : releases;
  const latestRelease = activeReleases[0] ?? {
    version: WJF_STUDIO_VERSION,
    stage: WJF_RELEASE_STAGE,
    releasedAt: new Date().toISOString().slice(0, 10),
    title: `WJF v${WJF_STUDIO_VERSION}`,
    summary: 'Current installed WJ_Fikiyubir release.',
    changes: [],
    dataPreservation: 'Preserves all data AS IS.',
  };

  return {
    currentVersion: WJF_STUDIO_VERSION,
    currentStage: WJF_RELEASE_STAGE,
    latestRelease,
    updateAvailable: compareSemver(latestRelease.version, WJF_STUDIO_VERSION) > 0,
    config,
    releases: activeReleases,
    integrity: captureDataIntegritySnapshot(state),
    inPlaceGitSupported:
      fs.existsSync(path.join(process.cwd(), '.git')) &&
      process.env.WJF_ENABLE_IN_PLACE_GIT_UPDATE === '1',
  };
}

export async function GET(req: NextRequest) {
  const admin = authenticateAdmin(req);
  if (!admin) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const state = getState();
  const shouldScan = req.nextUrl.searchParams.get('scan') === '1';
  let scanResult = null;
  if (shouldScan) {
    const config = ensureUpdateConfig(state);
    scanResult = await scanForUpdates(state, {
      allowAutoUpdate: config.mode === 'automatic',
      recordScanHistory: true,
      persistState: true,
    });
  }

  return NextResponse.json(
    {
      ...buildUpdatesPayload(getState()),
      scanResult,
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}

export async function POST(req: NextRequest) {
  const admin = authenticateAdmin(req);
  if (!admin) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const body = (await req.json().catch(() => null)) as {
    action?: 'scan' | 'update_settings' | 'apply_update' | 'create_backup' | 'download_backup';
    mode?: 'manual' | 'automatic';
    autoCheck?: boolean;
    channel?: 'stable' | 'beta';
    repoUrl?: string;
    branch?: string;
  } | null;

  if (!body?.action) {
    return NextResponse.json({ error: 'action is required' }, { status: 400 });
  }

  const state = getState();
  const config = ensureUpdateConfig(state);

  if (body.action === 'scan') {
    const scanResult = await scanForUpdates(state, {
      allowAutoUpdate: config.mode === 'automatic',
      recordScanHistory: true,
      persistState: true,
    });
    return NextResponse.json(
      {
        ok: true,
        scanResult,
        ...buildUpdatesPayload(getState()),
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (body.action === 'update_settings') {
    if (body.mode !== undefined) {
      if (body.mode !== 'manual' && body.mode !== 'automatic') {
        return NextResponse.json({ error: 'mode must be manual or automatic' }, { status: 400 });
      }
      config.mode = body.mode;
    }
    if (body.autoCheck !== undefined) {
      config.autoCheck = Boolean(body.autoCheck);
    }
    if (body.channel !== undefined) {
      if (body.channel !== 'stable' && body.channel !== 'beta') {
        return NextResponse.json({ error: 'channel must be stable or beta' }, { status: 400 });
      }
      config.channel = body.channel;
    }
    if (body.repoUrl !== undefined) {
      const repoCheck = parseGitHubRepoSlug(body.repoUrl);
      if (!repoCheck.ok) {
        return NextResponse.json({ error: repoCheck.error }, { status: 400 });
      }
      config.repoUrl = repoCheck.canonicalUrl;
    }
    if (body.branch !== undefined) {
      if (!isValidUpdateBranch(body.branch)) {
        return NextResponse.json({ error: 'Invalid git branch or tag name' }, { status: 400 });
      }
      config.branch = body.branch.trim();
    }
    saveState(state);
    return NextResponse.json(
      {
        ok: true,
        ...buildUpdatesPayload(state),
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (body.action === 'create_backup') {
    const targetVer = config.lastKnownLatest?.version || WJF_STUDIO_VERSION;
    const backup = createPreUpdateAsIsBackup(state, WJF_STUDIO_VERSION, targetVer);
    config.history = [
      {
        id: `upd_bak_${Date.now()}`,
        timestamp: new Date().toISOString(),
        action: 'backup' as const,
        fromVersion: WJF_STUDIO_VERSION,
        toVersion: targetVer,
        status: 'applied' as const,
        verifiedAsIs: true,
        backupPath: backup.serverFilePath,
        message: `Manual AS-IS pre-update backup saved (${backup.fileName}).`,
      },
      ...(config.history ?? []),
    ].slice(0, 40);
    saveState(state);
    return NextResponse.json(
      {
        ok: true,
        backupFileName: backup.fileName,
        backupPath: backup.serverFilePath,
        ...buildUpdatesPayload(state),
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (body.action === 'download_backup') {
    const archive = buildFullBackupArchive(state, {
      prefix: `wjf-as-is-snapshot-v${WJF_STUDIO_VERSION}`,
      includeRawDisasterState: true,
    });
    return new NextResponse(new Uint8Array(archive.buffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${archive.fileName}"`,
        'Cache-Control': 'no-store',
        'X-Wjf-Server-Backup-Path': archive.serverFilePath,
      },
    });
  }

  if (body.action === 'apply_update') {
    const result = await applyWjfUpdate(state, {
      trigger: 'manual',
      currentVersion: WJF_STUDIO_VERSION,
      persistState: true,
    });
    return NextResponse.json(
      {
        ok: result.ok,
        applyResult: result,
        ...buildUpdatesPayload(getState()),
      },
      { status: result.ok ? 200 : 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  return NextResponse.json({ error: 'Unsupported updates action' }, { status: 400 });
}
