import crypto from 'node:crypto';
import os from 'node:os';
import { NextRequest, NextResponse } from 'next/server';
import { authenticateApiKey } from '@/lib/wjf/auth';
import { sanitizeIdentifier } from '@/lib/wjf/crypto';
import { runEdgeFunction } from '@/lib/wjf/function-runner';
import {
  censorAnalyticsData,
  censorAuthData,
  censorNotificationsData,
  censorSqlResult,
  censorStorageData,
  censorTextOutput,
  validateCensoredSql,
} from '@/lib/wjf/mcp-censor';
import {
  buildWjfMcpDocsMarkdown,
  WJF_MCP_INITIALIZE_INSTRUCTIONS,
  type McpDocsTopic,
} from '@/lib/wjf/mcp-docs';
import {
  createMcpProposal,
  executeProposalPayload,
  submitChallengeResponse,
  validateProposalInput,
} from '@/lib/wjf/mcp-handshake';
import {
  formatSseEvent,
  resolveMcpSessionId,
  wantsSseOnlyOnPost,
  wantsSseStreamOnGet,
} from '@/lib/wjf/mcp-transport';
import { checkRateLimit, getClientIp } from '@/lib/wjf/rate-limit';
import { applyRetentionPolicy } from '@/lib/wjf/retention';
import { executeEmbeddedSql } from '@/lib/wjf/sql-engine';
import {
  addNotification,
  deleteStorageFile,
  getState,
  recordAnalytics,
  saveState,
} from '@/lib/wjf/store';
import { runAiTerminalCommand } from '@/lib/wjf/terminal';
import type { McpProposal, McpProposalKind } from '@/lib/wjf/types';
import { WJF_RELEASE_STAGE, WJF_STUDIO_VERSION } from '@/lib/wjf/version';

function mcpCorsHeaders(sessionId?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers':
      'Content-Type, Authorization, x-wjf-key, Mcp-Session-Id, MCP-Protocol-Version, Accept',
    'Access-Control-Expose-Headers': 'Mcp-Session-Id',
  };
  if (sessionId) {
    headers['Mcp-Session-Id'] = sessionId;
  }
  return headers;
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: mcpCorsHeaders() });
}

export async function DELETE(req: NextRequest) {
  const sessionId = resolveMcpSessionId(req.headers.get('mcp-session-id'));
  return NextResponse.json(
    { ok: true, closed: true, sessionId },
    { status: 200, headers: mcpCorsHeaders(sessionId) }
  );
}

export async function GET(req: NextRequest) {
  const state = getState();
  if (!state.mcp.enabled) {
    return NextResponse.json(
      { error: 'MCP bridge is disabled' },
      { status: 503, headers: mcpCorsHeaders() }
    );
  }

  const sessionId = resolveMcpSessionId(req.headers.get('mcp-session-id'));

  if (wantsSseStreamOnGet(req.headers.get('accept'))) {
    if (state.mcp.requireToken) {
      const auth = authenticateApiKey(req, ['mcp_agent', 'service_role']);
      if (!auth.ok) {
        return NextResponse.json(
          { error: auth.error },
          { status: 401, headers: mcpCorsHeaders(sessionId) }
        );
      }
    }

    const encoder = new TextEncoder();
    const endpointUrl = `${state.mcp.endpointPath}?sessionId=${encodeURIComponent(sessionId)}`;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(formatSseEvent('endpoint', endpointUrl)));
        const keepAlive = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(': keepalive\n\n'));
          } catch {
            clearInterval(keepAlive);
          }
        }, 15_000);

        req.signal.addEventListener('abort', () => {
          clearInterval(keepAlive);
          try {
            controller.close();
          } catch {
            // Stream already closed
          }
        });
      },
    });

    return new NextResponse(stream, {
      status: 200,
      headers: {
        ...mcpCorsHeaders(sessionId),
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      },
    });
  }

  return NextResponse.json(
    {
      name: 'WJ_Fikiyubir MCP Server',
      version: WJF_STUDIO_VERSION,
      stage: WJF_RELEASE_STAGE,
      protocolVersion: '2025-03-26',
      supportedProtocolVersions: ['2025-03-26', '2024-11-05'],
      transports: ['streamable-http', 'sse', 'http-json-rpc'],
      authHeaders: ['Authorization: Bearer <token>', 'Authorization: <wjf_token>', 'x-wjf-key'],
      mode: state.mcp.mode,
      censored: state.mcp.censored,
      endpoint: state.mcp.endpointPath,
      docsUrl: '/api/v1/mcp/docs',
      publicBaseUrl: state.mcp.publicBaseUrl ?? null,
      requireToken: state.mcp.requireToken,
      origin: state.mcp.publicBaseUrl || req.nextUrl.origin,
    },
    { headers: mcpCorsHeaders(sessionId) }
  );
}

