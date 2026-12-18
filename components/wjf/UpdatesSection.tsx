'use client';

import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowUpCircle,
  Check,
  Copy,
  Download,
  History,
  RefreshCw,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { copyTextSafely } from '@/lib/wjf/clipboard';
import { WJF_RELEASE_STAGE, WJF_STUDIO_VERSION } from '@/lib/wjf/version';
import type {
  OverviewData,
  UpdateConfig,
  UpdateReleaseInfo,
} from './types';

interface UpdatesSectionProps {
  data: OverviewData;
  authToken: string;
  onRefresh: (silent?: boolean) => Promise<void>;
}

interface DataIntegrityView {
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

interface ApplyResultView {
  ok: boolean;
  status: 'applied' | 'host_action_required' | 'up_to_date' | 'failed';
  fromVersion: string;
  toVersion: string;
  verifiedAsIs: boolean;
  backupFileName: string;
  backupPath: string;
  hostCommand: string;
  message: string;
}

interface UpdatesApiResponse {
  currentVersion: string;
  currentStage: string;
  latestRelease: UpdateReleaseInfo;
  updateAvailable: boolean;
  config: UpdateConfig;
  releases: UpdateReleaseInfo[];
  integrity: DataIntegrityView;
  inPlaceGitSupported: boolean;
  scanResult?: {
    scanSource: 'github' | 'shipped_fallback';
    error: string | null;
    autoUpdated?: ApplyResultView | null;
  } | null;
  applyResult?: ApplyResultView | null;
  backupFileName?: string;
  backupPath?: string;
}

export default function UpdatesSection({
  data,
  authToken,
  onRefresh,
}: UpdatesSectionProps) {
  const [statusData, setStatusData] = useState<UpdatesApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastApplyResult, setLastApplyResult] = useState<ApplyResultView | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const initialConfig = data.updateConfig;
  const [repoInput, setRepoInput] = useState(
    initialConfig?.repoUrl ?? 'https://github.com/Andijabir/WJ_Fikiyubir'
  );
  const [branchInput, setBranchInput] = useState(initialConfig?.branch ?? 'main');
  const [channelInput, setChannelInput] = useState<'stable' | 'beta'>(
    initialConfig?.channel ?? 'beta'
  );
  const [autoCheckInput, setAutoCheckInput] = useState(
    initialConfig?.autoCheck ?? true
  );

