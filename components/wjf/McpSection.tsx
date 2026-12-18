'use client';

import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  Copy,
  Globe,
  KeyRound,
  Play,
  Radio,
  RefreshCw,
  ShieldAlert,
  Square,
  XCircle,
} from 'lucide-react';
import { copyTextSafely } from '@/lib/wjf/clipboard';
import {
  buildWjfMcpClientPresets,
  type WjfMcpClientId,
} from '@/lib/wjf/mcp-clients';
import { getWjfMcpDocSections } from '@/lib/wjf/mcp-docs';
import {
  isAiStudioPreviewOrigin,
  isLocalhostOrigin,
  normalizePublicBaseUrl,
} from '@/lib/wjf/mcp-transport';
import type { McpMode, OverviewData, SafeMcpProposal } from './types';

interface McpSectionProps {
  data: OverviewData;
  origin: string;
  authToken: string;
  onAdminAction: (endpoint: string, body: unknown) => Promise<boolean>;
}

const MODE_OPTIONS: Array<{
  id: McpMode;
  label: string;
  summary: string;
}> = [
  {
    id: 'read_only',
    label: 'Read-Only',
    summary: 'Inspect tables, storage, and server health only. No writes or proposals.',
  },
  {
    id: 'read_propose',
    label: 'Read & Propose',
    summary:
      'AI proposes code and gives you a 6-char Challenge Code. Review the code in WJF before issuing a Response Code for AI to commit.',
  },
  {
    id: 'full_authority',
    label: 'Full Authority',
    summary: 'AI can directly deploy functions, SQL changes, and routes immediately.',
  },
];

const DEFAULT_TOOL_ARGS: Record<string, string> = {
  get_mcp_docs: '{"topic": "all"}',
  manage_auth: '{"action": "list_users"}',
  query_database: '{"sql": "SHOW TABLES"}',
  list_storage: '{}',
  delete_storage_object: '{"bucket": "public-assets", "key": "wjf-sample-banner.svg"}',
  list_functions: '{}',
  invoke_function: '{"slug": "hello-world", "input": {"ping": true}}',
  manage_gateway: '{"action": "list_routes"}',
  get_analytics: '{"limit": 20}',
  get_server_health: '{}',
  run_terminal: '{"command": "wjf status"}',
  list_notifications: '{"limit": 20}',
  manage_retention: '{"action": "list_policies"}',
  propose_change: JSON.stringify(
    {
      kind: 'function',
      title: 'Add status ping handler',
      payload: {
        slug: 'ai-ping',
        name: 'AI Ping',
        code: 'return { ok: true, from: "mcp-proposal", input };',
      },
    },
    null,
    2
  ),
  submit_response: '{"challengeCode": "", "responseCode": ""}',
  apply_change: JSON.stringify(
    {
      kind: 'function',
      title: 'Direct AI handler',
      payload: {
        slug: 'ai-direct',
        name: 'AI Direct',
        code: 'return { ok: true, mode: "full_authority" };',
      },
    },
    null,
    2
  ),
};

