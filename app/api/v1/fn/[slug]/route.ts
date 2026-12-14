import { NextRequest, NextResponse } from 'next/server';
import { authenticateApiKey } from '@/lib/wjf/auth';
import { runEdgeFunction } from '@/lib/wjf/function-runner';
import { checkRateLimit, getClientIp } from '@/lib/wjf/rate-limit';

function checkFnLimit(req: NextRequest) {
  const rl = checkRateLimit(`v1:fn:${getClientIp(req)}`, 120, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'Function invocation rate limit exceeded' },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } }
    );
  }
  return null;
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  const limited = checkFnLimit(req);
  if (limited) return limited;

  const auth = authenticateApiKey(req, ['public_anon']);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }
  const { slug } = await context.params;
  const queryInput = Object.fromEntries(req.nextUrl.searchParams.entries());
  const out = await runEdgeFunction(slug, queryInput);
  return NextResponse.json(out, { status: out.status });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  const limited = checkFnLimit(req);
  if (limited) return limited;

  const auth = authenticateApiKey(req, ['public_anon']);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }
  const { slug } = await context.params;
  const body = await req.json().catch(() => ({}));
  const out = await runEdgeFunction(slug, body);
  return NextResponse.json(out, { status: out.status });
}
