import type {
  AnalyticsEvent,
  ApiKeyScope,
  AuthPolicy,
  ColumnType,
  DbTable,
  EdgeFunction,
  FunctionLog,
  GatewayRoute,
  McpConfig,
  McpMode,
  McpProposal,
  McpProposalKind,
  McpProposalStatus,
  NotificationItem,
  RetentionPolicy,
  StorageBucket,
  StorageObject,
  TerminalSession,
  TunnelStatus,
  UpdateConfig,
  UpdateHistoryEntry,
  UpdateReleaseInfo,
  WebhookRule,
} from '@/lib/wjf/types';

export type NavSectionId =
  | 'overview'
  | 'auth'
  | 'database'
  | 'storage'
  | 'functions'
  | 'gateway'
  | 'mcp'
  | 'payments'
  | 'analytics'
  | 'server'
  | 'terminal'
  | 'tokens'
  | 'notifications'
  | 'retention'
  | 'updates'
  | 'security';

export interface SafeAppUser {
  id: string;
  email: string;
  name: string;
  role: 'user' | 'moderator' | 'admin';
  status: 'active' | 'disabled';
  emailVerified?: boolean;
  createdAt: string;
  lastSignInAt: string | null;
}

export interface SafeApiToken {
  id: string;
  name: string;
  scope: ApiKeyScope;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  usageCount: number;
  lastRotatedAt: string | null;
  note: string;
  revoked: boolean;
}

export interface PostgresHealth {
  mode: 'postgresql' | 'embedded';
  connected: boolean;
  version?: string;
  error?: string;
}

export interface OverviewData {
  instanceName: string;
  postgres: PostgresHealth;
  admin: {
    email: string;
    username: string;
    mfaEnabled?: boolean;
    hasDeletionSeed?: boolean;
    createdAt?: string;
    lastLoginAt?: string;
  };
  authPolicy: AuthPolicy;
  appUsers: SafeAppUser[];
  tables: DbTable[];
  buckets: StorageBucket[];
  objects: StorageObject[];
  functions: EdgeFunction[];
  functionLogs: FunctionLog[];
  gatewayRoutes: GatewayRoute[];
  analytics: AnalyticsEvent[];
  apiTokens: SafeApiToken[];
  mcp: McpConfig;
  mcpHandshake?: SafeMcpHandshakeStatus;
  tunnel: TunnelStatus;
  mcpProposals: SafeMcpProposal[];
  notifications: NotificationItem[];
  webhooks: WebhookRule[];
  retentionPolicies: RetentionPolicy[];
  terminalSessions: TerminalSession[];
  updateConfig?: UpdateConfig;
  wjfVersion?: string;
  releaseStage?: string;
}

export type { UpdateConfig, UpdateHistoryEntry, UpdateReleaseInfo };

export interface SafeMcpHandshakeStatus {
  epochId: number;
  rotatedAt: string;
  nextRotationAt: string;
  rotationIntervalHours: number;
  activePayloadCount: number;
  rotationDeferred: boolean;
}

export interface SafeMcpProposal {
  id: string;
  title: string;
  kind: McpProposalKind;
  payload: McpProposal['payload'];
  status: McpProposalStatus;
  challengeCode: string;
  responseCode: string | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string | null;
  reviewedAt: string | null;
  failedResponseAttempts: number;
  committedAt: string | null;
  appliedSummary?: string;
}

export type { McpMode };

export interface SystemMetrics {
  hostname: string;
  wjfVersion?: string;
  releaseStage?: string;
  platform: string;
  nodeVersion: string;
  systemUptimeSec: number;
  processUptimeSec: number;
  cpuCount: number;
  cpuModel: string;
  loadAvg: number[];
  memory: {
    totalBytes: number;
    usedBytes: number;
    freeBytes: number;
    usedPercent: number;
    processRssBytes: number;
    processHeapUsedBytes: number;
  };
  disk: {
    dataDir: string;
    wjfUsedBytes: number;
    totalBytes: number;
    freeBytes: number;
    usedPercent: number;
  };
  postgres: PostgresHealth;
  timestamp: string;
}

export type { ColumnType };
