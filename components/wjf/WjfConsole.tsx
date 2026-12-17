'use client';

import Image from 'next/image';
import { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  Activity,
  ArrowUpCircle,
  BarChart3,
  Bell,
  Bot,
  Clock,
  Code2,
  CreditCard,
  Database,
  FolderOpen,
  KeyRound,
  LayoutGrid,
  LogOut,
  Menu,
  Network,
  RefreshCw,
  ShieldCheck,
  Terminal as TerminalIcon,
  Users,
  X,
} from 'lucide-react';
import { WJF_AUDIT_NOTICE, WJF_LICENSE_NAME } from '@/lib/wjf/license';
import { compareSemver, WJF_RELEASE_STAGE, WJF_STUDIO_VERSION } from '@/lib/wjf/version';
import type { NavSectionId, OverviewData } from './types';
import OverviewSection from './OverviewSection';
import AuthSection from './AuthSection';
import DatabaseSection from './DatabaseSection';
import StorageSection from './StorageSection';
import FunctionsSection from './FunctionsSection';
import GatewaySection from './GatewaySection';
import McpSection from './McpSection';
import PaymentGatewaySection from './PaymentGatewaySection';
import AnalyticsSection from './AnalyticsSection';
import ServerStatusSection from './ServerStatusSection';
import TerminalSection from './TerminalSection';
import TokensSection from './TokensSection';
import NotificationsSection from './NotificationsSection';
import RetentionSection from './RetentionSection';
import UpdatesSection from './UpdatesSection';
import SecuritySection from './SecuritySection';
import type { IssuedTokenSecret } from './TokenOnboardingGate';

interface WjfConsoleProps {
  data: OverviewData;
  origin: string;
  authToken: string;
  activeSection: NavSectionId;
  onSelectSection: (section: NavSectionId) => void;
  onRefresh: (silent?: boolean) => Promise<void>;
  onSignOut: () => void;
  onWiped: (serverBackupPath?: string) => Promise<void>;
  onWipeStateChange?: (wiping: boolean) => void;
  onTokenIssued: (token: IssuedTokenSecret) => void;
}

const NAV_GROUPS: Array<{
  label: string;
  items: Array<{ id: NavSectionId; title: string; icon: typeof LayoutGrid }>;
}> = [
  {
    label: 'Platform',
    items: [
      { id: 'overview', title: 'Overview & API', icon: LayoutGrid },
      { id: 'auth', title: 'Auth', icon: Users },
      { id: 'database', title: 'Database', icon: Database },
      { id: 'storage', title: 'Storage', icon: FolderOpen },
    ],
  },
  {
    label: 'Logic & Routing',
    items: [
      { id: 'functions', title: 'Functions', icon: Code2 },
      { id: 'gateway', title: 'Gateway', icon: Network },
      { id: 'mcp', title: 'MCP Bridge', icon: Bot },
      { id: 'payments', title: 'Payment Gateway', icon: CreditCard },
    ],
  },
  {
    label: 'Operations',
    items: [
      { id: 'analytics', title: 'Analytics', icon: BarChart3 },
      { id: 'server', title: 'Server Status', icon: Activity },
      { id: 'terminal', title: 'Terminal', icon: TerminalIcon },
    ],
  },
  {
    label: 'Access & Retention',
    items: [
      { id: 'tokens', title: 'API Tokens', icon: KeyRound },
      { id: 'notifications', title: 'Notifications', icon: Bell },
      { id: 'retention', title: 'Data Retention', icon: Clock },
      { id: 'updates', title: 'Updates', icon: ArrowUpCircle },
      { id: 'security', title: 'Security & Uninstall', icon: ShieldCheck },
    ],
  },
];

