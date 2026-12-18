export type ApiKeyScope = 'public_anon' | 'service_role' | 'mcp_agent' | 'storage_rw';

export interface AdminMfaConfig {
  enabled: boolean;
  secret: string;
  enabledAt: string;
}

export interface AdminAccount {
  email: string;
  username: string;
  passwordHash: string;
  deletionSeedHash?: string;
  mfa?: AdminMfaConfig;
  createdAt: string;
  lastLoginAt: string;
}

export interface AppUser {
  id: string;
  email: string;
  name: string;
  role: 'user' | 'moderator' | 'admin';
  status: 'active' | 'disabled';
  emailVerified?: boolean;
  verificationTokenHash?: string | null;
  passwordHash: string;
  createdAt: string;
  lastSignInAt: string | null;
}

export interface AuthPolicy {
  allowPublicSignup: boolean;
  requireEmailVerification: boolean;
  jwtExpiryHours: number;
  minPasswordLength: number;
}

export type ColumnType = 'uuid' | 'text' | 'integer' | 'boolean' | 'timestamptz' | 'jsonb';

export interface TableColumn {
  name: string;
  type: ColumnType;
  nullable: boolean;
  primaryKey?: boolean;
}

export type RlsReadPolicy = 'public' | 'authenticated' | 'owner_only' | 'admin_only';
export type RlsWritePolicy = 'authenticated' | 'owner_only' | 'admin_only';

export interface TableRlsPolicy {
  enabled: boolean;
  readPolicy: RlsReadPolicy;
  writePolicy: RlsWritePolicy;
  ownerColumn: string;
}

export interface DbTable {
  name: string;
  createdAt: string;
  columns: TableColumn[];
  rows: Record<string, unknown>[];
  rls?: TableRlsPolicy;
}

export interface StorageBucket {
  name: string;
  publicRead: boolean;
  createdAt: string;
}

export interface StorageObject {
  id: string;
  bucket: string;
  key: string;
  mimeType: string;
  sizeBytes: number;
  uploadedAt: string;
  temporary?: boolean;
}

export interface EdgeFunction {
  id: string;
  slug: string;
  name: string;
  description: string;
  code: string;
  enabled: boolean;
  timeoutMs: number;
  updatedAt: string;
  invocations: number;
  lastRunAt: string | null;
}

export interface FunctionLog {
  id: string;
  functionSlug: string;
  status: number;
  durationMs: number;
  output: string;
  error?: string;
  createdAt: string;
}

export interface GatewayRoute {
  id: string;
  pathPrefix: string;
  method: 'ALL' | 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  targetType: 'function' | 'table' | 'upstream';
  targetValue: string;
  requireApiKey: boolean;
  rateLimitPerMin: number;
  enabled: boolean;
  createdAt: string;
}

export interface AnalyticsEvent {
  id: string;
  method: string;
  path: string;
  status: number;
  latencyMs: number;
  source: 'public_api' | 'admin' | 'mcp' | 'gateway' | 'function' | 'storage';
  createdAt: string;
}

export interface ApiToken {
  id: string;
  name: string;
  scope: ApiKeyScope;
  prefix: string;
  keyHash: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt?: string | null;
  usageCount?: number;
  lastRotatedAt?: string | null;
  note?: string;
  revoked: boolean;
}

export type McpMode = 'read_only' | 'read_propose' | 'full_authority';

export type McpProposalKind = 'function' | 'sql' | 'gateway_route' | 'storage_delete';

export type McpProposalStatus =
  | 'awaiting_response'
  | 'awaiting_commit'
  | 'committed'
  | 'rejected'
  | 'expired';

export interface McpProposal {
  id: string;
  title: string;
  kind: McpProposalKind;
  payload: {
    // function
    slug?: string;
    name?: string;
    description?: string;
    code?: string;
    // sql
    sql?: string;
    // gateway_route
    pathPrefix?: string;
    method?: 'ALL' | 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    targetType?: 'function' | 'table' | 'upstream';
    targetValue?: string;
    requireApiKey?: boolean;
    // storage_delete
    bucket?: string;
    key?: string;
  };
  status: McpProposalStatus;
  challengeCode: string;
  responseCode: string | null;
  commitCodeHash: string | null;
  createdAt: string;
  updatedAt: string;
  expiresAt?: string;
  reviewedAt?: string | null;
  failedResponseAttempts?: number;
  committedAt: string | null;
  appliedSummary?: string;
}

