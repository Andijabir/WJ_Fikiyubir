import crypto from 'node:crypto';
import { hashApiKey, isSafeExternalUrl, sanitizeIdentifier } from './crypto';
import { executeEmbeddedSql } from './sql-engine';
import { deleteStorageFile } from './store';
import type { McpProposal, McpProposalKind, WjfState } from './types';

const CODE_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

export function generateSixCharCode(): string {
  let out = '';
  for (let i = 0; i < 6; i += 1) {
    out += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
  }
  return out;
}

function safeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export interface ProposeChangeInput {
  kind: McpProposalKind;
  title: string;
  payload: McpProposal['payload'];
}

export function validateProposalInput(input: ProposeChangeInput): void {
  if (!input.title || input.title.trim().length < 2) {
    throw new Error('Proposal title is required (min 2 chars)');
  }

  if (!input.payload || typeof input.payload !== 'object') {
    throw new Error('Proposal payload object is required (call get_mcp_docs for schemas)');
  }

  if (input.kind === 'function') {
    const slug = sanitizeIdentifier(String(input.payload.slug ?? ''));
    if (!slug) {
      throw new Error(
        'Function proposal requires payload.slug (alphanumeric/dash), e.g. { slug: "hello", code: "return { ok: true };" }'
      );
    }
    if (!input.payload.code || String(input.payload.code).trim().length === 0) {
      throw new Error(
        'Function proposal requires payload.code JavaScript body inside (input, context) => { ... }'
      );
    }
  } else if (input.kind === 'sql') {
    if (!input.payload.sql || String(input.payload.sql).trim().length === 0) {
      throw new Error('SQL proposal requires payload.sql, e.g. { sql: "CREATE TABLE items (name text NOT NULL)" }');
    }
  } else if (input.kind === 'gateway_route') {
    const prefix = String(input.payload.pathPrefix ?? '').trim();
    if (!prefix.startsWith('/') || prefix.length < 2) {
      throw new Error(
        'Gateway route proposal requires payload.pathPrefix starting with "/", e.g. { method: "POST", pathPrefix: "/hook", targetType: "function", targetValue: "hello-world" }'
      );
    }
    if (!input.payload.targetValue || String(input.payload.targetValue).trim().length === 0) {
      throw new Error('Gateway route proposal requires payload.targetValue (function slug, table name, or https URL)');
    }
    if (input.payload.targetType === 'upstream') {
      const check = isSafeExternalUrl(String(input.payload.targetValue));
      if (!check.ok) {
        throw new Error(check.reason || 'Unsafe upstream URL');
      }
    }
  } else if (input.kind === 'storage_delete') {
    const bucket = sanitizeIdentifier(String(input.payload.bucket ?? ''));
    const key = String(input.payload.key ?? '').trim();
    if (!bucket) {
      throw new Error(
        'Storage delete proposal requires payload.bucket and payload.key, e.g. { bucket: "public-assets", key: "file.svg" }'
      );
    }
    if (!key || key.includes('..') || key.includes('/') || key.includes('\\')) {
      throw new Error('Storage delete proposal requires a valid object key without slashes or traversal');
    }
  } else {
    throw new Error('Proposal kind must be function, sql, gateway_route, or storage_delete');
  }
}

export function createMcpProposal(state: WjfState, input: ProposeChangeInput): McpProposal {
  validateProposalInput(input);
  const now = new Date().toISOString();

  // Ensure unique active 6-char challenge code
  let challengeCode = generateSixCharCode();
  const activeChallenges = new Set(
    state.mcpProposals
      .filter((p) => p.status === 'awaiting_response' || p.status === 'awaiting_commit')
      .map((p) => p.challengeCode)
  );
  while (activeChallenges.has(challengeCode)) {
    challengeCode = generateSixCharCode();
  }

  const proposal: McpProposal = {
    id: `prop_${crypto.randomBytes(5).toString('hex')}`,
    title: input.title.trim(),
    kind: input.kind,
    payload: { ...input.payload },
    status: 'awaiting_response',
    challengeCode,
    responseCode: null,
    commitCodeHash: null,
    createdAt: now,
    updatedAt: now,
    committedAt: null,
  };

  state.mcpProposals.unshift(proposal);
  if (state.mcpProposals.length > 100) {
    state.mcpProposals = state.mcpProposals.slice(0, 100);
  }
  return proposal;
}

export function pullResponseCode(
  state: WjfState,
  rawChallengeCode: string
): { proposal: McpProposal; responseCode: string } {
  const challengeCode = rawChallengeCode.trim().toLowerCase();
  if (challengeCode.length !== 6) {
    throw new Error('Challenge code must be 6 characters');
  }

  const proposal = state.mcpProposals.find(
    (p) => p.challengeCode === challengeCode && p.status !== 'rejected' && p.status !== 'committed'
  );
  if (!proposal) {
    throw new Error(`No active proposal found for challenge code "${challengeCode}"`);
  }

  if (!proposal.responseCode) {
    proposal.responseCode = generateSixCharCode();
    proposal.updatedAt = new Date().toISOString();
  }

  return { proposal, responseCode: proposal.responseCode };
}