export default function WjfConsole({
  data,
  origin,
  authToken,
  activeSection,
  onSelectSection,
  onRefresh,
  onSignOut,
  onWiped,
  onWipeStateChange,
  onTokenIssued,
}: WjfConsoleProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const syncInFlightRef = useRef(false);

  const triggerManualRefresh = useCallback(async () => {
    if (syncInFlightRef.current) return;
    syncInFlightRef.current = true;
    setRefreshing(true);
    try {
      await onRefresh(false);
    } finally {
      syncInFlightRef.current = false;
      setRefreshing(false);
    }
  }, [onRefresh]);

  useEffect(() => {
    const runSilentSync = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      if (syncInFlightRef.current) return;
      syncInFlightRef.current = true;
      void onRefresh(true).finally(() => {
        syncInFlightRef.current = false;
      });
    };

    const intervalId = window.setInterval(runSilentSync, 5000);
    window.addEventListener('focus', runSilentSync);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', runSilentSync);
    };
  }, [onRefresh]);

  const unreadCount = data.notifications.filter((n) => !n.read).length;
  const hasScannedUpdate = Boolean(
    data.updateConfig?.lastKnownLatest &&
      compareSemver(data.updateConfig.lastKnownLatest.version, WJF_STUDIO_VERSION) > 0
  );

  const activeTitle =
    NAV_GROUPS.flatMap((g) => g.items).find((i) => i.id === activeSection)?.title ??
    'Overview';

  async function handleAdminAction(endpoint: string, body: unknown): Promise<boolean> {
    setActionError(null);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify(body),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) {
        setActionError(out.error || 'Action failed');
        return false;
      }
      await onRefresh();
      return true;
    } catch {
      setActionError('Network error while contacting WJF server');
      return false;
    }
  }

  async function handleDownloadExport(format: 'sql' | 'json') {
    setActionError(null);
    try {
      const res = await fetch(`/api/admin/export?format=${format}`, {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (!res.ok) {
        setActionError('Export failed');
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = format === 'sql' ? 'wjf-export.sql' : 'wjf-portable-export.json';
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch {
      setActionError('Failed to download export');
    }
  }

  function selectSection(id: NavSectionId) {
    onSelectSection(id);
    setMobileMenuOpen(false);
    setActionError(null);
  }

  const sidebarContent = (
    <div className="flex flex-col h-full bg-white border-r border-slate-200 w-64">
      <div className="px-4 py-4 border-b border-slate-200 flex items-center justify-between">
        <div className="flex items-center gap-2 min-w-0">
          <Image
            src="/assets/aistudio/Gemini_Generated_Image_98yyw198yyw198yy_3b83aad3.jpeg"
            alt="WJ_Fikiyubir logo"
            width={24}
            height={24}
            referrerPolicy="no-referrer"
            className="w-6 h-6 rounded border border-slate-200 object-cover shrink-0"
          />
          <span className="font-display text-sm font-bold tracking-tight text-slate-900 whitespace-nowrap">
            WJ_Fikiyubir
          </span>
          <span className="text-[11px] font-mono text-slate-400 whitespace-nowrap">
            v{WJF_STUDIO_VERSION}
          </span>
          <span className="text-[10px] font-mono font-semibold tracking-wider uppercase text-amber-800 bg-amber-100 px-1.5 py-0.5 rounded-sm shrink-0">
            {WJF_RELEASE_STAGE}
          </span>
        </div>
        <button
          type="button"
          aria-label="Close navigation menu"
          onClick={() => setMobileMenuOpen(false)}
          className="lg:hidden p-1 text-slate-500 hover:text-slate-900"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      <nav aria-label="WJF Admin Navigation" className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
        {NAV_GROUPS.map((group) => (
          <div key={group.label}>
            <div className="px-3 mb-1.5 text-[11px] font-medium text-slate-400">
              {group.label}
            </div>
            <div className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const isActive = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => selectSection(item.id)}
                    aria-current={isActive ? 'page' : undefined}
                    className={`w-full flex items-center justify-between px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                      isActive
                        ? 'bg-teal-50 text-teal-900'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon
                        className={`w-4 h-4 shrink-0 ${
                          isActive ? 'text-teal-700' : 'text-slate-400'
                        }`}
                        aria-hidden="true"
                      />
                      <span>{item.title}</span>
                    </span>
                    {item.id === 'notifications' && unreadCount > 0 && (
                      <span className="font-mono text-[11px] tabular-nums text-teal-700 font-semibold">
                        {unreadCount}
                      </span>
                    )}
                    {item.id === 'updates' && hasScannedUpdate && (
                      <span className="font-mono text-[10px] text-amber-800 font-semibold">
                        v{data.updateConfig?.lastKnownLatest?.version}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <div className="px-4 py-3 border-t border-slate-200 text-xs text-slate-500">
        <div className="font-medium text-slate-800 truncate">{data.admin.email}</div>
        <div className="mt-0.5 flex items-center justify-between gap-2 font-mono text-[11px] text-slate-500">
          <span>{data.postgres.mode === 'postgresql' ? 'PostgreSQL' : 'Embedded SQL'}</span>
          <span>v{WJF_STUDIO_VERSION} {WJF_RELEASE_STAGE}</span>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block shrink-0 sticky top-0 h-screen">{sidebarContent}</aside>

      {/* Mobile Sidebar Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative z-50 h-full">{sidebarContent}</div>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-20 bg-white border-b border-slate-200 px-4 sm:px-8 py-3.5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              aria-label="Open navigation menu"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 text-slate-600 hover:text-slate-900 border border-slate-200 rounded-md"
            >
              <Menu className="w-4 h-4" aria-hidden="true" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="font-display font-semibold text-slate-500 whitespace-nowrap">
                WJF
              </span>
              <span className="text-slate-300" aria-hidden="true">
                /
              </span>
              <h1 className="font-display font-bold text-slate-900 truncate">
                {activeTitle}
              </h1>
              <span className="hidden sm:inline font-mono text-[11px] text-slate-400 whitespace-nowrap">
                v{WJF_STUDIO_VERSION} {WJF_RELEASE_STAGE}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void triggerManualRefresh()}
              disabled={refreshing}
              aria-label="Refresh console data"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin text-teal-700' : ''}`}
                aria-hidden="true"
              />
              {refreshing ? 'Refreshing...' : 'Refresh'}
            </button>
            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
              Sign Out
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-8 max-w-7xl w-full mx-auto">
          {actionError && (
            <div
              role="alert"
              className="mb-6 flex items-center justify-between gap-4 text-xs text-red-800 bg-red-50 border border-red-200 rounded-md px-4 py-2.5"
            >
              <span>{actionError}</span>
              <button
                type="button"
                onClick={() => setActionError(null)}
                className="font-medium underline"
              >
                Dismiss
              </button>
            </div>
          )}

          <motion.div
            key={activeSection}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.14 }}
          >
            {activeSection === 'overview' && (
              <OverviewSection
                data={data}
                origin={origin}
                onNavigate={selectSection}
                onDownloadExport={handleDownloadExport}
              />
            )}
            {activeSection === 'auth' && (
              <AuthSection data={data} onAdminAction={handleAdminAction} />
            )}
            {activeSection === 'database' && (
              <DatabaseSection
                data={data}
                authToken={authToken}
                onAdminAction={handleAdminAction}
                onDownloadExport={handleDownloadExport}
                onRefresh={onRefresh}
              />
            )}
            {activeSection === 'storage' && (
              <StorageSection
                data={data}
                origin={origin}
                authToken={authToken}
                onAdminAction={handleAdminAction}
                onRefresh={onRefresh}
              />
            )}
            {activeSection === 'functions' && (
              <FunctionsSection
                data={data}
                authToken={authToken}
                onAdminAction={handleAdminAction}
                onRefresh={onRefresh}
              />
            )}
            {activeSection === 'gateway' && (
              <GatewaySection
                data={data}
                origin={origin}
                onAdminAction={handleAdminAction}
              />
            )}
            {activeSection === 'mcp' && (
              <McpSection
                data={data}
                origin={origin}
                authToken={authToken}
                onAdminAction={handleAdminAction}
              />
            )}
            {activeSection === 'payments' && <PaymentGatewaySection />}
            {activeSection === 'analytics' && <AnalyticsSection data={data} />}
            {activeSection === 'server' && (
              <ServerStatusSection authToken={authToken} />
            )}
            {activeSection === 'terminal' && (
              <TerminalSection data={data} onAdminAction={handleAdminAction} />
            )}
            {activeSection === 'tokens' && (
              <TokensSection
                data={data}
                authToken={authToken}
                onRefresh={onRefresh}
                onAdminAction={handleAdminAction}
                onTokenIssued={onTokenIssued}
              />
            )}
            {activeSection === 'notifications' && (
              <NotificationsSection
                data={data}
                onAdminAction={handleAdminAction}
              />
            )}
            {activeSection === 'retention' && (
              <RetentionSection
                data={data}
                onAdminAction={handleAdminAction}
                onDownloadExport={handleDownloadExport}
              />
            )}
            {activeSection === 'updates' && (
              <UpdatesSection
                data={data}
                authToken={authToken}
                onRefresh={onRefresh}
              />
            )}
            {activeSection === 'security' && (
              <SecuritySection
                data={data}
                authToken={authToken}
                onRefresh={onRefresh}
                onWiped={onWiped}
                onWipeStateChange={onWipeStateChange}
              />
            )}
          </motion.div>
        </main>

        <footer className="border-t border-slate-200 bg-white px-4 sm:px-8 py-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
          <div>
            <span className="font-mono font-medium text-slate-700">
              WJ_Fikiyubir v{WJF_STUDIO_VERSION} {WJF_RELEASE_STAGE}
            </span>{' '}
            · Indefinite Beta · {WJF_AUDIT_NOTICE}
          </div>
          <button
            type="button"
            onClick={() => selectSection('security')}
            className="underline hover:text-slate-900 font-medium whitespace-nowrap"
          >
            {WJF_LICENSE_NAME}
          </button>
        </footer>
      </div>
    </div>
  );
}
