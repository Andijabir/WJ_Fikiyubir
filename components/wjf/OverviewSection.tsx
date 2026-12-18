'use client';

import { useState } from 'react';
import { ArrowUpRight, Check, Copy, Download, ExternalLink } from 'lucide-react';
import type { NavSectionId, OverviewData } from './types';

interface OverviewSectionProps {
  data: OverviewData;
  origin: string;
  onNavigate: (section: NavSectionId) => void;
  onDownloadExport: (format: 'sql' | 'json') => void;
}

export default function OverviewSection({
  data,
  origin,
  onNavigate,
  onDownloadExport,
}: OverviewSectionProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [snippetTab, setSnippetTab] = useState<'storage' | 'database' | 'auth'>('storage');

  const baseUrl = origin || 'http://localhost:3000';
  const apiKeyDisplay = 'YOUR_WJF_API_KEY';
  const installCmd =
    'curl -fsSL https://raw.githubusercontent.com/Andijabir/WJ_Fikiyubir/main/public/install.sh | sudo bash';

  function copyText(id: string, text: string) {
    navigator.clipboard?.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  }

  const storageSnippet = `// 1. Upload an image from your website or app
const form = new FormData();
form.append('file', fileInput.files[0]);
form.append('bucket', 'public-assets');

const uploadRes = await fetch('${baseUrl}/api/v1/storage/upload', {
  method: 'POST',
  headers: { 'Authorization': 'Bearer ${apiKeyDisplay}' },
  body: form,
});
const { url } = await uploadRes.json();

// 2. Render or fetch the stored image anywhere:
// <img src="${baseUrl}/api/v1/storage/files/public-assets/your-file.png" alt="Uploaded image" />`;

  const databaseSnippet = `// Read rows from PostgreSQL / WJF table
const res = await fetch('${baseUrl}/api/v1/db/posts?limit=20', {
  headers: { 'Authorization': 'Bearer ${apiKeyDisplay}' },
});
const { data } = await res.json();

// Insert a new row
await fetch('${baseUrl}/api/v1/db/posts', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Authorization': 'Bearer ${apiKeyDisplay}',
  },
  body: JSON.stringify({ title: 'Hello from Static Site', published: true }),
});`;

  const authSnippet = `// Register & Sign In end-users in your own frontend
const res = await fetch('${baseUrl}/api/v1/auth/register', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Authorization': 'Bearer ${apiKeyDisplay}',
  },
  body: JSON.stringify({
    email: 'user@example.com',
    name: 'Alex',
    password: 'StrongPassword123',
  }),
});
const { token, user } = await res.json();`;

  const activeSnippet =
    snippetTab === 'storage'
      ? storageSnippet
      : snippetTab === 'database'
      ? databaseSnippet
      : authSnippet;

  const totalStorageBytes = data.objects.reduce((acc, o) => acc + o.sizeBytes, 0);
  const activeTokensCount = data.apiTokens.filter((t) => !t.revoked).length;

  return (
    <div className="space-y-6">
      {/* Summary Metrics Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <button
          type="button"
          onClick={() => onNavigate('database')}
          className="group text-left bg-white border border-slate-200 hover:border-teal-600/60 rounded-lg p-4 sm:p-5 transition-colors"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-500">Database Tables</span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-teal-700 transition-colors" aria-hidden="true" />
          </div>
          <div className="mt-1.5 text-2xl font-display font-bold text-slate-900 tabular-nums">
            {data.tables.length}
          </div>
          <span className="mt-1 block text-xs text-slate-600">
            {data.postgres.mode === 'postgresql' ? 'PostgreSQL Connected' : 'Embedded SQL Store'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('storage')}
          className="group text-left bg-white border border-slate-200 hover:border-teal-600/60 rounded-lg p-4 sm:p-5 transition-colors"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-500">Storage Objects</span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-teal-700 transition-colors" aria-hidden="true" />
          </div>
          <div className="mt-1.5 text-2xl font-display font-bold text-slate-900 tabular-nums">
            {data.objects.length}
          </div>
          <span className="mt-1 block text-xs text-slate-600 tabular-nums">
            {data.buckets.length} buckets · {(totalStorageBytes / 1024).toFixed(1)} KB
          </span>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('auth')}
          className="group text-left bg-white border border-slate-200 hover:border-teal-600/60 rounded-lg p-4 sm:p-5 transition-colors"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-500">Registered App Users</span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-teal-700 transition-colors" aria-hidden="true" />
          </div>
          <div className="mt-1.5 text-2xl font-display font-bold text-slate-900 tabular-nums">
            {data.appUsers.length}
          </div>
          <span className="mt-1 block text-xs text-slate-600">
            {data.authPolicy.allowPublicSignup ? 'Public signup open' : 'Invite only'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('tokens')}
          className="group text-left bg-white border border-slate-200 hover:border-teal-600/60 rounded-lg p-4 sm:p-5 transition-colors"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-500">Active API Tokens</span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-teal-700 transition-colors" aria-hidden="true" />
          </div>
          <div className="mt-1.5 text-2xl font-display font-bold text-slate-900 tabular-nums">
            {activeTokensCount}
          </div>
          <span className="mt-1 block text-xs text-slate-600 tabular-nums">
            {data.functions.length} functions · {data.gatewayRoutes.length} routes
          </span>
        </button>
      </div>

      {/* Self-Host One-Line Installer + Portability */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                One-Line Self-Hosted Server Deployment
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Run on any Ubuntu, Debian, or Linux VPS to install Docker, PostgreSQL 16, and WJ_Fikiyubir.
              </p>
            </div>
            <div className="flex items-center gap-3">
              <a
                href="/api/install.sh"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:underline whitespace-nowrap"
              >
                Inspect install.sh
                <ExternalLink className="w-3 h-3" aria-hidden="true" />
              </a>
              <button
                type="button"
                onClick={() => copyText('install-cmd', installCmd)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md whitespace-nowrap"
              >
                {copiedId === 'install-cmd' ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-teal-700" aria-hidden="true" />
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
          </div>
          <pre className="bg-slate-900 text-slate-100 font-mono text-xs px-4 py-3 rounded-md overflow-x-auto">
            {installCmd}
          </pre>
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
            <span>Port: 3000 (WJF_PORT)</span>
            <span aria-hidden="true">·</span>
            <span>Includes: PostgreSQL 16 + Storage + Backups Volume</span>
            <span aria-hidden="true">·</span>
            <span>Host uninstall: pass <span className="font-mono">--uninstall</span></span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col justify-between">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              No Vendor Lock-In Export
            </h2>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed">
              Export your complete PostgreSQL schema, table data, functions, and gateway routes at any moment.
            </p>
          </div>
          <div className="mt-4 flex flex-col gap-2">
            <button
              type="button"
              onClick={() => onDownloadExport('sql')}
              className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              Download PostgreSQL (.sql)
            </button>
            <button
              type="button"
              onClick={() => onDownloadExport('json')}
              className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              Download Portable Bundle (.json)
            </button>
          </div>
        </div>
      </div>

      {/* Public API Implant Snippet */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Public API Integration for Static Sites & Apps
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Endpoint base: <span className="font-mono text-slate-700">{baseUrl}/api/v1</span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 border border-slate-200 rounded-lg">
            <button
              type="button"
              onClick={() => setSnippetTab('storage')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                snippetTab === 'storage'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Image Upload & Fetch
            </button>
            <button
              type="button"
              onClick={() => setSnippetTab('database')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                snippetTab === 'database'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Database CRUD
            </button>
            <button
              type="button"
              onClick={() => setSnippetTab('auth')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                snippetTab === 'auth'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              User Auth
            </button>
          </div>
        </div>

        <div className="relative">
          <button
            type="button"
            onClick={() => copyText('api-snippet', activeSnippet)}
            className="absolute top-2.5 right-2.5 inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded whitespace-nowrap"
          >
            {copiedId === 'api-snippet' ? (
              <>
                <Check className="w-3.5 h-3.5 text-teal-400" aria-hidden="true" />
                Copied
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                Copy
              </>
            )}
          </button>
          <pre className="bg-slate-900 text-slate-100 font-mono text-xs p-4 pt-11 sm:pt-4 sm:pr-24 rounded-md overflow-x-auto leading-relaxed">
            {activeSnippet}
          </pre>
        </div>
      </div>
    </div>
  );
}
