import crypto from 'node:crypto';
import { isSafeExternalUrl, sanitizeIdentifier } from './crypto';
import { assertSafeSql, executeEmbeddedSql } from './sql-engine';
import { deleteStorageFile } from './store';
import type { McpHandshakeEpoch, McpProposal, McpProposalKind, WjfState } from './types';

const CODE_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
export const PROPOSAL_TTL_MS = 15 * 60_000;
export const HANDSHAKE_ROTATION_MS = 12 * 60 * 60_000;
export const MAX_RESPONSE_ATTEMPTS = 5;

export function generateSixCharCode(): string {
  let out = '';
  for (let i = 0; i < 6; i += 1) {
    out += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
  }
  return out;
}

export function createHandshakeEpoch(
  nowMs = Date.now(),
  epochId = 1,
  rotationCount = 0
): McpHandshakeEpoch {
  return {
    epochId,
    secret: crypto.randomBytes(32).toString('hex'),
    rotatedAt: new Date(nowMs).toISOString(),
    nextRotationAt: new Date(nowMs + HANDSHAKE_ROTATION_MS).toISOString(),
    rotationCount,
  };
}

export function ensureHandshakeEpoch(
  state: WjfState,
  nowMs = Date.now()
): { epoch: McpHandshakeEpoch; changed: boolean } {
  const cur = state.mcpHandshake;
  if (
    cur &&
    typeof cur.epochId === 'number' &&
    typeof cur.secret === 'string' &&
    cur.secret.length >= 32 &&
    Number.isFinite(Date.parse(cur.rotatedAt)) &&
    Number.isFinite(Date.parse(cur.nextRotationAt))
  ) {
    return { epoch: cur, changed: false };
  }
  const fresh = createHandshakeEpoch(nowMs, 1, 0);
  state.mcpHandshake = fresh;
  return { epoch: fresh, changed: true };
}

export function countActiveCodePayloads(state: WjfState): number {
  return state.mcpProposals.filter(
    (p) => p.status === 'awaiting_response' || p.status === 'awaiting_commit'
  ).length;
}

export function deriveResponseCode(
  epochSecret: string,
  challengeCode: string,
  forbiddenCodes?: ReadonlySet<string>
): string {
  const normalized = challengeCode.trim().toLowerCase();
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const digest = crypto
      .createHmac('sha256', epochSecret)
      .update(`${normalized}:${attempt}`)
      .digest();
    let code = '';
    for (let i = 0; i < 6; i += 1) {
      code += CODE_ALPHABET[digest[i] % CODE_ALPHABET.length];
    }
    if (code !== normalized && (!forbiddenCodes || !forbiddenCodes.has(code))) {
      return code;
    }
  }
  let fallback = generateSixCharCode();
  while (fallback === normalized || (forbiddenCodes && forbiddenCodes.has(fallback))) {
    fallback = generateSixCharCode();
  }
  return fallback;
}

export function maybeRotateHandshakeEpoch(
  state: WjfState,
  nowMs = Date.now()
): { rotated: boolean; changed: boolean } {
  const expiredChanged = expireStaleProposals(state, nowMs);
  const { epoch, changed: initialized } = ensureHandshakeEpoch(state, nowMs);
  const activeCount = countActiveCodePayloads(state);
  if (activeCount > 0) {
    return { rotated: false, changed: expiredChanged || initialized };
  }

  const nextRotationMs = Date.parse(epoch.nextRotationAt);
  if (Number.isFinite(nextRotationMs) && nowMs >= nextRotationMs) {
    let nextSecret = crypto.randomBytes(32).toString('hex');
    while (nextSecret === epoch.secret) {
      nextSecret = crypto.randomBytes(32).toString('hex');
    }
    state.mcpHandshake = {
      epochId: epoch.epochId + 1,
      secret: nextSecret,
      rotatedAt: new Date(nowMs).toISOString(),
      nextRotationAt: new Date(nowMs + HANDSHAKE_ROTATION_MS).toISOString(),
      rotationCount: (epoch.rotationCount ?? 0) + 1,
    };
    return { rotated: true, changed: true };
  }

  return { rotated: false, changed: expiredChanged || initialized };
}

