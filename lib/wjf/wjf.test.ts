import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { authenticateAdmin, authenticateApiKey, extractBearerToken, isTokenExpired } from './auth';
import {
  formatSseEvent,
  isAiStudioPreviewOrigin,
  isLocalhostOrigin,
  normalizePublicBaseUrl,
  resolveMcpSessionId,
  wantsSseOnlyOnPost,
  wantsSseStreamOnGet,
} from './mcp-transport';
import { GET as mcpGet, POST as mcpPost, OPTIONS as mcpOptions } from '../../app/api/v1/mcp/route';
import { GET as mcpDocsGet } from '../../app/api/v1/mcp/docs/route';
import { GET as healthGet } from '../../app/api/v1/health/route';
import { POST as v1AuthRegisterPost } from '../../app/api/v1/auth/register/route';
import { POST as v1AuthVerifyPost } from '../../app/api/v1/auth/verify/route';
import { POST as v1AuthLoginPost } from '../../app/api/v1/auth/login/route';
import { GET as installShGet } from '../../app/api/install.sh/route';
import { POST as adminAuthPost } from '../../app/api/admin/auth/route';
import { POST as adminMcpPost } from '../../app/api/admin/mcp/route';
import { GET as adminSessionGet, POST as adminSessionPost } from '../../app/api/admin/session/route';
import { POST as adminTokensPost } from '../../app/api/admin/tokens/route';
import { GET as adminUpdatesGet, POST as adminUpdatesPost } from '../../app/api/admin/updates/route';
import { buildWjfMcpClientPresets } from './mcp-clients';
import { buildWjfMcpDocsMarkdown, WJF_MCP_INITIALIZE_INSTRUCTIONS } from './mcp-docs';
import { WJF_AUDIT_NOTICE, WJF_LICENSE_NAME, WJF_LICENSE_TEXT } from './license';
import { WJF_RELEASE_STAGE, WJF_STUDIO_VERSION, WJF_VERSION_LABEL } from './version';
import { getState, resetInMemoryState, saveState, saveStorageFile } from './store';
import {
  applyWjfUpdate,
  captureDataIntegritySnapshot,
  compareSemver,
  getShippedReleases,
  scanForUpdates,
  verifyDataPreservedAsIs,
} from './updates';
import { runEdgeFunction } from './function-runner';
import {
  extractTryCloudflareUrl,
  formatCloudflaredError,
  isTunnelAllowedPath,
  resolveCloudflaredArtifact,
  startMcpOnlyTunnelProxy,
} from './tunnel';
import {
  generateApiKey,
  getSessionSecret,
  hashApiKey,
  hashPassword,
  isBlockedIp,
  isSafeExternalUrl,
  resetSessionSecret,
  resolveSafePath,
  sanitizeIdentifier,
  signToken,
  verifyPassword,
  verifyToken,
} from './crypto';
import { resolveAndValidateExternalUrl, safeExternalFetch } from './ssrf';
import { assertSafeSql, executeEmbeddedSql, exportToPostgresSql } from './sql-engine';
import { applyRetentionPolicy } from './retention';
import {
  censorAuthData,
  censorSqlResult,
  censorStorageData,
  scrubSensitiveStrings,
  validateCensoredSql,
} from './mcp-censor';
import {
  HANDSHAKE_ROTATION_MS,
  createMcpProposal,
  deriveResponseCode,
  ensureHandshakeEpoch,
  expireStaleProposals,
  getSafeHandshakeStatus,
  lookupChallengeProposal,
  maybeRotateHandshakeEpoch,
  pullResponseCode,
  submitChallengeResponse,
} from './mcp-handshake';
import { checkRateLimit } from './rate-limit';
import { enforceRlsRead, enforceRlsWrite } from './rls';
import { isDestructiveRmCommand, runAiTerminalCommand } from './terminal';
import { generateTotpCode, generateTotpSecret, verifyTotpCode } from './totp';
import { generateDeletionSeed, verifyDeletionSeed } from './uninstall';
import { createZipArchive } from './zip';
import type { DbTable, WjfState } from './types';

function seedTestAdmin(email = 'admin@wjf.local'): void {
  const state = getState();
  const now = new Date().toISOString();
  state.admin = {
    email,
    username: 'admin',
    passwordHash: 'test-hash',
    createdAt: now,
    lastLoginAt: now,
  };
  saveState(state);
}

test('scrypt password hashing verifies matching password and rejects wrong password', () => {
  const hash = hashPassword('SuperSecretPass123!');
  assert.equal(verifyPassword('SuperSecretPass123!', hash), true);
  assert.equal(verifyPassword('WrongPass', hash), false);
});

test('HMAC session tokens sign and verify payloads cleanly', () => {
  const token = signToken({ sub: 'admin', email: 'admin@wjf.local', role: 'wjf_admin' }, 3600);
  const verified = verifyToken(token);
  assert.ok(verified);
  assert.equal(verified.email, 'admin@wjf.local');
  assert.equal(verifyToken(`${token}tampered`), null);
});

test('API key generator creates scoped prefixes and verifiable SHA-256 hashes', () => {
  const generated = generateApiKey('public_anon');
  assert.ok(generated.rawToken.startsWith('wjf_pub_'));
  assert.equal(hashApiKey(generated.rawToken), generated.keyHash);
});

test('path traversal confinement blocks parent escapes', () => {
  const base = path.resolve('/tmp/wjf-storage');
  assert.ok(resolveSafePath(base, 'public-assets', 'photo.png'));
  assert.equal(resolveSafePath(base, '..', 'etc', 'passwd'), null);
  assert.equal(resolveSafePath(base, 'public-assets', '../../secret.txt'), null);
});

test('SSRF URL check blocks loopback, private IPv4, and non-HTTP schemes', () => {
  assert.equal(isSafeExternalUrl('https://hooks.example.com/webhook').ok, true);
  assert.equal(isSafeExternalUrl('http://127.0.0.1:8080/admin').ok, false);
  assert.equal(isSafeExternalUrl('http://169.254.169.254/latest/meta-data').ok, false);
  assert.equal(isSafeExternalUrl('http://192.168.1.10/internal').ok, false);
  assert.equal(isSafeExternalUrl('file:///etc/passwd').ok, false);
});

test('identifier sanitizer accepts valid SQL names and rejects injection payloads', () => {
  assert.equal(sanitizeIdentifier('user_profiles'), 'user_profiles');
  assert.equal(sanitizeIdentifier('posts; DROP TABLE users;--'), null);
});

test('embedded SQL engine handles CREATE TABLE, INSERT, SELECT, DELETE and Postgres export', () => {
  const state: WjfState = {
    version: 1,
    instanceName: 'WJF',
    postgresUrlConfigured: false,
    admin: null,
    authPolicy: {
      allowPublicSignup: true,
      requireEmailVerification: false,
      jwtExpiryHours: 24,
      minPasswordLength: 8,
    },
    appUsers: [],
    tables: [],
    buckets: [],
    objects: [],
    functions: [],
    functionLogs: [],
    gatewayRoutes: [],
    analytics: [],
    apiTokens: [],
    mcp: {
      enabled: true,
      mode: 'read_propose',
      endpointPath: '/api/v1/mcp',
      requireToken: true,
      censored: false,
      allowedTools: {
        manage_auth: true,
        query_database: true,
        list_storage: true,
        invoke_function: true,
        manage_gateway: true,
        get_analytics: true,
        get_server_health: true,
        run_terminal: true,
        list_notifications: true,
        manage_retention: true,
      },
    },
    mcpProposals: [],
    notifications: [],
    webhooks: [],
    retentionPolicies: [
      {
        id: 'ret_analytics',
        name: 'Prune Analytics',
        target: 'analytics_logs',
        cronExpression: '0 2 * * *',
        maxAgeDays: 7,
        enabled: true,
        lastRunAt: null,
        lastDeletedCount: 0,
      },
    ],
    terminalSessions: [],
  };

  executeEmbeddedSql(state.tables, 'CREATE TABLE notes (title text NOT NULL, published boolean)');
  executeEmbeddedSql(state.tables, "INSERT INTO notes (title, published) VALUES ('Hello WJF', true)");
  const selected = executeEmbeddedSql(state.tables, 'SELECT title, published FROM notes');
  assert.equal(selected.rowCount, 1);
  assert.equal(selected.rows[0].title, 'Hello WJF');

  const ddl = exportToPostgresSql(state);
  assert.ok(ddl.includes('CREATE TABLE IF NOT EXISTS "notes"'));
  assert.ok(ddl.includes("INSERT INTO \"notes\""));

  const oldDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
  const freshDate = new Date().toISOString();
  state.analytics.push(
    { id: '1', method: 'GET', path: '/a', status: 200, latencyMs: 4, source: 'public_api', createdAt: oldDate },
    { id: '2', method: 'GET', path: '/b', status: 200, latencyMs: 3, source: 'public_api', createdAt: freshDate }
  );

  const summary = applyRetentionPolicy(state, 'ret_analytics');
  assert.equal(summary.deletedCount, 1);
  assert.equal(state.analytics.length, 1);
  assert.equal(state.analytics[0].id, '2');
});

test('MCP read & propose lets user inspect AI code before pulling response code and commits upon valid response submission', () => {
  const state: WjfState = {
    version: 1,
    instanceName: 'WJF',
    postgresUrlConfigured: false,
    admin: null,
    authPolicy: {
      allowPublicSignup: true,
      requireEmailVerification: false,
      jwtExpiryHours: 24,
      minPasswordLength: 8,
    },
    appUsers: [],
    tables: [],
    buckets: [],
    objects: [],
    functions: [],
    functionLogs: [],
    gatewayRoutes: [],
    analytics: [],
    apiTokens: [],
    mcp: {
      enabled: true,
      mode: 'read_propose',
      endpointPath: '/api/v1/mcp',
      requireToken: true,
      censored: false,
      allowedTools: {
        manage_auth: true,
        query_database: true,
        list_storage: true,
        invoke_function: true,
        manage_gateway: true,
        get_analytics: true,
        get_server_health: true,
        run_terminal: true,
        list_notifications: true,
        manage_retention: true,
      },
    },
    mcpProposals: [],
    notifications: [],
    webhooks: [],
    retentionPolicies: [],
    terminalSessions: [],
  };

  const proposal = createMcpProposal(state, {
    kind: 'function',
    title: 'Add greeting endpoint',
    payload: {
      slug: 'ai-greeter',
      name: 'AI Greeter',
      code: 'return { hello: input.name || "world" };',
    },
  });

  assert.equal(proposal.challengeCode.length, 6);
  assert.equal(proposal.status, 'awaiting_response');
  assert.ok(proposal.expiresAt);
  assert.equal(state.functions.length, 0);

  // User inspects proposal code using challenge code before pulling response code
  const inspected = lookupChallengeProposal(state, proposal.challengeCode);
  assert.equal(inspected.proposal.payload.code, 'return { hello: input.name || "world" };');
  assert.equal(inspected.proposal.responseCode, null);

  // User approves review and pulls response code in WJF dashboard
  const pulled = pullResponseCode(state, proposal.challengeCode);
  assert.equal(pulled.responseCode.length, 6);
  assert.ok(proposal.reviewedAt);

  // Wrong response code is rejected without deploying
  const wrong = submitChallengeResponse(state, proposal.challengeCode, 'wrong1');
  assert.equal(wrong.ok, false);
  if (!wrong.ok) {
    assert.equal(wrong.remainingAttempts, 4);
  }
  assert.equal(state.functions.length, 0);

  // AI submits valid response code and commits reviewed proposal directly to WJF
  const committed = submitChallengeResponse(
    state,
    proposal.challengeCode,
    pulled.responseCode
  );
  assert.equal(committed.ok, true);
  if (committed.ok) {
    assert.equal(committed.proposal.status, 'committed');
    assert.ok(committed.appliedSummary.includes('ai-greeter'));
  }
  assert.equal(state.functions.length, 1);
  assert.equal(state.functions[0].slug, 'ai-greeter');
});

