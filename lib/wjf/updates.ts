import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import shippedReleases from './releases.json';
import { safeExternalFetch } from './ssrf';
import { addNotification, createDefaultUpdateConfig, getState, getStateFilePath, readStorageFile, saveState } from './store';
import { buildFullBackupArchive } from './uninstall';
import type { UpdateConfig, UpdateHistoryEntry, UpdateReleaseInfo, WjfState } from './types';
import {
  WJF_RELEASE_STAGE,
  WJF_STUDIO_VERSION,
  compareSemver,
  normalizeVersionString,
  parseSemver,
  type ParsedSemver,
} from './version';

export { compareSemver, normalizeVersionString, parseSemver, type ParsedSemver };

const execFileAsync = promisify(execFile);

export const DEFAULT_WJF_REPO_URL = 'https://github.com/Andijabir/WJ_Fikiyubir';
export const DEFAULT_WJF_BRANCH = 'main';
export const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60_000;

export type UpdateFetcher = (
  url: string,
  options?: { headers?: Record<string, string>; timeoutMs?: number }
) => Promise<{ status: number; body: string }>;

const globalForUpdates = globalThis as unknown as {
  __wjfUpdateCheckInFlight?: Promise<ScanUpdatesResult> | null;
};

export function parseGitHubRepoSlug(rawUrl: string): {
  ok: true;
  owner: string;
  repo: string;
  canonicalUrl: string;
} | {
  ok: false;
  error: string;
} {
  const trimmed = String(rawUrl ?? '').trim().replace(/\/+$/, '').replace(/\.git$/i, '');
  const match = trimmed.match(/^https:\/\/github\.com\/([a-zA-Z0-9._-]+)\/([a-zA-Z0-9._-]+)$/);
  if (!match) {
    return {
      ok: false,
      error: 'Repository URL must be a valid https://github.com/<owner>/<repo> URL',
    };
  }
  const [, owner, repo] = match;
  if (owner.includes('..') || repo.includes('..')) {
    return { ok: false, error: 'Repository URL contains invalid path segments' };
  }
  return {
    ok: true,
    owner,
    repo,
    canonicalUrl: `https://github.com/${owner}/${repo}`,
  };
}

export function isValidUpdateBranch(value: string): boolean {
  const trimmed = String(value ?? '').trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,79}$/.test(trimmed)) return false;
  return (
    !trimmed.includes('..') &&
    !trimmed.includes('//') &&
    !trimmed.endsWith('/') &&
    !trimmed.endsWith('.lock')
  );
}

export function extractVersionFromSource(sourceText: string): {
  version: string;
  stage: string;
} | null {
  const verMatch = sourceText.match(/WJF_STUDIO_VERSION\s*=\s*['"]([^'"]+)['"]/);
  if (!verMatch) return null;
  const stageMatch = sourceText.match(/WJF_RELEASE_STAGE\s*=\s*['"]([^'"]+)['"]/);
  return {
    version: normalizeVersionString(verMatch[1]),
    stage: stageMatch ? stageMatch[1].trim() : 'RELEASE',
  };
}

export function getShippedReleases(): UpdateReleaseInfo[] {
  return (shippedReleases as UpdateReleaseInfo[]).map((rel) => ({
    ...rel,
    version: normalizeVersionString(rel.version),
    changes: Array.isArray(rel.changes) ? [...rel.changes] : [],
  }));
}

export function mergeReleaseCatalog(
  localList: UpdateReleaseInfo[],
  remoteList: UpdateReleaseInfo[]
): UpdateReleaseInfo[] {
  const byVersion = new Map<string, UpdateReleaseInfo>();
  for (const item of [...localList, ...remoteList]) {
    if (!item || typeof item.version !== 'string') continue;
    const norm = normalizeVersionString(item.version);
    if (!norm) continue;
    const existing = byVersion.get(norm);
    byVersion.set(norm, {
      version: norm,
      stage: item.stage || existing?.stage || 'BETA',
      releasedAt: item.releasedAt || existing?.releasedAt || '',
      title: item.title || existing?.title || `WJF v${norm}`,
      summary: item.summary || existing?.summary || 'Includes WJ_Fikiyubir updates and stability improvements.',
      changes:
        Array.isArray(item.changes) && item.changes.length > 0
          ? item.changes
          : existing?.changes ?? [],
      dataPreservation:
        item.dataPreservation ||
        existing?.dataPreservation ||
        'Preserves all .wjf-data tables, rows, storage files, functions, users, and tokens AS IS.',
      sourceUrl: item.sourceUrl || existing?.sourceUrl,
    });
  }
  return Array.from(byVersion.values()).sort((a, b) => compareSemver(b.version, a.version));
}

