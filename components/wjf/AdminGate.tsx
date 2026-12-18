'use client';

import Image from 'next/image';
import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { Check, Copy, Eye, EyeOff, Lock, ShieldCheck, Terminal } from 'lucide-react';
import { WJF_AUDIT_NOTICE, WJF_LICENSE_NAME, WJF_LICENSE_TEXT } from '@/lib/wjf/license';
import { WJF_RELEASE_STAGE, WJF_STUDIO_VERSION } from '@/lib/wjf/version';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

interface AdminGateProps {
  configured: boolean;
  envPasswordActive?: boolean;
  hasDeletionSeedRecovery?: boolean;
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
  envPasswordActive = false,
  hasDeletionSeedRecovery = false,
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
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [deletionSeedInput, setDeletionSeedInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [capsLockOn, setCapsLockOn] = useState(false);
  const [showLicense, setShowLicense] = useState(false);
  const [mfaStep, setMfaStep] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const installCommand =
    'curl -fsSL https://raw.githubusercontent.com/Andijabir/WJ_Fikiyubir/main/public/install.sh | sudo bash';

  function clearFormError() {
    if (error) setError(null);
    onClearError?.();
  }

  function handlePasswordKeyCheck(e: KeyboardEvent<HTMLInputElement>) {
    if (typeof e.getModifierState === 'function') {
      setCapsLockOn(e.getModifierState('CapsLock'));
    }
  }

  function switchAuthMode(nextRecovery: boolean) {
    setRecoveryMode(nextRecovery);
    setMfaStep(false);
    setPassword('');
    setConfirmPassword('');
    setDeletionSeedInput('');
    setTotpCode('');
    clearFormError();
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    onClearError?.();

    const trimmedEmail = email.trim();
    const trimmedUsername = (username.trim() || 'admin').replace(/\s+/g, '_').slice(0, 48);

    if (recoveryMode && configured) {
      if (deletionSeedInput.trim().split(/\s+/).filter(Boolean).length !== 8) {
        setError('Enter your complete 8-word Deletion Seed.');
        return;
      }
      if (password.length < 8 || password.trim().length === 0) {
        setError('New password must be at least 8 non-empty characters.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
    } else if (!configured) {
      if (!EMAIL_RE.test(trimmedEmail)) {
        setError('Enter a valid admin email address (for example, you@domain.com).');
        return;
      }
      if (password.length < 8 || password.trim().length === 0) {
        setError('Admin password must be at least 8 non-empty characters.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
    } else if (!mfaStep) {
      if (!envPasswordActive && !trimmedEmail) {
        setError('Enter your admin email or username.');
        return;
      }
      if (!password) {
        setError('Enter your admin password.');
        return;
      }
    } else if (totpCode.trim().length !== 6) {
      setError('Enter the 6-digit authenticator code.');
      return;
    }

    setSubmitting(true);
    try {
      const payload =
        recoveryMode && configured
          ? {
              action: 'reset_password',
              deletionSeed: deletionSeedInput.trim(),
              newPassword: password,
            }
          : configured
          ? {
              action: 'login',
              email: trimmedEmail,
              password,
              ...(mfaStep ? { totpCode: totpCode.trim() } : {}),
            }
          : {
              action: 'setup',
              email: trimmedEmail,
              username: trimmedUsername,
              password,
            };

      const res = await fetch('/api/admin/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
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
      if (typeof data.token !== 'string' || !data.token) {
        setError('Server response missing session token. Please try again.');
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

  const passwordReady = password.length >= 8 && password.trim().length > 0;
  const passwordsMatch = password.length > 0 && password === confirmPassword;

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
              v{WJF_STUDIO_VERSION} · Beta
            </span>
          </div>
          <h1 className="font-display text-2xl font-bold text-slate-900 tracking-tight text-balance">
            {configured
              ? recoveryMode
                ? 'Reset Admin Password'
                : mfaStep
                ? 'Two-Factor Verification'
                : 'Sign in to Admin Console'
              : 'Initialize Your Self-Hosted Backend'}
          </h1>
          <p className="mt-1.5 text-sm text-slate-600 leading-relaxed">
            {configured
              ? recoveryMode
                ? 'Verify your 8-word Deletion Seed to set a new administrator password and rotate active sessions.'
                : mfaStep
                ? 'Enter the 6-digit TOTP code from your authenticator app to unlock the WJF Console.'
                : 'Enter your administrator email or username and password to open the WJF Console.'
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
          noValidate
          onSubmit={handleSubmit}
          className="bg-white border border-slate-200 rounded-lg p-6 space-y-4"
        >
          {configured && !mfaStep && (hasDeletionSeedRecovery || recoveryMode) && (
            <div
              role="tablist"
              aria-label="Admin authentication mode"
              className="grid grid-cols-2 border border-slate-200 rounded-md p-0.5 bg-slate-50"
            >
              <button
                type="button"
                role="tab"
                aria-selected={!recoveryMode}
                onClick={() => switchAuthMode(false)}
                className={`py-1.5 px-3 text-xs font-medium rounded transition-colors ${
                  !recoveryMode
                    ? 'bg-white text-slate-900 border border-slate-200'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={recoveryMode}
                onClick={() => switchAuthMode(true)}
                className={`py-1.5 px-3 text-xs font-medium rounded transition-colors ${
                  recoveryMode
                    ? 'bg-white text-slate-900 border border-slate-200'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Reset Password
              </button>
            </div>
          )}

          {configured && envPasswordActive && !mfaStep && !recoveryMode && (
            <div className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-md px-3 py-2">
              Server environment override <span className="font-mono font-semibold">WJF_ADMIN_PASSWORD</span> is active.
            </div>
          )}

          {recoveryMode && configured ? (
            <>
              <div>
                <label
                  htmlFor="wjf-recovery-seed"
                  className="block text-sm font-medium text-slate-700 mb-1"
                >
                  8-Word Deletion Seed
                </label>
                <input
                  id="wjf-recovery-seed"
                  type="text"
                  autoFocus
                  autoComplete="off"
                  value={deletionSeedInput}
                  onChange={(e) => {
                    setDeletionSeedInput(e.target.value);
                    clearFormError();
                  }}
                  placeholder="enter your eight recovery words"
                  className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                />
              </div>

              <div>
                <label
                  htmlFor="wjf-admin-password"
                  className="block text-sm font-medium text-slate-700 mb-1"
                >
                  New Password
                </label>
                <div className="relative">
                  <input
                    id="wjf-admin-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      clearFormError();
                    }}
                    onKeyUp={handlePasswordKeyCheck}
                    onKeyDown={handlePasswordKeyCheck}
                    placeholder="Minimum 8 characters"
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

              <div>
                <label
                  htmlFor="wjf-admin-confirm"
                  className="block text-sm font-medium text-slate-700 mb-1"
                >
                  Confirm New Password
                </label>
                <div className="relative">
                  <input
                    id="wjf-admin-confirm"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => {
                      setConfirmPassword(e.target.value);
                      clearFormError();
                    }}
                    onKeyUp={handlePasswordKeyCheck}
                    onKeyDown={handlePasswordKeyCheck}
                    placeholder="Re-enter new password"
                    className="w-full pl-3 pr-10 py-2 text-sm bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? 'Hide confirm password' : 'Show confirm password'}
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
                {(password.length > 0 || confirmPassword.length > 0) && (
                  <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500">
                    <span className={passwordReady ? 'text-teal-700 font-medium' : ''}>
                      {passwordReady ? '8+ chars ready' : `${password.length}/8 chars minimum`}
                    </span>
                    {confirmPassword.length > 0 && (
                      <span className={passwordsMatch ? 'text-teal-700 font-medium' : 'text-red-700 font-medium'}>
                        {passwordsMatch ? 'Passwords match' : 'Passwords do not match'}
                      </span>
                    )}
                  </div>
                )}
              </div>
            </>
          ) : !mfaStep ? (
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
                  autoFocus
                  autoCapitalize="none"
                  spellCheck={false}
                  autoComplete={configured ? 'username' : 'email'}
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    clearFormError();
                  }}
                  placeholder={configured ? 'you@domain.com or admin' : 'you@domain.com'}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                />
              </div>

              {!configured && (
                <div>
                  <label
                    htmlFor="wjf-admin-username"
                    className="block text-sm font-medium text-slate-700 mb-1"
                  >
                    Admin Username (Optional)
                  </label>
                  <input
                    id="wjf-admin-username"
                    type="text"
                    autoCapitalize="none"
                    spellCheck={false}
                    autoComplete="nickname"
                    value={username}
                    onChange={(e) => {
                      setUsername(e.target.value);
                      clearFormError();
                    }}
                    placeholder="admin"
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                  />
                  <p className="mt-1 text-[11px] text-slate-500">
                    Can be used alongside your email when signing back in later.
                  </p>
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
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      clearFormError();
                    }}
                    onKeyUp={handlePasswordKeyCheck}
                    onKeyDown={handlePasswordKeyCheck}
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
                {capsLockOn && (
                  <p className="mt-1 text-[11px] text-amber-700 font-medium">
                    Caps Lock is turned on.
                  </p>
                )}
              </div>

              {!configured && (
                <div>
                  <label
                    htmlFor="wjf-admin-confirm"
                    className="block text-sm font-medium text-slate-700 mb-1"
                  >
                    Confirm Password
                  </label>
                  <div className="relative">
                    <input
                      id="wjf-admin-confirm"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => {
                        setConfirmPassword(e.target.value);
                        clearFormError();
                      }}
                      onKeyUp={handlePasswordKeyCheck}
                      onKeyDown={handlePasswordKeyCheck}
                      placeholder="Re-enter password"
                      className="w-full pl-3 pr-10 py-2 text-sm bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                    />
                    <button
                      type="button"
                      aria-label={showPassword ? 'Hide confirm password' : 'Show confirm password'}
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
                  {(password.length > 0 || confirmPassword.length > 0) && (
                    <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500">
                      <span className={passwordReady ? 'text-teal-700 font-medium' : ''}>
                        {passwordReady ? '8+ chars ready' : `${password.length}/8 chars minimum`}
                      </span>
                      {confirmPassword.length > 0 && (
                        <span className={passwordsMatch ? 'text-teal-700 font-medium' : 'text-red-700 font-medium'}>
                          {passwordsMatch ? 'Passwords match' : 'Passwords do not match'}
                        </span>
                      )}
                    </div>
                  )}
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
                autoFocus
                value={totpCode}
                onChange={(e) => {
                  setTotpCode(e.target.value.replace(/\D/g, ''));
                  clearFormError();
                }}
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
              aria-live="polite"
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
              : recoveryMode && configured
              ? 'Reset Password & Sign In'
              : mfaStep
              ? 'Verify MFA Code'
              : configured
              ? 'Sign In to WJF'
              : 'Create Admin Account & Launch'}
          </button>

          {configured && !mfaStep && !recoveryMode && (
            <p className="text-[11px] text-slate-500 text-center leading-relaxed">
              Root administrator account is claimed on this server. End-users register through your app via{' '}
              <span className="font-mono">/api/v1/auth/register</span> or inside the Auth panel.
            </p>
          )}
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
