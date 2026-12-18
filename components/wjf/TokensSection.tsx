'use client';

import { useState, type FormEvent } from 'react';
import { KeyRound, RefreshCw, Trash2 } from 'lucide-react';
import type { ApiKeyScope } from '@/lib/wjf/types';
import type { IssuedTokenSecret } from './TokenOnboardingGate';
import type { OverviewData, SafeApiToken } from './types';

interface TokensSectionProps {
  data: OverviewData;
  authToken: string;
  onRefresh: () => Promise<void>;
  onAdminAction: (endpoint: string, body: unknown) => Promise<boolean>;
  onTokenIssued: (token: IssuedTokenSecret) => void;
}

function getTokenState(tok: SafeApiToken): 'active' | 'expired' | 'revoked' {
  if (tok.revoked) return 'revoked';
  if (tok.expiresAt && Date.parse(tok.expiresAt) <= Date.now()) return 'expired';
  return 'active';
}

export default function TokensSection({
  data,
  authToken,
  onRefresh,
  onAdminAction,
  onTokenIssued,
}: TokensSectionProps) {
  const [name, setName] = useState('');
  const [scope, setScope] = useState<ApiKeyScope>('public_anon');
  const [expiresInDays, setExpiresInDays] = useState<string>('0');
  const [note, setNote] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'expired' | 'revoked'>('all');
  const [createError, setCreateError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [rotatingId, setRotatingId] = useState<string | null>(null);

  async function handleCreateToken(e: FormEvent) {
    e.preventDefault();
    setCreateError(null);
    setActionError(null);
    setCreating(true);
    try {
      const res = await fetch('/api/admin/tokens', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          action: 'create_token',
          name,
          scope,
          expiresInDays: Number(expiresInDays),
          note,
        }),
      });
      const out = await res.json().catch(() => ({}));
      if (res.ok && out.rawToken) {
        const issuedName = out.token?.name ?? name.trim();
        const issuedScope = (out.token?.scope ?? scope) as ApiKeyScope;
        setName('');
        setNote('');
        await onRefresh();
        onTokenIssued({
          name: issuedName,
          scope: issuedScope,
          rawToken: out.rawToken,
        });
      } else {
        setCreateError(out.error || 'Failed to generate API token');
      }
    } catch {
      setCreateError('Network error while generating API token');
    } finally {
      setCreating(false);
    }
  }

  async function handleRotateToken(tok: SafeApiToken) {
    setActionError(null);
    setRotatingId(tok.id);
    try {
      const res = await fetch('/api/admin/tokens', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          action: 'rotate_token',
          tokenId: tok.id,
        }),
      });
      const out = await res.json().catch(() => ({}));
      if (res.ok && out.rawToken) {
        await onRefresh();
        onTokenIssued({
          name: `${tok.name} (Rotated)`,
          scope: tok.scope,
          rawToken: out.rawToken,
        });
      } else {
        setActionError(out.error || 'Failed to rotate API token');
      }
    } catch {
      setActionError('Network error while rotating API token');
    } finally {
      setRotatingId(null);
    }
  }

  const filteredTokens = data.apiTokens.filter((tok) => {
    if (statusFilter === 'all') return true;
    return getTokenState(tok) === statusFilter;
  });

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleCreateToken}
        className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
      >
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900">
            Issue API Token
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Tokens are hashed with SHA-256 on the server, support optional expiration, and track usage counts. Generating or rotating a token opens a locked one-time copy screen.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label htmlFor="tok-name" className="block text-xs font-medium text-slate-700 mb-1">
              Token Name
            </label>
            <input
              id="tok-name"
              type="text"
              required
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="static-portfolio-site"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
          </div>

          <div>
            <label htmlFor="tok-scope" className="block text-xs font-medium text-slate-700 mb-1">
              Access Scope
            </label>
            <select
              id="tok-scope"
              value={scope}
              onChange={(e) => setScope(e.target.value as ApiKeyScope)}
              className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md bg-white"
            >
              <option value="public_anon">public_anon (DB + Storage + Auth + Fn)</option>
              <option value="storage_rw">storage_rw (Private Buckets R/W)</option>
              <option value="mcp_agent">mcp_agent (MCP JSON-RPC Bridge)</option>
              <option value="service_role">service_role (Full API Access)</option>
            </select>
          </div>

          <div>
            <label htmlFor="tok-expiry" className="block text-xs font-medium text-slate-700 mb-1">
              Expiration
            </label>
            <select
              id="tok-expiry"
              value={expiresInDays}
              onChange={(e) => setExpiresInDays(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
            >
              <option value="0">Never expires</option>
              <option value="7">7 days</option>
              <option value="30">30 days</option>
              <option value="90">90 days</option>
              <option value="365">1 year</option>
            </select>
          </div>

          <div>
            <label htmlFor="tok-note" className="block text-xs font-medium text-slate-700 mb-1">
              Note (Optional)
            </label>
            <input
              id="tok-note"
              type="text"
              maxLength={200}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Codex CLI, Claude Code, Antigravity, OpenCode"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-teal-700"
            />
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={creating}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap"
          >
            <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
            {creating ? 'Generating...' : 'Generate API Token'}
          </button>
        </div>

        {createError && (
          <div
            role="alert"
            className="text-xs text-red-700 bg-red-50 border border-red-200 px-3 py-2 rounded-md"
          >
            {createError}
          </div>
        )}
      </form>

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Issued Tokens ({filteredTokens.length}
            {statusFilter !== 'all' ? ` of ${data.apiTokens.length}` : ''})
          </h2>

          {data.apiTokens.length > 0 && (
            <div className="flex items-center gap-2">
              <label htmlFor="tok-filter" className="text-xs text-slate-500">
                Filter:
              </label>
              <select
                id="tok-filter"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
                className="px-2.5 py-1 text-xs border border-slate-300 rounded-md bg-white"
              >
                <option value="all">All</option>
                <option value="active">Active</option>
                <option value="expired">Expired</option>
                <option value="revoked">Revoked</option>
              </select>
            </div>
          )}
        </div>

        {actionError && (
          <div
            role="alert"
            className="m-4 text-xs text-red-700 bg-red-50 border border-red-200 px-3 py-2 rounded-md"
          >
            {actionError}
          </div>
        )}

        {filteredTokens.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            {data.apiTokens.length === 0
              ? 'No API tokens issued yet. Generate one above to connect your static site or backend client.'
              : 'No API tokens match the selected filter.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 font-medium">
                  <th className="py-2.5 px-4">Name</th>
                  <th className="py-2.5 px-4">Prefix</th>
                  <th className="py-2.5 px-4">Scope</th>
                  <th className="py-2.5 px-4">State</th>
                  <th className="py-2.5 px-4">Expires</th>
                  <th className="py-2.5 px-4">Usage</th>
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredTokens.map((tok) => {
                  const tokenState = getTokenState(tok);
                  return (
                    <tr key={tok.id} className="hover:bg-slate-50">
                      <td className="py-2.5 px-4">
                        <div className="font-medium text-slate-900">{tok.name}</div>
                        {tok.note && (
                          <div className="text-[11px] text-slate-500 mt-0.5">{tok.note}</div>
                        )}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-700">{tok.prefix}...</td>
                      <td className="py-2.5 px-4 font-mono text-slate-700">{tok.scope}</td>
                      <td className="py-2.5 px-4">
                        <span
                          className={
                            tokenState === 'revoked'
                              ? 'text-red-700 font-medium'
                              : tokenState === 'expired'
                              ? 'text-amber-700 font-medium'
                              : 'text-green-700 font-medium'
                          }
                        >
                          {tokenState === 'revoked'
                            ? 'Revoked'
                            : tokenState === 'expired'
                            ? 'Expired'
                            : 'Active'}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-500 tabular-nums">
                        {tok.expiresAt ? new Date(tok.expiresAt).toLocaleDateString() : 'Never'}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600 tabular-nums">
                        <div className="font-mono">{tok.usageCount ?? 0} calls</div>
                        <div className="text-[11px] text-slate-400">
                          {tok.lastUsedAt
                            ? `Last: ${new Date(tok.lastUsedAt).toLocaleString()}`
                            : 'Never used'}
                        </div>
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <div className="inline-flex items-center gap-3">
                          {!tok.revoked && (
                            <button
                              type="button"
                              disabled={rotatingId === tok.id}
                              aria-label={`Rotate token ${tok.name}`}
                              onClick={() => void handleRotateToken(tok)}
                              className="inline-flex items-center gap-1 text-teal-700 hover:text-teal-900 font-medium disabled:text-slate-400"
                            >
                              <RefreshCw
                                className={`w-3 h-3 ${rotatingId === tok.id ? 'animate-spin' : ''}`}
                                aria-hidden="true"
                              />
                              {rotatingId === tok.id ? 'Rotating...' : 'Rotate'}
                            </button>
                          )}
                          {!tok.revoked && (
                            <button
                              type="button"
                              onClick={() =>
                                onAdminAction('/api/admin/tokens', {
                                  action: 'revoke_token',
                                  tokenId: tok.id,
                                })
                              }
                              className="text-amber-700 hover:text-amber-900 underline"
                            >
                              Revoke
                            </button>
                          )}
                          <button
                            type="button"
                            aria-label={`Delete token ${tok.name}`}
                            onClick={() =>
                              onAdminAction('/api/admin/tokens', {
                                action: 'delete_token',
                                tokenId: tok.id,
                              })
                            }
                            className="inline-flex items-center p-1 text-slate-400 hover:text-red-700"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
