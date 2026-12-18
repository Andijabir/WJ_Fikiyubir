import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdmin } from '@/lib/wjf/auth';
import {
  getSafeHandshakeStatus,
  maybeRotateHandshakeEpoch,
} from '@/lib/wjf/mcp-handshake';
import {
  checkPostgresStatus,
  createDefaultUpdateConfig,
  getState,
  saveState,
} from '@/lib/wjf/store';
import { getTunnelStatus } from '@/lib/wjf/tunnel';
import { WJF_RELEASE_STAGE, WJF_STUDIO_VERSION } from '@/lib/wjf/version';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const admin = authenticateAdmin(req);
  if (!admin) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const state = getState();
  const handshakeSync = maybeRotateHandshakeEpoch(state);
  if (handshakeSync.changed) {
    saveState(state);
  }
  const postgres = await checkPostgresStatus();

  return NextResponse.json({
    instanceName: state.instanceName,
    postgres,
    admin: state.admin
      ? {
          email: state.admin.email,
          username: state.admin.username,
          createdAt: state.admin.createdAt,
          lastLoginAt: state.admin.lastLoginAt,
          mfaEnabled: Boolean(state.admin.mfa?.enabled),
          hasDeletionSeed: Boolean(state.admin.deletionSeedHash),
        }
      : { email: admin.email, username: 'admin', mfaEnabled: false, hasDeletionSeed: false },
    authPolicy: state.authPolicy,
    appUsers: state.appUsers.map((u) => ({
      id: u.id,
      email: u.email,
      name: u.name,
      role: u.role,
      status: u.status,
      emailVerified: u.emailVerified !== false,
      createdAt: u.createdAt,
      lastSignInAt: u.lastSignInAt,
    })),
    tables: state.tables,
    buckets: state.buckets,
    objects: state.objects,
    functions: state.functions,
    functionLogs: state.functionLogs,
    gatewayRoutes: state.gatewayRoutes,
    analytics: state.analytics,
    apiTokens: state.apiTokens.map((t) => ({
      id: t.id,
      name: t.name,
      scope: t.scope,
      prefix: t.prefix,
      createdAt: t.createdAt,
      lastUsedAt: t.lastUsedAt,
      expiresAt: t.expiresAt ?? null,
      usageCount: t.usageCount ?? 0,
      lastRotatedAt: t.lastRotatedAt ?? null,
      note: t.note ?? '',
      revoked: t.revoked,
    })),
    mcp: state.mcp,
    mcpHandshake: getSafeHandshakeStatus(state),
    tunnel: getTunnelStatus(),
    mcpProposals: state.mcpProposals.map((p) => ({
      id: p.id,
      title: p.title,
      kind: p.kind,
      payload: p.payload,
      status: p.status,
      challengeCode: p.challengeCode,
      responseCode: p.responseCode,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
      expiresAt: p.expiresAt ?? null,
      reviewedAt: p.reviewedAt ?? null,
      failedResponseAttempts: p.failedResponseAttempts ?? 0,
      committedAt: p.committedAt,
      appliedSummary: p.appliedSummary,
    })),
    notifications: state.notifications,
    webhooks: state.webhooks,
    retentionPolicies: state.retentionPolicies,
    terminalSessions: state.terminalSessions,
    updateConfig: state.updateConfig ?? createDefaultUpdateConfig(),
    wjfVersion: WJF_STUDIO_VERSION,
    releaseStage: WJF_RELEASE_STAGE,
  }, { headers: { 'Cache-Control': 'no-store' } });
}