export default function McpSection({
  data,
  origin,
  authToken,
  onAdminAction,
}: McpSectionProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [rpcMethod, setRpcMethod] = useState<'initialize' | 'ping' | 'tools/list' | 'tools/call'>(
    'tools/list'
  );
  const [authHeaderMode, setAuthHeaderMode] = useState<'bearer' | 'raw' | 'x-wjf-key'>('bearer');
  const [responseMode, setResponseMode] = useState<'json' | 'sse'>('json');
  const [toolName, setToolName] = useState('propose_change');
  const [toolArgs, setToolArgs] = useState(DEFAULT_TOOL_ARGS.propose_change);
  const [rpcResponse, setRpcResponse] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  // Public Base URL & One-Click Tunnel state
  const [publicUrlInput, setPublicUrlInput] = useState(data.mcp.publicBaseUrl ?? '');
  const [savingPublicUrl, setSavingPublicUrl] = useState(false);
  const [publicUrlError, setPublicUrlError] = useState<string | null>(null);
  const [publicUrlSaved, setPublicUrlSaved] = useState(false);
  const [tunnelBusy, setTunnelBusy] = useState(false);
  const [tunnelError, setTunnelError] = useState<string | null>(data.tunnel?.error ?? null);

  // Read & Propose Handshake state
  const [challengeInput, setChallengeInput] = useState('');
  const [lookedUpProposal, setLookedUpProposal] = useState<SafeMcpProposal | null>(null);
  const [lookingUp, setLookingUp] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [pulledResult, setPulledResult] = useState<{
    challengeCode: string;
    responseCode: string;
    title: string;
  } | null>(null);
  const [handshakeError, setHandshakeError] = useState<string | null>(null);
  const [docsTab, setDocsTab] = useState<'modes' | 'payloads' | 'handler' | 'storage' | 'ui'>(
    'modes'
  );
  const [collapsedProposalIds, setCollapsedProposalIds] = useState<Record<string, boolean>>({});
  const [expandedProposalIds, setExpandedProposalIds] = useState<Record<string, boolean>>({});
  const [showFullAuthGate, setShowFullAuthGate] = useState(false);
  const [fullAuthAck, setFullAuthAck] = useState(false);
  const [fullAuthPhrase, setFullAuthPhrase] = useState('');
  const [fullAuthError, setFullAuthError] = useState<string | null>(null);
  const [fullAuthBusy, setFullAuthBusy] = useState(false);

  const [selectedClient, setSelectedClient] = useState<WjfMcpClientId>('generic');

  const fallbackOrigin = origin || 'http://localhost:3000';
  const effectiveOrigin = data.mcp.publicBaseUrl || fallbackOrigin;
  const mcpUrl = `${effectiveOrigin}${data.mcp.endpointPath}`;
  const docsUrl = `${effectiveOrigin}/api/v1/mcp/docs`;
  const docSections = getWjfMcpDocSections(effectiveOrigin);
  const isPreviewOrigin = isAiStudioPreviewOrigin(origin);
  const isLocalOrigin = isLocalhostOrigin(origin);
  const tunnelRunning = data.tunnel?.status === 'running' && Boolean(data.tunnel.url);
  const tokenAuthLocked =
    data.mcp.mode === 'full_authority' || Boolean(data.mcp.publicBaseUrl) || tunnelRunning;
  const activeTunnelError = tunnelError ?? data.tunnel?.error ?? null;

  const clientPresets = buildWjfMcpClientPresets(mcpUrl);
  const activeClientPreset =
    clientPresets.find((preset) => preset.id === selectedClient) ?? clientPresets[0];

  function copyValue(id: string, text: string) {
    copyTextSafely(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  }

  async function handleSavePublicUrl(e: FormEvent) {
    e.preventDefault();
    setPublicUrlError(null);
    setPublicUrlSaved(false);
    const check = normalizePublicBaseUrl(publicUrlInput);
    if (!check.ok) {
      setPublicUrlError(check.error);
      return;
    }
    setSavingPublicUrl(true);
    try {
      const ok = await onAdminAction('/api/admin/mcp', {
        publicBaseUrl: check.url ?? '',
      });
      if (ok) {
        setPublicUrlInput(check.url ?? '');
        setPublicUrlSaved(true);
        setTimeout(() => setPublicUrlSaved(false), 2000);
      }
    } finally {
      setSavingPublicUrl(false);
    }
  }

  async function handleClearPublicUrl() {
    setPublicUrlError(null);
    setPublicUrlSaved(false);
    setSavingPublicUrl(true);
    try {
      const ok = await onAdminAction('/api/admin/mcp', { publicBaseUrl: '' });
      if (ok) {
        setPublicUrlInput('');
      }
    } finally {
      setSavingPublicUrl(false);
    }
  }

  async function handleStartTunnel() {
    setTunnelBusy(true);
    setTunnelError(null);
    try {
      const res = await fetch('/api/admin/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ action: 'start_tunnel' }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) {
        setTunnelError(out.error || 'Unable to start Cloudflared tunnel');
      } else if (out.tunnel?.url) {
        setPublicUrlInput(out.tunnel.url);
      }
      await onAdminAction('/api/admin/mcp', {});
    } catch {
      setTunnelError('Network error while starting Cloudflared tunnel');
    } finally {
      setTunnelBusy(false);
    }
  }

  async function handleStopTunnel() {
    setTunnelBusy(true);
    setTunnelError(null);
    try {
      const ok = await onAdminAction('/api/admin/mcp', { action: 'stop_tunnel' });
      if (ok && /\.trycloudflare\.com$/i.test(publicUrlInput.trim())) {
        setPublicUrlInput('');
      }
    } finally {
      setTunnelBusy(false);
    }
  }

  const [pendingFlags, setPendingFlags] = useState<Partial<Record<'requireToken' | 'censored', boolean>>>({});

  async function toggleFlag(key: 'requireToken' | 'censored', next: boolean) {
    setPendingFlags((prev) => ({ ...prev, [key]: next }));
    try {
      await onAdminAction('/api/admin/mcp', { [key]: next });
    } finally {
      setPendingFlags((prev) => {
        const copy = { ...prev };
        delete copy[key];
        return copy;
      });
    }
  }

  async function toggleTool(key: keyof typeof data.mcp.allowedTools) {
    await onAdminAction('/api/admin/mcp', {
      allowedTools: {
        [key]: !data.mcp.allowedTools[key],
      },
    });
  }

  async function handleSelectMode(mode: McpMode) {
    if (mode === 'full_authority' && data.mcp.mode !== 'full_authority') {
      setFullAuthAck(false);
      setFullAuthPhrase('');
      setFullAuthError(null);
      setShowFullAuthGate(true);
      return;
    }
    setShowFullAuthGate(false);
    await onAdminAction('/api/admin/mcp', { mode });
  }

  async function handleConfirmFullAuthority(e: FormEvent) {
    e.preventDefault();
    if (!fullAuthAck) {
      setFullAuthError('Confirm that you understand the prompt-injection risks.');
      return;
    }
    if (fullAuthPhrase.trim() !== 'ENABLE FULL AUTHORITY') {
      setFullAuthError('Type ENABLE FULL AUTHORITY exactly to continue.');
      return;
    }
    setFullAuthBusy(true);
    setFullAuthError(null);
    try {
      const ok = await onAdminAction('/api/admin/mcp', {
        mode: 'full_authority',
        confirmFullAuthority: 'ENABLE FULL AUTHORITY',
      });
      if (ok) {
        setShowFullAuthGate(false);
        setFullAuthAck(false);
        setFullAuthPhrase('');
      } else {
        setFullAuthError('Failed to enable Full Authority mode.');
      }
    } finally {
      setFullAuthBusy(false);
    }
  }

  const normalizedChallenge = challengeInput.trim().toLowerCase();
  const reviewedProposal =
    (/^[a-z0-9]{6}$/.test(normalizedChallenge) &&
      (data.mcpProposals.find(
        (p) => p.challengeCode === normalizedChallenge && p.status === 'awaiting_response'
      ) ??
        data.mcpProposals.find((p) => p.challengeCode === normalizedChallenge) ??
        (lookedUpProposal?.challengeCode === normalizedChallenge ? lookedUpProposal : null))) ||
    null;

  function handleChallengeChange(nextValue: string) {
    setChallengeInput(nextValue);
    setHandshakeError(null);
    const norm = nextValue.trim().toLowerCase();
    if (!/^[a-z0-9]{6}$/.test(norm)) {
      setLookedUpProposal(null);
      setPulledResult(null);
      setLookingUp(false);
    } else {
      setLookingUp(true);
    }
  }

  useEffect(() => {
    if (!/^[a-z0-9]{6}$/.test(normalizedChallenge)) {
      return;
    }

    let cancelled = false;
    void fetch('/api/admin/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({
        action: 'lookup_challenge',
        challengeCode: normalizedChallenge,
      }),
    })
      .then(async (res) => {
        const out = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (res.ok && out.proposal) {
          setLookedUpProposal(out.proposal as SafeMcpProposal);
          if (out.proposal.responseCode) {
            setPulledResult({
              challengeCode: out.proposal.challengeCode,
              responseCode: out.proposal.responseCode,
              title: out.proposal.title,
            });
          } else {
            setPulledResult(null);
          }
        } else {
          setLookedUpProposal(null);
          setPulledResult(null);
          setHandshakeError(out.error || `No proposal found for challenge "${normalizedChallenge}"`);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHandshakeError('Network error looking up challenge code');
        }
      })
      .finally(() => {
        if (!cancelled) setLookingUp(false);
      });

    return () => {
      cancelled = true;
    };
  }, [normalizedChallenge, authToken]);

  async function handlePullResponse(e: FormEvent) {
    e.preventDefault();
    setHandshakeError(null);
    setPulledResult(null);
    setPulling(true);
    try {
      const res = await fetch('/api/admin/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          action: 'pull_response',
          challengeCode: normalizedChallenge,
        }),
      });
      const out = await res.json();
      if (!res.ok) {
        setHandshakeError(out.error || 'Failed to generate response code');
        return;
      }
      setPulledResult({
        challengeCode: out.challengeCode,
        responseCode: out.responseCode,
        title: out.title,
      });
      await onAdminAction('/api/admin/mcp', {});
    } catch {
      setHandshakeError('Network error generating response code');
    } finally {
      setPulling(false);
    }
  }

  async function runMcpTest() {
    setTesting(true);
    setRpcResponse(null);
    let parsedArgs: Record<string, unknown> = {};
    if (rpcMethod === 'tools/call') {
      try {
        parsedArgs = JSON.parse(toolArgs);
      } catch {
        setRpcResponse('Invalid JSON arguments');
        setTesting(false);
        return;
      }
    }

    const payload =
      rpcMethod === 'initialize'
        ? {
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: '2025-03-26',
              clientInfo: { name: 'wjf-console-tester', version: '1.0.0' },
              capabilities: {},
            },
          }
        : rpcMethod === 'ping'
        ? { jsonrpc: '2.0', id: 1, method: 'ping' }
        : rpcMethod === 'tools/list'
        ? { jsonrpc: '2.0', id: 1, method: 'tools/list' }
        : {
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: toolName, arguments: parsedArgs },
          };

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: responseMode === 'sse' ? 'text/event-stream' : 'application/json, text/event-stream',
    };
    if (authHeaderMode === 'bearer') {
      headers.Authorization = `Bearer ${authToken}`;
    } else if (authHeaderMode === 'raw') {
      headers.Authorization = authToken;
    } else {
      headers['x-wjf-key'] = authToken;
    }

    try {
      const res = await fetch('/api/v1/mcp', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      const sessionHeader = res.headers.get('mcp-session-id');
      const contentType = res.headers.get('content-type') || '';
      const rawText = await res.text();
      let formattedBody = rawText;
      if (contentType.includes('application/json')) {
        try {
          formattedBody = JSON.stringify(JSON.parse(rawText), null, 2);
        } catch {
          formattedBody = rawText;
        }
      }
      setRpcResponse(
        `HTTP ${res.status} · Content-Type: ${contentType || 'unknown'}${
          sessionHeader ? ` · Mcp-Session-Id: ${sessionHeader}` : ''
        }\n\n${formattedBody}`
      );
      if (
        rpcMethod === 'tools/call' &&
        (toolName === 'propose_change' ||
          toolName === 'submit_response' ||
          toolName === 'apply_change' ||
          toolName === 'run_terminal')
      ) {
        await onAdminAction('/api/admin/mcp', {});
      }
    } catch {
      setRpcResponse('Failed to reach MCP endpoint');
    } finally {
      setTesting(false);
    }
  }

  function formatProposalPreview(proposal: SafeMcpProposal): string {
    if (proposal.kind === 'function') {
      return `// Function: /api/v1/fn/${proposal.payload.slug}\n${proposal.payload.code ?? ''}`;
    }
    if (proposal.kind === 'sql') {
      return proposal.payload.sql ?? '';
    }
    if (proposal.kind === 'storage_delete') {
      return `DELETE STORAGE OBJECT: ${proposal.payload.bucket ?? ''}/${proposal.payload.key ?? ''}`;
    }
    return `${proposal.payload.method ?? 'GET'} /api/v1/gw${proposal.payload.pathPrefix} -> ${proposal.payload.targetType}:${proposal.payload.targetValue}`;
  }

  return (
    <div className="space-y-6">
      {isPreviewOrigin && !data.mcp.publicBaseUrl && (
        <div
          role="alert"
          className="bg-amber-50 border border-amber-300 rounded-lg p-4 flex items-start gap-3 text-xs text-amber-950"
        >
          <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1">
            <div className="font-display font-semibold text-sm">
              AI Studio Preview URL Blocks External MCP Agents (HTTP 302)
            </div>
            <p className="text-amber-900 leading-relaxed">
              This preview link (<span className="font-mono">{origin}</span>) sits behind a platform browser cookie check, so external MCP agents (Codex CLI, Claude Code, Antigravity, Grok Build, OpenCode, Pi, OpenBot) receive a <span className="font-mono">302</span> redirect before reaching <span className="font-mono">/api/v1/mcp</span>. Click <strong>Start Cloudflared Tunnel</strong> below to expose a live public link for any MCP client, or save a custom domain URL.
            </p>
          </div>
        </div>
      )}

      {!isPreviewOrigin && isLocalOrigin && !data.mcp.publicBaseUrl && (
        <div className="bg-white border border-slate-200 rounded-lg px-4 py-3 flex items-start gap-2.5 text-xs text-slate-700">
          <Globe className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" aria-hidden="true" />
          <span>
            Currently viewing on <span className="font-mono text-slate-900">{fallbackOrigin}</span>. Compatible with Codex CLI, Claude Code, Antigravity, Grok Build, OpenCode, Pi, OpenBot, and any MCP client — or click <strong>Start Cloudflared Tunnel</strong> below to expose a public HTTPS endpoint.
          </span>
        </div>
      )}

      {/* 3-Mode Authority Selector */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              MCP Agent Authority Mode
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Choose how connected AI agents interact with your WJ_Fikiyubir backend at{' '}
              <span data-testid="mcp-active-endpoint-url" className="font-mono text-slate-700">
                {mcpUrl}
              </span>
              .
            </p>
          </div>
          <button
            type="button"
            onClick={() => onAdminAction('/api/admin/mcp', { enabled: !data.mcp.enabled })}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
              data.mcp.enabled
                ? 'bg-teal-700 text-white hover:bg-teal-800'
                : 'bg-slate-200 text-slate-800 hover:bg-slate-300'
            }`}
          >
            {data.mcp.enabled ? 'MCP Enabled' : 'MCP Disabled'}
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {MODE_OPTIONS.map((opt) => {
            const active = data.mcp.mode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                onClick={() => handleSelectMode(opt.id)}
                className={`text-left p-4 rounded-lg border transition-colors ${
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
                <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">{opt.summary}</p>
              </button>
            );
          })}
        </div>

        {showFullAuthGate && data.mcp.mode !== 'full_authority' && (
          <form
            onSubmit={handleConfirmFullAuthority}
            role="dialog"
            aria-labelledby="full-auth-gate-title"
            className="border border-amber-300 bg-amber-50 rounded-lg p-4 space-y-3"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1">
                <h3 id="full-auth-gate-title" className="font-display text-sm font-bold text-amber-950">
                  Confirm Full Authority Activation
                </h3>
                <p className="text-xs text-amber-900 leading-relaxed">
                  <strong>Read &amp; Propose</strong> is the recommended default. In <strong>Full Authority</strong> mode, an authenticated agent can immediately run SQL, deploy functions, and delete storage objects—untrusted data read by an agent could trigger prompt injection. Token authentication will be locked ON.
                </p>
              </div>
            </div>

            <label className="flex items-start gap-2 text-xs text-amber-950 cursor-pointer">
              <input
                type="checkbox"
                checked={fullAuthAck}
                onChange={(e) => setFullAuthAck(e.target.checked)}
                className="mt-0.5 rounded border-amber-400 text-amber-700"
              />
              <span>
                I understand prompt-injection risks and only enable Full Authority for trusted, monitored workflows.
              </span>
            </label>

            <div>
              <label htmlFor="wjf-full-auth-phrase" className="block text-xs font-medium text-amber-950 mb-1">
                Type <span className="font-mono font-bold">ENABLE FULL AUTHORITY</span> to unlock
              </label>
              <input
                id="wjf-full-auth-phrase"
                type="text"
                value={fullAuthPhrase}
                onChange={(e) => setFullAuthPhrase(e.target.value)}
                placeholder="ENABLE FULL AUTHORITY"
                className="w-full max-w-xs px-3 py-1.5 text-xs font-mono bg-white border border-amber-300 rounded-md"
              />
            </div>

            {fullAuthError && (
              <div role="alert" className="text-xs text-red-700 font-medium">
                {fullAuthError}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                disabled={fullAuthBusy}
                className="px-3.5 py-1.5 text-xs font-medium text-white bg-amber-800 hover:bg-amber-900 disabled:bg-slate-300 rounded-md"
              >
                {fullAuthBusy ? 'Enabling...' : 'Confirm & Enable Full Authority'}
              </button>
              <button
                type="button"
                onClick={() => setShowFullAuthGate(false)}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {data.mcp.mode === 'full_authority' && (
          <div
            role="alert"
            className="flex items-start gap-2.5 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-md px-3.5 py-2.5"
          >
            <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              Full Authority is active: authenticated MCP agents can deploy backend code, alter tables, and delete storage objects immediately. Token authentication is locked ON; if exposed over a public URL or tunnel, guard your <span className="font-mono">mcp_agent</span> token against leaks or prompt injection and prefer <strong>Read &amp; Propose</strong> for untrusted workflows.
            </span>
          </div>
        )}
      </div>

      {/* Read & Propose: Review-First Challenge-Response Handshake */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Read &amp; Propose: Code Review &amp; Response Handshake
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Human-in-the-loop verification flow before any proposed code, SQL, route, or storage delete commits.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void onAdminAction('/api/admin/mcp', {})}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Refresh Proposals
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs">
          <div className="border border-slate-200 rounded-md px-3 py-2 bg-slate-50/70">
            <span className="font-mono font-semibold text-slate-800">1. Propose</span>
            <p className="text-slate-600 mt-0.5">AI proposes changes and sends a 6-char Challenge Code.</p>
          </div>
          <div className="border border-slate-200 rounded-md px-3 py-2 bg-slate-50/70">
            <span className="font-mono font-semibold text-slate-800">2. Review</span>
            <p className="text-slate-600 mt-0.5">Enter the Challenge Code to inspect the exact diff/code first.</p>
          </div>
          <div className="border border-slate-200 rounded-md px-3 py-2 bg-slate-50/70">
            <span className="font-mono font-semibold text-slate-800">3. Commit</span>
            <p className="text-slate-600 mt-0.5">Give the generated Response Code back to your AI to commit.</p>
          </div>
        </div>

        {data.mcpHandshake && (
          <div
            data-testid="wjf-handshake-cycle-status"
            className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-md border text-xs tabular-nums ${
              data.mcpHandshake.rotationDeferred || data.mcpHandshake.activePayloadCount > 0
                ? 'bg-amber-50/70 border-amber-200 text-amber-900'
                : 'bg-slate-50 border-slate-200 text-slate-700'
            }`}
          >
            <span className="font-mono font-medium">
              Handshake Cycle #{data.mcpHandshake.epochId} (12h idle rotation)
            </span>
            <span>
              {data.mcpHandshake.rotationDeferred || data.mcpHandshake.activePayloadCount > 0
                ? `Rotation paused (${data.mcpHandshake.activePayloadCount} active proposal${
                    data.mcpHandshake.activePayloadCount === 1 ? '' : 's'
                  } awaiting review)`
                : `Next 12h rotation: ${new Date(data.mcpHandshake.nextRotationAt).toLocaleString()}`}
            </span>
          </div>
        )}

        <form
          onSubmit={handlePullResponse}
          className="space-y-4 pb-4 border-b border-slate-200"
        >
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label
                htmlFor="wjf-challenge-input"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Challenge Code from AI (6 chars)
              </label>
              <input
                id="wjf-challenge-input"
                type="text"
                maxLength={6}
                required
                value={challengeInput}
                onChange={(e) => handleChallengeChange(e.target.value)}
                placeholder="azx9jo"
                className="w-44 px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
              />
            </div>

            <button
              type="submit"
              disabled={
                pulling ||
                lookingUp ||
                !/^[a-z0-9]{6}$/.test(normalizedChallenge) ||
                (reviewedProposal !== null && reviewedProposal.status !== 'awaiting_response')
              }
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 disabled:text-slate-500 rounded-md whitespace-nowrap"
            >
              <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
              {pulling ? 'Generating...' : 'Approve Review & Generate Response Code'}
            </button>

            {pulledResult && (
              <div className="flex items-center gap-3 bg-slate-50 border border-slate-200 rounded-md px-3.5 py-2 text-xs">
                <div>
                  <span className="text-slate-500">Response Code for </span>
                  <span className="font-mono font-semibold text-slate-900">
                    {pulledResult.challengeCode}
                  </span>
                  <span className="text-slate-500">: </span>
                  <span
                    data-testid="wjf-response-code"
                    className="font-mono font-bold text-teal-800 text-sm"
                  >
                    {pulledResult.responseCode}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => copyValue('pulled-resp', pulledResult.responseCode)}
                  className="inline-flex items-center gap-1 text-teal-700 hover:text-teal-800 font-medium"
                >
                  {copiedId === 'pulled-resp' ? (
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
            )}
          </div>

          {lookingUp && (
            <div className="text-xs text-slate-500">Looking up AI proposal code preview...</div>
          )}

          {reviewedProposal && (
            <div
              data-testid="wjf-proposal-review-card"
              className="border border-slate-200 bg-slate-50 rounded-lg p-4 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-display font-semibold text-sm text-slate-900">
                    Review Proposed Change: {reviewedProposal.title}
                  </span>
                  <span className="font-mono text-slate-600">({reviewedProposal.kind})</span>
                  <span
                    className={`font-medium ${
                      reviewedProposal.status === 'committed'
                        ? 'text-green-700'
                        : reviewedProposal.status === 'rejected' || reviewedProposal.status === 'expired'
                        ? 'text-red-700'
                        : 'text-amber-700'
                    }`}
                  >
                    {reviewedProposal.status === 'awaiting_response'
                      ? 'Awaiting Your Review'
                      : reviewedProposal.status === 'committed'
                      ? 'Committed'
                      : reviewedProposal.status === 'expired'
                      ? 'Expired'
                      : 'Rejected'}
                  </span>
                </div>

                {reviewedProposal.status === 'awaiting_response' && (
                  <button
                    type="button"
                    onClick={() =>
                      onAdminAction('/api/admin/mcp', {
                        action: 'reject_proposal',
                        proposalId: reviewedProposal.id,
                      })
                    }
                    className="inline-flex items-center gap-1 text-xs text-red-700 hover:text-red-900 font-medium"
                  >
                    <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                    Reject Proposal
                  </button>
                )}
              </div>

              <pre
                data-testid="wjf-proposal-review-code"
                className="bg-slate-900 text-slate-100 font-mono text-xs p-3 rounded-md overflow-x-auto max-h-56"
              >
                {formatProposalPreview(reviewedProposal)}
              </pre>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                <span>
                  Inspect this exact code before giving the Response Code back to your AI—once your AI submits the Response Code, WJF commits this change immediately.
                </span>
                {reviewedProposal.expiresAt && reviewedProposal.status === 'awaiting_response' && (
                  <span className="font-mono">
                    Expires: {new Date(reviewedProposal.expiresAt).toLocaleTimeString()}
                  </span>
                )}
              </div>
            </div>
          )}
        </form>

        {handshakeError && (
          <div
            role="alert"
            className="text-xs text-red-700 bg-red-50 border border-red-200 px-3 py-2 rounded-md"
          >
            {handshakeError}
          </div>
        )}

        {/* Proposals List */}
        {data.mcpProposals.length === 0 ? (
          <div className="text-xs text-slate-500 py-4">
            No AI proposals submitted yet. When an agent calls <span className="font-mono">propose_change</span> in Read &amp; Propose mode, its code appears here immediately so you can review it before giving a Response Code.
          </div>
        ) : (
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg">
            {data.mcpProposals.map((prop) => {
              const isAwaiting = prop.status === 'awaiting_response';
              const isExpanded = isAwaiting
                ? !collapsedProposalIds[prop.id]
                : Boolean(expandedProposalIds[prop.id]);

              return (
                <div key={prop.id} className="p-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-semibold text-slate-900 text-sm">{prop.title}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono text-slate-600">{prop.kind}</span>
                        <span aria-hidden="true">·</span>
                        <span
                          className={`font-medium ${
                            prop.status === 'committed'
                              ? 'text-green-700'
                              : prop.status === 'rejected' || prop.status === 'expired'
                              ? 'text-red-700'
                              : 'text-amber-700'
                          }`}
                        >
                          {prop.status === 'awaiting_response'
                            ? 'Awaiting Review'
                            : prop.status === 'committed'
                            ? 'Committed'
                            : prop.status === 'expired'
                            ? 'Expired'
                            : 'Rejected'}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-3 text-xs font-mono text-slate-500">
                        <span>Challenge: {prop.challengeCode}</span>
                        {prop.responseCode && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>Response: {prop.responseCode}</span>
                          </>
                        )}
                        {prop.failedResponseAttempts > 0 && prop.status === 'awaiting_response' && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-amber-700">
                              Failed attempts: {prop.failedResponseAttempts}/5
                            </span>
                          </>
                        )}
                        {prop.appliedSummary && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-green-700">{prop.appliedSummary}</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-3">
                      {isAwaiting && (
                        <button
                          type="button"
                          onClick={() => handleChallengeChange(prop.challengeCode)}
                          className="text-xs font-medium text-slate-700 hover:text-slate-900 underline"
                        >
                          Load Code
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          if (isAwaiting) {
                            setCollapsedProposalIds((prev) => ({
                              ...prev,
                              [prop.id]: !prev[prop.id],
                            }));
                          } else {
                            setExpandedProposalIds((prev) => ({
                              ...prev,
                              [prop.id]: !prev[prop.id],
                            }));
                          }
                        }}
                        className="text-xs font-medium text-teal-700 hover:underline"
                      >
                        {isExpanded ? 'Hide Code' : 'View Code'}
                      </button>
                      {prop.status !== 'committed' && prop.status !== 'rejected' && prop.status !== 'expired' && (
                        <button
                          type="button"
                          aria-label={`Reject proposal ${prop.title}`}
                          onClick={() =>
                            onAdminAction('/api/admin/mcp', {
                              action: 'reject_proposal',
                              proposalId: prop.id,
                            })
                          }
                          className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-red-700"
                        >
                          <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                          Reject
                        </button>
                      )}
                    </div>
                  </div>

                  {isExpanded && (
                    <pre className="bg-slate-900 text-slate-100 font-mono text-[11px] p-3 rounded-md overflow-x-auto max-h-44">
                      {formatProposalPreview(prop)}
                    </pre>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Tool Toggles & Client JSON */}
      <div className="grid grid-cols-1 lg:grid-cols-2 lg:items-start gap-6">
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Access &amp; Tool Permissions
          </h2>

          <label
            className={`flex items-center justify-between gap-4 p-3 border border-slate-200 rounded-md ${
              tokenAuthLocked ? 'bg-slate-50 cursor-not-allowed' : 'cursor-pointer'
            }`}
          >
            <div>
              <span className="block text-sm font-medium text-slate-900">
                Require Bearer API Token
              </span>
              <span className="block text-xs text-slate-500">
                {tokenAuthLocked
                  ? 'Locked ON while Full Authority, Public Base URL, or Cloudflared Tunnel is active.'
                  : 'Restricts agent access to tokens with '}
                {!tokenAuthLocked && (
                  <>
                    <span className="font-mono">mcp_agent</span> or{' '}
                    <span className="font-mono">service_role</span> scope.
                  </>
                )}
              </span>
            </div>
            <input
              type="checkbox"
              disabled={tokenAuthLocked}
              checked={tokenAuthLocked || (pendingFlags.requireToken ?? data.mcp.requireToken)}
              onChange={(e) => toggleFlag('requireToken', e.target.checked)}
              className="accent-teal-700 shrink-0"
            />
          </label>

          <label className="flex items-center justify-between gap-4 p-3 border border-slate-200 rounded-md cursor-pointer">
            <div>
              <span className="block text-sm font-medium text-slate-900">
                Censored Mode (Schema-Only Redacted Data)
              </span>
              <span className="block text-xs text-slate-500">
                AI can inspect schemas and propose/alter code, while database rows, storage keys/URLs, auth user data, analytics, and notifications are masked. Blocks <span className="font-mono">WHERE</span> / <span className="font-mono">SUBSTR</span> data probing.
              </span>
            </div>
            <input
              type="checkbox"
              checked={pendingFlags.censored ?? data.mcp.censored}
              onChange={(e) => toggleFlag('censored', e.target.checked)}
              className="accent-teal-700 shrink-0"
            />
          </label>

          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-slate-700">
              Domain Tools (10 WJF Modules)
            </h3>
            {(
              [
                ['manage_auth', 'Auth: inspect policy & user list (redacted when Censored is ON)'],
                ['query_database', 'Database: read-only SQL queries (SELECT / SHOW TABLES)'],
                ['list_storage', 'Storage: list buckets, keys, asset URLs & Full Authority delete'],
                ['invoke_function', 'Functions: list & invoke deployed backend functions'],
                ['manage_gateway', 'Gateway: inspect routes, targets & rate limits'],
                ['get_analytics', 'Analytics: request telemetry, status codes & latency'],
                ['get_server_health', 'Server Status: CPU, memory, uptime & WJF data footprint'],
                ['run_terminal', 'Terminal: managed WJF CLI commands (storage sandbox rm in Full Authority)'],
                ['list_notifications', 'Notifications: system, auth & security alerts'],
                ['manage_retention', 'Data Retention: inspect & trigger cron cleanup policies'],
              ] as const
            ).map(([key, desc]) => (
              <label
                key={key}
                className="flex items-center justify-between gap-4 px-3 py-2 border border-slate-200 rounded-md cursor-pointer"
              >
                <div>
                  <span className="block text-xs font-mono font-medium text-slate-900">{key}</span>
                  <span className="block text-[11px] text-slate-500">{desc}</span>
                </div>
                <input
                  type="checkbox"
                  checked={data.mcp.allowedTools[key]}
                  onChange={() => toggleTool(key)}
                  className="accent-teal-700 shrink-0"
                />
              </label>
            ))}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-5">
          {/* Custom Public URL Override */}
          <form onSubmit={handleSavePublicUrl} className="space-y-2.5 pb-4 border-b border-slate-200">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="mcp-public-url"
                className="font-display text-sm font-semibold text-slate-900"
              >
                Public Base URL (Tunnel or Deployed Domain)
              </label>
              {publicUrlSaved && (
                <span className="text-xs font-medium text-teal-700">Saved</span>
              )}
            </div>
            <p className="text-xs text-slate-500">
              Overrides the preview or localhost origin in your agent config so external agents connect directly.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <input
                id="mcp-public-url"
                type="url"
                value={publicUrlInput}
                onChange={(e) => setPublicUrlInput(e.target.value)}
                placeholder="https://your-tunnel.trycloudflare.com"
                className="flex-1 min-w-48 px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
              />
              <button
                type="submit"
                disabled={savingPublicUrl}
                className="px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap"
              >
                {savingPublicUrl ? 'Saving...' : 'Save Public URL'}
              </button>
              {data.mcp.publicBaseUrl && (
                <button
                  type="button"
                  disabled={savingPublicUrl}
                  onClick={handleClearPublicUrl}
                  className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
                >
                  Clear
                </button>
              )}
            </div>
            {publicUrlError && (
              <div role="alert" className="text-xs text-red-700">
                {publicUrlError}
              </div>
            )}
          </form>

          {/* Multi-Agent Client Configuration */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Agent Client Configuration
              </h2>
              <button
                type="button"
                onClick={() => copyValue('client-cfg', activeClientPreset.code)}
                className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-800 whitespace-nowrap"
              >
                {copiedId === 'client-cfg' ? (
                  <>
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    Copy {activeClientPreset.formatLabel}
                  </>
                )}
              </button>
            </div>
            <p className="text-xs text-slate-500">
              Connect any MCP client over Streamable HTTP or SSE using an{' '}
              <span className="font-mono">mcp_agent</span> token via{' '}
              <span className="font-mono">Authorization: Bearer &lt;token&gt;</span>, raw{' '}
              <span className="font-mono">Authorization: wjf_...</span>, or{' '}
              <span className="font-mono">x-wjf-key</span>.
            </p>

            <div
              role="tablist"
              aria-label="Select MCP agent client preset"
              className="flex flex-wrap items-center gap-1.5"
            >
              {clientPresets.map((preset) => {
                const isSelected = activeClientPreset.id === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => setSelectedClient(preset.id)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                      isSelected
                        ? 'bg-slate-900 border-slate-900 text-white'
                        : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
              <span className="font-mono">{activeClientPreset.configPathHint}</span>
              <span>{activeClientPreset.formatLabel}</span>
            </div>

            <pre
              data-testid="mcp-client-config-json"
              className="bg-slate-900 text-slate-100 font-mono text-xs p-4 rounded-md overflow-x-auto leading-relaxed"
            >
              {activeClientPreset.code}
            </pre>
            <p className="text-[11px] text-slate-500">
              Third-party agent logos are intentionally omitted unless verified official brand assets are bundled.
            </p>
          </div>

          {/* One-Click Cloudflared Tunnel Launcher */}
          <div className="pt-4 border-t border-slate-200 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  Cloudflared Public Tunnel (Any MCP Agent)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Launches <span className="font-mono">cloudflared</span> behind a local MCP-only proxy (<span className="font-mono">/api/v1/mcp</span>, <span className="font-mono">/api/v1/mcp/docs</span>, and <span className="font-mono">/api/v1/health</span> only — Admin Console and <span className="font-mono">/api/admin/*</span> return <span className="font-mono">403</span>).
                </p>
              </div>
              <span
                data-testid="wjf-tunnel-status"
                className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                  tunnelRunning ? 'text-teal-700' : 'text-slate-500'
                }`}
              >
                <Radio className="w-3.5 h-3.5" aria-hidden="true" />
                {tunnelBusy ? 'Connecting...' : tunnelRunning ? 'Live' : 'Offline'}
              </span>
            </div>

            {tunnelRunning && data.tunnel.url && (
              <div className="bg-slate-900 text-slate-100 font-mono text-xs px-3 py-2.5 rounded-md flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <code data-testid="wjf-tunnel-mcp-url" className="break-all">
                  {data.tunnel.url}
                  {data.mcp.endpointPath}
                </code>
                <button
                  type="button"
                  onClick={() =>
                    copyValue('tunnel-mcp-url', `${data.tunnel.url}${data.mcp.endpointPath}`)
                  }
                  className="inline-flex items-center gap-1 text-xs font-sans font-medium text-teal-300 hover:text-white shrink-0 whitespace-nowrap"
                >
                  {copiedId === 'tunnel-mcp-url' ? (
                    <>
                      <Check className="w-3.5 h-3.5" aria-hidden="true" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      Copy MCP URL
                    </>
                  )}
                </button>
              </div>
            )}

            {activeTunnelError && (
              <div
                role="alert"
                className="text-xs text-red-800 bg-red-50 border border-red-200 px-3 py-2 rounded-md"
              >
                {activeTunnelError}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              {!tunnelRunning ? (
                <button
                  type="button"
                  disabled={tunnelBusy}
                  onClick={handleStartTunnel}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 disabled:text-slate-500 rounded-md whitespace-nowrap"
                >
                  <Globe className="w-3.5 h-3.5" aria-hidden="true" />
                  {tunnelBusy ? 'Starting Cloudflared Tunnel...' : 'Start Cloudflared Tunnel'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={tunnelBusy}
                  onClick={handleStopTunnel}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-red-700 hover:bg-red-800 disabled:bg-slate-300 rounded-md whitespace-nowrap"
                >
                  <Square className="w-3.5 h-3.5" aria-hidden="true" />
                  {tunnelBusy ? 'Stopping...' : 'Stop Tunnel'}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Live JSON-RPC & Streamable HTTP / SSE Inspector */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900">
              MCP Streamable HTTP &amp; SSE Live Tester
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Verify handshake, tool schemas, authority mode behavior, or SSE streaming directly against <span className="font-mono">/api/v1/mcp</span>.
            </p>
          </div>
          <button
            type="button"
            disabled={testing}
            onClick={runMcpTest}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5" aria-hidden="true" />
            {testing ? 'Sending...' : 'Send MCP Request'}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-slate-500">Quick Presets:</span>
          <button
            type="button"
            onClick={() => setRpcMethod('initialize')}
            className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-md font-mono"
          >
            initialize
          </button>
          <button
            type="button"
            onClick={() => {
              setRpcMethod('tools/call');
              setToolName('get_mcp_docs');
              setToolArgs(DEFAULT_TOOL_ARGS.get_mcp_docs);
            }}
            className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-md font-mono"
          >
            get_mcp_docs
          </button>
          <button
            type="button"
            onClick={() => {
              setRpcMethod('tools/call');
              setToolName('query_database');
              setToolArgs(DEFAULT_TOOL_ARGS.query_database);
            }}
            className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-md font-mono"
          >
            SHOW TABLES
          </button>
          <button
            type="button"
            onClick={() => {
              setRpcMethod('tools/call');
              setToolName('propose_change');
              setToolArgs(DEFAULT_TOOL_ARGS.propose_change);
            }}
            className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-md font-mono"
          >
            propose_change
          </button>
          <button
            type="button"
            onClick={() => {
              setRpcMethod('tools/call');
              setToolName('delete_storage_object');
              setToolArgs(DEFAULT_TOOL_ARGS.delete_storage_object);
            }}
            className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-md font-mono"
          >
            delete_storage_object
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label htmlFor="mcp-method" className="block text-xs font-medium text-slate-700 mb-1">
              RPC Method
            </label>
            <select
              id="mcp-method"
              value={rpcMethod}
              onChange={(e) => setRpcMethod(e.target.value as typeof rpcMethod)}
              className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white"
            >
              <option value="initialize">initialize</option>
              <option value="ping">ping</option>
              <option value="tools/list">tools/list</option>
              <option value="tools/call">tools/call</option>
            </select>
          </div>
          <div>
            <label htmlFor="mcp-auth-mode" className="block text-xs font-medium text-slate-700 mb-1">
              Auth Header Format
            </label>
            <select
              id="mcp-auth-mode"
              value={authHeaderMode}
              onChange={(e) => setAuthHeaderMode(e.target.value as typeof authHeaderMode)}
              className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white"
            >
              <option value="bearer">Authorization: Bearer ...</option>
              <option value="raw">Raw Authorization (no Bearer)</option>
              <option value="x-wjf-key">x-wjf-key header</option>
            </select>
          </div>
          <div>
            <label htmlFor="mcp-resp-mode" className="block text-xs font-medium text-slate-700 mb-1">
              Response Transport
            </label>
            <select
              id="mcp-resp-mode"
              value={responseMode}
              onChange={(e) => setResponseMode(e.target.value as typeof responseMode)}
              className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white"
            >
              <option value="json">Streamable JSON</option>
              <option value="sse">SSE (text/event-stream)</option>
            </select>
          </div>
          {rpcMethod === 'tools/call' && (
            <div>
              <label htmlFor="mcp-tool" className="block text-xs font-medium text-slate-700 mb-1">
                Tool Name
              </label>
              <select
                id="mcp-tool"
                value={toolName}
                onChange={(e) => {
                  const nextTool = e.target.value;
                  setToolName(nextTool);
                  setToolArgs(DEFAULT_TOOL_ARGS[nextTool] ?? '{}');
                }}
                className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white"
              >
                <option value="get_mcp_docs">get_mcp_docs (Docs)</option>
                <option value="propose_change">propose_change (Read &amp; Propose)</option>
                <option value="submit_response">submit_response (Read &amp; Propose)</option>
                <option value="apply_change">apply_change (Full Authority)</option>
                <option value="manage_auth">manage_auth (Auth)</option>
                <option value="query_database">query_database (Database)</option>
                <option value="list_storage">list_storage (Storage)</option>
                <option value="delete_storage_object">delete_storage_object (Storage Delete)</option>
                <option value="list_functions">list_functions (Functions)</option>
                <option value="invoke_function">invoke_function (Functions)</option>
                <option value="manage_gateway">manage_gateway (Gateway)</option>
                <option value="get_analytics">get_analytics (Analytics)</option>
                <option value="get_server_health">get_server_health (Server Status)</option>
                <option value="run_terminal">run_terminal (Terminal)</option>
                <option value="list_notifications">list_notifications (Notifications)</option>
                <option value="manage_retention">manage_retention (Data Retention)</option>
              </select>
            </div>
          )}
        </div>

        {rpcMethod === 'tools/call' && (
          <div>
            <label htmlFor="mcp-args" className="block text-xs font-medium text-slate-700 mb-1">
              Arguments (JSON)
            </label>
            <textarea
              id="mcp-args"
              rows={5}
              value={toolArgs}
              onChange={(e) => setToolArgs(e.target.value)}
              className="w-full p-2.5 text-xs font-mono border border-slate-300 rounded-md"
            />
          </div>
        )}

        {rpcResponse && (
          <pre className="bg-slate-900 text-slate-100 text-xs font-mono p-3 rounded-md overflow-x-auto max-h-72">
            {rpcResponse}
          </pre>
        )}
      </div>

      {/* Built-in MCP & Agent Documentation */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <BookOpen className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                MCP &amp; Agent Documentation
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Public docs endpoint:{' '}
                <a
                  href="/api/v1/mcp/docs"
                  target="_blank"
                  rel="noreferrer"
                  className="font-mono text-teal-700 hover:underline"
                >
                  {docsUrl}
                </a>{' '}
                (also exposed to agents via <span className="font-mono">get_mcp_docs</span> and{' '}
                <span className="font-mono">wjf docs</span>).
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => copyValue('mcp-docs-url', docsUrl)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-700 border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
          >
            {copiedId === 'mcp-docs-url' ? (
              <>
                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                Copied Docs URL
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                Copy Docs URL
              </>
            )}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3">
          {(
            [
              ['modes', 'Modes & Handshake'],
              ['payloads', 'Proposal Payloads'],
              ['handler', 'Function Contract'],
              ['storage', 'Storage & Deletes'],
              ['ui', 'Console Sync & Refresh'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setDocsTab(id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                docsTab === id
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-700 bg-slate-100 hover:bg-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <pre
          data-testid="mcp-docs-viewer"
          className="bg-slate-900 text-slate-100 font-mono text-xs p-4 rounded-md overflow-x-auto whitespace-pre-wrap leading-relaxed"
        >
          {docSections[docsTab]}
        </pre>
      </div>
    </div>
  );
}