test('AI terminal command guard enforces MCP authority modes and blocks host OS paths', () => {
  assert.equal(isDestructiveRmCommand('rm -rf /'), true);
  assert.equal(isDestructiveRmCommand('sudo rm -fr /srv/wjf'), true);
  assert.equal(isDestructiveRmCommand('wjf status && rm -rf .wjf-data'), true);
  assert.equal(isDestructiveRmCommand('wjf status'), false);

  const blockedProposeRm = runAiTerminalCommand('rm -rf public-assets/wjf-sample-banner.svg', {
    mode: 'read_propose',
  });
  assert.equal(blockedProposeRm.ok, false);
  if (!blockedProposeRm.ok) {
    assert.ok(blockedProposeRm.error.includes('storage_delete'));
  }

  const hostBlocked = runAiTerminalCommand('rm -rf /srv/wjf', {
    mode: 'full_authority',
  });
  assert.equal(hostBlocked.ok, true);
  if (hostBlocked.ok) {
    assert.equal(hostBlocked.result.exitCode, 403);
  }

  const blockedReadOnlyRetention = runAiTerminalCommand('wjf retention run ret_analytics_30d', {
    mode: 'read_only',
  });
  assert.equal(blockedReadOnlyRetention.ok, false);

  const allowedStatus = runAiTerminalCommand('wjf status', {
    mode: 'read_only',
  });
  assert.equal(allowedStatus.ok, true);
  if (allowedStatus.ok) {
    assert.equal(allowedStatus.result.exitCode, 0);
    assert.ok(allowedStatus.result.output.includes('WJ_Fikiyubir'));
  }
});

test('MCP censored mode masks public values and blocks WHERE/SUBSTR probing', () => {
  assert.equal(validateCensoredSql('SHOW TABLES').ok, true);
  assert.equal(validateCensoredSql('SELECT id, title FROM posts').ok, true);
  assert.equal(validateCensoredSql("SELECT title FROM posts WHERE title = 'secret'").ok, false);
  assert.equal(validateCensoredSql('SELECT SUBSTR(title, 1, 2) FROM posts').ok, false);

  const censoredSql = censorSqlResult(
    {
      columns: ['id', 'title', 'image_url', 'published'],
      rows: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          title: 'Private Title',
          image_url: '/api/v1/storage/files/public-assets/secret.png',
          published: true,
        },
      ],
      rowCount: 1,
      message: '1 row(s)',
    },
    'SELECT * FROM posts'
  );
  assert.equal(censoredSql.rows[0].title, '[CENSORED_TEXT]');
  assert.equal(censoredSql.rows[0].image_url, '[CENSORED_URL]');
  assert.equal(censoredSql.rows[0].published, true);

  assert.equal(
    scrubSensitiveStrings('token=wjf_pub_abcdef1234567890 email=alice@example.com'),
    'token=[CENSORED_API_TOKEN] email=[CENSORED_EMAIL]'
  );

  const stg = censorStorageData(
    [{ name: 'public-assets', publicRead: true, createdAt: '2026-01-01T00:00:00Z' }],
    [
      {
        id: 'obj_1',
        bucket: 'public-assets',
        key: 'avatar-alice.png',
        mimeType: 'image/png',
        sizeBytes: 120,
        uploadedAt: '2026-01-01T00:00:00Z',
      },
    ],
    true
  );
  assert.equal(stg.objects[0].key, 'censored_object_1');

  const auth = censorAuthData(
    [
      {
        id: 'usr_1',
        email: 'alice@example.com',
        name: 'Alice',
        role: 'user',
        status: 'active',
        passwordHash: 'hash',
        createdAt: '2026-01-01T00:00:00Z',
        lastSignInAt: null,
      },
    ],
    {
      allowPublicSignup: true,
      requireEmailVerification: false,
      jwtExpiryHours: 24,
      minPasswordLength: 8,
    },
    true
  );
  assert.equal(auth.users[0].email, 'user_1@censored.local');
});

test('SQL anti-injection blocks stacked queries, comments, and Postgres system functions', () => {
  assert.throws(() => assertSafeSql('SELECT * FROM posts; DROP TABLE posts'));
  assert.throws(() => assertSafeSql('SELECT * FROM posts -- comment'));
  assert.throws(() => assertSafeSql('SELECT pg_sleep(5)'));
  assert.doesNotThrow(() => assertSafeSql('SELECT id, title FROM posts LIMIT 10;'));
});

test('sliding-window rate limiter blocks excess requests and RLS enforces row ownership', () => {
  const bucket = `test_rl_${Date.now()}`;
  assert.equal(checkRateLimit(bucket, 2, 60_000).allowed, true);
  assert.equal(checkRateLimit(bucket, 2, 60_000).allowed, true);
  const third = checkRateLimit(bucket, 2, 60_000);
  assert.equal(third.allowed, false);
  assert.ok(third.retryAfterSec >= 1);

  const ownerTable: DbTable = {
    name: 'notes',
    createdAt: '2026-01-01T00:00:00Z',
    columns: [
      { name: 'id', type: 'uuid', nullable: false, primaryKey: true },
      { name: 'owner_id', type: 'text', nullable: false },
    ],
    rows: [
      { id: '1', owner_id: 'usr_a' },
      { id: '2', owner_id: 'usr_b' },
    ],
    rls: {
      enabled: true,
      readPolicy: 'owner_only',
      writePolicy: 'owner_only',
      ownerColumn: 'owner_id',
    },
  };

  const anonAuth = { viaAdmin: false, token: null };
  assert.equal(enforceRlsRead(ownerTable, anonAuth, null).ok, false);
  const readA = enforceRlsRead(ownerTable, anonAuth, {
    sub: 'usr_a',
    email: 'a@test.com',
    role: 'app_user',
    exp: 9999999999,
  });
  assert.equal(readA.ok, true);
  if (readA.ok) {
    assert.equal(readA.rows.length, 1);
    assert.equal(readA.rows[0].id, '1');
  }

  const writeOther = enforceRlsWrite(
    ownerTable,
    anonAuth,
    { sub: 'usr_a', email: 'a@test.com', role: 'app_user', exp: 9999999999 },
    ownerTable.rows[1]
  );
  assert.equal(writeOther.ok, false);
});

test('TOTP MFA verifies current code and 8-word deletion seed + PKZIP archive work cleanly', () => {
  const secret = generateTotpSecret();
  const code = generateTotpCode(secret);
  assert.equal(code.length, 6);
  assert.equal(verifyTotpCode(secret, code), true);
  assert.equal(verifyTotpCode(secret, '000000'), code === '000000');

  const seed = generateDeletionSeed();
  assert.equal(seed.split(' ').length, 8);
  const seedHash = hashPassword(seed);
  assert.equal(verifyDeletionSeed(`  ${seed.toUpperCase()}  `, seedHash), true);
  assert.equal(verifyDeletionSeed('wrong words only seven here', seedHash), false);

  const zipBuf = createZipArchive([
    { name: 'manifest.json', data: Buffer.from('{"ok":true}', 'utf8') },
    { name: 'wjf-export.sql', data: Buffer.from('SELECT 1;', 'utf8') },
  ]);
  assert.equal(zipBuf.readUInt32LE(0), 0x04034b50);
  assert.ok(zipBuf.length > 60);
});

test('persisted session secret survives global secret cache clear and wipes cleanly', () => {
  const prevDir = process.env.WJF_DATA_DIR;
  const prevEnvSecret = process.env.WJF_SESSION_SECRET;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wjf-secret-test-'));
  delete process.env.WJF_SESSION_SECRET;
  process.env.WJF_DATA_DIR = tmpDir;

  try {
    resetSessionSecret();
    const first = getSessionSecret();
    const token = signToken({ sub: 'wjf_admin', email: 'admin@wjf.local', role: 'wjf_admin' }, 3600);

    // Simulate separate worker / server reload clearing global cache while disk file remains
    (globalThis as unknown as { __wjfFallbackSecret?: Buffer }).__wjfFallbackSecret = undefined;
    const reloaded = getSessionSecret();
    assert.equal(reloaded.equals(first), true);
    assert.ok(verifyToken(token));

    resetSessionSecret();
    assert.equal(fs.existsSync(path.join(tmpDir, '.wjf-session.secret')), false);
  } finally {
    resetSessionSecret();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (prevDir !== undefined) process.env.WJF_DATA_DIR = prevDir;
    else delete process.env.WJF_DATA_DIR;
    if (prevEnvSecret !== undefined) process.env.WJF_SESSION_SECRET = prevEnvSecret;
  }
});

test('extractBearerToken accepts Bearer, raw Authorization token, and x-wjf-key while rejecting Basic auth', () => {
  const withBearer = new NextRequest('http://localhost:3000/api/v1/mcp', {
    headers: { authorization: 'Bearer wjf_mcp_abc123' },
  });
  assert.equal(extractBearerToken(withBearer), 'wjf_mcp_abc123');

  const withRawAuth = new NextRequest('http://localhost:3000/api/v1/mcp', {
    headers: { authorization: 'wjf_mcp_rawtoken456' },
  });
  assert.equal(extractBearerToken(withRawAuth), 'wjf_mcp_rawtoken456');

  const withWjfHeader = new NextRequest('http://localhost:3000/api/v1/mcp', {
    headers: { 'x-wjf-key': 'wjf_mcp_header789' },
  });
  assert.equal(extractBearerToken(withWjfHeader), 'wjf_mcp_header789');

  const withBasic = new NextRequest('http://localhost:3000/api/v1/mcp', {
    headers: { authorization: 'Basic dXNlcjpwYXNz' },
  });
  assert.equal(extractBearerToken(withBasic), null);

  const withEmptyBearer = new NextRequest('http://localhost:3000/api/v1/mcp', {
    headers: { authorization: 'Bearer   ' },
  });
  assert.equal(extractBearerToken(withEmptyBearer), null);
});