  useEffect(() => {
    let cancelled = false;
    async function loadInitial() {
      try {
        const res = await fetch('/api/admin/updates', {
          cache: 'no-store',
          headers: { Authorization: `Bearer ${authToken}` },
        });
        const out = (await res.json().catch(() => null)) as UpdatesApiResponse | null;
        if (cancelled) return;
        if (res.ok && out) {
          setStatusData(out);
          setRepoInput(out.config.repoUrl);
          setBranchInput(out.config.branch);
          setChannelInput(out.config.channel);
          setAutoCheckInput(out.config.autoCheck);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void loadInitial();
    return () => {
      cancelled = true;
    };
  }, [authToken]);

  async function postUpdateAction(body: Record<string, unknown>): Promise<UpdatesApiResponse | null> {
    setError(null);
    const res = await fetch('/api/admin/updates', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify(body),
    });
    const out = (await res.json().catch(() => ({}))) as UpdatesApiResponse & { error?: string };
    if (!res.ok) {
      setError(out.error || `Updates request failed (${res.status})`);
      return null;
    }
    setStatusData(out);
    setRepoInput(out.config.repoUrl);
    setBranchInput(out.config.branch);
    setChannelInput(out.config.channel);
    setAutoCheckInput(out.config.autoCheck);
    await onRefresh(true);
    return out;
  }

  async function handleScan() {
    setScanning(true);
    setNotice(null);
    try {
      const out = await postUpdateAction({ action: 'scan' });
      if (!out) return;
      if (out.scanResult?.autoUpdated) {
        setLastApplyResult(out.scanResult.autoUpdated);
        setNotice(out.scanResult.autoUpdated.message);
      } else if (out.updateAvailable) {
        setNotice(`Newer release detected: v${out.latestRelease.version} (${out.latestRelease.title})`);
      } else if (out.scanResult?.scanSource === 'shipped_fallback') {
        setNotice(
          `Checked bundled catalog (v${out.currentVersion} ${out.currentStage}). Upstream GitHub check reported: ${
            out.scanResult.error ?? 'unreachable'
          }.`
        );
      } else {
        setNotice(`Up to date on v${out.currentVersion} ${out.currentStage}.`);
      }
    } finally {
      setScanning(false);
    }
  }

  async function handleModeChange(mode: 'manual' | 'automatic') {
    setSavingSettings(true);
    setNotice(null);
    try {
      const out = await postUpdateAction({ action: 'update_settings', mode });
      if (out) {
        setNotice(
          mode === 'automatic'
            ? 'Update policy set to Automatic (verifies AS-IS backup before applying).'
            : 'Update policy set to Manual (requires admin click to apply updates).'
        );
      }
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleSaveSettings(e: FormEvent) {
    e.preventDefault();
    setSavingSettings(true);
    setNotice(null);
    try {
      const out = await postUpdateAction({
        action: 'update_settings',
        repoUrl: repoInput,
        branch: branchInput,
        channel: channelInput,
        autoCheck: autoCheckInput,
      });
      if (out) {
        setNotice('Update source and schedule settings saved.');
      }
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleApplyUpdate() {
    setUpdating(true);
    setNotice(null);
    try {
      const out = await postUpdateAction({ action: 'apply_update' });
      if (!out?.applyResult) return;
      setLastApplyResult(out.applyResult);
      setNotice(out.applyResult.message);
    } finally {
      setUpdating(false);
    }
  }

  async function handleCreateBackup() {
    setBackingUp(true);
    setNotice(null);
    try {
      const out = await postUpdateAction({ action: 'create_backup' });
      if (out?.backupFileName) {
        setNotice(`Verified AS-IS snapshot saved on server: ${out.backupFileName}`);
      }
    } finally {
      setBackingUp(false);
    }
  }

  async function handleDownloadBackupZip() {
    setError(null);
    setBackingUp(true);
    try {
      const res = await fetch('/api/admin/updates', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ action: 'download_backup' }),
      });
      if (!res.ok) {
        setError('Failed to generate AS-IS backup archive');
        return;
      }
      const disposition = res.headers.get('Content-Disposition') ?? '';
      const nameMatch = disposition.match(/filename="([^"]+)"/);
      const fileName = nameMatch?.[1] || 'wjf-as-is-snapshot.zip';
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch {
      setError('Network error downloading AS-IS snapshot archive');
    } finally {
      setBackingUp(false);
    }
  }

  const currentVersion = statusData?.currentVersion ?? WJF_STUDIO_VERSION;
  const currentStage = statusData?.currentStage ?? WJF_RELEASE_STAGE;
  const config = statusData?.config ?? data.updateConfig;
  const releases = statusData?.releases ?? [];
  const latestRelease = statusData?.latestRelease;
  const updateAvailable = statusData?.updateAvailable ?? false;
  const integrity = statusData?.integrity;

  if (loading && !statusData) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8 text-sm text-slate-500">
        Loading WJ_Fikiyubir version scanner &amp; update catalog...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Version & Scanner Summary */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <ArrowUpCircle className="w-4 h-4 text-teal-700" aria-hidden="true" />
              <h2 className="font-display text-base font-semibold text-slate-900">
                WJF Version &amp; Update Scanner
              </h2>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Scan upstream releases, inspect what every update changes, and upgrade with verified AS-IS data preservation.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={scanning || updating}
              onClick={() => void handleScan()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 rounded-md whitespace-nowrap"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              {scanning ? 'Scanning...' : 'Scan for Updates'}
            </button>
            <button
              type="button"
              disabled={updating || scanning}
              onClick={() => void handleApplyUpdate()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-md whitespace-nowrap"
            >
              <ArrowUpCircle className="w-3.5 h-3.5 text-teal-700" aria-hidden="true" />
              {updating
                ? 'Preparing AS-IS Update...'
                : updateAvailable && latestRelease
                ? `Update Now to v${latestRelease.version}`
                : 'Prepare AS-IS Update / Re-verify'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="border border-slate-200 rounded-md p-3">
            <div className="text-slate-500">Installed Version</div>
            <div
              data-testid="wjf-updates-current-version"
              className="mt-1 font-mono text-sm font-bold text-slate-900"
            >
              v{currentVersion} {currentStage}
            </div>
          </div>

          <div className="border border-slate-200 rounded-md p-3">
            <div className="text-slate-500">Latest Scanned Release</div>
            <div
              data-testid="wjf-updates-latest-version"
              className={`mt-1 font-mono text-sm font-bold ${
                updateAvailable ? 'text-amber-700' : 'text-teal-800'
              }`}
            >
              {latestRelease
                ? `v${latestRelease.version} ${latestRelease.stage}`
                : `v${currentVersion}`}
            </div>
          </div>

          <div className="border border-slate-200 rounded-md p-3">
            <div className="text-slate-500">Update Policy</div>
            <div className="mt-1 font-mono text-sm font-bold text-slate-900 capitalize">
              {config?.mode ?? 'manual'} Updates
            </div>
          </div>

          <div className="border border-slate-200 rounded-md p-3">
            <div className="text-slate-500">Last Scanned</div>
            <div className="mt-1 font-mono text-xs font-medium text-slate-800">
              {config?.lastCheckedAt
                ? new Date(config.lastCheckedAt).toLocaleString()
                : 'Not scanned yet'}
            </div>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="text-xs text-red-800 bg-red-50 border border-red-200 px-3 py-2 rounded-md"
          >
            {error}
          </div>
        )}

        {notice && (
          <div
            role="status"
            className="text-xs text-teal-900 bg-teal-50 border border-teal-200 px-3 py-2 rounded-md"
          >
            {notice}
          </div>
        )}

        {updateAvailable && latestRelease && (
          <div className="border border-amber-300 bg-amber-50 rounded-md p-4 space-y-2 text-xs text-amber-950">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-display font-semibold text-sm flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-amber-700" aria-hidden="true" />
                Update Available: v{latestRelease.version} — {latestRelease.title}
              </div>
              <span className="font-mono text-[11px]">
                Current: v{currentVersion} -&gt; Latest: v{latestRelease.version}
              </span>
            </div>
            <p className="text-amber-900">{latestRelease.summary}</p>
            <p className="text-[11px] font-medium text-amber-950">
              Data Guarantee: {latestRelease.dataPreservation}
            </p>
          </div>
        )}

        {lastApplyResult && (
          <div className="border border-slate-200 bg-slate-50 rounded-md p-4 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-slate-900">
                {lastApplyResult.status === 'applied'
                  ? `Updated v${lastApplyResult.fromVersion} -> v${lastApplyResult.toVersion}`
                  : `Pre-Update AS-IS Backup Ready (v${lastApplyResult.fromVersion} -> v${lastApplyResult.toVersion})`}
              </span>
              <span className="font-mono text-teal-800 font-semibold">
                {lastApplyResult.verifiedAsIs ? 'Data Verified AS IS' : 'Verification Failed'}
              </span>
            </div>
            <div className="text-slate-600">
              Snapshot saved at:{' '}
              <span className="font-mono text-slate-900 break-all">{lastApplyResult.backupPath}</span>
            </div>
            {lastApplyResult.status === 'host_action_required' && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 font-medium text-slate-700">
                    <Terminal className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                    Host Safe-Update Command (preserves Docker volumes &amp; .env AS IS)
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      copyTextSafely(lastApplyResult.hostCommand);
                      setCopiedCmd(true);
                      setTimeout(() => setCopiedCmd(false), 1800);
                    }}
                    className="inline-flex items-center gap-1 text-teal-700 hover:text-teal-800 font-medium"
                  >
                    {copiedCmd ? (
                      <>
                        <Check className="w-3.5 h-3.5" aria-hidden="true" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        Copy Command
                      </>
                    )}
                  </button>
                </div>
                <pre className="bg-slate-900 text-slate-100 font-mono text-[11px] p-2.5 rounded overflow-x-auto">
                  {lastApplyResult.hostCommand}
                </pre>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Mode Selection & Data Integrity Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 lg:items-start">
        {/* Manual vs Automatic Policy */}
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Update Mode &amp; Source Configuration
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {(
              [
                {
                  id: 'manual',
                  label: 'Manual Updates',
                  desc: 'Scan and inspect Update Info first. Updates apply only when you trigger them.',
                },
                {
                  id: 'automatic',
                  label: 'Automatic Updates',
                  desc: 'Automatically create a verified AS-IS backup and apply newer versions on scan.',
                },
              ] as const
            ).map((opt) => {
              const active = (config?.mode ?? 'manual') === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={savingSettings}
                  aria-pressed={active}
                  onClick={() => void handleModeChange(opt.id)}
                  className={`text-left p-3.5 rounded-lg border transition-colors ${
                    active
                      ? 'border-teal-700 bg-teal-50/60'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-display text-sm font-semibold text-slate-900">
                      {opt.label}
                    </span>
                    <span
                      className={`text-[11px] font-medium ${
                        active ? 'text-teal-700' : 'text-slate-400'
                      }`}
                    >
                      {active ? 'Active' : 'Select'}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-600 leading-relaxed">{opt.desc}</p>
                </button>
              );
            })}
          </div>

          <form onSubmit={handleSaveSettings} className="space-y-3 pt-2 border-t border-slate-200">
            <label className="flex items-center justify-between gap-3 text-xs cursor-pointer">
              <div>
                <span className="font-medium text-slate-900 block">
                  Background Version Scanning (Every 6h)
                </span>
                <span className="text-slate-500">
                  Checks upstream releases while leaving existing data untouched.
                </span>
              </div>
              <input
                type="checkbox"
                checked={autoCheckInput}
                onChange={(e) => setAutoCheckInput(e.target.checked)}
                className="accent-teal-700"
              />
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="sm:col-span-2">
                <label
                  htmlFor="wjf-update-repo"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  GitHub Repository URL
                </label>
                <input
                  id="wjf-update-repo"
                  type="url"
                  value={repoInput}
                  onChange={(e) => setRepoInput(e.target.value)}
                  className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label
                  htmlFor="wjf-update-branch"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Branch / Tag
                </label>
                <input
                  id="wjf-update-branch"
                  type="text"
                  value={branchInput}
                  onChange={(e) => setBranchInput(e.target.value)}
                  className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs">
                <label htmlFor="wjf-update-channel" className="font-medium text-slate-700">
                  Release Channel:
                </label>
                <select
                  id="wjf-update-channel"
                  value={channelInput}
                  onChange={(e) => setChannelInput(e.target.value === 'stable' ? 'stable' : 'beta')}
                  className="px-2.5 py-1 text-xs border border-slate-300 rounded-md bg-white"
                >
                  <option value="beta">Beta &amp; Stable</option>
                  <option value="stable">Stable Only</option>
                </select>
              </div>

              <button
                type="submit"
                disabled={savingSettings}
                className="px-3.5 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 rounded-md whitespace-nowrap"
              >
                {savingSettings ? 'Saving...' : 'Save Update Settings'}
              </button>
            </div>
          </form>
        </div>

        {/* AS-IS Zero-Data-Loss Integrity Guard */}
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-teal-700" aria-hidden="true" />
                <h2 className="font-display text-base font-semibold text-slate-900">
                  AS-IS Data Preservation Guarantee
                </h2>
              </div>
              <p className="text-xs text-slate-500 mt-1">
                Every update snapshots raw state, SQL exports, API tokens, users, and storage objects outside the source directory and verifies an identical data digest before and after updating.
              </p>
            </div>
          </div>

          {integrity && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
              <div className="border border-slate-200 rounded-md px-3 py-2">
                <div className="text-slate-500">Tables / Rows</div>
                <div className="font-mono font-semibold text-slate-900 mt-0.5 tabular-nums">
                  {integrity.tableCount} / {integrity.totalRowCount}
                </div>
              </div>
              <div className="border border-slate-200 rounded-md px-3 py-2">
                <div className="text-slate-500">Storage Objects</div>
                <div className="font-mono font-semibold text-slate-900 mt-0.5 tabular-nums">
                  {integrity.objectCount} ({integrity.missingStorageFiles} missing)
                </div>
              </div>
              <div className="border border-slate-200 rounded-md px-3 py-2">
                <div className="text-slate-500">Functions / Routes</div>
                <div className="font-mono font-semibold text-slate-900 mt-0.5 tabular-nums">
                  {integrity.functionCount} / {integrity.gatewayRouteCount}
                </div>
              </div>
              <div className="border border-slate-200 rounded-md px-3 py-2">
                <div className="text-slate-500">Users / Tokens</div>
                <div className="font-mono font-semibold text-slate-900 mt-0.5 tabular-nums">
                  {integrity.appUserCount} / {integrity.apiTokenCount}
                </div>
              </div>
            </div>
          )}

          {integrity && (
            <div className="text-[11px] font-mono text-slate-500 bg-slate-50 border border-slate-200 rounded-md px-3 py-2 break-all">
              Data SHA-256 Guard: {integrity.dataDigestSha256}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={backingUp}
              onClick={() => void handleCreateBackup()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-teal-700" aria-hidden="true" />
              Create Server AS-IS Snapshot
            </button>
            <button
              type="button"
              disabled={backingUp}
              onClick={() => void handleDownloadBackupZip()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-slate-600" aria-hidden="true" />
              Download AS-IS Backup ZIP
            </button>
          </div>
        </div>
      </div>

      {/* Update Info / Release Changelog */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900">
            Update Info &amp; Release Notes
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Detailed summary of what each WJ_Fikiyubir release is for and how data is preserved.
          </p>
        </div>

        <div className="space-y-3">
          {releases.map((rel) => {
            const isCurrent = rel.version === currentVersion;
            const isNewer = Boolean(updateAvailable && latestRelease?.version === rel.version);
            return (
              <div
                key={rel.version}
                data-testid={`wjf-release-card-${rel.version}`}
                className={`border rounded-lg p-4 space-y-2 ${
                  isNewer
                    ? 'border-amber-300 bg-amber-50/40'
                    : isCurrent
                    ? 'border-teal-300 bg-teal-50/30'
                    : 'border-slate-200 bg-white'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-bold text-slate-900">
                      v{rel.version} {rel.stage}
                    </span>
                    <span className="font-display text-sm font-semibold text-slate-800">
                      {rel.title}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs font-mono tabular-nums">
                    {rel.releasedAt && <span className="text-slate-500">{rel.releasedAt}</span>}
                    {rel.releasedAt && (isNewer || isCurrent) && (
                      <span className="text-slate-300" aria-hidden="true">
                        ·
                      </span>
                    )}
                    {isNewer && (
                      <span className="text-amber-800 font-semibold">
                        Update Available
                      </span>
                    )}
                    {isCurrent && (
                      <span className="text-teal-800 font-semibold">
                        Installed
                      </span>
                    )}
                  </div>
                </div>

                <p className="text-xs text-slate-700 leading-relaxed">{rel.summary}</p>

                {rel.changes.length > 0 && (
                  <ul className="list-disc pl-5 space-y-1 text-xs text-slate-600">
                    {rel.changes.map((chg, idx) => (
                      <li key={idx}>{chg}</li>
                    ))}
                  </ul>
                )}

                <div className="text-[11px] text-teal-800 font-medium">
                  AS-IS Guarantee: {rel.dataPreservation}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Update History Log */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
        <div className="flex items-center gap-2">
          <History className="w-4 h-4 text-slate-600" aria-hidden="true" />
          <h2 className="font-display text-base font-semibold text-slate-900">
            Update &amp; Snapshot Activity Log
          </h2>
        </div>

        {!config?.history || config.history.length === 0 ? (
          <div className="text-xs text-slate-500 py-2">
            No update scans or snapshots logged yet. Click <strong>Scan for Updates</strong> above to check upstream releases.
          </div>
        ) : (
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
            {config.history.map((item) => (
              <div
                key={item.id}
                className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="space-y-0.5">
                  <div className="font-medium text-slate-900">
                    <span className="font-mono uppercase text-[11px] text-slate-500 mr-2">
                      [{item.action}]
                    </span>
                    {item.message}
                  </div>
                  <div className="text-[11px] font-mono text-slate-500">
                    v{item.fromVersion} -&gt; v{item.toVersion} ·{' '}
                    {new Date(item.timestamp).toLocaleString()}
                    {item.backupPath ? ` · Backup: ${item.backupPath}` : ''}
                  </div>
                </div>
                <span
                  className={`font-mono text-[11px] font-semibold ${
                    item.verifiedAsIs ? 'text-teal-700' : 'text-red-700'
                  }`}
                >
                  {item.verifiedAsIs ? 'AS-IS Verified' : 'Check Needed'}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