export function ensureUpdateConfig(state: WjfState): UpdateConfig {
  const defaults = createDefaultUpdateConfig();
  if (!state.updateConfig) {
    state.updateConfig = defaults;
  }
  return state.updateConfig;
}

export interface DataIntegritySnapshot {
  capturedAt: string;
  adminEmail: string | null;
  appUserCount: number;
  tableCount: number;
  totalRowCount: number;
  bucketCount: number;
  objectCount: number;
  missingStorageFiles: number;
  functionCount: number;
  gatewayRouteCount: number;
  apiTokenCount: number;
  webhookCount: number;
  retentionPolicyCount: number;
  dataDigestSha256: string;
}

export function captureDataIntegritySnapshot(state: WjfState): DataIntegritySnapshot {
  const totalRowCount = state.tables.reduce((sum, tbl) => sum + (tbl.rows?.length ?? 0), 0);
  let missingStorageFiles = 0;
  for (const obj of state.objects) {
    const buf = readStorageFile(obj.bucket, obj.key);
    if (!buf) missingStorageFiles += 1;
  }

  const corePayload = {
    admin: state.admin
      ? {
          email: state.admin.email,
          username: state.admin.username,
          passwordHash: state.admin.passwordHash,
          deletionSeedHash: state.admin.deletionSeedHash,
        }
      : null,
    appUsers: state.appUsers,
    tables: state.tables,
    buckets: state.buckets,
    objects: state.objects,
    functions: state.functions,
    gatewayRoutes: state.gatewayRoutes,
    apiTokens: state.apiTokens,
    webhooks: state.webhooks,
    retentionPolicies: state.retentionPolicies,
    authPolicy: state.authPolicy,
  };

  const dataDigestSha256 = crypto
    .createHash('sha256')
    .update(JSON.stringify(corePayload))
    .digest('hex');

  return {
    capturedAt: new Date().toISOString(),
    adminEmail: state.admin?.email ?? null,
    appUserCount: state.appUsers.length,
    tableCount: state.tables.length,
    totalRowCount,
    bucketCount: state.buckets.length,
    objectCount: state.objects.length,
    missingStorageFiles,
    functionCount: state.functions.length,
    gatewayRouteCount: state.gatewayRoutes.length,
    apiTokenCount: state.apiTokens.length,
    webhookCount: state.webhooks.length,
    retentionPolicyCount: state.retentionPolicies.length,
    dataDigestSha256,
  };
}

export function verifyDataPreservedAsIs(
  before: DataIntegritySnapshot,
  after: DataIntegritySnapshot
): { ok: boolean; mismatchReason?: string } {
  if (before.dataDigestSha256 !== after.dataDigestSha256) {
    return {
      ok: false,
      mismatchReason: 'Core data SHA-256 digest changed during update',
    };
  }
  if (after.missingStorageFiles > before.missingStorageFiles) {
    return {
      ok: false,
      mismatchReason: 'One or more object storage files became unreachable after update',
    };
  }
  return { ok: true };
}

function appendUpdateHistory(config: UpdateConfig, entry: Omit<UpdateHistoryEntry, 'id' | 'timestamp'>): UpdateHistoryEntry {
  const full: UpdateHistoryEntry = {
    id: `upd_${crypto.randomBytes(5).toString('hex')}`,
    timestamp: new Date().toISOString(),
    ...entry,
  };
  config.history = [full, ...(config.history ?? [])].slice(0, 40);
  return full;
}

export function createPreUpdateAsIsBackup(
  state: WjfState,
  fromVersion: string,
  toVersion: string
): { fileName: string; serverFilePath: string; integrity: DataIntegritySnapshot } {
  saveState(state);
  const integrity = captureDataIntegritySnapshot(state);
  const archive = buildFullBackupArchive(state, {
    prefix: `wjf-pre-update-v${normalizeVersionString(fromVersion)}-to-v${normalizeVersionString(toVersion)}`,
    includeRawDisasterState: true,
  });
  if (!fs.existsSync(archive.serverFilePath) || fs.statSync(archive.serverFilePath).size === 0) {
    throw new Error('Failed to write verified pre-update AS-IS backup archive');
  }
  return {
    fileName: archive.fileName,
    serverFilePath: archive.serverFilePath,
    integrity,
  };
}