test('mcp-transport validates public URLs, preview hosts, SSE negotiation, and session IDs', () => {
  const valid = normalizePublicBaseUrl('https://my-tunnel.trycloudflare.com/');
  assert.equal(valid.ok, true);
  if (valid.ok) assert.equal(valid.url, 'https://my-tunnel.trycloudflare.com');

  const blank = normalizePublicBaseUrl('   ');
  assert.equal(blank.ok, true);
  if (blank.ok) assert.equal(blank.url, undefined);

  assert.equal(normalizePublicBaseUrl('ftp://invalid.example.com').ok, false);
  assert.equal(normalizePublicBaseUrl('https://example.com?foo=bar').ok, false);

  assert.equal(
    isAiStudioPreviewOrigin('https://ais-dev-7xkfqzghgkfl5kajijf5bk-726856364862.asia-east1.run.app'),
    true
  );
  assert.equal(isAiStudioPreviewOrigin('https://wjf-prod-12345.a.run.app'), false);
  assert.equal(isLocalhostOrigin('http://localhost:3000'), true);
  assert.equal(isLocalhostOrigin('https://wjf.example.com'), false);

  assert.equal(wantsSseStreamOnGet('text/event-stream'), true);
  assert.equal(wantsSseStreamOnGet('application/json'), false);
  assert.equal(wantsSseOnlyOnPost('text/event-stream'), true);
  assert.equal(wantsSseOnlyOnPost('application/json, text/event-stream'), false);
  assert.equal(wantsSseOnlyOnPost('application/json, text/event-stream', true), true);

  assert.equal(
    formatSseEvent('message', { jsonrpc: '2.0', id: 1 }),
    'event: message\ndata: {"jsonrpc":"2.0","id":1}\n\n'
  );
  assert.equal(resolveMcpSessionId('openbot_sess_01'), 'openbot_sess_01');
  assert.ok(resolveMcpSessionId(null).startsWith('wjf_mcp_'));
});

test('MCP endpoint handles Streamable HTTP initialize, notifications/initialized (202), ping, SSE, and raw token auth', async () => {
  const prevDir = process.env.WJF_DATA_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wjf-mcp-test-'));
  process.env.WJF_DATA_DIR = tmpDir;
  resetInMemoryState();

  try {
    seedTestAdmin('admin@wjf.local');
    const adminToken = signToken(
      { sub: 'wjf_admin', email: 'admin@wjf.local', role: 'wjf_admin' },
      3600
    );

    const optRes = await mcpOptions();
    assert.equal(optRes.status, 204);
    assert.equal(optRes.headers.get('access-control-allow-origin'), '*');

    const getJsonRes = await mcpGet(new NextRequest('http://localhost:3000/api/v1/mcp'));
    assert.equal(getJsonRes.status, 200);
    const discovery = (await getJsonRes.json()) as { transports: string[]; authHeaders: string[] };
    assert.ok(discovery.transports.includes('streamable-http'));
    assert.ok(discovery.transports.includes('sse'));

    const initReq = new NextRequest('http://localhost:3000/api/v1/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: adminToken, // raw token without Bearer
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26' },
      }),
    });
    const initRes = await mcpPost(initReq);
    assert.equal(initRes.status, 200);
    const sessionId = initRes.headers.get('mcp-session-id');
    assert.ok(sessionId && sessionId.startsWith('wjf_mcp_'));
    const initBody = (await initRes.json()) as { result: { protocolVersion: string } };
    assert.equal(initBody.result.protocolVersion, '2025-03-26');

    const notifReq = new NextRequest('http://localhost:3000/api/v1/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${adminToken}`,
        'mcp-session-id': sessionId!,
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });
    const notifRes = await mcpPost(notifReq);
    assert.equal(notifRes.status, 202);
    assert.equal(notifRes.headers.get('mcp-session-id'), sessionId);

    const ssePingReq = new NextRequest('http://localhost:3000/api/v1/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'text/event-stream',
        'x-wjf-key': adminToken,
        'mcp-session-id': sessionId!,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'ping' }),
    });
    const ssePingRes = await mcpPost(ssePingReq);
    assert.equal(ssePingRes.status, 200);
    assert.ok((ssePingRes.headers.get('content-type') || '').includes('text/event-stream'));
    const sseText = await ssePingRes.text();
    assert.ok(sseText.includes('event: message'));
    assert.ok(sseText.includes('"id":9'));
  } finally {
    resetInMemoryState();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (prevDir !== undefined) process.env.WJF_DATA_DIR = prevDir;
    else delete process.env.WJF_DATA_DIR;
  }
});

test('cloudflared tunnel helpers resolve Linux binary, extract trycloudflare URLs, and format errors', () => {
  const amd64 = resolveCloudflaredArtifact('linux', 'x64');
  assert.ok(amd64 && amd64.filename === 'cloudflared-linux-amd64');
  const arm64 = resolveCloudflaredArtifact('linux', 'arm64');
  assert.ok(arm64 && arm64.filename === 'cloudflared-linux-arm64');
  assert.equal(resolveCloudflaredArtifact('win32', 'x64'), null);

  assert.equal(
    extractTryCloudflareUrl('INF Requesting https://api.trycloudflare.com -> ready https://cool-otter-123.trycloudflare.com'),
    'https://cool-otter-123.trycloudflare.com'
  );
  assert.equal(extractTryCloudflareUrl('Requesting https://api.trycloudflare.com/tunnel'), null);

  assert.ok(
    formatCloudflaredError('quick tunnel provisioning failed with status 429: [10000] Tunnelstore request failed')
      .includes('429')
  );
});

test('MCP docs, resources, prompts, batch JSON-RPC, storage_delete, and sandboxed rm -rf work cleanly', async () => {
  const prevDir = process.env.WJF_DATA_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wjf-docs-test-'));
  process.env.WJF_DATA_DIR = tmpDir;
  resetInMemoryState();

  try {
    const md = buildWjfMcpDocsMarkdown('https://example.trycloudflare.com');
    assert.ok(md.includes('propose_change'));
    assert.ok(md.includes('async function(input, context)') || md.includes('(async function(input, context)'));
    assert.equal(md.includes('Block AI rm -rf Commands'), false);
    assert.ok(md.includes('delete_storage_object'));

    const docsRes = await mcpDocsGet(new NextRequest('http://localhost:3000/api/v1/mcp/docs?format=json'));
    assert.equal(docsRes.status, 200);
    const docsJson = (await docsRes.json()) as { docsUrl: string; sections: { storage: string; ui: string } };
    assert.ok(docsJson.docsUrl.endsWith('/api/v1/mcp/docs'));
    assert.ok(docsJson.sections.storage.includes('delete_storage_object'));
    assert.ok(docsJson.sections.ui.includes('Refresh'));

    seedTestAdmin('admin@wjf.local');
    const state = getState();
    state.mcp.mode = 'full_authority';
    saveState(state);

    const adminToken = signToken(
      { sub: 'wjf_admin', email: 'admin@wjf.local', role: 'wjf_admin' },
      3600
    );

    const initRes = await mcpPost(
      new NextRequest('http://localhost:3000/api/v1/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
      })
    );
    const initJson = (await initRes.json()) as { result: { instructions: string } };
    assert.equal(initJson.result.instructions, WJF_MCP_INITIALIZE_INSTRUCTIONS);

    const batchRes = await mcpPost(
      new NextRequest('http://localhost:3000/api/v1/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify([
          { jsonrpc: '2.0', id: 10, method: 'resources/list' },
          { jsonrpc: '2.0', id: 11, method: 'resources/read', params: { uri: 'wjf://docs/storage' } },
          { jsonrpc: '2.0', id: 12, method: 'prompts/list' },
          { jsonrpc: '2.0', id: 13, method: 'prompts/get', params: { name: 'wjf_quickstart' } },
        ]),
      })
    );
    assert.equal(batchRes.status, 200);
    const batchJson = (await batchRes.json()) as Array<{ id: number; result: Record<string, unknown> }>;
    assert.equal(batchJson.length, 4);
    assert.ok(Array.isArray(batchJson[0].result.resources));
    assert.ok(Array.isArray(batchJson[1].result.contents));
    assert.ok(Array.isArray(batchJson[2].result.prompts));
    assert.ok(Array.isArray(batchJson[3].result.messages));

    const docsToolRes = await mcpPost(
      new NextRequest('http://localhost:3000/api/v1/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'get_mcp_docs', arguments: { topic: 'payloads' } },
        }),
      })
    );
    const docsToolJson = (await docsToolRes.json()) as { result: { content: Array<{ text: string }> } };
    assert.ok(docsToolJson.result.content[0].text.includes('gateway_route'));

    // In full_authority, delete_storage_object deletes the stored file directly
    const delRes = await mcpPost(
      new NextRequest('http://localhost:3000/api/v1/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'delete_storage_object',
            arguments: { bucket: 'public-assets', key: 'wjf-sample-banner.svg' },
          },
        }),
      })
    );
    assert.equal(delRes.status, 200);
    const delJson = (await delRes.json()) as { result?: { content: Array<{ text: string }> }; error?: unknown };
    assert.equal(delJson.error, undefined);
    const delParsed = JSON.parse(delJson.result!.content[0].text) as {
      deleted: boolean;
      bucket: string;
      key: string;
    };
    assert.equal(delParsed.deleted, true);
    assert.equal(delParsed.bucket, 'public-assets');
    assert.equal(delParsed.key, 'wjf-sample-banner.svg');
    assert.equal(getState().objects.length, 0);

    // Host paths remain blocked while valid storage rm -rf succeeds when file exists
    const hostBlocked = runAiTerminalCommand('rm -rf /etc/passwd', {
      mode: 'full_authority',
    });
    assert.equal(hostBlocked.ok, true);
    if (hostBlocked.ok) {
      assert.equal(hostBlocked.result.exitCode, 403);
    }

    const recreated = getState();
    recreated.objects.push({
      id: 'obj_test_rm',
      bucket: 'public-assets',
      key: 'temp-banner.svg',
      mimeType: 'image/svg+xml',
      sizeBytes: 12,
      uploadedAt: new Date().toISOString(),
    });
    saveState(recreated);

    const storageRm = runAiTerminalCommand('rm -rf public-assets/temp-banner.svg', {
      mode: 'full_authority',
    });
    assert.equal(storageRm.ok, true);
    if (storageRm.ok) {
      assert.equal(storageRm.result.exitCode, 0);
      assert.ok(storageRm.result.output.includes('Deleted storage object'));
    }
    assert.equal(getState().objects.length, 0);
  } finally {
    resetInMemoryState();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (prevDir !== undefined) process.env.WJF_DATA_DIR = prevDir;
    else delete process.env.WJF_DATA_DIR;
  }
});

test('expanded SQL engine supports ORDER BY, UPDATE, ALTER TABLE ADD COLUMN, and DROP TABLE', () => {
  const tables: DbTable[] = [];
  executeEmbeddedSql(tables, 'CREATE TABLE items (name text NOT NULL, score integer)');
  executeEmbeddedSql(tables, "INSERT INTO items (name, score) VALUES ('Beta', 10)");
  executeEmbeddedSql(tables, "INSERT INTO items (name, score) VALUES ('Alpha', 30)");

  const ordered = executeEmbeddedSql(tables, 'SELECT name, score FROM items ORDER BY score DESC LIMIT 1');
  assert.equal(ordered.rows[0].name, 'Alpha');

  const updated = executeEmbeddedSql(tables, "UPDATE items SET score = 99 WHERE name = 'Beta'");
  assert.equal(updated.rowCount, 1);

  executeEmbeddedSql(tables, 'ALTER TABLE items ADD COLUMN archived boolean');
  assert.ok(tables[0].columns.some((c) => c.name === 'archived'));

  const checked = executeEmbeddedSql(tables, 'SELECT name, score, archived FROM items ORDER BY name ASC');
  assert.equal(checked.rows[0].name, 'Alpha');
  assert.equal(checked.rows[1].score, 99);
  assert.equal(checked.rows[1].archived, null);

  executeEmbeddedSql(tables, 'DROP TABLE items');
  assert.equal(tables.length, 0);
  executeEmbeddedSql(tables, 'DROP TABLE IF EXISTS items');
});