export async function POST(req: NextRequest) {
  const start = Date.now();
  const sessionId = resolveMcpSessionId(req.headers.get('mcp-session-id'));
  const forceSse = req.nextUrl.searchParams.get('sse') === '1';
  const useSse = wantsSseOnlyOnPost(req.headers.get('accept'), forceSse);

  const rl = checkRateLimit(`mcp:${getClientIp(req)}`, 120, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'Rate limit exceeded for MCP endpoint' },
      {
        status: 429,
        headers: { ...mcpCorsHeaders(sessionId), 'Retry-After': String(rl.retryAfterSec) },
      }
    );
  }

  const state = getState();
  if (!state.mcp.enabled) {
    return NextResponse.json(
      { error: 'MCP bridge is disabled' },
      { status: 503, headers: mcpCorsHeaders(sessionId) }
    );
  }

  if (state.mcp.requireToken) {
    const auth = authenticateApiKey(req, ['mcp_agent', 'service_role']);
    if (!auth.ok) {
      return NextResponse.json(
        { error: auth.error },
        { status: 401, headers: mcpCorsHeaders(sessionId) }
      );
    }
  }

  const rpc = await req.json().catch(() => null);
  if (!rpc || typeof rpc !== 'object') {
    return NextResponse.json(
      { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
      { status: 400, headers: mcpCorsHeaders(sessionId) }
    );
  }

  if (Array.isArray(rpc)) {
    if (rpc.length === 0) {
      return NextResponse.json(
        { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } },
        { status: 400, headers: mcpCorsHeaders(sessionId) }
      );
    }
    const batchOut: unknown[] = [];
    for (const item of rpc) {
      if (!item || typeof item !== 'object') {
        batchOut.push({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Invalid Request' },
        });
        continue;
      }
      const itemMethod = String((item as { method?: unknown }).method ?? '');
      if (itemMethod === 'notifications/initialized' || itemMethod.startsWith('notifications/')) {
        continue;
      }
      const itemRes = await dispatchMcpRpc(item as Record<string, unknown>, state, start, req.nextUrl.origin);
      batchOut.push(await itemRes.json());
    }
    if (batchOut.length === 0) {
      return new NextResponse(null, { status: 202, headers: mcpCorsHeaders(sessionId) });
    }
    if (useSse) {
      return new NextResponse(formatSseEvent('message', batchOut), {
        status: 200,
        headers: {
          ...mcpCorsHeaders(sessionId),
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
        },
      });
    }
    return NextResponse.json(batchOut, { status: 200, headers: mcpCorsHeaders(sessionId) });
  }

  const method = String((rpc as { method?: unknown }).method ?? '');
  if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
    return new NextResponse(null, {
      status: 202,
      headers: mcpCorsHeaders(sessionId),
    });
  }

  const innerRes = await dispatchMcpRpc(rpc as Record<string, unknown>, state, start, req.nextUrl.origin);
  if (useSse) {
    const bodyJson = await innerRes.json();
    return new NextResponse(formatSseEvent('message', bodyJson), {
      status: innerRes.status,
      headers: {
        ...mcpCorsHeaders(sessionId),
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
      },
    });
  }

  const headers = mcpCorsHeaders(sessionId);
  for (const [k, v] of Object.entries(headers)) {
    innerRes.headers.set(k, v);
  }
  return innerRes;
}