function defaultUpdateFetcher(
  url: string,
  options?: { headers?: Record<string, string>; timeoutMs?: number }
) {
  return safeExternalFetch(url, {
    method: 'GET',
    headers: {
      'User-Agent': `WJ_Fikiyubir/${WJF_STUDIO_VERSION}`,
      Accept: 'application/json, text/plain;q=0.9',
      ...(options?.headers ?? {}),
    },
    timeoutMs: options?.timeoutMs ?? 3500,
    maxRedirects: 2,
  });
}

function parseGitHubReleaseNotes(body: string, tag: string): {
  summary: string;
  changes: string[];
} {
  const lines = String(body ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const changes: string[] = [];
  let summary = '';
  for (const line of lines) {
    if (/^[-*]\s+/.test(line)) {
      changes.push(line.replace(/^[-*]\s+/, '').trim());
    } else if (!summary && !line.startsWith('#')) {
      summary = line;
    }
  }
  if (!summary) {
    summary = changes[0] || `Release ${tag} update package for WJ_Fikiyubir.`;
  }
  return { summary, changes: changes.slice(0, 12) };
}

export interface ScanUpdatesResult {
  ok: boolean;
  currentVersion: string;
  currentStage: string;
  latestRelease: UpdateReleaseInfo;
  updateAvailable: boolean;
  releases: UpdateReleaseInfo[];
  checkedAt: string;
  scanSource: 'github' | 'shipped_fallback';
  error: string | null;
  autoUpdated?: ApplyUpdateResult | null;
}

export async function scanForUpdates(
  state: WjfState,
  options: {
    currentVersion?: string;
    currentStage?: string;
    fetcher?: UpdateFetcher;
    allowAutoUpdate?: boolean;
    recordScanHistory?: boolean;
    persistState?: boolean;
  } = {}
): Promise<ScanUpdatesResult> {
  const config = ensureUpdateConfig(state);
  const currentVersion = normalizeVersionString(options.currentVersion || WJF_STUDIO_VERSION);
  const currentStage = options.currentStage || WJF_RELEASE_STAGE;
  const fetcher = options.fetcher ?? defaultUpdateFetcher;
  const nowIso = new Date().toISOString();

  const repoCheck = parseGitHubRepoSlug(config.repoUrl);
  if (!repoCheck.ok) {
    config.lastCheckedAt = nowIso;
    config.lastScanError = repoCheck.error;
    if (options.persistState !== false) saveState(state);
    const localCatalog = getShippedReleases();
    const fallbackLatest = localCatalog[0] ?? {
      version: currentVersion,
      stage: currentStage,
      releasedAt: nowIso.slice(0, 10),
      title: `WJF v${currentVersion}`,
      summary: 'Current installed WJ_Fikiyubir release.',
      changes: [],
      dataPreservation: 'Preserves all data AS IS.',
    };
    return {
      ok: false,
      currentVersion,
      currentStage,
      latestRelease: fallbackLatest,
      updateAvailable: false,
      releases: localCatalog,
      checkedAt: nowIso,
      scanSource: 'shipped_fallback',
      error: repoCheck.error,
    };
  }

  const branch = isValidUpdateBranch(config.branch) ? config.branch : DEFAULT_WJF_BRANCH;
  const encodedBranch = branch.split('/').map(encodeURIComponent).join('/');
  const rawBase = `https://raw.githubusercontent.com/${repoCheck.owner}/${repoCheck.repo}/${encodedBranch}`;
  const apiBase = `https://api.github.com/repos/${repoCheck.owner}/${repoCheck.repo}`;

  const localCatalog = getShippedReleases();
  const discoveredRemote: UpdateReleaseInfo[] = [];
  let hadSuccessfulFetch = false;
  let lastFetchError: string | null = null;

  // 1. Scan raw lib/wjf/releases.json for full update info catalog
  try {
    const res = await fetcher(`${rawBase}/lib/wjf/releases.json`, { timeoutMs: 3500 });
    if (res.status === 200) {
      hadSuccessfulFetch = true;
      const parsed = JSON.parse(res.body) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === 'object' && typeof (item as UpdateReleaseInfo).version === 'string') {
            const rel = item as UpdateReleaseInfo;
            discoveredRemote.push({
              ...rel,
              version: normalizeVersionString(rel.version),
              sourceUrl: `${repoCheck.canonicalUrl}/tree/${branch}`,
            });
          }
        }
      }
    }
  } catch (err) {
    lastFetchError = err instanceof Error ? err.message : 'Unable to fetch release manifest';
  }

  // 2. Scan raw lib/wjf/version.ts for newer branch versions not yet in releases.json
  try {
    const verRes = await fetcher(`${rawBase}/lib/wjf/version.ts`, { timeoutMs: 3500 });
    if (verRes.status === 200) {
      hadSuccessfulFetch = true;
      const parsedVer = extractVersionFromSource(verRes.body);
      if (
        parsedVer &&
        !discoveredRemote.some((r) => r.version === parsedVer.version) &&
        !localCatalog.some((r) => r.version === parsedVer.version)
      ) {
        discoveredRemote.push({
          version: parsedVer.version,
          stage: parsedVer.stage,
          releasedAt: nowIso.slice(0, 10),
          title: `WJF v${parsedVer.version} (${parsedVer.stage})`,
          summary: `Latest release detected on ${repoCheck.owner}/${repoCheck.repo}@${branch}.`,
          changes: ['Includes latest WJF backend, security, and console updates with full data preservation.'],
          dataPreservation: 'Preserves all .wjf-data tables, rows, storage files, functions, users, and tokens AS IS.',
          sourceUrl: `${repoCheck.canonicalUrl}/tree/${branch}`,
        });
      }
    }
  } catch (err) {
    if (!lastFetchError) {
      lastFetchError = err instanceof Error ? err.message : 'Unable to check upstream version.ts';
    }
  }

  // 3. Scan GitHub Releases API (supports v9 / v11 / semver tags + release notes)
  try {
    const ghRes = await fetcher(`${apiBase}/releases?per_page=10`, { timeoutMs: 3500 });
    if (ghRes.status === 200) {
      hadSuccessfulFetch = true;
      const list = JSON.parse(ghRes.body) as Array<{
        tag_name?: string;
        name?: string;
        body?: string;
        prerelease?: boolean;
        draft?: boolean;
        published_at?: string;
        html_url?: string;
      }>;
      if (Array.isArray(list)) {
        for (const gh of list) {
          if (gh.draft || !gh.tag_name) continue;
          const ver = normalizeVersionString(gh.tag_name);
          if (!parseSemver(ver)) continue;
          if (config.channel === 'stable' && gh.prerelease) continue;
          const parsedBody = parseGitHubReleaseNotes(gh.body ?? '', gh.tag_name);
          discoveredRemote.push({
            version: ver,
            stage: gh.prerelease ? 'BETA' : 'STABLE',
            releasedAt: gh.published_at ? gh.published_at.slice(0, 10) : nowIso.slice(0, 10),
            title: (gh.name || `WJ_Fikiyubir v${ver}`).trim(),
            summary: parsedBody.summary,
            changes: parsedBody.changes,
            dataPreservation: 'Preserves all .wjf-data tables, rows, storage files, functions, users, and tokens AS IS.',
            sourceUrl: gh.html_url || repoCheck.canonicalUrl,
          });
        }
      }
    }
  } catch (err) {
    if (!lastFetchError) {
      lastFetchError = err instanceof Error ? err.message : 'Unable to reach GitHub Releases API';
    }
  }

  const mergedCatalog = mergeReleaseCatalog(getShippedReleases(), discoveredRemote);
  const filteredCatalog =
    config.channel === 'stable'
      ? mergedCatalog.filter((r) => !/beta|alpha/i.test(r.stage))
      : mergedCatalog;
  const activeCatalog = filteredCatalog.length > 0 ? filteredCatalog : mergedCatalog;

  const latestRelease =
    activeCatalog[0] ?? {
      version: currentVersion,
      stage: currentStage,
      releasedAt: nowIso.slice(0, 10),
      title: `WJF v${currentVersion}`,
      summary: 'Current installed WJ_Fikiyubir release.',
      changes: [],
      dataPreservation: 'Preserves all data AS IS.',
    };

  const updateAvailable = compareSemver(latestRelease.version, currentVersion) > 0;
  config.lastCheckedAt = nowIso;
  config.lastKnownLatest = latestRelease;
  config.lastScanError = hadSuccessfulFetch ? null : lastFetchError;

  if (options.recordScanHistory !== false) {
    appendUpdateHistory(config, {
      action: 'scan',
      fromVersion: currentVersion,
      toVersion: latestRelease.version,
      status: updateAvailable ? 'update_available' : 'up_to_date',
      verifiedAsIs: true,
      message: hadSuccessfulFetch
        ? updateAvailable
          ? `Found newer version v${latestRelease.version}: ${latestRelease.title}`
          : `Checked ${repoCheck.owner}/${repoCheck.repo}@${branch}: up to date on v${currentVersion}`
        : `Offline/preview scan fallback (using bundled release catalog): ${lastFetchError ?? 'upstream unreachable'}`,
    });
  }

  let autoUpdated: ApplyUpdateResult | null = null;
  if (
    updateAvailable &&
    config.mode === 'automatic' &&
    options.allowAutoUpdate !== false
  ) {
    autoUpdated = await applyWjfUpdate(state, {
      trigger: 'automatic',
      targetRelease: latestRelease,
      currentVersion,
      persistState: false,
    });
  }

  if (options.persistState !== false) {
    saveState(state);
  }

  return {
    ok: hadSuccessfulFetch || mergedCatalog.length > 0,
    currentVersion,
    currentStage,
    latestRelease,
    updateAvailable,
    releases: activeCatalog,
    checkedAt: nowIso,
    scanSource: hadSuccessfulFetch ? 'github' : 'shipped_fallback',
    error: hadSuccessfulFetch ? null : lastFetchError,
    autoUpdated,
  };
}

