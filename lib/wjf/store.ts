import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Pool } from 'pg';
import type { AnalyticsEvent, WjfState } from './types';
import { resolveSafePath, sanitizeIdentifier } from './crypto';

const globalForStore = globalThis as unknown as {
  __wjfState?: WjfState;
  __wjfStateFile?: string;
  __wjfStateMtimeMs?: number;
  __wjfPgPool?: Pool | null;
};

const HANDSHAKE_ROTATION_MS = 12 * 60 * 60_000;

function createDefaultHandshakeEpoch(nowMs = Date.now()) {
  return {
    epochId: 1,
    secret: crypto.randomBytes(32).toString('hex'),
    rotatedAt: new Date(nowMs).toISOString(),
    nextRotationAt: new Date(nowMs + HANDSHAKE_ROTATION_MS).toISOString(),
    rotationCount: 0,
  };
}

export function createDefaultUpdateConfig() {
  return {
    mode: 'manual' as const,
    autoCheck: true,
    channel: 'beta' as const,
    repoUrl: 'https://github.com/Andijabir/WJ_Fikiyubir',
    branch: 'main',
    lastCheckedAt: null,
    lastScanError: null,
    lastKnownLatest: null,
    lastAppliedVersion: null,
    history: [],
  };
}

export function getDataDir(): string {
  const configured = process.env.WJF_DATA_DIR;
  if (configured && configured.trim().length > 0) {
    return path.resolve(configured.trim());
  }
  return path.join(process.cwd(), '.wjf-data');
}

export function getStorageBaseDir(): string {
  return path.join(getDataDir(), 'storage');
}

export function getStateFilePath(): string {
  return path.join(getDataDir(), 'wjf-state.json');
}

function ensureDirectories(): void {
  const dataDir = getDataDir();
  const storageDir = getStorageBaseDir();
  const publicBucketDir = path.join(storageDir, 'public-assets');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(storageDir, { recursive: true });
  fs.mkdirSync(publicBucketDir, { recursive: true });
}

