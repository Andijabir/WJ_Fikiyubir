import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { authenticateAdmin, extractBearerToken } from './auth';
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
import { GET as installShGet } from '../../app/api/install.sh/route';
import { POST as adminMcpPost } from '../../app/api/admin/mcp/route';
import { POST as adminSessionPost } from '../../app/api/admin/session/route';
import { buildWjfMcpDocsMarkdown, WJF_MCP_INITIALIZE_INSTRUCTIONS } from './mcp-docs';
import { WJF_AUDIT_NOTICE, WJF_LICENSE_NAME, WJF_LICENSE_TEXT } from './license';
import { WJF_RELEASE_STAGE, WJF_STUDIO_VERSION, WJF_VERSION_LABEL } from './version';
import { getState, resetInMemoryState, saveState } from './store';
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
  createMcpProposal,
  launchCommittedProposal,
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

test('MCP read & propose 3-step challenge-response-commit handshake deploys code only after valid commit code', () => {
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
  assert.equal(state.functions.length, 0);

  // User pulls response code in WJF dashboard using challenge code
  const pulled = pullResponseCode(state, proposal.challengeCode);
  assert.equal(pulled.responseCode.length, 6);

  // Wrong response code is rejected
  assert.throws(() => submitChallengeResponse(state, proposal.challengeCode, 'wrong1'));

  // AI submits valid response code and receives commit code
  const { commitCode } = submitChallengeResponse(
    state,
    proposal.challengeCode,
    pulled.responseCode
  );
  assert.equal(commitCode.length, 6);
  assert.equal(proposal.status, 'awaiting_commit');
  assert.equal(state.functions.length, 0);

  // Wrong commit code is rejected
  assert.throws(() => launchCommittedProposal(state, proposal.id, 'bad999'));

  // User inputs valid commit code and accepts warning -> launches live
  const committed = launchCommittedProposal(state, proposal.id, commitCode);
  assert.equal(committed.status, 'committed');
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
    assert.equal(healthJson.version, '0.12.0');
    assert.equal(healthJson.stage, 'BETA');

    assert.equal(WJF_STUDIO_VERSION, '0.12.0');
    assert.equal(WJF_RELEASE_STAGE, 'BETA');
    assert.equal(WJF_VERSION_LABEL, 'v0.12.0 BETA');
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
    assert.ok(readmeDisk.includes('v0.12.0 BETA'));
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