test('health probe, install.sh rendering, and malformed JSON admin guard behave reliably', async () => {
  const prevDir = process.env.WJF_DATA_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wjf-health-test-'));
  process.env.WJF_DATA_DIR = tmpDir;
  resetInMemoryState();

  try {
    const healthRes = await healthGet();
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as {
      ok: boolean;
      status: string;
      version: string;
      stage: string;
    };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.status, 'healthy');
    assert.equal(healthJson.version, '0.14.0');
    assert.equal(healthJson.stage, 'BETA');

    assert.equal(WJF_STUDIO_VERSION, '0.14.0');
    assert.equal(WJF_RELEASE_STAGE, 'BETA');
    assert.equal(WJF_VERSION_LABEL, 'v0.14.0 BETA');
    assert.equal(WJF_LICENSE_NAME, 'Contribute-Back License (CBL-1.0)');
    const normalizedLicense = WJF_LICENSE_TEXT.replace(/\s+/g, ' ');
    assert.ok(normalizedLicense.includes('Copyright (c) 2026 Andi Jabir (workandi000@gmail.com)'));
    assert.ok(!normalizedLicense.includes('[Your Name or Organization]'));
    assert.ok(normalizedLicense.includes('DEFINITIONS & CARVE-OUTS'));
    assert.ok(normalizedLicense.includes('TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW'));
    assert.ok(normalizedLicense.includes('DATA LOSS, SECURITY BREACHES'));

    const repoRoot = process.cwd();
    const licenseDisk = fs.readFileSync(path.join(repoRoot, 'LICENSE'), 'utf8');
    const securityDisk = fs.readFileSync(path.join(repoRoot, 'SECURITY.md'), 'utf8');
    const readmeDisk = fs.readFileSync(path.join(repoRoot, 'README.md'), 'utf8');
    assert.ok(licenseDisk.includes('Contribute-Back License (CBL-1.0)'));
    assert.ok(licenseDisk.includes('Andi Jabir (workandi000@gmail.com)'));
    assert.ok(licenseDisk.includes('DEFINITIONS & CARVE-OUTS'));
    assert.ok(licenseDisk.includes('Carve-out: Independent client applications'));
    assert.ok(securityDisk.includes(WJF_AUDIT_NOTICE));
    assert.ok(securityDisk.includes('workandi000@gmail.com'));
    assert.ok(securityDisk.includes('72 hours'));
    assert.ok(securityDisk.includes('v0.14.0 BETA'));
    assert.ok(readmeDisk.includes('v0.14.0 BETA'));
    assert.ok(readmeDisk.includes('workandi000@gmail.com'));
    assert.ok(readmeDisk.includes('Why WJF vs. PocketBase / Supabase'));
    assert.ok(readmeDisk.toLowerCase().includes('indefinite beta'));
    assert.ok(readmeDisk.toLowerCase().includes(WJF_AUDIT_NOTICE.toLowerCase()));

    const installDisk = fs.readFileSync(path.join(repoRoot, 'public', 'install.sh'), 'utf8');
    assert.ok(installDisk.includes('https://github.com/Andijabir/WJ_Fikiyubir.git'));
    assert.ok(!installDisk.includes('<owner>/<repo>'));
    assert.ok(
      readmeDisk.includes(
        'curl -fsSL https://raw.githubusercontent.com/Andijabir/WJ_Fikiyubir/main/public/install.sh | sudo bash'
      )
    );
    assert.ok(!readmeDisk.includes('<user>/<repo>'));
    assert.ok(!readmeDisk.includes('<your-repo-url>'));

    const installRes = await installShGet(
      new NextRequest(
        'http://localhost:3000/api/install.sh?repo=https://github.com/acme/wjf.git&branch=release&uninstall=1'
      )
    );
    assert.equal(installRes.status, 200);
    const scriptText = await installRes.text();
    assert.ok(scriptText.includes('https://github.com/acme/wjf.git'));
    assert.ok(scriptText.includes('release'));
    assert.ok(scriptText.includes('ACTION="uninstall"'));

    seedTestAdmin('admin@wjf.local');
    const adminToken = signToken(
      { sub: 'wjf_admin', email: 'admin@wjf.local', role: 'wjf_admin' },
      3600
    );
    const badJsonRes = await adminMcpPost(
      new NextRequest('http://localhost:3000/api/admin/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${adminToken}`,
        },
        body: '{not-valid-json',
      })
    );
    assert.equal(badJsonRes.status, 400);
    const badJsonBody = (await badJsonRes.json()) as { error: string };
    assert.ok(badJsonBody.error.toLowerCase().includes('json'));
  } finally {
    resetInMemoryState();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (prevDir !== undefined) process.env.WJF_DATA_DIR = prevDir;
    else delete process.env.WJF_DATA_DIR;
  }
});

test('quote-aware SQL lexer, subprocess --permission edge isolation, gitignore hygiene, and MCP token lock hold under attack vectors', async () => {
  const prevDir = process.env.WJF_DATA_DIR;
  const prevSecret = process.env.GEMINI_API_KEY;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wjf-sec-hardening-'));
  process.env.WJF_DATA_DIR = tmpDir;
  process.env.GEMINI_API_KEY = 'super-secret-should-never-leak';
  resetInMemoryState();

  try {
    // 1. Quote-aware SQL lexer allows special tokens inside quoted values while blocking bypasses
    assert.doesNotThrow(() =>
      assertSafeSql("INSERT INTO posts (title) VALUES ('hello; -- /* pg_sleep(5)')")
    );
    assert.throws(() => assertSafeSql('SELECT pg_catalog.pg_sleep(5)'));
    assert.throws(() => assertSafeSql('SELECT * FROM posts /* bypass */'));
    assert.throws(() => assertSafeSql('DO $$ BEGIN PERFORM 1; END $$'));
    assert.throws(() => assertSafeSql('GRANT ALL ON posts TO PUBLIC'));

    // 2. Repo hygiene in .gitignore
    const gitignore = fs.readFileSync(path.join(process.cwd(), '.gitignore'), 'utf8');
    assert.ok(gitignore.includes('.wjf-data/'));
    assert.ok(gitignore.includes('tsconfig.tsbuildinfo'));

    // 3. Process-isolated edge function runner (--permission + empty env + timeout)
    const state = getState();
    const okRun = await runEdgeFunction('hello-world', { ping: 123 });
    assert.equal(okRun.status, 200);
    assert.equal((okRun.result as { ok?: boolean })?.ok, true);

    state.functions.push(
      {
        id: 'fn_escape_test',
        slug: 'escape-probe',
        name: 'Escape Probe',
        description: 'Tests process & permission isolation',
        code: `
          const proc = (() => {}).constructor('return typeof process !== "undefined" ? process : null')();
          const envCount = proc && proc.env ? Object.keys(proc.env).length : 0;
          const leakedSecret = proc && proc.env ? proc.env.GEMINI_API_KEY : undefined;
          let fsBlocked = false;
          try {
            if (proc && proc.getBuiltinModule) {
              proc.getBuiltinModule('node:fs').readFileSync('/etc/passwd', 'utf8');
            }
          } catch (e) {
            fsBlocked = true;
          }
          return { envCount, leakedSecret: leakedSecret ?? null, fsBlocked, hasFetch: typeof fetch };
        `,
        enabled: true,
        timeoutMs: 1500,
        updatedAt: new Date().toISOString(),
        invocations: 0,
        lastRunAt: null,
      },
      {
        id: 'fn_loop_test',
        slug: 'infinite-loop',
        name: 'Infinite Loop',
        description: 'Tests SIGKILL preemption',
        code: 'while (true) {}',
        enabled: true,
        timeoutMs: 250,
        updatedAt: new Date().toISOString(),
        invocations: 0,
        lastRunAt: null,
      }
    );
    saveState(state);

    const escapeRes = await runEdgeFunction('escape-probe', {});
    assert.equal(escapeRes.status, 200);
    const escapeOut = escapeRes.result as {
      envCount: number;
      leakedSecret: string | null;
      fsBlocked: boolean;
      hasFetch: string;
    };
    assert.equal(escapeOut.envCount, 0);
    assert.equal(escapeOut.leakedSecret, null);
    assert.equal(escapeOut.fsBlocked, true);
    assert.equal(escapeOut.hasFetch, 'undefined');
    assert.equal(fs.statSync(path.join(tmpDir, 'wjf-state.json')).mode & 0o777, 0o600);

    const loopRes = await runEdgeFunction('infinite-loop', {});
    assert.equal(loopRes.status, 500);
    assert.ok(loopRes.error?.includes('timed out'));

    // 4. MCP full_authority requires explicit confirmation phrase and locks requireToken ON
    seedTestAdmin('admin@wjf.local');
    const adminToken = signToken(
      { sub: 'wjf_admin', email: 'admin@wjf.local', role: 'wjf_admin' },
      3600
    );
    const missingPhraseRes = await adminMcpPost(
      new NextRequest('http://localhost:3000/api/admin/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ mode: 'full_authority' }),
      })
    );
    assert.equal(missingPhraseRes.status, 400);

    const fullAuthRes = await adminMcpPost(
      new NextRequest('http://localhost:3000/api/admin/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          mode: 'full_authority',
          confirmFullAuthority: 'ENABLE FULL AUTHORITY',
          requireToken: false,
        }),
      })
    );
    assert.equal(fullAuthRes.status, 400);

    const enableFullRes = await adminMcpPost(
      new NextRequest('http://localhost:3000/api/admin/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          mode: 'full_authority',
          confirmFullAuthority: 'ENABLE FULL AUTHORITY',
        }),
      })
    );
    assert.equal(enableFullRes.status, 200);
    const enableFullJson = (await enableFullRes.json()) as {
      mcp: { mode: string; requireToken: boolean };
    };
    assert.equal(enableFullJson.mcp.mode, 'full_authority');
    assert.equal(enableFullJson.mcp.requireToken, true);
  } finally {
    resetInMemoryState();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (prevDir !== undefined) process.env.WJF_DATA_DIR = prevDir;
    else delete process.env.WJF_DATA_DIR;
    if (prevSecret !== undefined) process.env.GEMINI_API_KEY = prevSecret;
    else delete process.env.GEMINI_API_KEY;
  }
});

