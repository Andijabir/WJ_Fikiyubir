import { NextRequest, NextResponse } from 'next/server';
import { buildWjfMcpDocsMarkdown, getWjfMcpDocSections, type McpDocsTopic } from '@/lib/wjf/mcp-docs';
import { getState } from '@/lib/wjf/store';

function docsCorsHeaders(): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-wjf-key, Accept',
  };
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: docsCorsHeaders() });
}

export async function GET(req: NextRequest) {
  const state = getState();
  const baseUrl = state.mcp.publicBaseUrl || req.nextUrl.origin;
  const topicParam = (req.nextUrl.searchParams.get('topic') || 'all').toLowerCase();
  const allowedTopics: McpDocsTopic[] = ['all', 'modes', 'payloads', 'handler', 'storage', 'ui'];
  const topic: McpDocsTopic = allowedTopics.includes(topicParam as McpDocsTopic)
    ? (topicParam as McpDocsTopic)
    : 'all';

  const format = (req.nextUrl.searchParams.get('format') || '').toLowerCase();
  const accept = (req.headers.get('accept') || '').toLowerCase();
  const wantsJson = format === 'json' || (accept.includes('application/json') && !accept.includes('text/markdown'));

  if (wantsJson) {
    return NextResponse.json(
      {
        name: 'WJ_Fikiyubir MCP Documentation',
        endpoint: `${baseUrl}/api/v1/mcp`,
        docsUrl: `${baseUrl}/api/v1/mcp/docs`,
        mode: state.mcp.mode,
        censored: state.mcp.censored,
        sections: getWjfMcpDocSections(baseUrl),
        markdown: buildWjfMcpDocsMarkdown(baseUrl, topic),
      },
      { headers: docsCorsHeaders() }
    );
  }

  return new NextResponse(buildWjfMcpDocsMarkdown(baseUrl, topic), {
    status: 200,
    headers: {
      ...docsCorsHeaders(),
      'Content-Type': 'text/markdown; charset=utf-8',
      'Cache-Control': 'no-cache',
    },
  });
}