export interface McpConfig {
  enabled: boolean;
  mode: McpMode;
  endpointPath: string;
  publicBaseUrl?: string;
  requireToken: boolean;
  censored: boolean;
  allowedTools: {
    manage_auth: boolean;
    query_database: boolean;
    list_storage: boolean;
    invoke_function: boolean;
    manage_gateway: boolean;
    get_analytics: boolean;
    get_server_health: boolean;
    run_terminal: boolean;
    list_notifications: boolean;
    manage_retention: boolean;
  };
}

export interface TunnelStatus {
  status: 'stopped' | 'starting' | 'running' | 'error';
  url: string | null;
  startedAt: string | null;
  error: string | null;
  binarySource: 'system' | 'managed' | null;
}

export interface NotificationItem {
  id: string;
  category: 'system' | 'auth' | 'storage' | 'retention' | 'security';
  severity: 'info' | 'warning' | 'error';
  title: string;
  message: string;
  read: boolean;
  createdAt: string;
}

export interface WebhookRule {
  id: string;
  name: string;
  event: 'auth.signup' | 'storage.upload' | 'retention.run' | 'error.spike';
  targetUrl: string;
  enabled: boolean;
  lastTriggeredAt: string | null;
}

export interface RetentionPolicy {
  id: string;
  name: string;
  target: 'analytics_logs' | 'function_logs' | 'notifications' | 'storage_temp';
  cronExpression: string;
  maxAgeDays: number;
  enabled: boolean;
  lastRunAt: string | null;
  lastDeletedCount: number;
}

export interface TerminalSession {
  id: string;
  name: string;
  cwd: string;
  createdAt: string;
  history: Array<{
    id: string;
    command: string;
    output: string;
    exitCode: number;
    timestamp: string;
  }>;
}

export interface McpHandshakeEpoch {
  epochId: number;
  secret: string;
  rotatedAt: string;
  nextRotationAt: string;
  rotationCount: number;
}

export interface UpdateReleaseInfo {
  version: string;
  stage: string;
  releasedAt: string;
  title: string;
  summary: string;
  changes: string[];
  dataPreservation: string;
  sourceUrl?: string;
}

export interface UpdateHistoryEntry {
  id: string;
  timestamp: string;
  action: 'scan' | 'manual_update' | 'auto_update' | 'backup';
  fromVersion: string;
  toVersion: string;
  status: 'up_to_date' | 'update_available' | 'applied' | 'host_action_required' | 'failed';
  verifiedAsIs: boolean;
  backupPath?: string;
  message: string;
}

export interface UpdateConfig {
  mode: 'manual' | 'automatic';
  autoCheck: boolean;
  channel: 'stable' | 'beta';
  repoUrl: string;
  branch: string;
  lastCheckedAt: string | null;
  lastScanError: string | null;
  lastKnownLatest: UpdateReleaseInfo | null;
  lastAppliedVersion: string | null;
  history: UpdateHistoryEntry[];
}

export interface WjfState {
  version: number;
  sessionVersion?: number;
  revokedSessionIds?: string[];
  instanceName: string;
  postgresUrlConfigured: boolean;
  admin: AdminAccount | null;
  authPolicy: AuthPolicy;
  appUsers: AppUser[];
  tables: DbTable[];
  buckets: StorageBucket[];
  objects: StorageObject[];
  functions: EdgeFunction[];
  functionLogs: FunctionLog[];
  gatewayRoutes: GatewayRoute[];
  analytics: AnalyticsEvent[];
  apiTokens: ApiToken[];
  mcp: McpConfig;
  mcpHandshake?: McpHandshakeEpoch;
  mcpProposals: McpProposal[];
  notifications: NotificationItem[];
  webhooks: WebhookRule[];
  retentionPolicies: RetentionPolicy[];
  terminalSessions: TerminalSession[];
  updateConfig?: UpdateConfig;
}
