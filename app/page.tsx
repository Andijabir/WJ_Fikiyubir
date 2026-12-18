'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import AdminGate from '@/components/wjf/AdminGate';
import OnboardingGate from '@/components/wjf/OnboardingGate';
import TokenOnboardingGate, { type IssuedTokenSecret } from '@/components/wjf/TokenOnboardingGate';
import WjfConsole from '@/components/wjf/WjfConsole';
import type { NavSectionId, OverviewData } from '@/components/wjf/types';

const TOKEN_STORAGE_KEY = 'wjf_admin_token';
const SECTION_STORAGE_KEY = 'wjf_active_section';
const VALID_SECTIONS: ReadonlySet<NavSectionId> = new Set([
  'overview',
  'auth',
  'database',
  'storage',
  'functions',
  'gateway',
  'mcp',
  'payments',
  'analytics',
  'server',
  'terminal',
  'tokens',
  'notifications',
  'retention',
  'updates',
  'security',
]);

function readStoredSection(): NavSectionId {
  try {
    if (typeof window === 'undefined') return 'overview';
    const raw = window.sessionStorage.getItem(SECTION_STORAGE_KEY) as NavSectionId | null;
    return raw && VALID_SECTIONS.has(raw) ? raw : 'overview';
  } catch {
    return 'overview';
  }
}

function writeStoredSection(section: NavSectionId | null): void {
  try {
    if (typeof window === 'undefined') return;
    if (section) {
      window.sessionStorage.setItem(SECTION_STORAGE_KEY, section);
    } else {
      window.sessionStorage.removeItem(SECTION_STORAGE_KEY);
    }
  } catch {
    // Ignore storage restriction errors
  }
}

function readStoredToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const local = window.localStorage.getItem(TOKEN_STORAGE_KEY);
    if (local) return local;
  } catch {
    // Ignore localStorage restrictions
  }
  try {
    return window.sessionStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStoredToken(token: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (token) window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    else window.localStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // Ignore localStorage restrictions
  }
  try {
    if (token) window.sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
    else window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // Ignore sessionStorage restrictions
  }
}

