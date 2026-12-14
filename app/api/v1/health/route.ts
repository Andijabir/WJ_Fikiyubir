import { NextResponse } from 'next/server';
import { checkPostgresStatus, getState } from '@/lib/wjf/store';

export async function GET() {
  const state = getState();
  const postgres = await checkPostgresStatus();

  return NextResponse.json(
    {
      ok: true,
      status: 'healthy',
      service: 'WJ_Fikiyubir',
      configured: Boolean(state.admin),
      databaseMode: postgres.mode,
      postgresConnected: postgres.connected,
      mcpEnabled: state.mcp.enabled,
      timestamp: new Date().toISOString(),
    },
    {
      status: 200,
      headers: {
        'Cache-Control': 'no-store',
      },
    }
  );
}