export function getSafeHandshakeStatus(state: WjfState, nowMs = Date.now()) {
  const { epoch } = ensureHandshakeEpoch(state, nowMs);
  const activePayloadCount = countActiveCodePayloads(state);
  const nextMs = Date.parse(epoch.nextRotationAt);
  return {
    epochId: epoch.epochId,
    rotatedAt: epoch.rotatedAt,
    nextRotationAt: epoch.nextRotationAt,
    rotationIntervalHours: 12,
    activePayloadCount,
    rotationDeferred: activePayloadCount > 0 && Number.isFinite(nextMs) && nowMs >= nextMs,
  };
}

export function normalizeSixCharCode(raw: string, label: string): string {
  const code = String(raw ?? '').trim().toLowerCase();
  if (!/^[a-z0-9]{6}$/.test(code)) {
    throw new Error(`${label} must be 6 alphanumeric characters`);
  }
  return code;
}

function safeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function expireStaleProposals(state: WjfState, nowMs = Date.now()): boolean {
  let changed = false;
  for (const proposal of state.mcpProposals) {
    if (proposal.status !== 'awaiting_response' && proposal.status !== 'awaiting_commit') {
      continue;
    }
    const expMs = proposal.expiresAt
      ? Date.parse(proposal.expiresAt)
      : Date.parse(proposal.createdAt) + PROPOSAL_TTL_MS;
    if (Number.isFinite(expMs) && expMs <= nowMs) {
      proposal.status = 'expired';
      proposal.updatedAt = new Date(nowMs).toISOString();
      changed = true;
    }
  }
  return changed;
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
  if (input.title.trim().length > 140) {
    throw new Error('Proposal title must be 140 characters or less');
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
    const code = String(input.payload.code ?? '');
    if (code.trim().length === 0) {
      throw new Error(
        'Function proposal requires payload.code JavaScript body inside (input, context) => { ... }'
      );
    }
    if (code.length > 32_768) {
      throw new Error('Function proposal code exceeds maximum 32KB size');
    }
  } else if (input.kind === 'sql') {
    const sql = String(input.payload.sql ?? '').trim();
    if (!sql) {
      throw new Error('SQL proposal requires payload.sql, e.g. { sql: "CREATE TABLE items (name text NOT NULL)" }');
    }
    assertSafeSql(sql);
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

export function createMcpProposal(
  state: WjfState,
  input: ProposeChangeInput,
  nowMs = Date.now()
): McpProposal {
  maybeRotateHandshakeEpoch(state, nowMs);
  validateProposalInput(input);
  const now = new Date(nowMs).toISOString();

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
    expiresAt: new Date(nowMs + PROPOSAL_TTL_MS).toISOString(),
    reviewedAt: null,
    failedResponseAttempts: 0,
    committedAt: null,
  };

  state.mcpProposals.unshift(proposal);
  if (state.mcpProposals.length > 100) {
    state.mcpProposals = state.mcpProposals.slice(0, 100);
  }
  return proposal;
}

export function lookupChallengeProposal(
  state: WjfState,
  rawChallengeCode: string
): { proposal: McpProposal; expiredChanged: boolean } {
  const expiredChanged = expireStaleProposals(state);
  const challengeCode = normalizeSixCharCode(rawChallengeCode, 'Challenge code');

  const proposal =
    state.mcpProposals.find(
      (p) => p.challengeCode === challengeCode && p.status === 'awaiting_response'
    ) ?? state.mcpProposals.find((p) => p.challengeCode === challengeCode);

  if (!proposal) {
    throw new Error(`No proposal found for challenge code "${challengeCode}"`);
  }

  return { proposal, expiredChanged };
}

export function pullResponseCode(
  state: WjfState,
  rawChallengeCode: string,
  nowMs = Date.now()
): { proposal: McpProposal; responseCode: string } {
  maybeRotateHandshakeEpoch(state, nowMs);
  const challengeCode = normalizeSixCharCode(rawChallengeCode, 'Challenge code');

  const active = state.mcpProposals.find(
    (p) => p.challengeCode === challengeCode && p.status === 'awaiting_response'
  );
  if (!active) {
    const existing = state.mcpProposals.find((p) => p.challengeCode === challengeCode);
    if (existing?.status === 'committed') {
      throw new Error(`Proposal "${challengeCode}" has already been committed`);
    }
    if (existing?.status === 'expired') {
      throw new Error(`Proposal "${challengeCode}" has expired (ask the AI to propose it again)`);
    }
    if (existing?.status === 'rejected') {
      throw new Error(`Proposal "${challengeCode}" was rejected`);
    }
    throw new Error(`No active proposal found for challenge code "${challengeCode}"`);
  }

  const now = new Date(nowMs).toISOString();
  if (!active.responseCode) {
    const { epoch } = ensureHandshakeEpoch(state, nowMs);
    active.responseCode = deriveResponseCode(epoch.secret, active.challengeCode);
  }
  if (!active.reviewedAt) {
    active.reviewedAt = now;
  }
  active.updatedAt = now;

  return { proposal: active, responseCode: active.responseCode };
}

export type SubmitResponseOutcome =
  | {
      ok: true;
      proposal: McpProposal;
      appliedSummary: string;
    }
  | {
      ok: false;
      error: string;
      locked: boolean;
      remainingAttempts: number;
      stateChanged: boolean;
    };

export function submitChallengeResponse(
  state: WjfState,
  rawChallengeCode: string,
  rawResponseCode: string
): SubmitResponseOutcome {
  const expiredChanged = expireStaleProposals(state);
  let challengeCode: string;
  let responseCode: string;
  try {
    challengeCode = normalizeSixCharCode(rawChallengeCode, 'Challenge code');
    responseCode = normalizeSixCharCode(rawResponseCode, 'Response code');
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Invalid code format',
      locked: false,
      remainingAttempts: MAX_RESPONSE_ATTEMPTS,
      stateChanged: expiredChanged,
    };
  }

  const proposal = state.mcpProposals.find(
    (p) => p.challengeCode === challengeCode && p.status === 'awaiting_response'
  );

  if (!proposal) {
    const existing = state.mcpProposals.find((p) => p.challengeCode === challengeCode);
    if (existing?.status === 'committed') {
      return {
        ok: false,
        error: `Proposal "${challengeCode}" has already been committed`,
        locked: false,
        remainingAttempts: 0,
        stateChanged: expiredChanged,
      };
    }
    if (existing?.status === 'expired') {
      return {
        ok: false,
        error: `Proposal "${challengeCode}" has expired after 15 minutes; call propose_change again`,
        locked: true,
        remainingAttempts: 0,
        stateChanged: expiredChanged,
      };
    }
    if (existing?.status === 'rejected') {
      return {
        ok: false,
        error: `Proposal "${challengeCode}" was rejected`,
        locked: true,
        remainingAttempts: 0,
        stateChanged: expiredChanged,
      };
    }
    return {
      ok: false,
      error: `No pending proposal awaiting response for challenge "${challengeCode}"`,
      locked: false,
      remainingAttempts: MAX_RESPONSE_ATTEMPTS,
      stateChanged: expiredChanged,
    };
  }

  if (!proposal.responseCode) {
    return {
      ok: false,
      error:
        'User has not reviewed the proposed code or generated the response code in WJF Console yet',
      locked: false,
      remainingAttempts: MAX_RESPONSE_ATTEMPTS - (proposal.failedResponseAttempts ?? 0),
      stateChanged: expiredChanged,
    };
  }

  const now = new Date().toISOString();
  if (!safeEqualString(proposal.responseCode, responseCode)) {
    const attempts = (proposal.failedResponseAttempts ?? 0) + 1;
    proposal.failedResponseAttempts = attempts;
    proposal.updatedAt = now;
    const remaining = Math.max(0, MAX_RESPONSE_ATTEMPTS - attempts);
    if (attempts >= MAX_RESPONSE_ATTEMPTS) {
      proposal.status = 'rejected';
      return {
        ok: false,
        error:
          'Too many invalid response code attempts (5/5). Proposal has been locked and rejected.',
        locked: true,
        remainingAttempts: 0,
        stateChanged: true,
      };
    }
    return {
      ok: false,
      error: `Response code does not match (${remaining} attempt${remaining === 1 ? '' : 's'} remaining before proposal locks)`,
      locked: false,
      remainingAttempts: remaining,
      stateChanged: true,
    };
  }

  const appliedSummary = executeProposalPayload(state, proposal.kind, proposal.payload);
  proposal.status = 'committed';
  proposal.committedAt = now;
  proposal.updatedAt = now;
  proposal.appliedSummary = appliedSummary;

  // If a 12-hour rotation was deferred while this payload was active, apply it once idle
  maybeRotateHandshakeEpoch(state, Date.now());

  return { ok: true, proposal, appliedSummary };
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