export interface ApplyUpdateResult {
  ok: boolean;
  status: 'applied' | 'host_action_required' | 'up_to_date' | 'failed';
  fromVersion: string;
  toVersion: string;
  verifiedAsIs: boolean;
  backupFileName: string;
  backupPath: string;
  beforeIntegrity: DataIntegritySnapshot;
  afterIntegrity: DataIntegritySnapshot;
  hostCommand: string;
  message: string;
}

export async function applyWjfUpdate(
  state: WjfState,
  options: {
    trigger: 'manual' | 'automatic';
    targetRelease?: UpdateReleaseInfo;
    currentVersion?: string;
    allowGitInPlace?: boolean;
    persistState?: boolean;
  }
): Promise<ApplyUpdateResult> {
  const config = ensureUpdateConfig(state);
  const fromVersion = normalizeVersionString(options.currentVersion || WJF_STUDIO_VERSION);
  const targetRelease =
    options.targetRelease ??
    config.lastKnownLatest ??
    getShippedReleases()[0];
  const toVersion = normalizeVersionString(targetRelease?.version || fromVersion);
  const repoCheck = parseGitHubRepoSlug(config.repoUrl);
  const branch = isValidUpdateBranch(config.branch) ? config.branch : DEFAULT_WJF_BRANCH;
  const canonicalRepo = repoCheck.ok ? `${repoCheck.canonicalUrl}.git` : `${DEFAULT_WJF_REPO_URL}.git`;
  const hostCommand = `curl -fsSL https://raw.githubusercontent.com/Andijabir/WJ_Fikiyubir/${branch}/public/install.sh | sudo bash -s -- --update --repo ${canonicalRepo} --branch ${branch}`;

  // Step 1: Mandatory AS-IS Pre-Update Snapshot + ZIP Backup BEFORE any changes
  const preBackup = createPreUpdateAsIsBackup(state, fromVersion, toVersion);
  const beforeIntegrity = preBackup.integrity;

  if (compareSemver(toVersion, fromVersion) <= 0 && !options.targetRelease) {
    const afterIntegrity = captureDataIntegritySnapshot(state);
    return {
      ok: true,
      status: 'up_to_date',
      fromVersion,
      toVersion: fromVersion,
      verifiedAsIs: true,
      backupFileName: preBackup.fileName,
      backupPath: preBackup.serverFilePath,
      beforeIntegrity,
      afterIntegrity,
      hostCommand,
      message: `Already running v${fromVersion}. Verified AS-IS snapshot saved to ${preBackup.fileName}.`,
    };
  }

  // Step 2: Check whether an in-place non-destructive git fast-forward is safe & applicable
  const cwd = process.cwd();
  const hasGitDir = fs.existsSync(path.join(cwd, '.git'));
  const allowGitInPlace =
    options.allowGitInPlace ??
    (process.env.WJF_ENABLE_IN_PLACE_GIT_UPDATE === '1');

  let finalStatus: ApplyUpdateResult['status'] = 'host_action_required';
  let resultMessage = `Verified AS-IS backup created (${preBackup.fileName}). Run the safe host updater command to rebuild container code while keeping all data untouched.`;

  if (hasGitDir && allowGitInPlace && repoCheck.ok) {
    const stateFilePath = getStateFilePath();
    const rawStateSnapshot = fs.existsSync(stateFilePath) ? fs.readFileSync(stateFilePath) : null;

    try {
      const statusCheck = await execFileAsync(
        'git',
        ['status', '--porcelain', '--', ':!.wjf-data', ':!.wjf-backups', ':!tsconfig.tsbuildinfo'],
        { cwd, timeout: 5000 }
      );
      if (statusCheck.stdout.trim().length > 0) {
        finalStatus = 'host_action_required';
        resultMessage = `Pre-update AS-IS backup saved (${preBackup.fileName}). Local code checkout has modified files; apply update safely on the host using install.sh --update.`;
      } else {
        await execFileAsync(
          'git',
          ['fetch', '--depth', '1', '--', canonicalRepo, branch],
          { cwd, timeout: 20_000 }
        );
        await execFileAsync('git', ['merge', '--ff-only', 'FETCH_HEAD'], {
          cwd,
          timeout: 15_000,
        });
        finalStatus = 'applied';
        config.lastAppliedVersion = toVersion;
        resultMessage = `Updated source from v${fromVersion} to v${toVersion} via fast-forward with all data preserved AS IS.`;
      }
    } catch (err) {
      // Roll back raw state if anything disturbed it
      if (rawStateSnapshot && (!fs.existsSync(stateFilePath) || fs.readFileSync(stateFilePath).length === 0)) {
        fs.writeFileSync(stateFilePath, rawStateSnapshot);
      }
      finalStatus = 'host_action_required';
      resultMessage = `Pre-update AS-IS backup saved (${preBackup.fileName}). In-place git fast-forward was skipped (${err instanceof Error ? err.message : 'host update required'}); run install.sh --update on the host.`;
    }
  }

  // Step 3: Post-step AS-IS Data Integrity Check
  const postState = getState();
  const afterIntegrity = captureDataIntegritySnapshot(postState);
  const integrityCheck = verifyDataPreservedAsIs(beforeIntegrity, afterIntegrity);
  const verifiedAsIs = integrityCheck.ok;

  if (!verifiedAsIs) {
    // Immediate fail-safe restore notice
    return {
      ok: false,
      status: 'failed',
      fromVersion,
      toVersion,
      verifiedAsIs: false,
      backupFileName: preBackup.fileName,
      backupPath: preBackup.serverFilePath,
      beforeIntegrity,
      afterIntegrity,
      hostCommand,
      message: `Update halted: ${integrityCheck.mismatchReason}. Full AS-IS snapshot preserved at ${preBackup.serverFilePath}.`,
    };
  }

  appendUpdateHistory(config, {
    action: options.trigger === 'automatic' ? 'auto_update' : 'manual_update',
    fromVersion,
    toVersion,
    status: finalStatus,
    verifiedAsIs: true,
    backupPath: preBackup.serverFilePath,
    message: resultMessage,
  });

  if (options.persistState !== false) {
    saveState(state);
    addNotification({
      category: 'system',
      severity: 'info',
      title:
        finalStatus === 'applied'
          ? `WJF Updated to v${toVersion} (AS-IS Verified)`
          : `Pre-Update AS-IS Backup Ready (v${toVersion})`,
      message: resultMessage,
    });
  }

  return {
    ok: true,
    status: finalStatus,
    fromVersion,
    toVersion,
    verifiedAsIs: true,
    backupFileName: preBackup.fileName,
    backupPath: preBackup.serverFilePath,
    beforeIntegrity,
    afterIntegrity,
    hostCommand,
    message: resultMessage,
  };
}

export async function maybeRunBackgroundUpdateCheck(state: WjfState): Promise<void> {
  const config = ensureUpdateConfig(state);
  if (!config.autoCheck) return;

  const lastMs = config.lastCheckedAt ? Date.parse(config.lastCheckedAt) : 0;
  if (lastMs && Date.now() - lastMs < AUTO_CHECK_INTERVAL_MS) {
    return;
  }

  if (!globalForUpdates.__wjfUpdateCheckInFlight) {
    globalForUpdates.__wjfUpdateCheckInFlight = scanForUpdates(state, {
      allowAutoUpdate: config.mode === 'automatic',
      recordScanHistory: true,
      persistState: true,
    }).finally(() => {
      globalForUpdates.__wjfUpdateCheckInFlight = null;
    });
  }

  try {
    await globalForUpdates.__wjfUpdateCheckInFlight;
  } catch {
    // Non-fatal background check failure
  }
}
