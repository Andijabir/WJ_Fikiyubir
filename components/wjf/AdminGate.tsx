'use client';

import Image from 'next/image';
import { useState, type FormEvent } from 'react';
import { Check, Copy, Eye, EyeOff, Lock, ShieldCheck, Terminal } from 'lucide-react';
import { WJF_AUDIT_NOTICE, WJF_LICENSE_NAME, WJF_LICENSE_TEXT } from '@/lib/wjf/license';
import { WJF_RELEASE_STAGE, WJF_STUDIO_VERSION } from '@/lib/wjf/version';

interface AdminGateProps {
  configured: boolean;
  origin: string;
  externalError?: string | null;
  serverBackupNotice?: string | null;
  onClearError?: () => void;
  onRefreshSession?: () => Promise<void> | void;
  onAuthenticated: (
    token: string,
    starterApiKey: string | null,
    deletionSeed: string | null
  ) => Promise<void> | void;
}

export default function AdminGate({
  configured,
  externalError,
  serverBackupNotice,
  onClearError,
  onRefreshSession,
  onAuthenticated,
}: AdminGateProps) {
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showLicense, setShowLicense] = useState(false);
  const [mfaStep, setMfaStep] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const installCommand =
    'curl -fsSL https://raw.githubusercontent.com/Andijabir/WJ_Fikiyubir/main/public/install.sh | sudo bash';

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    onClearError?.();

    if (!configured && password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/admin/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          configured
            ? {
                action: 'login',
                email: email.trim(),
                password,
                ...(mfaStep ? { totpCode: totpCode.trim() } : {}),
              }
            : { action: 'setup', email: email.trim(), username: username.trim(), password }
        ),
      });
      const data = await res.json().catch(() => ({}));
      if (data.mfaRequired && !data.ok) {
        setMfaStep(true);
        if (data.error) {
          setError(data.error);
        }
        return;
      }
      if (!res.ok) {
        if (
          res.status === 409 ||
          (res.status === 400 &&
            typeof data.error === 'string' &&
            data.error.includes('No admin account configured'))
        ) {
          await onRefreshSession?.();
        }
        setError(data.error || `Authentication failed (${res.status})`);
        return;
      }
      await onAuthenticated(
        data.token,
        data.starterApiKey ?? null,
        data.deletionSeed ?? null
      );
    } catch {
      setError('Network error while connecting to WJF server');
    } finally {
      setSubmitting(false);
    }
  }

  function handleCopyInstall() {
    navigator.clipboard?.writeText(installCommand);
    setCopiedCmd(true);
    setTimeout(() => setCopiedCmd(false), 1800);
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-between px-4 py-10 sm:px-6">
      <div className="max-w-lg w-full mx-auto my-auto">
        <div className="mb-8">
          <div className="flex items-center gap-2.5 text-slate-900 mb-2">
            <Image
              src="/assets/aistudio/Gemini_Generated_Image_98yyw198yyw198yy_3b83aad3.jpeg"
              alt="WJ_Fikiyubir logo"
              width={28}
              height={28}
              referrerPolicy="no-referrer"
              className="w-7 h-7 rounded border border-slate-200 object-cover shrink-0"
            />
            <span className="font-display text-lg font-bold tracking-tight">
              WJ_Fikiyubir
            </span>
            <span className="text-slate-400" aria-hidden="true">
              /
            </span>
            <span className="text-xs font-mono text-slate-500">
              Studio v{WJF_STUDIO_VERSION}
            </span>
            <span className="text-[10px] font-mono font-semibold tracking-wider uppercase text-amber-800 bg-amber-100 px-1.5 py-0.5 rounded-sm">
              {WJF_RELEASE_STAGE}
            </span>
          </div>
          <h1 className="font-display text-2xl font-bold text-slate-900 tracking-tight text-balance">
            {configured
              ? mfaStep
                ? 'Two-Factor Verification'
                : 'Sign in to Admin Console'
              : 'Initialize Your Self-Hosted Backend'}
          </h1>
          <p className="mt-1.5 text-sm text-slate-600 leading-relaxed">
            {configured
              ? mfaStep
                ? 'Enter the 6-digit TOTP code from your authenticator app to unlock the WJF Console.'
                : 'Enter your administrator credentials to manage databases, storage buckets, API tokens, functions, and server telemetry.'
              : 'Create the root administrator account to claim this WJF instance, unlock your Public API credentials, and generate your 8-word Deletion Seed.'}
          </p>
        </div>

        {serverBackupNotice && (
          <div
            role="status"
            className="mb-4 text-xs text-teal-900 bg-teal-50 border border-teal-200 rounded-md px-4 py-3 space-y-1"
          >
            <div className="font-semibold">Previous WJF Instance Wiped Cleanly</div>
            <div>
              Duplicate backup archive saved on server at:{' '}
              <span className="font-mono font-semibold break-all">{serverBackupNotice}</span>
            </div>
          </div>
        )}

        <form
          onSubmit={handleSubmit}
          className="bg-white border border-slate-200 rounded-lg p-6 space-y-4"
        >
          {!mfaStep ? (
            <>
              <div>
                <label
                  htmlFor="wjf-admin-email"
                  className="block text-sm font-medium text-slate-700 mb-1"
                >
                  {configured ? 'Admin Email or Username' : 'Admin Email'}
                </label>
                <input
                  id="wjf-admin-email"
                  type={configured ? 'text' : 'email'}
                  autoComplete={configured ? 'username' : 'email'}
                  required
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (error) setError(null);
                    onClearError?.();
                  }}
                  placeholder="admin@yourdomain.com"
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                />
              </div>

              {!configured && (
                <div>
                  <label
                    htmlFor="wjf-admin-username"
                    className="block text-sm font-medium text-slate-700 mb-1"
                  >
                    Admin Username
                  </label>
                  <input
                    id="wjf-admin-username"
                    type="text"
                    autoComplete="username"
                    required
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="admin"
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                  />
                </div>
              )}

              <div>
                <label
                  htmlFor="wjf-admin-password"
                  className="block text-sm font-medium text-slate-700 mb-1"
                >
                  Password
                </label>
                <div className="relative">
                  <input
                    id="wjf-admin-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete={configured ? 'current-password' : 'new-password'}
                    required
                    minLength={configured ? undefined : 8}
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (error) setError(null);
                      onClearError?.();
                    }}
                    placeholder={configured ? 'Enter your password' : 'Minimum 8 characters'}
                    className="w-full pl-3 pr-10 py-2 text-sm bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute inset-y-0 right-0 px-3 flex items-center text-slate-400 hover:text-slate-700"
                  >
                    {showPassword ? (
                      <EyeOff className="w-4 h-4" aria-hidden="true" />
                    ) : (
                      <Eye className="w-4 h-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>

              {!configured && (
                <div>
                  <label
                    htmlFor="wjf-admin-confirm"
                    className="block text-sm font-medium text-slate-700 mb-1"
                  >
                    Confirm Password
                  </label>
                  <input
                    id="wjf-admin-confirm"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    required
                    minLength={8}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter password"
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                  />
                </div>
              )}
            </>
          ) : (
            <div>
              <label
                htmlFor="wjf-admin-totp"
                className="block text-sm font-medium text-slate-700 mb-1"
              >
                6-Digit Authenticator Code
              </label>
              <input
                id="wjf-admin-totp"
                type="text"
                inputMode="numeric"
                maxLength={6}
                required
                autoFocus
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ''))}
                placeholder="123456"
                className="w-full px-3 py-2 text-base font-mono tracking-widest bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
              />
              <button
                type="button"
                onClick={() => {
                  setMfaStep(false);
                  setTotpCode('');
                  setError(null);
                }}
                className="mt-2 text-xs text-slate-500 hover:text-slate-800 underline"
              >
                Back to password login
              </button>
            </div>
          )}

          {(error || externalError) && (
            <div
              role="alert"
              className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-2"
            >
              {error || externalError}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-md transition-colors whitespace-nowrap"
          >
            {mfaStep ? (
              <ShieldCheck className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Lock className="w-4 h-4" aria-hidden="true" />
            )}
            {submitting
              ? 'Verifying...'
              : mfaStep
              ? 'Verify MFA Code'
              : configured
              ? 'Sign In to WJF'
              : 'Create Admin Account & Launch'}
          </button>
        </form>

        <div className="mt-6 bg-white border border-slate-200 rounded-lg p-4">
          <div className="flex items-center justify-between mb-2">
            <span className="flex items-center gap-1.5 text-xs font-medium text-slate-700">
              <Terminal className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
              One-Line Self-Host Installer (Ubuntu / Debian / Docker)
            </span>
            <button
              type="button"
              onClick={handleCopyInstall}
              className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-800 whitespace-nowrap"
            >
              {copiedCmd ? (
                <>
                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  Copy
                </>
              )}
            </button>
          </div>
          <pre className="text-xs font-mono bg-slate-900 text-slate-100 px-3 py-2.5 rounded-md overflow-x-auto">
            {installCommand}
          </pre>
        </div>
      </div>

      <footer className="max-w-lg w-full mx-auto text-center text-xs text-slate-500 mt-8 space-y-2">
        <div>
          WJ_Fikiyubir Studio v{WJF_STUDIO_VERSION} {WJF_RELEASE_STAGE} · Indefinite Beta ·{' '}
          <button
            type="button"
            onClick={() => setShowLicense((prev) => !prev)}
            className="underline hover:text-slate-800 font-medium"
          >
            {showLicense ? `Hide ${WJF_LICENSE_NAME}` : WJF_LICENSE_NAME}
          </button>
        </div>
        <div className="text-[11px] text-slate-500">{WJF_AUDIT_NOTICE}</div>
        {showLicense && (
          <pre className="text-left text-[11px] font-mono leading-relaxed whitespace-pre-wrap bg-white border border-slate-200 rounded-md p-4 text-slate-700 max-h-64 overflow-y-auto">
            {WJF_LICENSE_TEXT}
          </pre>
        )}
      </footer>
    </div>
  );
}
