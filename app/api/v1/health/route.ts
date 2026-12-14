import { NextResponse } from 'next/server';
import { checkPostgresStatus, getState } from '@/lib/wjf/store';
import { WJF_RELEASE_STAGE, WJF_STUDIO_VERSION } from '@/lib/wjf/version';

export async function GET() {
  const state = getState();
  const postgres = await checkPostgresStatus();

  return NextResponse.json(
    {
      ok: true,
      status: 'healthy',
      service: 'WJ_Fikiyubir',
      version: WJF_STUDIO_VERSION,
      stage: WJF_RELEASE_STAGE,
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
