import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdmin } from '@/lib/wjf/auth';
import {
  lookupChallengeProposal,
  maybeRotateHandshakeEpoch,
  pullResponseCode,
} from '@/lib/wjf/mcp-handshake';
import { normalizePublicBaseUrl } from '@/lib/wjf/mcp-transport';
import { addNotification, getState, saveState } from '@/lib/wjf/store';
import {
  getTunnelStatus,
  startCloudflaredTunnel,
  stopCloudflaredTunnelSync,
} from '@/lib/wjf/tunnel';
import type { McpMode } from '@/lib/wjf/types';

export async function POST(req: NextRequest) {
  const admin = authenticateAdmin(req);
  if (!admin) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
  }
  const state = getState();

  if (body.action === 'lookup_challenge') {
    try {
      const { proposal, expiredChanged } = lookupChallengeProposal(
        state,
        String(body.challengeCode ?? '')
      );
      if (expiredChanged) {
        saveState(state);
      }
      return NextResponse.json({
        ok: true,
        proposal: {
          id: proposal.id,
          title: proposal.title,
          kind: proposal.kind,
          payload: proposal.payload,
          status: proposal.status,
          challengeCode: proposal.challengeCode,
          responseCode: proposal.responseCode,
          createdAt: proposal.createdAt,
          updatedAt: proposal.updatedAt,
          expiresAt: proposal.expiresAt ?? null,
          reviewedAt: proposal.reviewedAt ?? null,
          failedResponseAttempts: proposal.failedResponseAttempts ?? 0,
          committedAt: proposal.committedAt,
          appliedSummary: proposal.appliedSummary,
        },
      });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : 'Proposal lookup failed' },
        { status: 404 }
      );
    }
  }

  if (body.action === 'pull_response') {
    try {
      const { proposal, responseCode } = pullResponseCode(
        state,
        String(body.challengeCode ?? '')
      );
      saveState(state);
      return NextResponse.json({
        ok: true,
        proposalId: proposal.id,
        challengeCode: proposal.challengeCode,
        responseCode,
        title: proposal.title,
        kind: proposal.kind,
        payload: proposal.payload,
        expiresAt: proposal.expiresAt ?? null,
        reviewedAt: proposal.reviewedAt ?? null,
      });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : 'Unable to pull response code' },
        { status: 400 }
      );
    }
  }

  if (body.action === 'reject_proposal') {
    const proposal = state.mcpProposals.find((p) => p.id === body.proposalId);
    if (!proposal) {
      return NextResponse.json({ error: 'Proposal not found' }, { status: 404 });
    }
    if (proposal.status === 'committed') {
      return NextResponse.json({ error: 'Committed proposals cannot be rejected' }, { status: 400 });
    }
    proposal.status = 'rejected';
    proposal.updatedAt = new Date().toISOString();
    maybeRotateHandshakeEpoch(state);
    saveState(state);
    return NextResponse.json({ ok: true });
  }

  if (body.action === 'start_tunnel') {
    const tunnel = await startCloudflaredTunnel();
    if (tunnel.status === 'running' && tunnel.url) {
      state.mcp.publicBaseUrl = tunnel.url;
      state.mcp.requireToken = true;
      saveState(state);
      addNotification({
        category: 'security',
        severity: 'warning',
        title: 'Cloudflared Tunnel Active',
        message: `MCP Bridge exposed at ${tunnel.url}${state.mcp.endpointPath} (token authentication locked ON).`,
      });
      return NextResponse.json({ ok: true, tunnel, mcp: state.mcp });
    }
    return NextResponse.json(
      {
        error: tunnel.error || 'Failed to start Cloudflared tunnel',
        tunnel,
      },
      { status: 502 }
    );
  }

  if (body.action === 'stop_tunnel') {
    const tunnel = stopCloudflaredTunnelSync();
    if (state.mcp.publicBaseUrl && /\.trycloudflare\.com$/i.test(state.mcp.publicBaseUrl)) {
      state.mcp.publicBaseUrl = undefined;
      saveState(state);
    }
    return NextResponse.json({ ok: true, tunnel, mcp: state.mcp });
  }

  const validModes: McpMode[] = ['read_only', 'read_propose', 'full_authority'];
  const nextMode: McpMode = validModes.includes(body.mode as McpMode)
    ? (body.mode as McpMode)
    : state.mcp.mode;

  let nextPublicBaseUrl = state.mcp.publicBaseUrl;
  if (body.publicBaseUrl !== undefined) {
    const normalized = normalizePublicBaseUrl(String(body.publicBaseUrl ?? ''));
    if (!normalized.ok) {
      return NextResponse.json({ error: normalized.error }, { status: 400 });
    }
    nextPublicBaseUrl = normalized.url;
  }

  const previousMode = state.mcp.mode;
  if (
    nextMode === 'full_authority' &&
    previousMode !== 'full_authority' &&
    String(body.confirmFullAuthority ?? '').trim() !== 'ENABLE FULL AUTHORITY'
  ) {
    return NextResponse.json(
      {
        error:
          'Switching to Full Authority requires explicit confirmation (confirmFullAuthority: "ENABLE FULL AUTHORITY") due to prompt-injection risks.',
      },
      { status: 400 }
    );
  }

  const tunnelRunning = getTunnelStatus().status === 'running';
  const mustRequireToken =
    nextMode === 'full_authority' || Boolean(nextPublicBaseUrl) || tunnelRunning;

  if (body.requireToken === false && mustRequireToken) {
    return NextResponse.json(
      {
        error:
          'Token authentication cannot be disabled while Full Authority mode, a Public Base URL, or Cloudflared Tunnel is active.',
      },
      { status: 400 }
    );
  }

  const nextRequireToken = mustRequireToken
    ? true
    : body.requireToken !== undefined
    ? Boolean(body.requireToken)
    : state.mcp.requireToken;

  const toolsPatch =
    body.allowedTools && typeof body.allowedTools === 'object'
      ? (body.allowedTools as Partial<Record<keyof typeof state.mcp.allowedTools, unknown>>)
      : {};

  state.mcp = {
    enabled: body.enabled !== undefined ? Boolean(body.enabled) : state.mcp.enabled,
    mode: nextMode,
    endpointPath: '/api/v1/mcp',
    publicBaseUrl: nextPublicBaseUrl,
    requireToken: nextRequireToken,
    censored:
      body.censored !== undefined ? Boolean(body.censored) : state.mcp.censored,
    allowedTools: {
      manage_auth:
        toolsPatch.manage_auth !== undefined
          ? Boolean(toolsPatch.manage_auth)
          : state.mcp.allowedTools.manage_auth,
      query_database:
        toolsPatch.query_database !== undefined
          ? Boolean(toolsPatch.query_database)
          : state.mcp.allowedTools.query_database,
      list_storage:
        toolsPatch.list_storage !== undefined
          ? Boolean(toolsPatch.list_storage)
          : state.mcp.allowedTools.list_storage,
      invoke_function:
        toolsPatch.invoke_function !== undefined
          ? Boolean(toolsPatch.invoke_function)
          : state.mcp.allowedTools.invoke_function,
      manage_gateway:
        toolsPatch.manage_gateway !== undefined
          ? Boolean(toolsPatch.manage_gateway)
          : state.mcp.allowedTools.manage_gateway,
      get_analytics:
        toolsPatch.get_analytics !== undefined
          ? Boolean(toolsPatch.get_analytics)
          : state.mcp.allowedTools.get_analytics,
      get_server_health:
        toolsPatch.get_server_health !== undefined
          ? Boolean(toolsPatch.get_server_health)
          : state.mcp.allowedTools.get_server_health,
      run_terminal:
        toolsPatch.run_terminal !== undefined
          ? Boolean(toolsPatch.run_terminal)
          : state.mcp.allowedTools.run_terminal,
      list_notifications:
        toolsPatch.list_notifications !== undefined
          ? Boolean(toolsPatch.list_notifications)
          : state.mcp.allowedTools.list_notifications,
      manage_retention:
        toolsPatch.manage_retention !== undefined
          ? Boolean(toolsPatch.manage_retention)
          : state.mcp.allowedTools.manage_retention,
    },
  };

  maybeRotateHandshakeEpoch(state);
  saveState(state);
  if (previousMode !== 'full_authority' && state.mcp.mode === 'full_authority') {
    addNotification({
      category: 'security',
      severity: 'warning',
      title: 'MCP Full Authority Enabled',
      message:
        'Direct MCP execution and storage deletion enabled (token authentication locked ON). Switch back to read_propose when unattended.',
    });
  }
  return NextResponse.json({ ok: true, mcp: state.mcp });
}
