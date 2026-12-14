import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdmin } from '@/lib/wjf/auth';
import { exportToPostgresSql } from '@/lib/wjf/sql-engine';
import { getState } from '@/lib/wjf/store';

export async function GET(req: NextRequest) {
  const admin = authenticateAdmin(req);
  if (!admin) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const format = req.nextUrl.searchParams.get('format') === 'sql' ? 'sql' : 'json';
  const state = getState();

  if (format === 'sql') {
    const sql = exportToPostgresSql(state);
    return new NextResponse(sql, {
      status: 200,
      headers: {
        'Content-Type': 'application/sql; charset=utf-8',
        'Content-Disposition': 'attachment; filename="wjf-export.sql"',
      },
    });
  }

  const safeDump = {
    exportedAt: new Date().toISOString(),
    instanceName: state.instanceName,
    tables: state.tables,
    buckets: state.buckets,
    objects: state.objects,
    functions: state.functions,
    gatewayRoutes: state.gatewayRoutes,
    retentionPolicies: state.retentionPolicies,
    authPolicy: state.authPolicy,
    appUsers: state.appUsers.map((u) => ({
      id: u.id,
      email: u.email,
      name: u.name,
      role: u.role,
      status: u.status,
      createdAt: u.createdAt,
    })),
  };

  return new NextResponse(JSON.stringify(safeDump, null, 2), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="wjf-portable-export.json"',
    },
  });
}
