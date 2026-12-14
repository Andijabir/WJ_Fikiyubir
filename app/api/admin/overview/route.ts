import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdmin } from '@/lib/wjf/auth';
import { checkPostgresStatus, getState } from '@/lib/wjf/store';
import { getTunnelStatus } from '@/lib/wjf/tunnel';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const admin = authenticateAdmin(req);
  if (!admin) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const state = getState();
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
      revoked: t.revoked,
    })),
    mcp: state.mcp,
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
      committedAt: p.committedAt,
      appliedSummary: p.appliedSummary,
    })),
    notifications: state.notifications,
    webhooks: state.webhooks,
    retentionPolicies: state.retentionPolicies,
    terminalSessions: state.terminalSessions,
  }, { headers: { 'Cache-Control': 'no-store' } });
}