async function dispatchMcpRpc(
  rpc: Record<string, unknown>,
  state: ReturnType<typeof getState>,
  start: number,
  requestOrigin: string
): Promise<NextResponse> {
  const id = (rpc.id ?? 1) as string | number | null;
  const method = String(rpc.method ?? '');
  const params = (rpc.params ?? {}) as Record<string, unknown>;
  const mode = state.mcp.mode;
  const censored = state.mcp.censored;
  const docsOrigin = state.mcp.publicBaseUrl || requestOrigin || 'http://localhost:3000';

  if (method === 'ping') {
    return NextResponse.json({ jsonrpc: '2.0', id, result: {} });
  }

  if (method === 'initialize') {
    const requestedProto = String(params.protocolVersion ?? '');
    const protocolVersion =
      requestedProto === '2025-03-26' || requestedProto === '2024-11-05'
        ? requestedProto
        : '2025-03-26';
    recordAnalytics({
      method: 'POST',
      path: '/api/v1/mcp#initialize',
      status: 200,
      latencyMs: Math.max(1, Date.now() - start),
      source: 'mcp',
    });
    return NextResponse.json({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion,
        serverInfo: {
          name: 'wjf-mcp-server',
          version: `${WJF_STUDIO_VERSION}-beta`,
          stage: WJF_RELEASE_STAGE,
          mode,
          censored,
        },
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
          prompts: { listChanged: false },
        },
        instructions: WJF_MCP_INITIALIZE_INSTRUCTIONS,
      },
    });
  }

  if (method === 'resources/list') {
    return NextResponse.json({
      jsonrpc: '2.0',
      id,
      result: {
        resources: [
          {
            uri: 'wjf://docs',
            name: 'WJF Complete MCP Documentation',
            description: 'Authority modes, proposal payloads, edge handler contract, storage deletes, and UI refresh guide.',
            mimeType: 'text/markdown',
          },
          {
            uri: 'wjf://docs/modes',
            name: 'WJF Authority & Censored Modes',
            description: 'Detailed guide to read_only, read_propose, full_authority, and Censored mode.',
            mimeType: 'text/markdown',
          },
          {
            uri: 'wjf://docs/payloads',
            name: 'WJF Proposal & Apply Payloads',
            description: 'Exact JSON payloads for sql, function, gateway_route, and storage_delete.',
            mimeType: 'text/markdown',
          },
          {
            uri: 'wjf://docs/handler',
            name: 'WJF Edge Function Contract',
            description: 'Async (input, context) handler contract and available sandbox globals.',
            mimeType: 'text/markdown',
          },
          {
            uri: 'wjf://docs/storage',
            name: 'WJF Storage Deletion Guide',
            description: 'How delete_storage_object, storage_delete proposals, and rm -rf <bucket>/<key> work.',
            mimeType: 'text/markdown',
          },
          {
            uri: 'wjf://docs/ui',
            name: 'WJF Console Refresh & Navigation',
            description: 'How in-place Refresh and 5s live sync reflect MCP mutations in the web console.',
            mimeType: 'text/markdown',
          },
        ],
      },
    });
  }

  if (method === 'resources/read') {
    const uri = String(params.uri ?? 'wjf://docs').trim();
    const topicMap: Record<string, McpDocsTopic> = {
      'wjf://docs': 'all',
      'wjf://docs/modes': 'modes',
      'wjf://docs/payloads': 'payloads',
      'wjf://docs/handler': 'handler',
      'wjf://docs/storage': 'storage',
      'wjf://docs/ui': 'ui',
    };
    const topic = topicMap[uri];
    if (!topic) {
      return NextResponse.json({
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: `Unknown resource URI "${uri}"` },
      });
    }
    return NextResponse.json({
      jsonrpc: '2.0',
      id,
      result: {
        contents: [
          {
            uri,
            mimeType: 'text/markdown',
            text: buildWjfMcpDocsMarkdown(docsOrigin, topic),
          },
        ],
      },
    });
  }

  if (method === 'prompts/list') {
    return NextResponse.json({
      jsonrpc: '2.0',
      id,
      result: {
        prompts: [
          {
            name: 'wjf_quickstart',
            description: 'Returns WJF schema summary, active mode, and recommended MCP workflow.',
            arguments: [],
          },
        ],
      },
    });
  }

  if (method === 'prompts/get') {
    const promptName = String(params.name ?? '');
    if (promptName !== 'wjf_quickstart') {
      return NextResponse.json({
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: `Prompt "${promptName}" not found` },
      });
    }
    return NextResponse.json({
      jsonrpc: '2.0',
      id,
      result: {
        description: 'WJ_Fikiyubir quickstart prompt with active server mode and documentation',
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `You are connected to WJ_Fikiyubir (${docsOrigin}) in mode "${mode}" (censored=${censored}).\n\n${buildWjfMcpDocsMarkdown(docsOrigin, 'all')}`,
            },
          },
        ],
      },
    });
  }

  if (method === 'tools/list') {
    const tools = [];

    if (state.mcp.allowedTools.manage_auth) {
      tools.push({
        name: 'manage_auth',
        description:
          'Auth: inspect WJF end-users and auth policy (emails/names censored if Censored mode is active; API tokens always excluded).',
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['list'] },
          },
        },
      });
    }

    if (state.mcp.allowedTools.query_database) {
      tools.push({
        name: 'query_database',
        description:
          'Database: run a read-only SELECT or SHOW TABLES query (row values masked when Censored mode is active).',
        inputSchema: {
          type: 'object',
          properties: { sql: { type: 'string', description: 'SQL SELECT or SHOW TABLES' } },
          required: ['sql'],
        },
      });
    }

    tools.push({
      name: 'get_mcp_docs',
      description:
        'Docs: read full WJF MCP documentation including authority modes, exact propose_change / apply_change payload examples (sql, function, gateway_route, storage_delete), edge function handler contract, and storage delete / rm -rf admin authorization.',
      inputSchema: {
        type: 'object',
        properties: {
          topic: {
            type: 'string',
            enum: ['all', 'modes', 'payloads', 'handler', 'storage', 'ui'],
          },
        },
      },
    });

    if (state.mcp.allowedTools.list_storage) {
      tools.push({
        name: 'list_storage',
        description:
          'Storage: list WJF storage buckets and stored objects (filenames/URLs masked when Censored mode is active).',
        inputSchema: { type: 'object', properties: {} },
      });
      if (mode === 'full_authority') {
        tools.push({
          name: 'delete_storage_object',
          description:
            'Storage Delete (Full Authority): immediately delete a stored file by bucket and key (e.g. bucket="public-assets", key="wjf-sample-banner.svg").',
          inputSchema: {
            type: 'object',
            properties: {
              bucket: { type: 'string' },
              key: { type: 'string' },
            },
            required: ['bucket', 'key'],
          },
        });
      }
    }

    if (state.mcp.allowedTools.invoke_function) {
      tools.push({
        name: 'list_functions',
        description: 'Functions: list deployed backend functions and recent execution status.',
        inputSchema: { type: 'object', properties: {} },
      });
      if (mode !== 'read_only') {
        tools.push({
          name: 'invoke_function',
          description: 'Functions: invoke a deployed WJF backend function by slug.',
          inputSchema: {
            type: 'object',
            properties: {
              slug: { type: 'string' },
              input: { type: 'object' },
            },
            required: ['slug'],
          },
        });
      }
    }

    if (state.mcp.allowedTools.manage_gateway) {
      tools.push({
        name: 'manage_gateway',
        description: 'Gateway: list configured API gateway routes and rate limits.',
        inputSchema: {
          type: 'object',
          properties: { action: { type: 'string', enum: ['list'] } },
        },
      });
    }

    if (state.mcp.allowedTools.get_analytics) {
      tools.push({
        name: 'get_analytics',
        description: 'Analytics: read request counts, latency averages, and status breakdown.',
        inputSchema: { type: 'object', properties: {} },
      });
    }

    if (state.mcp.allowedTools.get_server_health) {
      tools.push({
        name: 'get_server_health',
        description: 'Server Status: read host CPU, memory, and WJF service counts.',
        inputSchema: { type: 'object', properties: {} },
      });
    }

    if (state.mcp.allowedTools.run_terminal) {
      tools.push({
        name: 'run_terminal',
        description:
          'Terminal: run managed WJF CLI commands (help, wjf status, wjf db tables, wjf storage ls). In full_authority mode, rm -rf <bucket>/<key> and wjf storage rm <bucket>/<key> delete objects inside the WJF storage sandbox; host OS paths remain permanently blocked.',
        inputSchema: {
          type: 'object',
          properties: {
            command: { type: 'string', description: 'Managed WJF shell command' },
          },
          required: ['command'],
        },
      });
    }

    if (state.mcp.allowedTools.list_notifications) {
      tools.push({
        name: 'list_notifications',
        description: 'Notifications: read system/security alerts and configured webhooks.',
        inputSchema: { type: 'object', properties: {} },
      });
    }

    if (state.mcp.allowedTools.manage_retention) {
      tools.push({
        name: 'manage_retention',
        description:
          'Data Retention: list cron retention policies, or run a policy (read_propose / full_authority only).',
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['list', 'run'] },
            policyId: { type: 'string' },
          },
        },
      });
    }

    if (mode === 'read_propose') {
      tools.push({
        name: 'propose_change',
        description:
          'Write/Propose: submit a function, sql, gateway_route, or storage_delete proposal. Returns a 6-character challengeCode. The user reviews your exact proposed code in WJF before issuing a 6-character responseCode.',
        inputSchema: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['function', 'sql', 'gateway_route', 'storage_delete'] },
            title: { type: 'string' },
            payload: { type: 'object' },
          },
          required: ['kind', 'title', 'payload'],
        },
      });
      tools.push({
        name: 'submit_response',
        description:
          'Write/Propose: submit the 6-character responseCode from the user for a challengeCode to verify and commit the reviewed change directly to WJF.',
        inputSchema: {
          type: 'object',
          properties: {
            challengeCode: { type: 'string' },
            responseCode: { type: 'string' },
          },
          required: ['challengeCode', 'responseCode'],
        },
      });
    }

    if (mode === 'full_authority') {
      tools.push({
        name: 'apply_change',
        description:
          'Full Authority: immediately deploy a function, SQL DDL/mutation, gateway route, or storage_delete directly on WJF.',
        inputSchema: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['function', 'sql', 'gateway_route', 'storage_delete'] },
            title: { type: 'string' },
            payload: { type: 'object' },
          },
          required: ['kind', 'title', 'payload'],
        },
      });
    }

    recordAnalytics({
      method: 'POST',
      path: '/api/v1/mcp#tools/list',
      status: 200,
      latencyMs: Math.max(1, Date.now() - start),
      source: 'mcp',
    });

    return NextResponse.json({ jsonrpc: '2.0', id, result: { mode, censored, tools } });
  }

  if (method === 'tools/call') {
    const toolName = String(params.name ?? '');
    const args = (params.arguments ?? {}) as Record<string, unknown>;

    if (toolName === 'manage_auth' && state.mcp.allowedTools.manage_auth) {
      const payload = censorAuthData(state.appUsers, state.authPolicy, censored);
      recordAnalytics({
        method: 'POST',
        path: '/api/v1/mcp#manage_auth',
        status: 200,
        latencyMs: Math.max(1, Date.now() - start),
        source: 'mcp',
      });
      return NextResponse.json({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] },
      });
    }

    if (toolName === 'query_database' && state.mcp.allowedTools.query_database) {
      const sql = String(args.sql ?? 'SHOW TABLES').trim();
      if (!/^(SELECT|SHOW)\b/i.test(sql)) {
        return NextResponse.json({
          jsonrpc: '2.0',
          id,
          error: {
            code: -32602,
            message: 'query_database only permits SELECT and SHOW statements',
          },
        });
      }
      if (censored) {
        const check = validateCensoredSql(sql);
        if (!check.ok) {
          return NextResponse.json({
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: check.error },
          });
        }
      }
      try {
        const rawRes = executeEmbeddedSql(state.tables, sql);
        const res = censored ? censorSqlResult(rawRes, sql) : rawRes;
        recordAnalytics({
          method: 'POST',
          path: '/api/v1/mcp#query_database',
          status: 200,
          latencyMs: Math.max(1, Date.now() - start),
          source: 'mcp',
        });
        return NextResponse.json({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] },
        });
      } catch (err) {
        return NextResponse.json({
          jsonrpc: '2.0',
          id,
          error: { code: -32603, message: err instanceof Error ? err.message : 'Query failed' },
        });
      }
    }

    if (toolName === 'get_mcp_docs') {
      const rawTopic = String(args.topic ?? 'all').toLowerCase();
      const allowed: McpDocsTopic[] = ['all', 'modes', 'payloads', 'handler', 'storage', 'ui'];
      const topic: McpDocsTopic = allowed.includes(rawTopic as McpDocsTopic)
        ? (rawTopic as McpDocsTopic)
        : 'all';
      return NextResponse.json({
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: buildWjfMcpDocsMarkdown(state.mcp.publicBaseUrl || 'http://localhost:3000', topic),
            },
          ],
        },
      });
    }

    if (toolName === 'list_storage' && state.mcp.allowedTools.list_storage) {
      const payload = censorStorageData(state.buckets, state.objects, censored);
      return NextResponse.json({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] },
      });
    }

    if (toolName === 'delete_storage_object' && state.mcp.allowedTools.list_storage) {
      if (mode !== 'full_authority') {
        return NextResponse.json({
          jsonrpc: '2.0',
          id,
          error: {
            code: -32601,
            message:
              'delete_storage_object requires full_authority mode (in read_propose mode, call propose_change with kind "storage_delete").',
          },
        });
      }
      const bucket = sanitizeIdentifier(String(args.bucket ?? ''));
      const key = String(args.key ?? '').trim();
      if (!bucket || !key || key.includes('..') || key.includes('/')) {
        return NextResponse.json({
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'Valid bucket and object key are required.' },
        });
      }
      const obj = state.objects.find((o) => o.bucket === bucket && o.key === key);
      if (!obj) {
        return NextResponse.json({
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: `Storage object "${bucket}/${key}" not found.` },
        });
      }
      deleteStorageFile(obj.bucket, obj.key);
      state.objects = state.objects.filter((o) => o.id !== obj.id);
      saveState(state);
      addNotification({
        category: 'storage',
        severity: 'warning',
        title: 'MCP Storage Object Deleted',
        message: `Deleted "${bucket}/${key}" via MCP delete_storage_object.`,
      });
      return NextResponse.json({
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ deleted: true, bucket, key }, null, 2),
            },
          ],
        },
      });
    }

    if (toolName === 'list_functions' && state.mcp.allowedTools.invoke_function) {
      const functions = state.functions.map((f) => ({
        slug: f.slug,
        name: f.name,
        enabled: f.enabled,
        invocations: f.invocations,
        lastRunAt: f.lastRunAt,
        codePreview: censored ? '[CENSORED_SOURCE]' : f.code,
      }));
      return NextResponse.json({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify({ censored, functions }, null, 2) }] },
      });
    }

    if (toolName === 'invoke_function' && state.mcp.allowedTools.invoke_function) {
      if (mode === 'read_only') {
        return NextResponse.json({
          jsonrpc: '2.0',
          id,
          error: {
            code: -32601,
            message: 'MCP is in read_only mode. Switch to read_propose or full_authority to invoke functions.',
          },
        });
      }
      const out = await runEdgeFunction(String(args.slug ?? ''), args.input ?? {});
      const serialized = JSON.stringify(out, null, 2);
      return NextResponse.json({
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: censored
                ? JSON.stringify(
                    {
                      censored: true,
                      status: out.status,
                      durationMs: out.durationMs,
                      output: '[CENSORED_FUNCTION_OUTPUT]',
                    },
                    null,
                    2
                  )
                : censorTextOutput(serialized, false),
            },
          ],
        },
      });
    }

    if (toolName === 'manage_gateway' && state.mcp.allowedTools.manage_gateway) {
      const routes = state.gatewayRoutes.map((r) => ({
        id: r.id,
        pathPrefix: r.pathPrefix,
        method: r.method,
        targetType: r.targetType,
        targetValue: censored && r.targetType === 'upstream' ? '[CENSORED_UPSTREAM]' : r.targetValue,
        requireApiKey: r.requireApiKey,
        rateLimitPerMin: r.rateLimitPerMin,
        enabled: r.enabled,
      }));
      return NextResponse.json({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify({ censored, routes }, null, 2) }] },
      });
    }

    if (toolName === 'get_analytics' && state.mcp.allowedTools.get_analytics) {
      const payload = censorAnalyticsData(state.analytics, censored);
      return NextResponse.json({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] },
      });
    }

    if (toolName === 'get_server_health' && state.mcp.allowedTools.get_server_health) {
      const health = {
        mode,
        censored,
        hostname: censored ? '[CENSORED_HOST]' : os.hostname(),
        loadAvg: os.loadavg(),
        freeMemMb: Math.round(os.freemem() / 1024 / 1024),
        totalMemMb: Math.round(os.totalmem() / 1024 / 1024),
        tables: state.tables.length,
        objects: state.objects.length,
        functions: state.functions.length,
        gatewayRoutes: state.gatewayRoutes.length,
      };
      return NextResponse.json({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(health, null, 2) }] },
      });
    }

    if (toolName === 'run_terminal' && state.mcp.allowedTools.run_terminal) {
      const command = String(args.command ?? '').trim();
      const execRes = runAiTerminalCommand(command, {
        mode,
      });
      if (!execRes.ok) {
        recordAnalytics({
          method: 'POST',
          path: '/api/v1/mcp#run_terminal',
          status: 403,
          latencyMs: Math.max(1, Date.now() - start),
          source: 'mcp',
        });
        return NextResponse.json({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: execRes.error },
        });
      }

      if (!execRes.result.clear) {
        let mcpSession = state.terminalSessions.find((s) => s.id === 'term_mcp_agent');
        if (!mcpSession) {
          mcpSession = {
            id: 'term_mcp_agent',
            name: 'mcp-agent',
            cwd: '/srv/wjf',
            createdAt: new Date().toISOString(),
            history: [],
          };
          state.terminalSessions.push(mcpSession);
        }
        mcpSession.history.push({
          id: `cmd_${crypto.randomBytes(5).toString('hex')}`,
          command,
          output: execRes.result.output,
          exitCode: execRes.result.exitCode,
          timestamp: new Date().toISOString(),
        });
        if (mcpSession.history.length > 100) {
          mcpSession.history = mcpSession.history.slice(-100);
        }
        saveState(state);
      }

      recordAnalytics({
        method: 'POST',
        path: '/api/v1/mcp#run_terminal',
        status: 200,
        latencyMs: Math.max(1, Date.now() - start),
        source: 'mcp',
      });
      return NextResponse.json({
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  command,
                  cwd: '/srv/wjf',
                  exitCode: execRes.result.exitCode,
                  output: censorTextOutput(execRes.result.output, censored),
                },
                null,
                2
              ),
            },
          ],
        },
      });
    }

    if (toolName === 'list_notifications' && state.mcp.allowedTools.list_notifications) {
      const payload = censorNotificationsData(state.notifications, state.webhooks, censored);
      return NextResponse.json({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] },
      });
    }

    if (toolName === 'manage_retention' && state.mcp.allowedTools.manage_retention) {
      const action = String(args.action ?? 'list');
      if (action === 'run') {
        if (mode === 'read_only') {
          return NextResponse.json({
            jsonrpc: '2.0',
            id,
            error: {
              code: -32601,
              message: 'MCP is in read_only mode. Running retention policies is disabled.',
            },
          });
        }
        const policyId = String(args.policyId ?? '');
        try {
          const summary = applyRetentionPolicy(state, policyId);
          saveState(state);
          return NextResponse.json({
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: JSON.stringify(summary, null, 2) }] },
          });
        } catch (err) {
          return NextResponse.json({
            jsonrpc: '2.0',
            id,
            error: {
              code: -32602,
              message: err instanceof Error ? err.message : 'Retention run failed',
            },
          });
        }
      }

      return NextResponse.json({
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ policies: state.retentionPolicies }, null, 2),
            },
          ],
        },
      });
    }

    if (toolName === 'propose_change') {
      if (mode === 'read_only') {
        return NextResponse.json({
          jsonrpc: '2.0',
          id,
          error: {
            code: -32601,
            message: 'MCP is in read_only mode. Proposing changes is disabled.',
          },
        });
      }

      const kind = String(args.kind ?? '') as McpProposalKind;
      const title = String(args.title ?? '');
      const payload = (args.payload ?? {}) as McpProposal['payload'];

      if (mode === 'full_authority') {
        try {
          validateProposalInput({ kind, title, payload });
          const summary = executeProposalPayload(state, kind, payload);
          saveState(state);
          addNotification({
            category: 'security',
            severity: 'warning',
            title: 'MCP Full Authority Change Applied',
            message: `${title}: ${summary}`,
          });
          recordAnalytics({
            method: 'POST',
            path: '/api/v1/mcp#propose_change(auto)',
            status: 200,
            latencyMs: Math.max(1, Date.now() - start),
            source: 'mcp',
          });
          return NextResponse.json({
            jsonrpc: '2.0',
            id,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify(
                    {
                      mode: 'full_authority',
                      appliedImmediately: true,
                      summary,
                    },
                    null,
                    2
                  ),
                },
              ],
            },
          });
        } catch (err) {
          return NextResponse.json({
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: err instanceof Error ? err.message : 'Invalid change' },
          });
        }
      }

      try {
        const proposal = createMcpProposal(state, { kind, title, payload });
        saveState(state);
        addNotification({
          category: 'security',
          severity: 'info',
          title: 'MCP Change Proposed',
          message: `"${proposal.title}" awaiting challenge-response (${proposal.challengeCode}).`,
        });
        recordAnalytics({
          method: 'POST',
          path: '/api/v1/mcp#propose_change',
          status: 200,
          latencyMs: Math.max(1, Date.now() - start),
          source: 'mcp',
        });
        return NextResponse.json({
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  {
                    status: 'awaiting_response',
                    proposalId: proposal.id,
                    challengeCode: proposal.challengeCode,
                    expiresAt: proposal.expiresAt,
                    nextStep: `Give the user this 6-character challenge code "${proposal.challengeCode}". In WJF MCP Bridge they can inspect your full proposed code and generate the 6-character responseCode to return to you for submit_response.`,
                  },
                  null,
                  2
                ),
              },
            ],
          },
        });
      } catch (err) {
        return NextResponse.json({
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: err instanceof Error ? err.message : 'Proposal rejected' },
        });
      }
    }

    if (toolName === 'submit_response') {
      if (mode !== 'read_propose') {
        return NextResponse.json({
          jsonrpc: '2.0',
          id,
          error: {
            code: -32601,
            message: 'submit_response is only used in read_propose mode.',
          },
        });
      }
      try {
        const outcome = submitChallengeResponse(
          state,
          String(args.challengeCode ?? ''),
          String(args.responseCode ?? '')
        );
        if (!outcome.ok) {
          if (outcome.stateChanged) {
            saveState(state);
          }
          if (outcome.locked) {
            addNotification({
              category: 'security',
              severity: 'warning',
              title: 'MCP Proposal Locked',
              message: outcome.error,
            });
          }
          return NextResponse.json({
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: outcome.error },
          });
        }

        saveState(state);
        addNotification({
          category: 'security',
          severity: 'info',
          title: 'MCP Proposal Committed',
          message: `${outcome.proposal.title}: ${outcome.appliedSummary}`,
        });
        recordAnalytics({
          method: 'POST',
          path: '/api/v1/mcp#submit_response',
          status: 200,
          latencyMs: Math.max(1, Date.now() - start),
          source: 'mcp',
        });
        return NextResponse.json({
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  {
                    status: 'committed',
                    applied: true,
                    proposalId: outcome.proposal.id,
                    challengeCode: outcome.proposal.challengeCode,
                    title: outcome.proposal.title,
                    kind: outcome.proposal.kind,
                    appliedSummary: outcome.appliedSummary,
                  },
                  null,
                  2
                ),
              },
            ],
          },
        });
      } catch (err) {
        return NextResponse.json({
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: err instanceof Error ? err.message : 'Commit failed' },
        });
      }
    }

    if (toolName === 'apply_change') {
      if (mode !== 'full_authority') {
        return NextResponse.json({
          jsonrpc: '2.0',
          id,
          error: {
            code: -32601,
            message: 'apply_change requires full_authority mode. Use propose_change in read_propose mode.',
          },
        });
      }
      const kind = String(args.kind ?? '') as McpProposalKind;
      const title = String(args.title ?? '');
      const payload = (args.payload ?? {}) as McpProposal['payload'];
      try {
        validateProposalInput({ kind, title, payload });
        const summary = executeProposalPayload(state, kind, payload);
        saveState(state);
        addNotification({
          category: 'security',
          severity: 'warning',
          title: 'MCP Full Authority Change Applied',
          message: `${title}: ${summary}`,
        });
        recordAnalytics({
          method: 'POST',
          path: '/api/v1/mcp#apply_change',
          status: 200,
          latencyMs: Math.max(1, Date.now() - start),
          source: 'mcp',
        });
        return NextResponse.json({
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify({ applied: true, summary }, null, 2),
              },
            ],
          },
        });
      } catch (err) {
        return NextResponse.json({
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: err instanceof Error ? err.message : 'Invalid change' },
        });
      }
    }

    return NextResponse.json({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Tool "${toolName}" is unavailable or disabled` },
    });
  }

  return NextResponse.json({
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method "${method}" not found` },
  });
}