export function submitChallengeResponse(
  state: WjfState,
  rawChallengeCode: string,
  rawResponseCode: string
): { proposal: McpProposal; commitCode: string } {
  const challengeCode = rawChallengeCode.trim().toLowerCase();
  const responseCode = rawResponseCode.trim().toLowerCase();

  const proposal = state.mcpProposals.find(
    (p) => p.challengeCode === challengeCode && p.status === 'awaiting_response'
  );
  if (!proposal) {
    throw new Error(`No pending proposal awaiting response for challenge "${challengeCode}"`);
  }
  if (!proposal.responseCode) {
    throw new Error(
      'User has not pulled the response code from the WJF Console for this challenge yet'
    );
  }
  if (!safeEqualString(proposal.responseCode, responseCode)) {
    throw new Error('Response code does not match');
  }

  const commitCode = generateSixCharCode();
  proposal.commitCodeHash = hashApiKey(commitCode);
  proposal.status = 'awaiting_commit';
  proposal.updatedAt = new Date().toISOString();

  return { proposal, commitCode };
}

export function verifyProposalCommitCode(
  state: WjfState,
  proposalId: string,
  rawCommitCode: string
): McpProposal {
  const commitCode = rawCommitCode.trim().toLowerCase();
  if (commitCode.length !== 6) {
    throw new Error('Commit code must be 6 characters');
  }

  const proposal = state.mcpProposals.find((p) => p.id === proposalId);
  if (!proposal) {
    throw new Error('Proposal not found');
  }
  if (proposal.status !== 'awaiting_commit' || !proposal.commitCodeHash) {
    throw new Error('Proposal is not ready for commit (complete challenge/response first)');
  }

  const candidateHash = hashApiKey(commitCode);
  if (!safeEqualString(proposal.commitCodeHash, candidateHash)) {
    throw new Error('Invalid commit code');
  }

  return proposal;
}

export function executeProposalPayload(
  state: WjfState,
  kind: McpProposalKind,
  payload: McpProposal['payload']
): string {
  const now = new Date().toISOString();

  if (kind === 'function') {
    const slug = sanitizeIdentifier(String(payload.slug ?? ''));
    if (!slug) throw new Error('Invalid function slug');
    const code = String(payload.code ?? '');
    const name = String(payload.name ?? slug).trim() || slug;
    const description = String(payload.description ?? 'Deployed via MCP').trim();

    const existing = state.functions.find((f) => f.slug === slug);
    if (existing) {
      existing.name = name;
      existing.description = description;
      existing.code = code;
      existing.updatedAt = now;
      return `Updated edge function "/api/v1/fn/${slug}"`;
    }
    state.functions.unshift({
      id: `fn_${crypto.randomBytes(5).toString('hex')}`,
      slug,
      name,
      description,
      code,
      enabled: true,
      timeoutMs: 1500,
      updatedAt: now,
      invocations: 0,
      lastRunAt: null,
    });
    return `Deployed new edge function "/api/v1/fn/${slug}"`;
  }

  if (kind === 'sql') {
    const sql = String(payload.sql ?? '');
    const result = executeEmbeddedSql(state.tables, sql);
    return result.message;
  }

  if (kind === 'gateway_route') {
    let pathPrefix = String(payload.pathPrefix ?? '').trim();
    if (!pathPrefix.startsWith('/')) pathPrefix = `/${pathPrefix}`;
    const method = ['ALL', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(
      String(payload.method ?? 'GET')
    )
      ? (payload.method as 'ALL' | 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE')
      : 'GET';
    const targetType =
      payload.targetType === 'upstream' || payload.targetType === 'table'
        ? payload.targetType
        : 'function';
    const targetValue = String(payload.targetValue ?? '').trim();

    state.gatewayRoutes.unshift({
      id: `gw_${crypto.randomBytes(5).toString('hex')}`,
      pathPrefix,
      method,
      targetType,
      targetValue,
      requireApiKey: Boolean(payload.requireApiKey ?? false),
      rateLimitPerMin: 120,
      enabled: true,
      createdAt: now,
    });
    return `Created gateway route "${method} /api/v1/gw${pathPrefix}" -> ${targetType}:${targetValue}`;
  }

  if (kind === 'storage_delete') {
    const bucket = sanitizeIdentifier(String(payload.bucket ?? ''));
    const key = String(payload.key ?? '').trim();
    if (!bucket || !key) {
      throw new Error('Storage delete requires bucket and key');
    }
    const obj = state.objects.find((o) => o.bucket === bucket && o.key === key);
    if (!obj) {
      throw new Error(`Storage object "${bucket}/${key}" not found`);
    }
    deleteStorageFile(obj.bucket, obj.key);
    state.objects = state.objects.filter((o) => o.id !== obj.id);
    return `Deleted storage object "${obj.bucket}/${obj.key}"`;
  }

  throw new Error('Unsupported proposal kind');
}

export function launchCommittedProposal(
  state: WjfState,
  proposalId: string,
  rawCommitCode: string
): McpProposal {
  const proposal = verifyProposalCommitCode(state, proposalId, rawCommitCode);
  const summary = executeProposalPayload(state, proposal.kind, proposal.payload);
  const now = new Date().toISOString();
  proposal.status = 'committed';
  proposal.committedAt = now;
  proposal.updatedAt = now;
  proposal.appliedSummary = summary;
  return proposal;
}