test('edge egress blocking, install.sh validation, MCP-only tunnel proxy, and HMAC session revocation hold cleanly', async () => {
  const prevDir = process.env.WJF_DATA_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wjf-sec-round2-'));
  process.env.WJF_DATA_DIR = tmpDir;
  resetInMemoryState();

  let upstreamServer: http.Server | null = null;
  let tunnelProxyServer: http.Server | null = null;

  try {
    // 1. Edge function outbound network egress blocking (dynamic import + WebSocket)
    const state = getState();
    state.functions.push({
      id: 'fn_egress_test',
      slug: 'egress-probe',
      name: 'Egress Probe',
      description: 'Verifies network egress isolation',
      code: `
        let httpBlocked = false;
        let netBlocked = false;
        try {
          const h = await import('node:http');
          h.get('http://127.0.0.1:3000');
        } catch (err) {
          httpBlocked = String(err && err.message).includes('Outbound network egress is disabled');
        }
        try {
          const n = await import('node:net');
          n.connect(3000, '127.0.0.1');
        } catch (err) {
          netBlocked = String(err && err.message).includes('Outbound network egress is disabled');
        }
        return {
          httpBlocked,
          netBlocked,
          hasWebSocket: typeof WebSocket,
        };
      `,
      enabled: true,
      timeoutMs: 2500,
      updatedAt: new Date().toISOString(),
      invocations: 0,
      lastRunAt: null,
    });
    saveState(state);

    const egressRes = await runEdgeFunction('egress-probe', {});
    assert.equal(egressRes.status, 200);
    const egressOut = egressRes.result as {
      httpBlocked: boolean;
      netBlocked: boolean;
      hasWebSocket: string;
    };
    assert.equal(egressOut.httpBlocked, true);
    assert.equal(egressOut.netBlocked, true);
    assert.equal(egressOut.hasWebSocket, 'undefined');

    // 2. /api/install.sh parameter injection validation
    const badRepoRes = await installShGet(
      new NextRequest('http://localhost:3000/api/install.sh?repo=-oProxyCommand=evil')
    );
    assert.equal(badRepoRes.status, 400);

    const badExtRepoRes = await installShGet(
      new NextRequest('http://localhost:3000/api/install.sh?repo=ext::sh%20-c%20id')
    );
    assert.equal(badExtRepoRes.status, 400);

    const badBranchRes = await installShGet(
      new NextRequest('http://localhost:3000/api/install.sh?branch=--upload-pack=x')
    );
    assert.equal(badBranchRes.status, 400);

    const badTraversalBranch = await installShGet(
      new NextRequest('http://localhost:3000/api/install.sh?branch=../evil')
    );
    assert.equal(badTraversalBranch.status, 400);

    const badUninstallRes = await installShGet(
      new NextRequest('http://localhost:3000/api/install.sh?uninstall=true')
    );
    assert.equal(badUninstallRes.status, 400);

    const validInstallRes = await installShGet(
      new NextRequest(
        'http://localhost:3000/api/install.sh?repo=https://github.com/Andijabir/WJ_Fikiyubir.git&branch=release-v0.11'
      )
    );
    assert.equal(validInstallRes.status, 200);
    const validScript = await validInstallRes.text();
    assert.ok(validScript.includes('git clone --depth 1 --branch "$WJF_BRANCH" -- "$WJF_REPO_URL"'));

    // 3. MCP-only Cloudflared reverse proxy blocks Admin Console and non-MCP routes
    assert.equal(isTunnelAllowedPath('/api/v1/mcp'), true);
    assert.equal(isTunnelAllowedPath('/api/v1/mcp/docs'), true);
    assert.equal(isTunnelAllowedPath('/api/v1/health'), true);
    assert.equal(isTunnelAllowedPath('/'), false);
    assert.equal(isTunnelAllowedPath('/api/admin/session'), false);
    assert.equal(isTunnelAllowedPath('/api/v1/mcp/../admin/session'), false);

    upstreamServer = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, path: req.url }));
    });
    await new Promise<void>((resolve) => upstreamServer!.listen(0, '127.0.0.1', () => resolve()));
    const upstreamAddr = upstreamServer.address();
    assert.ok(upstreamAddr && typeof upstreamAddr !== 'string');

    const proxyInfo = await startMcpOnlyTunnelProxy(upstreamAddr.port);
    tunnelProxyServer = proxyInfo.server;

    const blockedRoot = await fetch(`http://127.0.0.1:${proxyInfo.port}/`);
    assert.equal(blockedRoot.status, 403);
    const blockedAdmin = await fetch(`http://127.0.0.1:${proxyInfo.port}/api/admin/session`);
    assert.equal(blockedAdmin.status, 403);
    const allowedMcp = await fetch(`http://127.0.0.1:${proxyInfo.port}/api/v1/mcp`);
    assert.equal(allowedMcp.status, 200);
    const allowedHealth = await fetch(`http://127.0.0.1:${proxyInfo.port}/api/v1/health`);
    assert.equal(allowedHealth.status, 200);

    // 4. Server-side HMAC session revocation (logout jti + revoke_all sessionVersion)
    seedTestAdmin('admin@wjf.local');
    const tokenA = signToken(
      { sub: 'wjf_admin', email: 'admin@wjf.local', role: 'wjf_admin', sv: state.sessionVersion ?? 1 },
      3600
    );
    const tokenB = signToken(
      { sub: 'wjf_admin', email: 'admin@wjf.local', role: 'wjf_admin', sv: state.sessionVersion ?? 1 },
      3600
    );

    assert.ok(
      authenticateAdmin(
        new NextRequest('http://localhost:3000/api/admin/mcp', {
          headers: { authorization: `Bearer ${tokenA}` },
        })
      )
    );

    const logoutRes = await adminSessionPost(
      new NextRequest('http://localhost:3000/api/admin/session', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${tokenA}`,
        },
        body: JSON.stringify({ action: 'logout' }),
      })
    );
    assert.equal(logoutRes.status, 200);

    // Token A is immediately revoked server-side, while Token B still works
    assert.equal(
      authenticateAdmin(
        new NextRequest('http://localhost:3000/api/admin/mcp', {
          headers: { authorization: `Bearer ${tokenA}` },
        })
      ),
      null
    );
    assert.ok(
      authenticateAdmin(
        new NextRequest('http://localhost:3000/api/admin/mcp', {
          headers: { authorization: `Bearer ${tokenB}` },
        })
      )
    );

    // Global revoke_all bumps sessionVersion and invalidates Token B immediately
    const revokeAllRes = await adminSessionPost(
      new NextRequest('http://localhost:3000/api/admin/session', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${tokenB}`,
        },
        body: JSON.stringify({ action: 'revoke_all' }),
      })
    );
    assert.equal(revokeAllRes.status, 200);
    assert.equal(
      authenticateAdmin(
        new NextRequest('http://localhost:3000/api/admin/mcp', {
          headers: { authorization: `Bearer ${tokenB}` },
        })
      ),
      null
    );
  } finally {
    if (tunnelProxyServer) tunnelProxyServer.close();
    if (upstreamServer) upstreamServer.close();
    resetInMemoryState();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (prevDir !== undefined) process.env.WJF_DATA_DIR = prevDir;
    else delete process.env.WJF_DATA_DIR;
  }
});

test('SSRF guards reject IPv6, IPv4-mapped, metadata, and embedded credentials, and install.sh publishes SHA-256', async () => {
  // Blocked IP ranges & IPv4-mapped IPv6 bypasses
  assert.equal(isBlockedIp('::1'), true);
  assert.equal(isBlockedIp('::ffff:127.0.0.1'), true);
  assert.equal(isBlockedIp('::ffff:7f00:1'), true);
  assert.equal(isBlockedIp('::ffff:169.254.169.254'), true);
  assert.equal(isBlockedIp('::ffff:a9fe:a9fe'), true);
  assert.equal(isBlockedIp('fc00::1'), true);
  assert.equal(isBlockedIp('fe80::1'), true);
  assert.equal(isBlockedIp('100.64.0.1'), true);
  assert.equal(isBlockedIp('1.1.1.1'), false);
  assert.equal(isBlockedIp('2606:4700:4700::1111'), false);

  // URL validator rejects obfuscated hosts, metadata endpoints, credentials, and IPv6 loopback
  assert.equal(isSafeExternalUrl('http://[::1]/admin').ok, false);
  assert.equal(isSafeExternalUrl('http://[::ffff:127.0.0.1]/').ok, false);
  assert.equal(isSafeExternalUrl('http://[::ffff:169.254.169.254]/latest/meta-data/').ok, false);
  assert.equal(isSafeExternalUrl('http://0x7f000001/').ok, false);
  assert.equal(isSafeExternalUrl('http://metadata.google.internal/computeMetadata/v1/').ok, false);
  assert.equal(isSafeExternalUrl('https://user:pass@example.com/webhook').ok, false);
  assert.equal(isSafeExternalUrl('https://1.1.1.1/dns-query').ok, true);

  await assert.rejects(() =>
    resolveAndValidateExternalUrl('http://metadata.google.internal/computeMetadata/v1/')
  );
  await assert.rejects(() =>
    safeExternalFetch('http://[::ffff:169.254.169.254]/latest/meta-data/')
  );
  await assert.rejects(() => safeExternalFetch('http://127.0.0.1:3000/api/v1/health'));

  // install.sh SHA-256 header matches ?format=sha256 output
  const scriptRes = await installShGet(
    new NextRequest(
      'http://localhost:3000/api/install.sh?repo=https://github.com/Andijabir/WJ_Fikiyubir.git&branch=main'
    )
  );
  assert.equal(scriptRes.status, 200);
  const headerHash = scriptRes.headers.get('X-Wjf-Script-Sha256');
  assert.ok(headerHash && /^[a-f0-9]{64}$/.test(headerHash));

  const shaRes = await installShGet(
    new NextRequest(
      'http://localhost:3000/api/install.sh?repo=https://github.com/Andijabir/WJ_Fikiyubir.git&branch=main&format=sha256'
    )
  );
  assert.equal(shaRes.status, 200);
  const shaText = (await shaRes.text()).trim();
  assert.equal(shaText, `${headerHash}  install.sh`);
});

