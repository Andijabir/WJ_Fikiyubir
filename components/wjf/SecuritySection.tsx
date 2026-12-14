'use client';

import { useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  FileText,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  WJF_AUDIT_NOTICE,
  WJF_BETA_WARNING,
  WJF_LICENSE_NAME,
  WJF_LICENSE_TEXT,
  WJF_SECURITY_CONTACT,
  WJF_SECURITY_RESPONSE_SLA,
} from '@/lib/wjf/license';
import { WJF_VERSION_LABEL } from '@/lib/wjf/version';
import type { OverviewData } from './types';

interface SecuritySectionProps {
  data: OverviewData;
  authToken: string;
  onRefresh: () => Promise<void>;
  onWiped: (serverBackupPath?: string) => Promise<void>;
  onWipeStateChange?: (wiping: boolean) => void;
}

type UninstallStage =
  | 'idle'
  | 'enter_seed_1'
  | 'choose_ending'
  | 'enter_seed_2'
  | 'final_waiver';

export default function SecuritySection({
  data,
  authToken,
  onRefresh,
  onWiped,
  onWipeStateChange,
}: SecuritySectionProps) {
  // MFA / TOTP State
  const [pendingMfa, setPendingMfa] = useState<{
    secret: string;
    otpauthUri: string;
  } | null>(null);
  const [mfaVerifyCode, setMfaVerifyCode] = useState('');
  const [disableInput, setDisableInput] = useState('');
  const [showDisableForm, setShowDisableForm] = useState(false);
  const [mfaBusy, setMfaBusy] = useState(false);
  const [mfaError, setMfaError] = useState<string | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);

  // Uninstall / Wipe State
  const [stage, setStage] = useState<UninstallStage>('idle');
  const [seedInput1, setSeedInput1] = useState('');
  const [seedInput2, setSeedInput2] = useState('');
  const [uninstallToken, setUninstallToken] = useState<string | null>(null);
  const [serverBackupDir, setServerBackupDir] = useState<string>('');
  const [chosenEnding, setChosenEnding] = useState<'backup' | 'wipe_clean' | null>(null);
  const [waiverCheck1, setWaiverCheck1] = useState(false);
  const [waiverCheck2, setWaiverCheck2] = useState(false);
  const [waiverCheck3, setWaiverCheck3] = useState(false);
  const [uninstallBusy, setUninstallBusy] = useState(false);
  const [uninstallError, setUninstallError] = useState<string | null>(null);

  async function handleStartMfaSetup() {
    setMfaError(null);
    setMfaBusy(true);
    try {
      const res = await fetch('/api/admin/security', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ action: 'init_mfa' }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMfaError(out.error || 'Failed to initialize TOTP');
        return;
      }
      setPendingMfa({ secret: out.secret, otpauthUri: out.otpauthUri });
      setMfaVerifyCode('');
    } catch {
      setMfaError('Network error initializing TOTP authenticator.');
    } finally {
      setMfaBusy(false);
    }
  }

  async function handleEnableMfa(e: FormEvent) {
    e.preventDefault();
    if (!pendingMfa) return;
    setMfaError(null);
    setMfaBusy(true);
    try {
      const res = await fetch('/api/admin/security', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          action: 'enable_mfa',
          secret: pendingMfa.secret,
          code: mfaVerifyCode,
        }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMfaError(out.error || 'Failed to enable MFA');
        return;
      }
      setPendingMfa(null);
      setMfaVerifyCode('');
      await onRefresh();
    } catch {
      setMfaError('Network error verifying TOTP code.');
    } finally {
      setMfaBusy(false);
    }
  }

  async function handleDisableMfa(e: FormEvent) {
    e.preventDefault();
    setMfaError(null);
    setMfaBusy(true);
    try {
      const trimmed = disableInput.trim();
      const payload = /^\d{6}$/.test(trimmed)
        ? { action: 'disable_mfa', code: trimmed }
        : { action: 'disable_mfa', password: disableInput };

      const res = await fetch('/api/admin/security', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify(payload),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMfaError(out.error || 'Failed to disable MFA');
        return;
      }
      setShowDisableForm(false);
      setDisableInput('');
      await onRefresh();
    } catch {
      setMfaError('Network error disabling MFA.');
    } finally {
      setMfaBusy(false);
    }
  }

  function resetUninstallWizard() {
    setStage('idle');
    setSeedInput1('');
    setSeedInput2('');
    setUninstallToken(null);
    setServerBackupDir('');
    setChosenEnding(null);
    setWaiverCheck1(false);
    setWaiverCheck2(false);
    setWaiverCheck3(false);
    setUninstallError(null);
  }

  async function handleVerifyFirstSeed(e: FormEvent) {
    e.preventDefault();
    setUninstallError(null);
    setUninstallBusy(true);
    try {
      const res = await fetch('/api/admin/uninstall', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          action: 'verify_seed',
          seed: seedInput1,
        }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) {
        setUninstallError(out.error || 'Invalid 8-word deletion seed');
        return;
      }
      setUninstallToken(out.uninstallToken);
      setServerBackupDir(out.serverBackupDir || '');
      setStage('choose_ending');
    } catch {
      setUninstallError('Network error verifying deletion seed.');
    } finally {
      setUninstallBusy(false);
    }
  }

  async function handleVerifySecondSeed(e: FormEvent) {
    e.preventDefault();
    if (!uninstallToken) return;
    setUninstallError(null);
    setUninstallBusy(true);
    try {
      const res = await fetch('/api/admin/uninstall', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          action: 'verify_second_seed',
          uninstallToken,
          seed: seedInput2,
        }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) {
        setUninstallError(out.error || 'Second deletion seed verification failed');
        return;
      }
      setUninstallToken(out.uninstallToken);
      setStage('final_waiver');
    } catch {
      setUninstallError('Network error verifying second deletion seed.');
    } finally {
      setUninstallBusy(false);
    }
  }

  async function handleConfirmFinalDeletion() {
    if (!uninstallToken || !chosenEnding) return;
    if (!waiverCheck1 || !waiverCheck2 || !waiverCheck3) {
      setUninstallError('All three waiver confirmations must be accepted before proceeding.');
      return;
    }

    setUninstallError(null);
    setUninstallBusy(true);
    onWipeStateChange?.(true);
    try {
      let savedServerBackupPath: string | undefined;

      if (chosenEnding === 'backup') {
        const dlRes = await fetch('/api/admin/uninstall', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({
            action: 'backup_and_download',
            uninstallToken,
            waiverAccepted: true,
          }),
        });

        if (!dlRes.ok) {
          const errJson = await dlRes.json().catch(() => ({}));
          setUninstallError(errJson.error || 'Backup archive creation failed');
          onWipeStateChange?.(false);
          return;
        }

        savedServerBackupPath =
          dlRes.headers.get('X-Wjf-Server-Backup-Path') ?? undefined;
        const disposition = dlRes.headers.get('Content-Disposition') ?? '';
        const nameMatch = disposition.match(/filename="([^"]+)"/);
        const fileName = nameMatch?.[1] || 'wjf-full-backup.zip';

        const blob = await dlRes.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = fileName;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
      }

      const wipeRes = await fetch('/api/admin/uninstall', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          action: 'execute_wipe',
          uninstallToken,
          waiverAccepted: true,
          mode: chosenEnding === 'backup' ? 'backup_completed' : 'wipe_clean',
        }),
      });
      const wipeOut = await wipeRes.json().catch(() => ({}));
      if (!wipeRes.ok) {
        setUninstallError(wipeOut.error || 'Failed to complete WJF wipe');
        onWipeStateChange?.(false);
        return;
      }

      await onWiped(savedServerBackupPath);
    } catch {
      setUninstallError('Network error while completing WJF deletion.');
      onWipeStateChange?.(false);
    } finally {
      setUninstallBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Admin MFA (TOTP) */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-teal-700" aria-hidden="true" />
              <h2 className="font-display text-base font-semibold text-slate-900">
                Admin Two-Factor Authentication (TOTP MFA)
              </h2>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Require a time-based 6-digit authenticator code whenever signing into the WJF Admin Console.
            </p>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 text-xs font-mono font-medium ${
              data.admin.mfaEnabled ? 'text-teal-800' : 'text-slate-500'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                data.admin.mfaEnabled ? 'bg-teal-600' : 'bg-slate-400'
              }`}
              aria-hidden="true"
            />
            {data.admin.mfaEnabled ? 'MFA Active' : 'MFA Disabled'}
          </span>
        </div>

        {mfaError && (
          <div
            role="alert"
            className="text-xs text-red-700 bg-red-50 border border-red-200 px-3 py-2 rounded-md"
          >
            {mfaError}
          </div>
        )}

        {!data.admin.mfaEnabled && !pendingMfa && (
          <button
            type="button"
            disabled={mfaBusy}
            onClick={handleStartMfaSetup}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap"
          >
            <Lock className="w-3.5 h-3.5" aria-hidden="true" />
            {mfaBusy ? 'Generating Secret...' : 'Setup TOTP Authenticator'}
          </button>
        )}

        {pendingMfa && (
          <form
            onSubmit={handleEnableMfa}
            className="border border-slate-200 bg-slate-50 rounded-lg p-4 space-y-3"
          >
            <div className="text-xs text-slate-700">
              Add this Base32 key to Google Authenticator, 1Password, or Bitwarden, then verify with the 6-digit code.
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <code className="text-sm font-mono font-bold bg-white border border-slate-300 px-3 py-1.5 rounded-md text-slate-900">
                {pendingMfa.secret}
              </code>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(pendingMfa.secret);
                  setCopiedSecret(true);
                  setTimeout(() => setCopiedSecret(false), 1800);
                }}
                className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-800"
              >
                {copiedSecret ? (
                  <>
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    Copy Secret
                  </>
                )}
              </button>
            </div>
            <div className="text-[11px] font-mono text-slate-500 break-all">
              {pendingMfa.otpauthUri}
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                required
                aria-label="Verify 6-digit TOTP code"
                value={mfaVerifyCode}
                onChange={(e) => setMfaVerifyCode(e.target.value.replace(/\D/g, ''))}
                placeholder="123456"
                className="w-36 px-3 py-1.5 text-sm font-mono border border-slate-300 rounded-md bg-white"
              />
              <button
                type="submit"
                disabled={mfaBusy}
                className="px-4 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap"
              >
                {mfaBusy ? 'Verifying...' : 'Verify & Enable MFA'}
              </button>
              <button
                type="button"
                onClick={() => setPendingMfa(null)}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {data.admin.mfaEnabled && !showDisableForm && (
          <button
            type="button"
            onClick={() => setShowDisableForm(true)}
            className="px-3.5 py-1.5 text-xs font-medium text-red-700 border border-red-200 hover:bg-red-50 rounded-md"
          >
            Disable MFA
          </button>
        )}

        {data.admin.mfaEnabled && showDisableForm && (
          <form onSubmit={handleDisableMfa} className="flex flex-wrap items-center gap-2">
            <input
              type="password"
              required
              aria-label="Current password or 6-digit TOTP code"
              value={disableInput}
              onChange={(e) => setDisableInput(e.target.value)}
              placeholder="Enter 6-digit code or admin password"
              className="w-64 px-3 py-1.5 text-xs border border-slate-300 rounded-md"
            />
            <button
              type="submit"
              disabled={mfaBusy}
              className="px-3.5 py-1.5 text-xs font-medium text-white bg-red-700 hover:bg-red-800 rounded-md"
            >
              Confirm Disable MFA
            </button>
            <button
              type="button"
              onClick={() => {
                setShowDisableForm(false);
                setDisableInput('');
              }}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md"
            >
              Cancel
            </button>
          </form>
        )}
      </div>

      {/* Security Enforcement Summary */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Active Security Hardening Policies
          </h2>
          <span className="font-mono text-[11px] text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-sm">
            {WJF_VERSION_LABEL} · Unaudited
          </span>
        </div>
        <div className="border border-amber-200 bg-amber-50/70 rounded-md px-3.5 py-2.5 text-xs text-amber-950 space-y-1">
          <div className="font-semibold">{WJF_AUDIT_NOTICE}</div>
          <div className="text-amber-900">{WJF_BETA_WARNING}</div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div className="border border-slate-200 rounded-md p-3">
            <div className="font-semibold text-slate-900">Revocable Sessions &amp; Rate Limiting</div>
            <div className="text-slate-500 mt-1">
              HMAC admin cookies enforce <span className="font-mono">HttpOnly</span> + <span className="font-mono">Secure</span> on HTTPS and server-side <span className="font-mono">jti</span>/<span className="font-mono">sessionVersion</span> revocation, plus sliding-window rate limits across Admin, Auth, Data, Uploads, and MCP.
            </div>
          </div>
          <div className="border border-slate-200 rounded-md p-3">
            <div className="font-semibold text-slate-900">Row-Level Security (RLS)</div>
            <div className="text-slate-500 mt-1">
              Configured per table in Database ({data.tables.filter((t) => t.rls?.enabled).length}/{data.tables.length} tables enforced on public API keys).
            </div>
          </div>
          <div className="border border-slate-200 rounded-md p-3">
            <div className="font-semibold text-slate-900">SQL Lexer &amp; Structured CRUD</div>
            <div className="text-slate-500 mt-1">
              Public Data API uses structured JSON CRUD (no raw SQL). Admin/MCP SQL runs a quote-aware lexer + statement allowlist blocking comments, dollar-quoting, stacked queries, and <span className="font-mono">pg_*</span> / <span className="font-mono">lo_*</span> calls.
            </div>
          </div>
          <div className="border border-slate-200 rounded-md p-3">
            <div className="font-semibold text-slate-900">Subprocess Edge Isolation &amp; Egress Lock</div>
            <div className="text-slate-500 mt-1">
              Edge functions run in ephemeral <span className="font-mono">--permission</span> child processes (empty env, 64 MB heap, outbound TCP/HTTP/WebSocket/<span className="font-mono">fetch</span> egress blocked, <span className="font-mono">SIGKILL</span> timeout); uploads strip SVG scripts and enforce <span className="font-mono">nosniff</span> + sandbox CSP headers.
            </div>
          </div>
        </div>
      </div>

      {/* License & Vulnerability Reporting */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FileText className="w-4 h-4 text-teal-700" aria-hidden="true" />
            <h2 className="font-display text-base font-semibold text-slate-900">
              License &amp; Vulnerability Reporting ({WJF_LICENSE_NAME})
            </h2>
          </div>
          <span className="text-xs font-mono text-slate-500">{WJF_VERSION_LABEL}</span>
        </div>
        <p className="text-xs text-slate-600">
          Report security vulnerabilities to{' '}
          <span className="font-mono font-semibold text-slate-900">{WJF_SECURITY_CONTACT}</span>{' '}
          ({WJF_SECURITY_RESPONSE_SLA}). Use of this software is subject to the{' '}
          {WJF_LICENSE_NAME} below, including indefinite beta status and no liability for data loss
          or security breaches to the maximum extent permitted by applicable law.
        </p>
        <pre className="text-[11px] font-mono leading-relaxed whitespace-pre-wrap bg-slate-50 border border-slate-200 rounded-md p-4 text-slate-700 max-h-64 overflow-y-auto">
          {WJF_LICENSE_TEXT}
        </pre>
      </div>

      {/* Uninstall / Delete WJF Danger Zone */}
      <div className="bg-white border border-red-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-red-800">
              <ShieldAlert className="w-4 h-4" aria-hidden="true" />
              <h2 className="font-display text-base font-semibold">
                Uninstall &amp; Delete WJF Instance
              </h2>
            </div>
            <p className="text-xs text-slate-600 mt-1">
              Requires your one-time 8-word Deletion Seed. You may download a full ZIP backup (with a duplicate saved on the serving host) before wiping, or wipe clean with double-seed confirmation.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-500">
            {data.admin.hasDeletionSeed ? '8-Word Seed Active' : 'Seed Not Set'}
          </span>
        </div>

        {uninstallError && (
          <div
            role="alert"
            className="text-xs text-red-800 bg-red-50 border border-red-200 px-3 py-2 rounded-md"
          >
            {uninstallError}
          </div>
        )}

        {stage === 'idle' && (
          <button
            type="button"
            onClick={() => {
              setUninstallError(null);
              setStage('enter_seed_1');
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-red-700 hover:bg-red-800 rounded-md whitespace-nowrap"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            Uninstall WJF
          </button>
        )}

        {stage === 'enter_seed_1' && (
          <form
            onSubmit={handleVerifyFirstSeed}
            className="border border-red-200 bg-red-50/40 rounded-lg p-4 space-y-3"
          >
            <div className="text-xs font-semibold text-slate-900">
              Step 1 of 3 — Confirm 8-Word Deletion Seed
            </div>
            <input
              type="text"
              required
              aria-label="Enter your 8-word deletion seed"
              value={seedInput1}
              onChange={(e) => setSeedInput1(e.target.value)}
              placeholder="word1 word2 word3 word4 word5 word6 word7 word8"
              className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md bg-white"
            />
            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={uninstallBusy}
                className="px-4 py-1.5 text-xs font-medium text-white bg-red-700 hover:bg-red-800 rounded-md"
              >
                {uninstallBusy ? 'Verifying...' : 'Verify Deletion Seed'}
              </button>
              <button
                type="button"
                onClick={resetUninstallWizard}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {stage === 'choose_ending' && (
          <div className="border border-slate-200 bg-slate-50 rounded-lg p-4 space-y-4">
            <div>
              <div className="text-xs font-semibold text-slate-900">
                Step 2 of 3 — Choose How to Complete Deletion
              </div>
              <div className="text-xs text-slate-600 mt-0.5">
                Server duplicate directory: <span className="font-mono font-semibold text-slate-800">{serverBackupDir}</span>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => {
                  setChosenEnding('backup');
                  setUninstallError(null);
                  setStage('final_waiver');
                }}
                className="text-left p-4 bg-white border border-slate-300 hover:border-teal-700 rounded-lg space-y-1.5"
              >
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                  <Download className="w-4 h-4 text-teal-700" aria-hidden="true" />
                  Download Full Backup ZIP &amp; Wipe
                </div>
                <p className="text-xs text-slate-600">
                  Downloads a complete ZIP archive (SQL + JSON + all storage objects) to your machine AND saves a duplicate inside <span className="font-mono">{serverBackupDir}</span>, then wipes WJF completely after download finishes.
                </p>
              </button>

              <button
                type="button"
                onClick={() => {
                  setChosenEnding('wipe_clean');
                  setUninstallError(null);
                  setStage('enter_seed_2');
                }}
                className="text-left p-4 bg-white border border-red-300 hover:border-red-600 rounded-lg space-y-1.5"
              >
                <div className="flex items-center gap-2 text-sm font-semibold text-red-800">
                  <Trash2 className="w-4 h-4 text-red-700" aria-hidden="true" />
                  Wipe Clean Immediately (No Backup)
                </div>
                <p className="text-xs text-slate-600">
                  Skips backup export and permanently deletes every table, user, file, token, and function. Requires entering your 8-word Deletion Seed a second time.
                </p>
              </button>
            </div>

            <button
              type="button"
              onClick={resetUninstallWizard}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
            >
              Cancel
            </button>
          </div>
        )}

        {stage === 'enter_seed_2' && (
          <form
            onSubmit={handleVerifySecondSeed}
            className="border border-red-200 bg-red-50/40 rounded-lg p-4 space-y-3"
          >
            <div className="text-xs font-semibold text-red-900">
              Second Deletion Seed Confirmation Required for Immediate Wipe Clean
            </div>
            <input
              type="text"
              required
              aria-label="Re-enter your 8-word deletion seed"
              value={seedInput2}
              onChange={(e) => setSeedInput2(e.target.value)}
              placeholder="Re-enter the exact 8-word deletion seed"
              className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md bg-white"
            />
            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={uninstallBusy}
                className="px-4 py-1.5 text-xs font-medium text-white bg-red-700 hover:bg-red-800 rounded-md"
              >
                {uninstallBusy ? 'Verifying...' : 'Proceed to Final Waiver'}
              </button>
              <button
                type="button"
                onClick={resetUninstallWizard}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {stage === 'final_waiver' && (
          <div
            role="alertdialog"
            aria-labelledby="wjf-waiver-title"
            className="border border-red-300 bg-red-50 rounded-lg p-4 space-y-3"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <h3 id="wjf-waiver-title" className="font-display text-sm font-bold text-red-950">
                  Final Gate — Deletion Responsibility Waiver
                </h3>
                <p className="text-xs text-red-900 mt-0.5">
                  {chosenEnding === 'backup'
                    ? `Your full ZIP archive will download to your machine and duplicate to ${serverBackupDir}, after which this WJF instance will be permanently wiped.`
                    : 'This WJF instance and all data will be permanently wiped immediately.'}
                </p>
              </div>
            </div>

            <div className="space-y-2 text-xs text-slate-900 bg-white border border-red-200 rounded-md p-3">
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={waiverCheck1}
                  onChange={(e) => setWaiverCheck1(e.target.checked)}
                  className="mt-0.5 accent-red-700"
                />
                <span>
                  Are you sure? I understand that all WJF tables, storage buckets, API tokens, functions, and admin settings will be deleted.
                </span>
              </label>
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={waiverCheck2}
                  onChange={(e) => setWaiverCheck2(e.target.checked)}
                  className="mt-0.5 accent-red-700"
                />
                <span>
                  I acknowledge that WJF is not responsible for any data loss resulting from this deletion.
                </span>
              </label>
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={waiverCheck3}
                  onChange={(e) => setWaiverCheck3(e.target.checked)}
                  className="mt-0.5 accent-red-700"
                />
                <span>
                  I authorize the deletion and accept full responsibility for removing this WJF instance.
                </span>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={uninstallBusy}
                onClick={handleConfirmFinalDeletion}
                className="px-4 py-2 text-xs font-medium text-white bg-red-700 hover:bg-red-800 disabled:opacity-60 rounded-md whitespace-nowrap"
              >
                {uninstallBusy
                  ? chosenEnding === 'backup'
                    ? 'Downloading & Wiping...'
                    : 'Wiping Instance...'
                  : chosenEnding === 'backup'
                  ? 'Authorize, Download Backup ZIP & Wipe WJF'
                  : 'Authorize & Wipe WJF Immediately'}
              </button>
              <button
                type="button"
                disabled={uninstallBusy}
                onClick={resetUninstallWizard}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
