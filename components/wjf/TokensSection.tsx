'use client';

import { useState, type FormEvent } from 'react';
import { KeyRound, Trash2 } from 'lucide-react';
import type { ApiKeyScope } from '@/lib/wjf/types';
import type { IssuedTokenSecret } from './TokenOnboardingGate';
import type { OverviewData } from './types';

interface TokensSectionProps {
  data: OverviewData;
  authToken: string;
  onRefresh: () => Promise<void>;
  onAdminAction: (endpoint: string, body: unknown) => Promise<boolean>;
  onTokenIssued: (token: IssuedTokenSecret) => void;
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
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  async function handleCreateToken(e: FormEvent) {
    e.preventDefault();
    setCreateError(null);
    setCreating(true);
    try {
      const res = await fetch('/api/admin/tokens', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ action: 'create_token', name, scope }),
      });
      const out = await res.json().catch(() => ({}));
      if (res.ok && out.rawToken) {
        const issuedName = out.token?.name ?? name.trim();
        const issuedScope = (out.token?.scope ?? scope) as ApiKeyScope;
        setName('');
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
            Tokens are hashed with SHA-256 on the server. Generating a token opens a locked one-time copy screen before returning to WJF.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-1">
            <label htmlFor="tok-name" className="block text-xs font-medium text-slate-700 mb-1">
              Token Name
            </label>
            <input
              id="tok-name"
              type="text"
              required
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

          <div className="flex items-end">
            <button
              type="submit"
              disabled={creating}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap"
            >
              <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
              {creating ? 'Generating...' : 'Generate API Token'}
            </button>
          </div>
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
        <div className="p-4 border-b border-slate-200">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Issued Tokens ({data.apiTokens.length})
          </h2>
        </div>

        {data.apiTokens.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No API tokens issued yet. Generate one above to connect your static site or backend client.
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
                  <th className="py-2.5 px-4">Last Used</th>
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.apiTokens.map((tok) => (
                  <tr key={tok.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 font-medium text-slate-900">{tok.name}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-700">{tok.prefix}...</td>
                    <td className="py-2.5 px-4 font-mono text-slate-700">{tok.scope}</td>
                    <td className="py-2.5 px-4">
                      <span className={tok.revoked ? 'text-red-700 font-medium' : 'text-green-700 font-medium'}>
                        {tok.revoked ? 'Revoked' : 'Active'}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-500 tabular-nums">
                      {tok.lastUsedAt ? new Date(tok.lastUsedAt).toLocaleString() : 'Never'}
                    </td>
                    <td className="py-2.5 px-4 text-right space-x-2">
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
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