test('API tokens support expiration enforcement, usage tracking, and rotation', async () => {
  const prevDir = process.env.WJF_DATA_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wjf-tokens-test-'));
  process.env.WJF_DATA_DIR = tmpDir;
  resetInMemoryState();

  try {
    seedTestAdmin('admin@wjf.local');
    const adminToken = signToken(
      { sub: 'wjf_admin', email: 'admin@wjf.local', role: 'wjf_admin' },
      3600
    );

    const createRes = await adminTokensPost(
      new NextRequest('http://localhost:3000/api/admin/tokens', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          action: 'create_token',
          name: 'agent-client',
          scope: 'mcp_agent',
          expiresInDays: 7,
          note: 'OpenBot automated agent',
        }),
      })
    );
    assert.equal(createRes.status, 200);
    const created = (await createRes.json()) as {
      ok: boolean;
      rawToken: string;
      token: { id: string; expiresAt: string | null; usageCount: number; note: string };
    };
    assert.equal(created.ok, true);
    assert.ok(created.rawToken.startsWith('wjf_mcp_'));
    assert.ok(created.token.expiresAt);
    assert.equal(created.token.usageCount, 0);
    assert.equal(created.token.note, 'OpenBot automated agent');

    // First API key auth increments usageCount and sets lastUsedAt
    const auth1 = authenticateApiKey(
      new NextRequest('http://localhost:3000/api/v1/mcp', {
        headers: { authorization: `Bearer ${created.rawToken}` },
      }),
      ['mcp_agent']
    );
    assert.equal(auth1.ok, true);
    if (auth1.ok && auth1.token) {
      assert.equal(auth1.token.usageCount, 1);
      assert.ok(auth1.token.lastUsedAt);
    }

    // Rotate token invalidates old secret and issues a working new secret
    const rotateRes = await adminTokensPost(
      new NextRequest('http://localhost:3000/api/admin/tokens', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          action: 'rotate_token',
          tokenId: created.token.id,
        }),
      })
    );
    assert.equal(rotateRes.status, 200);
    const rotated = (await rotateRes.json()) as {
      ok: boolean;
      rawToken: string;
      token: { lastRotatedAt: string | null };
    };
    assert.notEqual(rotated.rawToken, created.rawToken);
    assert.ok(rotated.token.lastRotatedAt);

    const oldAuth = authenticateApiKey(
      new NextRequest('http://localhost:3000/api/v1/mcp', {
        headers: { authorization: `Bearer ${created.rawToken}` },
      }),
      ['mcp_agent']
    );
    assert.equal(oldAuth.ok, false);

    const newAuth = authenticateApiKey(
      new NextRequest('http://localhost:3000/api/v1/mcp', {
        headers: { authorization: `Bearer ${rotated.rawToken}` },
      }),
      ['mcp_agent']
    );
    assert.equal(newAuth.ok, true);
    if (newAuth.ok && newAuth.token) {
      assert.equal(newAuth.token.usageCount, 2);
    }

    // Expired token is rejected cleanly
    const state = getState();
    const targetTok = state.apiTokens.find((t) => t.id === created.token.id);
    assert.ok(targetTok);
    targetTok.expiresAt = new Date(Date.now() - 60_000).toISOString();
    saveState(state);
    assert.equal(isTokenExpired(targetTok), true);

    const expiredAuth = authenticateApiKey(
      new NextRequest('http://localhost:3000/api/v1/mcp', {
        headers: { authorization: `Bearer ${rotated.rawToken}` },
      }),
      ['mcp_agent']
    );
    assert.equal(expiredAuth.ok, false);
    if (!expiredAuth.ok) {
      assert.ok(expiredAuth.error.includes('expired'));
    }
  } finally {
    resetInMemoryState();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (prevDir !== undefined) process.env.WJF_DATA_DIR = prevDir;
    else delete process.env.WJF_DATA_DIR;
  }
});

test('MCP read_propose locks proposals after 5 bad guesses and expires overdue proposals', () => {
  const state = getState();
  resetInMemoryState();
  const cleanState = getState();

  // Unsafe SQL fails immediately when proposed
  assert.throws(() =>
    createMcpProposal(cleanState, {
      kind: 'sql',
      title: 'Unsafe query',
      payload: { sql: 'SELECT * FROM posts; DROP TABLE posts' },
    })
  );

  // Proposal 1: 5 invalid response guesses lock & reject
  const p1 = createMcpProposal(cleanState, {
    kind: 'sql',
    title: 'Create audit_logs',
    payload: { sql: 'CREATE TABLE audit_logs (event text NOT NULL)' },
  });
  const pulled1 = pullResponseCode(cleanState, p1.challengeCode);
  for (let i = 1; i <= 4; i += 1) {
    const bad = submitChallengeResponse(cleanState, p1.challengeCode, 'zzzzzz');
    assert.equal(bad.ok, false);
    if (!bad.ok) {
      assert.equal(bad.locked, false);
      assert.equal(bad.remainingAttempts, 5 - i);
    }
  }
  const fifth = submitChallengeResponse(cleanState, p1.challengeCode, 'zzzzzz');
  assert.equal(fifth.ok, false);
  if (!fifth.ok) {
    assert.equal(fifth.locked, true);
    assert.equal(fifth.remainingAttempts, 0);
  }
  assert.equal(p1.status, 'rejected');

  // Even the real response code fails once locked
  const afterLock = submitChallengeResponse(cleanState, p1.challengeCode, pulled1.responseCode);
  assert.equal(afterLock.ok, false);

  // Proposal 2: Overdue proposal transitions to expired
  const p2 = createMcpProposal(cleanState, {
    kind: 'sql',
    title: 'Create expired_tbl',
    payload: { sql: 'CREATE TABLE expired_tbl (name text NOT NULL)' },
  });
  p2.expiresAt = new Date(Date.now() - 1000).toISOString();
  assert.equal(expireStaleProposals(cleanState), true);
  assert.equal(p2.status, 'expired');
  assert.throws(() => pullResponseCode(cleanState, p2.challengeCode));
  const expiredSubmit = submitChallengeResponse(cleanState, p2.challengeCode, 'abc123');
  assert.equal(expiredSubmit.ok, false);
  assert.equal(state.tables.some((t) => t.name === 'expired_tbl'), false);
  resetInMemoryState();
});

test('MCP 12-hour handshake secret rotates only when no code payload is active and changes derived response codes', () => {
  const prevDir = process.env.WJF_DATA_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wjf-rotation-test-'));
  process.env.WJF_DATA_DIR = tmpDir;
  resetInMemoryState();

  try {
    const state = getState();
    const realNow = Date.now();
    // Next 12h rotation falls 10 seconds after realNow (within the proposal's 15-minute TTL)
    const baseTime = realNow - HANDSHAKE_ROTATION_MS + 10_000;
    state.mcpHandshake = undefined;
    const init = ensureHandshakeEpoch(state, baseTime);
    assert.equal(init.changed, true);
    assert.equal(init.epoch.epochId, 1);

    // Response code is always 6 lowercase alphanumeric chars and never equals challengeCode
    const challenge = 'abcde1';
    const respEpoch1 = deriveResponseCode(state.mcpHandshake!.secret, challenge);
    assert.match(respEpoch1, /^[a-z0-9]{6}$/);
    assert.notEqual(respEpoch1, challenge);

    // Before 12 hours, idle check does not rotate
    const before12h = maybeRotateHandshakeEpoch(state, realNow);
    assert.equal(before12h.rotated, false);
    assert.equal(state.mcpHandshake!.epochId, 1);

    // Create an active proposal; crossing the 12h boundary 15s later must defer rotation while active
    const proposal = createMcpProposal(
      state,
      {
        kind: 'sql',
        title: 'Create pending_items',
        payload: { sql: 'CREATE TABLE pending_items (title text NOT NULL)' },
      },
      realNow
    );

    const afterBoundary = realNow + 15_000;
    const deferredCheck = maybeRotateHandshakeEpoch(state, afterBoundary);
    assert.equal(deferredCheck.rotated, false);
    assert.equal(state.mcpHandshake!.epochId, 1);

    const deferredStatus = getSafeHandshakeStatus(state, afterBoundary);
    assert.equal(deferredStatus.activePayloadCount, 1);
    assert.equal(deferredStatus.rotationDeferred, true);

    // Approve & commit clears active payload, allowing immediate 12h rotation once idle
    const pulled = pullResponseCode(state, proposal.challengeCode, realNow);
    assert.notEqual(pulled.responseCode, proposal.challengeCode);
    const committed = submitChallengeResponse(state, proposal.challengeCode, pulled.responseCode);
    assert.equal(committed.ok, true);

    const idleRotate = maybeRotateHandshakeEpoch(state, afterBoundary);
    assert.equal(idleRotate.rotated, true);
    assert.equal(state.mcpHandshake!.epochId, 2);

    const respEpoch2 = deriveResponseCode(state.mcpHandshake!.secret, challenge);
    assert.match(respEpoch2, /^[a-z0-9]{6}$/);
    assert.notEqual(respEpoch2, challenge);
    assert.notEqual(respEpoch2, respEpoch1);
  } finally {
    resetInMemoryState();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (prevDir !== undefined) process.env.WJF_DATA_DIR = prevDir;
    else delete process.env.WJF_DATA_DIR;
  }
});

test('admin setup, email/username login, cookie session fallback, deletion-seed reset, and disk mtime sync work reliably', async () => {
  const prevDir = process.env.WJF_DATA_DIR;
  const prevEnvPass = process.env.WJF_ADMIN_PASSWORD;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wjf-admin-reliability-'));
  process.env.WJF_DATA_DIR = tmpDir;
  delete process.env.WJF_ADMIN_PASSWORD;
  resetInMemoryState();

  try {
    // 1. Repeated failed logins before setup must NOT block initial admin setup
    for (let i = 0; i < 12; i += 1) {
      const failRes = await adminSessionPost(
        new NextRequest('http://localhost:3000/api/admin/session', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' },
          body: JSON.stringify({ action: 'login', email: 'owner@wjf.dev', password: 'wrongpass' }),
        })
      );
      assert.ok(failRes.status === 400 || failRes.status === 429);
    }

    const setupRes = await adminSessionPost(
      new NextRequest('http://localhost:3000/api/admin/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' },
        body: JSON.stringify({
          action: 'setup',
          email: 'Owner@WJF.Dev',
          username: 'WjfBoss',
          password: 'InitialPassword123',
        }),
      })
    );
    assert.equal(setupRes.status, 200);
    const setupJson = (await setupRes.json()) as {
      ok: boolean;
      token: string;
      deletionSeed: string;
      admin: { email: string; username: string };
    };
    assert.equal(setupJson.ok, true);
    assert.equal(setupJson.admin.email, 'owner@wjf.dev');
    assert.equal(setupJson.admin.username, 'WjfBoss');
    assert.equal(setupJson.deletionSeed.split(' ').length, 8);

    // 2. Login accepts username or email case-insensitively
    const loginByUsername = await adminSessionPost(
      new NextRequest('http://localhost:3000/api/admin/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.10' },
        body: JSON.stringify({
          action: 'login',
          email: 'wjfboss',
          password: 'InitialPassword123',
        }),
      })
    );
    assert.equal(loginByUsername.status, 200);
    const loginJson = (await loginByUsername.json()) as { token: string };

    // 3. GET /api/admin/session succeeds using HttpOnly cookie even if stale Bearer token is sent
    const getWithStaleBearerAndValidCookie = await adminSessionGet(
      new NextRequest('http://localhost:3000/api/admin/session', {
        headers: {
          authorization: 'Bearer stale.invalid.token',
          cookie: `wjf_admin_session=${loginJson.token}`,
        },
      })
    );
    assert.equal(getWithStaleBearerAndValidCookie.status, 200);
    const sessionCheck = (await getWithStaleBearerAndValidCookie.json()) as {
      authenticated: boolean;
      hasDeletionSeedRecovery: boolean;
      token: string | null;
    };
    assert.equal(sessionCheck.authenticated, true);
    assert.equal(sessionCheck.hasDeletionSeedRecovery, true);
    assert.ok(sessionCheck.token);

    // 4. Forgot password recovery via 8-word Deletion Seed
    const wrongSeedReset = await adminSessionPost(
      new NextRequest('http://localhost:3000/api/admin/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.11' },
        body: JSON.stringify({
          action: 'reset_password',
          deletionSeed: 'one two three four five six seven eight',
          newPassword: 'UpdatedPassword999',
        }),
      })
    );
    assert.equal(wrongSeedReset.status, 403);

    const goodSeedReset = await adminSessionPost(
      new NextRequest('http://localhost:3000/api/admin/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.11' },
        body: JSON.stringify({
          action: 'reset_password',
          deletionSeed: setupJson.deletionSeed,
          newPassword: 'UpdatedPassword999',
        }),
      })
    );
    assert.equal(goodSeedReset.status, 200);

    // Old token invalidated by sessionVersion bump
    assert.equal(
      authenticateAdmin(
        new NextRequest('http://localhost:3000/api/admin/mcp', {
          headers: { authorization: `Bearer ${loginJson.token}` },
        })
      ),
      null
    );

    const loginNewPass = await adminSessionPost(
      new NextRequest('http://localhost:3000/api/admin/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.12' },
        body: JSON.stringify({
          action: 'login',
          email: 'owner@wjf.dev',
          password: 'UpdatedPassword999',
        }),
      })
    );
    assert.equal(loginNewPass.status, 200);

    // 5. External state modification on disk reloads cleanly via mtime check in getState()
    const statePath = path.join(tmpDir, 'wjf-state.json');
    const diskRaw = JSON.parse(fs.readFileSync(statePath, 'utf8')) as WjfState;
    diskRaw.instanceName = 'WJF-Updated-Worker';
    fs.writeFileSync(statePath, JSON.stringify(diskRaw, null, 2), 'utf8');
    const futureTime = new Date(Date.now() + 5000);
    fs.utimesSync(statePath, futureTime, futureTime);

    assert.equal(getState().instanceName, 'WJF-Updated-Worker');
  } finally {
    resetInMemoryState();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (prevDir !== undefined) process.env.WJF_DATA_DIR = prevDir;
    else delete process.env.WJF_DATA_DIR;
    if (prevEnvPass !== undefined) process.env.WJF_ADMIN_PASSWORD = prevEnvPass;
  }
});