function createSampleSvgBytes(): Buffer {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">
  <rect width="640" height="360" fill="#0f172a"/>
  <rect x="32" y="32" width="576" height="296" rx="8" fill="#1e293b" stroke="#334155" stroke-width="1"/>
  <rect x="64" y="88" width="120" height="8" rx="4" fill="#0f766e"/>
  <text x="64" y="148" fill="#f8fafc" font-family="system-ui, sans-serif" font-size="28" font-weight="700">WJ_Fikiyubir Storage</text>
  <text x="64" y="186" fill="#94a3b8" font-family="monospace" font-size="15">GET /api/v1/storage/files/public-assets/wjf-sample-banner.svg</text>
  <text x="64" y="268" fill="#64748b" font-family="system-ui, sans-serif" font-size="14">Self-hosted object storage ready for static sites and apps.</text>
</svg>`;
  return Buffer.from(svg, 'utf8');
}

function buildInitialState(): WjfState {
  const now = Date.now();
  const iso = (offsetMs = 0) => new Date(now + offsetMs).toISOString();

  const sampleSvg = createSampleSvgBytes();
  const samplePath = resolveSafePath(getStorageBaseDir(), 'public-assets', 'wjf-sample-banner.svg');
  if (samplePath && !fs.existsSync(samplePath)) {
    fs.writeFileSync(samplePath, sampleSvg);
  }

  return {
    version: 1,
    sessionVersion: 1,
    revokedSessionIds: [],
    instanceName: 'WJ_Fikiyubir',
    postgresUrlConfigured: Boolean(process.env.DATABASE_URL?.trim()),
    admin: null,
    authPolicy: {
      allowPublicSignup: true,
      requireEmailVerification: false,
      jwtExpiryHours: 24,
      minPasswordLength: 8,
    },
    appUsers: [
      {
        id: 'usr_seed_01',
        email: 'demo.member@example.com',
        name: 'Sample Member',
        role: 'user',
        status: 'active',
        passwordHash: '',
        createdAt: iso(-1000 * 60 * 60 * 48),
        lastSignInAt: iso(-1000 * 60 * 90),
      },
    ],
    tables: [
      {
        name: 'posts',
        createdAt: iso(-1000 * 60 * 60 * 72),
        columns: [
          { name: 'id', type: 'uuid', nullable: false, primaryKey: true },
          { name: 'title', type: 'text', nullable: false },
          { name: 'image_url', type: 'text', nullable: true },
          { name: 'published', type: 'boolean', nullable: false },
          { name: 'created_at', type: 'timestamptz', nullable: false },
        ],
        rows: [
          {
            id: '11111111-1111-4111-8111-111111111111',
            title: 'Self-Hosted BaaS Quickstart',
            image_url: '/api/v1/storage/files/public-assets/wjf-sample-banner.svg',
            published: true,
            created_at: iso(-1000 * 60 * 60 * 12),
          },
          {
            id: '22222222-2222-4222-8222-222222222222',
            title: 'Zero Vendor Lock-In Export Guide',
            image_url: '/api/v1/storage/files/public-assets/wjf-sample-banner.svg',
            published: true,
            created_at: iso(-1000 * 60 * 60 * 6),
          },
        ],
        rls: {
          enabled: true,
          readPolicy: 'public',
          writePolicy: 'authenticated',
          ownerColumn: 'owner_id',
        },
      },
      {
        name: 'subscribers',
        createdAt: iso(-1000 * 60 * 60 * 24),
        columns: [
          { name: 'id', type: 'uuid', nullable: false, primaryKey: true },
          { name: 'email', type: 'text', nullable: false },
          { name: 'plan', type: 'text', nullable: false },
          { name: 'created_at', type: 'timestamptz', nullable: false },
        ],
        rows: [
          {
            id: '33333333-3333-4333-8333-333333333333',
            email: 'ops@selfhosted.local',
            plan: 'self-hosted',
            created_at: iso(-1000 * 60 * 60 * 4),
          },
        ],
        rls: {
          enabled: true,
          readPolicy: 'admin_only',
          writePolicy: 'authenticated',
          ownerColumn: 'owner_id',
        },
      },
    ],
    buckets: [
      {
        name: 'public-assets',
        publicRead: true,
        createdAt: iso(-1000 * 60 * 60 * 72),
      },
      {
        name: 'private-backups',
        publicRead: false,
        createdAt: iso(-1000 * 60 * 60 * 48),
      },
    ],
    objects: [
      {
        id: 'obj_seed_01',
        bucket: 'public-assets',
        key: 'wjf-sample-banner.svg',
        mimeType: 'image/svg+xml',
        sizeBytes: sampleSvg.byteLength,
        uploadedAt: iso(-1000 * 60 * 60 * 12),
        temporary: false,
      },
    ],
    functions: [
      {
        id: 'fn_seed_01',
        slug: 'hello-world',
        name: 'Hello World Handler',
        description: 'Sample serverless handler returning request payload and table counts.',
        code: `// Receives (input, context) -> return JSON-serializable object
const tableCount = context.tables.length;
return {
  ok: true,
  greeting: "Hello from WJ_Fikiyubir",
  received: input,
  tableCount,
  timestamp: new Date().toISOString(),
};`,
        enabled: true,
        timeoutMs: 1500,
        updatedAt: iso(-1000 * 60 * 60 * 24),
        invocations: 4,
        lastRunAt: iso(-1000 * 60 * 45),
      },
    ],
    functionLogs: [
      {
        id: 'flog_01',
        functionSlug: 'hello-world',
        status: 200,
        durationMs: 3,
        output: '{"ok":true,"greeting":"Hello from WJ_Fikiyubir"}',
        createdAt: iso(-1000 * 60 * 45),
      },
    ],
    gatewayRoutes: [
      {
        id: 'gw_seed_01',
        pathPrefix: '/public-posts',
        method: 'GET',
        targetType: 'table',
        targetValue: 'posts',
        requireApiKey: false,
        rateLimitPerMin: 120,
        enabled: true,
        createdAt: iso(-1000 * 60 * 60 * 24),
      },
      {
        id: 'gw_seed_02',
        pathPrefix: '/echo',
        method: 'POST',
        targetType: 'function',
        targetValue: 'hello-world',
        requireApiKey: true,
        rateLimitPerMin: 60,
        enabled: true,
        createdAt: iso(-1000 * 60 * 60 * 18),
      },
    ],
    analytics: [
      {
        id: 'an_01',
        method: 'GET',
        path: '/api/v1/storage/files/public-assets/wjf-sample-banner.svg',
        status: 200,
        latencyMs: 4,
        source: 'storage',
        createdAt: iso(-1000 * 60 * 60 * 5),
      },
      {
        id: 'an_02',
        method: 'GET',
        path: '/api/v1/db/posts',
        status: 200,
        latencyMs: 7,
        source: 'public_api',
        createdAt: iso(-1000 * 60 * 60 * 3),
      },
      {
        id: 'an_03',
        method: 'POST',
        path: '/api/v1/fn/hello-world',
        status: 200,
        latencyMs: 5,
        source: 'function',
        createdAt: iso(-1000 * 60 * 45),
      },
    ],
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
    mcpHandshake: createDefaultHandshakeEpoch(now),
    mcpProposals: [],
    notifications: [
      {
        id: 'notif_01',
        category: 'system',
        severity: 'info',
        title: 'WJF Engine Initialized',
        message: 'Self-hosted storage, API gateway, MCP bridge, and retention runner are online.',
        read: false,
        createdAt: iso(-1000 * 60 * 60 * 2),
      },
    ],
    webhooks: [],
    retentionPolicies: [
      {
        id: 'ret_analytics_30d',
        name: 'Prune Analytics Logs (30d)',
        target: 'analytics_logs',
        cronExpression: '0 2 * * *',
        maxAgeDays: 30,
        enabled: true,
        lastRunAt: null,
        lastDeletedCount: 0,
      },
      {
        id: 'ret_fn_logs_14d',
        name: 'Prune Function Logs (14d)',
        target: 'function_logs',
        cronExpression: '30 2 * * *',
        maxAgeDays: 14,
        enabled: true,
        lastRunAt: null,
        lastDeletedCount: 0,
      },
      {
        id: 'ret_temp_storage_7d',
        name: 'Purge Temporary Uploads (7d)',
        target: 'storage_temp',
        cronExpression: '0 3 * * *',
        maxAgeDays: 7,
        enabled: true,
        lastRunAt: null,
        lastDeletedCount: 0,
      },
      {
        id: 'ret_notif_30d',
        name: 'Archive Read Notifications (30d)',
        target: 'notifications',
        cronExpression: '0 4 * * 0',
        maxAgeDays: 30,
        enabled: false,
        lastRunAt: null,
        lastDeletedCount: 0,
      },
    ],
    terminalSessions: [
      {
        id: 'term_main',
        name: 'wjf-shell-1',
        cwd: '/srv/wjf',
        createdAt: iso(-1000 * 60 * 60),
        history: [
          {
            id: 'cmd_init',
            command: 'wjf status',
            output:
              'WJ_Fikiyubir Engine: ONLINE\nStorage Dir: .wjf-data/storage\nType "help" to list available WJF CLI commands.',
            exitCode: 0,
            timestamp: iso(-1000 * 60 * 60),
          },
        ],
      },
    ],
    updateConfig: createDefaultUpdateConfig(),
  };
}

export function getBackupStateFilePath(): string {
  return path.join(getDataDir(), 'wjf-state.bak.json');
}

function parseAndMigrateState(raw: string): WjfState {
  const parsed = JSON.parse(raw) as WjfState;
  parsed.postgresUrlConfigured = Boolean(process.env.DATABASE_URL?.trim());
  if (!parsed.mcp.mode) {
    parsed.mcp.mode = 'read_propose';
  }
  if (typeof parsed.mcp.censored !== 'boolean') {
    parsed.mcp.censored = false;
  }
  if ('blockRmRf' in (parsed.mcp as unknown as Record<string, unknown>)) {
    delete (parsed.mcp as unknown as Record<string, unknown>).blockRmRf;
  }
  if (typeof parsed.mcp.publicBaseUrl === 'string') {
    const trimmedUrl = parsed.mcp.publicBaseUrl.trim().replace(/\/+$/, '');
    parsed.mcp.publicBaseUrl = trimmedUrl || undefined;
  }
  const toolDefaults = {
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
  };
  parsed.mcp.allowedTools = {
    ...toolDefaults,
    ...(parsed.mcp.allowedTools ?? {}),
  };
  for (const table of parsed.tables ?? []) {
    if (!table.rls) {
      table.rls = {
        enabled: false,
        readPolicy: 'public',
        writePolicy: 'authenticated',
        ownerColumn: 'owner_id',
      };
    }
  }
  if (!Array.isArray(parsed.mcpProposals)) {
    parsed.mcpProposals = [];
  }
  if (
    !parsed.mcpHandshake ||
    typeof parsed.mcpHandshake.secret !== 'string' ||
    parsed.mcpHandshake.secret.length < 32
  ) {
    parsed.mcpHandshake = createDefaultHandshakeEpoch();
  }
  if (typeof parsed.sessionVersion !== 'number' || parsed.sessionVersion < 1) {
    parsed.sessionVersion = 1;
  }
  if (!Array.isArray(parsed.revokedSessionIds)) {
    parsed.revokedSessionIds = [];
  }
  const defaults = createDefaultUpdateConfig();
  if (!parsed.updateConfig || typeof parsed.updateConfig !== 'object') {
    parsed.updateConfig = defaults;
  } else {
    parsed.updateConfig = {
      ...defaults,
      ...parsed.updateConfig,
      mode: parsed.updateConfig.mode === 'automatic' ? 'automatic' : 'manual',
      channel: parsed.updateConfig.channel === 'stable' ? 'stable' : 'beta',
      autoCheck: typeof parsed.updateConfig.autoCheck === 'boolean' ? parsed.updateConfig.autoCheck : true,
      repoUrl:
        typeof parsed.updateConfig.repoUrl === 'string' && parsed.updateConfig.repoUrl.trim()
          ? parsed.updateConfig.repoUrl.trim()
          : defaults.repoUrl,
      branch:
        typeof parsed.updateConfig.branch === 'string' && parsed.updateConfig.branch.trim()
          ? parsed.updateConfig.branch.trim()
          : defaults.branch,
      history: Array.isArray(parsed.updateConfig.history) ? parsed.updateConfig.history : [],
    };
  }
  return parsed;
}

export function getState(): WjfState {
  ensureDirectories();
  const filePath = getStateFilePath();
  if (globalForStore.__wjfState && globalForStore.__wjfStateFile === filePath && fs.existsSync(filePath)) {
    try {
      const mtimeMs = fs.statSync(filePath).mtimeMs;
      if (globalForStore.__wjfStateMtimeMs === mtimeMs) {
        return globalForStore.__wjfState;
      }
    } catch {
      // Fall through to reload state from disk
    }
  }
  for (const candidate of [filePath, getBackupStateFilePath()]) {
    if (fs.existsSync(candidate)) {
      try {
        const raw = fs.readFileSync(candidate, 'utf8');
        const parsed = parseAndMigrateState(raw);
        globalForStore.__wjfState = parsed;
        globalForStore.__wjfStateFile = filePath;
        if (candidate !== filePath) {
          saveState(parsed);
        } else {
          globalForStore.__wjfStateMtimeMs = fs.statSync(filePath).mtimeMs;
        }
        return parsed;
      } catch {
        // Try next snapshot candidate
      }
    }
  }

  const initial = buildInitialState();
  globalForStore.__wjfState = initial;
  saveState(initial);
  return initial;
}

export function resetInMemoryState(): void {
  globalForStore.__wjfState = undefined;
  globalForStore.__wjfStateFile = undefined;
  globalForStore.__wjfStateMtimeMs = undefined;
}

export function saveState(state: WjfState): void {
  ensureDirectories();
  const filePath = getStateFilePath();
  const backupPath = getBackupStateFilePath();
  const serialized = JSON.stringify(state, null, 2);
  if (fs.existsSync(filePath)) {
    try {
      fs.copyFileSync(filePath, backupPath);
      fs.chmodSync(backupPath, 0o600);
    } catch {
      // Non-fatal backup write failure
    }
  }
  const tmpPath = `${filePath}.${crypto.randomUUID()}.tmp`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, 'w', 0o600);
    fs.writeSync(fd, serialized, 0, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error
      }
    }
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Ignore temp cleanup error
    }
    throw err;
  }
  globalForStore.__wjfState = state;
  globalForStore.__wjfStateFile = filePath;
  try {
    globalForStore.__wjfStateMtimeMs = fs.statSync(filePath).mtimeMs;
  } catch {
    globalForStore.__wjfStateMtimeMs = Date.now();
  }
}

export function recordAnalytics(
  event: Omit<AnalyticsEvent, 'id' | 'createdAt'>
): void {
  const state = getState();
  state.analytics.unshift({
    id: `an_${crypto.randomBytes(6).toString('hex')}`,
    createdAt: new Date().toISOString(),
    ...event,
  });
  if (state.analytics.length > 500) {
    state.analytics = state.analytics.slice(0, 500);
  }
  saveState(state);
}

export function addNotification(
  item: Omit<WjfState['notifications'][number], 'id' | 'read' | 'createdAt'>
): void {
  const state = getState();
  state.notifications.unshift({
    id: `notif_${crypto.randomBytes(6).toString('hex')}`,
    read: false,
    createdAt: new Date().toISOString(),
    ...item,
  });
  if (state.notifications.length > 200) {
    state.notifications = state.notifications.slice(0, 200);
  }
  saveState(state);
}

export function getPostgresPool(): Pool | null {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) return null;
  if (!globalForStore.__wjfPgPool) {
    globalForStore.__wjfPgPool = new Pool({
      connectionString: url,
      max: 5,
      connectionTimeoutMillis: 3000,
    });
  }
  return globalForStore.__wjfPgPool;
}

export async function checkPostgresStatus(): Promise<{
  mode: 'postgresql' | 'embedded';
  connected: boolean;
  version?: string;
  error?: string;
}> {
  const pool = getPostgresPool();
  if (!pool) {
    return {
      mode: 'embedded',
      connected: true,
      version: 'WJF Single-Node JSON Snapshot Store (set DATABASE_URL for PostgreSQL 16)',
    };
  }

  try {
    const res = await pool.query<{ version: string }>('SELECT version() AS version');
    return {
      mode: 'postgresql',
      connected: true,
      version: res.rows[0]?.version ?? 'PostgreSQL connected',
    };
  } catch (err) {
    return {
      mode: 'postgresql',
      connected: false,
      error: err instanceof Error ? err.message : 'PostgreSQL connection failed',
    };
  }
}

export function saveStorageFile(bucket: string, key: string, bytes: Buffer): string {
  const safeBucket = sanitizeIdentifier(bucket);
  if (!safeBucket) throw new Error('Invalid bucket name');
  const safeKey = key.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!safeKey) throw new Error('Invalid file key');

  const bucketDir = resolveSafePath(getStorageBaseDir(), safeBucket);
  if (!bucketDir) throw new Error('Invalid bucket path');
  fs.mkdirSync(bucketDir, { recursive: true });

  const filePath = resolveSafePath(bucketDir, safeKey);
  if (!filePath) throw new Error('Invalid file path');
  fs.writeFileSync(filePath, bytes);
  return filePath;
}

export function readStorageFile(bucket: string, key: string): Buffer | null {
  const filePath = resolveSafePath(getStorageBaseDir(), bucket, key);
  if (!filePath || !fs.existsSync(filePath)) return null;
  return fs.readFileSync(filePath);
}

export function deleteStorageFile(bucket: string, key: string): void {
  const filePath = resolveSafePath(getStorageBaseDir(), bucket, key);
  if (filePath && fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
}