export default function HomePage() {
  const [checking, setChecking] = useState(true);
  const [configured, setConfigured] = useState(false);
  const [envPasswordActive, setEnvPasswordActive] = useState(false);
  const [hasDeletionSeedRecovery, setHasDeletionSeedRecovery] = useState(false);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [onboardingSecrets, setOnboardingSecrets] = useState<{
    starterApiKey: string | null;
    deletionSeed: string;
  } | null>(null);
  const [issuedTokenGate, setIssuedTokenGate] = useState<IssuedTokenSecret | null>(null);
  const [activeSection, setActiveSectionState] = useState<NavSectionId>(() => readStoredSection());
  const [lastServerBackupPath, setLastServerBackupPath] = useState<string | null>(null);
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [origin, setOrigin] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const isWipingRef = useRef(false);

  const setActiveSection = useCallback((next: NavSectionId) => {
    setActiveSectionState(next);
    writeStoredSection(next);
  }, []);

  const loadOverview = useCallback(
    async (token: string, options?: { silent?: boolean }): Promise<boolean> => {
      try {
        const res = await fetch('/api/admin/overview', {
          cache: 'no-store',
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const json = (await res.json()) as OverviewData;
          setOverview(json);
          setAuthError(null);
          return true;
        }
        const errJson = await res.json().catch(() => ({}));
        if (!options?.silent && !isWipingRef.current) {
          setAuthError(errJson.error || `Failed to load console (${res.status})`);
        }
        if (res.status === 401) {
          writeStoredToken(null);
          setAuthToken(null);
          setOverview(null);
        }
        return false;
      } catch {
        if (!options?.silent && !isWipingRef.current) {
          setAuthError('Network error loading WJF Console data');
        }
        return false;
      }
    },
    []
  );

  const checkSession = useCallback(async () => {
    try {
      const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';
      const storedToken = readStoredToken();
      const res = await fetch('/api/admin/session', {
        cache: 'no-store',
        headers: storedToken ? { Authorization: `Bearer ${storedToken}` } : undefined,
      });
      const data = await res.json().catch(() => ({}));
      setOrigin(currentOrigin);
      setConfigured(Boolean(data.configured));
      setEnvPasswordActive(Boolean(data.envPasswordActive));
      setHasDeletionSeedRecovery(Boolean(data.hasDeletionSeedRecovery));
      if (data.authenticated && typeof data.token === 'string' && data.token) {
        writeStoredToken(data.token);
        setAuthToken(data.token);
        await loadOverview(data.token);
      } else {
        writeStoredToken(null);
        setAuthToken(null);
        setOverview(null);
      }
    } finally {
      setChecking(false);
    }
  }, [loadOverview]);

  useEffect(() => {
    void checkSession();
  }, [checkSession]);

  const handleAuthenticated = useCallback(
    async (token: string, starterKey: string | null, deletionSeed: string | null) => {
      if (!token || typeof token !== 'string') {
        setAuthError('Server did not return a valid session token. Please try again.');
        return;
      }
      setAuthError(null);
      setLastServerBackupPath(null);
      writeStoredToken(token);
      let ok = await loadOverview(token);
      if (!ok && deletionSeed) {
        await new Promise((resolve) => setTimeout(resolve, 150));
        ok = await loadOverview(token);
      }
      if (!ok) {
        writeStoredToken(null);
        setConfigured(true);
        return;
      }
      setConfigured(true);
      setAuthToken(token);
      if (deletionSeed) {
        setOnboardingSecrets({
          starterApiKey: starterKey,
          deletionSeed,
        });
      } else {
        setOnboardingSecrets(null);
      }
    },
    [loadOverview]
  );

  const handleRefresh = useCallback(
    async (silent = false) => {
      if (isWipingRef.current) return;
      if (authToken) {
        await loadOverview(authToken, { silent });
      }
    },
    [authToken, loadOverview]
  );

  const handleWipeStateChange = useCallback((wiping: boolean) => {
    isWipingRef.current = wiping;
  }, []);

  const handleSignOut = useCallback(async () => {
    const tokenSnapshot = authToken;
    writeStoredToken(null);
    setAuthToken(null);
    setOverview(null);
    setOnboardingSecrets(null);
    setIssuedTokenGate(null);
    setActiveSectionState('overview');
    writeStoredSection(null);
    setAuthError(null);
    try {
      await fetch('/api/admin/session', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(tokenSnapshot ? { Authorization: `Bearer ${tokenSnapshot}` } : {}),
        },
        body: JSON.stringify({ action: 'logout' }),
      });
    } catch {
      // Clear local session even if request fails
    }
    await checkSession();
  }, [authToken, checkSession]);

  const handleWiped = useCallback(
    async (serverBackupPath?: string) => {
      isWipingRef.current = true;
      writeStoredToken(null);
      setAuthToken(null);
      setOverview(null);
      setOnboardingSecrets(null);
      setIssuedTokenGate(null);
      setActiveSectionState('overview');
      writeStoredSection(null);
      setAuthError(null);
      setConfigured(false);
      if (serverBackupPath) {
        setLastServerBackupPath(serverBackupPath);
      }
      await checkSession();
      isWipingRef.current = false;
    },
    [checkSession]
  );

  if (checking) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-600">
        Loading WJ_Fikiyubir Console...
      </div>
    );
  }

  if (!authToken || !overview) {
    return (
      <AdminGate
        key={configured ? 'signin' : 'setup'}
        configured={configured}
        envPasswordActive={envPasswordActive}
        hasDeletionSeedRecovery={hasDeletionSeedRecovery}
        origin={origin}
        externalError={authError}
        serverBackupNotice={lastServerBackupPath}
        onClearError={() => setAuthError(null)}
        onRefreshSession={checkSession}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  if (onboardingSecrets) {
    return (
      <OnboardingGate
        adminEmail={overview.admin.email}
        starterApiKey={onboardingSecrets.starterApiKey}
        deletionSeed={onboardingSecrets.deletionSeed}
        onDone={() => setOnboardingSecrets(null)}
      />
    );
  }

  if (issuedTokenGate) {
    return (
      <TokenOnboardingGate
        adminEmail={overview.admin.email}
        token={issuedTokenGate}
        onDone={() => setIssuedTokenGate(null)}
      />
    );
  }

  return (
    <WjfConsole
      data={overview}
      origin={origin}
      authToken={authToken}
      activeSection={activeSection}
      onSelectSection={setActiveSection}
      onRefresh={handleRefresh}
      onSignOut={handleSignOut}
      onWiped={handleWiped}
      onWipeStateChange={handleWipeStateChange}
      onTokenIssued={setIssuedTokenGate}
    />
  );
}