test('updates system scans v9->v11, supports manual/auto modes, preserves all data AS IS, and hardens install.sh --update', async () => {
  const prevDir = process.env.WJF_DATA_DIR;
  const prevBackupDir = process.env.WJF_BACKUP_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wjf-updates-test-'));
  const tmpBackups = fs.mkdtempSync(path.join(os.tmpdir(), 'wjf-updates-backups-'));
  process.env.WJF_DATA_DIR = tmpDir;
  process.env.WJF_BACKUP_DIR = tmpBackups;
  resetInMemoryState();

  try {
    // 1. Semver comparison handles major tags (v9 -> v11) and 0.12.0 -> 0.13.0
    assert.ok(compareSemver('v11', 'v9') > 0);
    assert.ok(compareSemver('0.13.0', '0.12.0') > 0);
    assert.equal(compareSemver('v11.0.0', '11.0.0'), 0);

    // 2. Populate realistic user data that MUST remain 100% intact AS IS
    const state = getState();
    state.admin = {
      email: 'owner@wjf.local',
      username: 'owner',
      passwordHash: hashPassword('StrongPass123!'),
      deletionSeedHash: hashPassword('alpha beta gamma delta'),
      createdAt: new Date().toISOString(),
    };
    state.appUsers.push({
      id: 'usr_as_is_1',
      email: 'customer@example.com',
      passwordHash: hashPassword('CustomerPass123!'),
      role: 'member',
      displayName: 'Customer One',
      disabled: false,
      emailVerified: true,
      createdAt: new Date().toISOString(),
      lastLoginAt: null,
    });
    state.tables.push({
      id: 'tbl_orders',
      name: 'orders',
      columns: [
        { name: 'id', type: 'text', required: true },
        { name: 'amount_cents', type: 'integer', required: true },
      ],
      rows: [{ id: 'ord_1', amount_cents: 4299, created_at: '2026-01-01T00:00:00.000Z' }],
      rls: { readPolicy: 'authenticated', writePolicy: 'authenticated', ownerColumn: 'owner_id' },
      createdAt: new Date().toISOString(),
    });
    const assetBytes = Buffer.from('AS-IS binary asset payload 12345', 'utf8');
    saveStorageFile('public-assets', 'contract-as-is.txt', assetBytes);
    state.objects.push({
      id: 'obj_as_is_1',
      bucket: 'public-assets',
      key: 'contract-as-is.txt',
      mimeType: 'text/plain',
      sizeBytes: assetBytes.length,
      uploadedAt: new Date().toISOString(),
    });
    state.functions.push({
      id: 'fn_custom_1',
      slug: 'invoice-calc',
      name: 'Invoice Calc',
      description: 'Custom function preserved across updates',
      code: 'return { total: 42 };',
      enabled: true,
      timeoutMs: 1000,
      updatedAt: new Date().toISOString(),
      invocations: 3,
      lastRunAt: null,
    });
    state.gatewayRoutes.push({
      id: 'gw_custom_1',
      pathPrefix: '/v1/billing',
      targetUrl: 'https://api.example.com/billing',
      requireAuth: true,
      rateLimitPerMin: 60,
      enabled: true,
      createdAt: new Date().toISOString(),
    });
    state.apiTokens.push({
      id: 'tok_custom_1',
      name: 'prod-sdk',
      prefix: 'wjf_mcp_1234',
      keyHash: hashApiKey('wjf_mcp_1234_secret'),
      scope: 'mcp_agent',
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      usageCount: 9,
    });
    saveState(state);

    // Simulate a legacy state JSON missing updateConfig on disk to verify zero-loss migration
    const diskPath = path.join(tmpDir, 'wjf-state.json');
    const legacyState = JSON.parse(fs.readFileSync(diskPath, 'utf8')) as Record<string, unknown>;
    delete legacyState.updateConfig;
    fs.writeFileSync(diskPath, JSON.stringify(legacyState, null, 2), 'utf8');
    resetInMemoryState();
    const migratedState = getState();
    assert.ok(migratedState.updateConfig);
    assert.equal(migratedState.tables.some((t) => t.name === 'orders'), true);

    const beforeIntegrity = captureDataIntegritySnapshot(migratedState);

    // 3. Mock upstream GitHub scan showing v11.0.0 when running v9.0.0
    const mockFetcher = async (url: string) => {
      if (url.endsWith('/lib/wjf/releases.json')) {
        return {
          status: 200,
          body: JSON.stringify([
            {
              version: '11.0.0',
              stage: 'STABLE',
              releasedAt: '2026-12-16',
              title: 'Major v11 Zero-Loss Release',
              summary: 'Improves runtime reliability and updater integrity checks.',
              changes: ['Hardened installer rollback', 'Guaranteed AS-IS state snapshots'],
              dataPreservation: 'All user tables, files, functions, and tokens preserved AS IS.',
            },
          ]),
        };
      }
      if (url.endsWith('/lib/wjf/version.ts')) {
        return {
          status: 200,
          body: "export const WJF_STUDIO_VERSION = '11.0.0';\nexport const WJF_RELEASE_STAGE = 'STABLE';\n",
        };
      }
      return { status: 200, body: '[]' };
    };

    // Manual mode scans without auto-applying
    migratedState.updateConfig!.mode = 'manual';
    const manualScan = await scanForUpdates(migratedState, {
      currentVersion: '9.0.0',
      currentStage: 'STABLE',
      fetcher: mockFetcher,
      persistState: true,
    });
    assert.equal(manualScan.ok, true);
    assert.equal(manualScan.updateAvailable, true);
    assert.equal(manualScan.latestRelease.version, '11.0.0');
    assert.equal(manualScan.latestRelease.summary, 'Improves runtime reliability and updater integrity checks.');
    assert.equal(manualScan.autoUpdated, null);

    // Manual apply creates verified AS-IS PKZIP backup & leaves every byte/record identical
    const manualApply = await applyWjfUpdate(migratedState, {
      trigger: 'manual',
      targetRelease: manualScan.latestRelease,
      currentVersion: '9.0.0',
      allowGitInPlace: false,
      persistState: true,
    });
    assert.equal(manualApply.ok, true);
    assert.equal(manualApply.verifiedAsIs, true);
    assert.ok(fs.existsSync(manualApply.backupPath));
    const zipBytes = fs.readFileSync(manualApply.backupPath);
    assert.equal(zipBytes.subarray(0, 4).toString('hex'), '504b0304'); // PKZIP header

    // Automatic mode auto-triggers pre-update AS-IS pipeline when newer release appears
    migratedState.updateConfig!.mode = 'automatic';
    const autoScan = await scanForUpdates(migratedState, {
      currentVersion: '9.0.0',
      currentStage: 'STABLE',
      fetcher: mockFetcher,
      persistState: true,
    });
    assert.equal(autoScan.updateAvailable, true);
    assert.ok(autoScan.autoUpdated);
    assert.equal(autoScan.autoUpdated?.verifiedAsIs, true);

    const postState = getState();
    const afterIntegrity = captureDataIntegritySnapshot(postState);
    assert.equal(verifyDataPreservedAsIs(beforeIntegrity, afterIntegrity).ok, true);
    assert.equal(postState.appUsers.some((u) => u.email === 'customer@example.com'), true);
    assert.equal(postState.tables.find((t) => t.name === 'orders')?.rows[0]?.amount_cents, 4299);
    assert.equal(postState.functions.some((f) => f.slug === 'invoice-calc'), true);
    assert.equal(postState.gatewayRoutes.some((g) => g.pathPrefix === '/v1/billing'), true);
    assert.equal(postState.apiTokens.some((t) => t.name === 'prod-sdk'), true);
    assert.equal(
      fs.readFileSync(path.join(tmpDir, 'storage', 'public-assets', 'contract-as-is.txt'), 'utf8'),
      'AS-IS binary asset payload 12345'
    );

    // 4. /api/admin/updates route auth, settings validation, backup creation, and apply_update
    const adminToken = signToken(
      { sub: 'wjf_admin', email: 'owner@wjf.local', role: 'wjf_admin', sv: postState.sessionVersion ?? 1 },
      3600
    );

    const unauthGet = await adminUpdatesGet(new NextRequest('http://localhost:3000/api/admin/updates'));
    assert.equal(unauthGet.status, 401);

    const authGet = await adminUpdatesGet(
      new NextRequest('http://localhost:3000/api/admin/updates', {
        headers: { authorization: `Bearer ${adminToken}` },
      })
    );
    assert.equal(authGet.status, 200);
    const getBody = (await authGet.json()) as {
      currentVersion: string;
      releases: Array<{ version: string; summary: string }>;
      integrity: { dataDigestSha256: string };
    };
    assert.equal(getShippedReleases()[0]?.version, WJF_STUDIO_VERSION);
    assert.equal(getBody.currentVersion, WJF_STUDIO_VERSION);
    assert.ok(getBody.releases.length >= 1);
    assert.ok(getBody.releases.some((r) => r.version === WJF_STUDIO_VERSION));
    assert.equal(getBody.integrity.dataDigestSha256, beforeIntegrity.dataDigestSha256);

    const badRepo = await adminUpdatesPost(
      new NextRequest('http://localhost:3000/api/admin/updates', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ action: 'update_settings', repoUrl: 'https://evil.example.com/repo' }),
      })
    );
    assert.equal(badRepo.status, 400);

    const badBranch = await adminUpdatesPost(
      new NextRequest('http://localhost:3000/api/admin/updates', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ action: 'update_settings', branch: '../bad-branch' }),
      })
    );
    assert.equal(badBranch.status, 400);

    const goodSettings = await adminUpdatesPost(
      new NextRequest('http://localhost:3000/api/admin/updates', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          action: 'update_settings',
          mode: 'manual',
          autoCheck: false,
          channel: 'beta',
        }),
      })
    );
    assert.equal(goodSettings.status, 200);

    const manualBak = await adminUpdatesPost(
      new NextRequest('http://localhost:3000/api/admin/updates', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ action: 'create_backup' }),
      })
    );
    assert.equal(manualBak.status, 200);

    // 5. /api/install.sh?update=1 & hardened install.sh checks
    const badUpdateParam = await installShGet(
      new NextRequest('http://localhost:3000/api/install.sh?update=yes')
    );
    assert.equal(badUpdateParam.status, 400);

    const updateScriptRes = await installShGet(
      new NextRequest(
        'http://localhost:3000/api/install.sh?repo=https://github.com/Andijabir/WJ_Fikiyubir.git&branch=main&update=1'
      )
    );
    assert.equal(updateScriptRes.status, 200);
    const updateScript = await updateScriptRes.text();
    assert.ok(updateScript.includes('ACTION="update"'));
    assert.ok(updateScript.includes('rollback_source_if_needed'));
    assert.ok(updateScript.includes('create_pre_change_backup'));
    assert.ok(updateScript.includes('Refusing unsafe --dir'));
  } finally {
    resetInMemoryState();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(tmpBackups, { recursive: true, force: true });
    if (prevDir !== undefined) process.env.WJF_DATA_DIR = prevDir;
    else delete process.env.WJF_DATA_DIR;
    if (prevBackupDir !== undefined) process.env.WJF_BACKUP_DIR = prevBackupDir;
    else delete process.env.WJF_BACKUP_DIR;
  }
});

test('Multi-agent MCP client presets, docs, and README cover Codex, Claude Code, Antigravity, Grok Build, OpenCode, Pi, OpenBot', () => {
  const presets = buildWjfMcpClientPresets('https://wjf.example.com/api/v1/mcp');
  const ids = presets.map((p) => p.id);
  assert.deepEqual(ids, [
    'generic',
    'codex',
    'claude-code',
    'antigravity',
    'grok-build',
    'opencode',
    'pi',
    'cursor-windsurf',
    'openbot',
  ]);

  const codex = presets.find((p) => p.id === 'codex')!;
  assert.ok(codex.code.includes('codex mcp add wj-fikiyubir'));
  assert.ok(codex.code.includes('https://wjf.example.com/api/v1/mcp'));

  const claude = presets.find((p) => p.id === 'claude-code')!;
  assert.ok(claude.code.includes('claude mcp add --transport http wj-fikiyubir'));

  const opencode = presets.find((p) => p.id === 'opencode')!;
  const parsedOpenCode = JSON.parse(opencode.code) as {
    mcp: { 'wj-fikiyubir': { type: string; url: string } };
  };
  assert.equal(parsedOpenCode.mcp['wj-fikiyubir'].type, 'remote');
  assert.equal(parsedOpenCode.mcp['wj-fikiyubir'].url, 'https://wjf.example.com/api/v1/mcp');

  const antigravity = presets.find((p) => p.id === 'antigravity')!;
  const parsedAg = JSON.parse(antigravity.code) as {
    mcpServers: { 'wj-fikiyubir': { serverUrl: string } };
  };
  assert.equal(parsedAg.mcpServers['wj-fikiyubir'].serverUrl, 'https://wjf.example.com/api/v1/mcp');

  const docsMd = buildWjfMcpDocsMarkdown('https://wjf.example.com');
  const readmeDisk = fs.readFileSync(path.join(process.cwd(), 'README.md'), 'utf8');
  for (const agent of ['Codex CLI', 'Claude Code', 'Antigravity', 'Grok Build', 'OpenCode', 'Pi', 'OpenBot']) {
    assert.ok(docsMd.includes(agent), `Expected ${agent} in mcp-docs.ts`);
    assert.ok(readmeDisk.includes(agent), `Expected ${agent} in README.md`);
  }
});

test('Sign-up & login fixes: ghost token rejection, required email on login, post-reset unlock, and email verification flow', async () => {
  const prevDir = process.env.WJF_DATA_DIR;
  const prevEnvPass = process.env.WJF_ADMIN_PASSWORD;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wjf-auth-fixes-'));
  process.env.WJF_DATA_DIR = tmpDir;
  delete process.env.WJF_ADMIN_PASSWORD;
  resetInMemoryState();

  try {
    // 1. Stale admin JWT must be rejected when no admin is configured
    const ghostToken = signToken({ sub: 'wjf_admin', email: 'ghost@wjf.dev', role: 'wjf_admin', sv: 1 }, 3600);
    const ghostSessionRes = await adminSessionGet(
      new NextRequest('http://localhost:3000/api/admin/session', {
        headers: { authorization: `Bearer ${ghostToken}` },
      })
    );
    const ghostSessionJson = (await ghostSessionRes.json()) as {
      configured: boolean;
      authenticated: boolean;
    };
    assert.equal(ghostSessionJson.configured, false);
    assert.equal(ghostSessionJson.authenticated, false);

    // 2. Setup rejects malformed email, accepts valid email, and rejects empty-email login
    const badSetup = await adminSessionPost(
      new NextRequest('http://localhost:3000/api/admin/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.50' },
        body: JSON.stringify({ action: 'setup', email: 'invalid@domain', password: 'Password123!' }),
      })
    );
    assert.equal(badSetup.status, 400);

    const goodSetup = await adminSessionPost(
      new NextRequest('http://localhost:3000/api/admin/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.50' },
        body: JSON.stringify({
          action: 'setup',
          email: 'founder@wjf.dev',
          username: 'Founder Admin',
          password: 'Password123!',
        }),
      })
    );
    assert.equal(goodSetup.status, 200);
    const setupJson = (await goodSetup.json()) as {
      token: string;
      starterApiKey: string;
      deletionSeed: string;
      admin: { email: string; username: string };
    };
    assert.equal(setupJson.admin.username, 'Founder_Admin');
    assert.ok(setupJson.starterApiKey.startsWith('wjf_pub_'));

    // Empty email on login is rejected (no bypass)
    const emptyEmailLogin = await adminSessionPost(
      new NextRequest('http://localhost:3000/api/admin/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.51' },
        body: JSON.stringify({ action: 'login', email: '', password: 'Password123!' }),
      })
    );
    assert.equal(emptyEmailLogin.status, 400);

    // 3. Failing 10 logins locks out IP+email, but resetting password with Deletion Seed unlocks it immediately
    for (let i = 0; i < 10; i += 1) {
      await adminSessionPost(
        new NextRequest('http://localhost:3000/api/admin/session', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.52' },
          body: JSON.stringify({ action: 'login', email: 'founder@wjf.dev', password: 'wrong' }),
        })
      );
    }
    const resetRes = await adminSessionPost(
      new NextRequest('http://localhost:3000/api/admin/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.52' },
        body: JSON.stringify({
          action: 'reset_password',
          deletionSeed: setupJson.deletionSeed,
          newPassword: 'RecoveredPass123!',
        }),
      })
    );
    assert.equal(resetRes.status, 200);
    const loginAfterReset = await adminSessionPost(
      new NextRequest('http://localhost:3000/api/admin/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.52' },
        body: JSON.stringify({
          action: 'login',
          email: 'founder@wjf.dev',
          password: 'RecoveredPass123!',
        }),
      })
    );
    assert.equal(loginAfterReset.status, 200);
    const adminLoginJson = (await loginAfterReset.json()) as { token: string };

    // 4. End-user Auth Policy requireEmailVerification flow: register -> login blocked (403) -> verify -> login succeeds
    const policyRes = await adminAuthPost(
      new NextRequest('http://localhost:3000/api/admin/auth', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${adminLoginJson.token}`,
        },
        body: JSON.stringify({
          action: 'update_policy',
          allowPublicSignup: true,
          requireEmailVerification: true,
          jwtExpiryHours: 24,
          minPasswordLength: 8,
        }),
      })
    );
    assert.equal(policyRes.status, 200);

    const regRes = await v1AuthRegisterPost(
      new NextRequest('http://localhost:3000/api/v1/auth/register', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${setupJson.starterApiKey}`,
          'x-forwarded-for': '203.0.113.60',
        },
        body: JSON.stringify({
          email: 'alice@example.com',
          name: 'Alice',
          password: 'AlicePassword123',
        }),
      })
    );
    assert.equal(regRes.status, 201);
    const regJson = (await regRes.json()) as {
      ok: boolean;
      requiresVerification?: boolean;
      verificationToken?: string;
      token?: string;
      user: { emailVerified?: boolean };
    };
    assert.equal(regJson.requiresVerification, true);
    assert.equal(regJson.token, undefined);
    assert.equal(regJson.user.emailVerified, false);
    assert.ok(regJson.verificationToken);

    const blockedLogin = await v1AuthLoginPost(
      new NextRequest('http://localhost:3000/api/v1/auth/login', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${setupJson.starterApiKey}`,
          'x-forwarded-for': '203.0.113.60',
        },
        body: JSON.stringify({
          email: 'alice@example.com',
          password: 'AlicePassword123',
        }),
      })
    );
    assert.equal(blockedLogin.status, 403);

    const verifyRes = await v1AuthVerifyPost(
      new NextRequest('http://localhost:3000/api/v1/auth/verify', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${setupJson.starterApiKey}`,
          'x-forwarded-for': '203.0.113.60',
        },
        body: JSON.stringify({
          email: 'alice@example.com',
          token: regJson.verificationToken,
        }),
      })
    );
    assert.equal(verifyRes.status, 200);
    const verifyJson = (await verifyRes.json()) as { ok: boolean; token: string; user: { emailVerified: boolean } };
    assert.equal(verifyJson.ok, true);
    assert.ok(verifyJson.token);
    assert.equal(verifyJson.user.emailVerified, true);

    const verifiedLogin = await v1AuthLoginPost(
      new NextRequest('http://localhost:3000/api/v1/auth/login', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${setupJson.starterApiKey}`,
          'x-forwarded-for': '203.0.113.60',
        },
        body: JSON.stringify({
          email: 'alice@example.com',
          password: 'AlicePassword123',
        }),
      })
    );
    assert.equal(verifiedLogin.status, 200);
  } finally {
    resetInMemoryState();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (prevDir !== undefined) process.env.WJF_DATA_DIR = prevDir;
    else delete process.env.WJF_DATA_DIR;
    if (prevEnvPass !== undefined) process.env.WJF_ADMIN_PASSWORD = prevEnvPass;
  }
});

