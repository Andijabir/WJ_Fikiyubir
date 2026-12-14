import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdmin } from '@/lib/wjf/auth';
import { sanitizeIdentifier } from '@/lib/wjf/crypto';
import { runEdgeFunction } from '@/lib/wjf/function-runner';
import { getState, saveState } from '@/lib/wjf/store';

export async function POST(req: NextRequest) {
  const admin = authenticateAdmin(req);
  if (!admin) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
  }
  const state = getState();

  if (body.action === 'save_function') {
    const slug = sanitizeIdentifier(String(body.slug ?? ''));
    if (!slug) {
      return NextResponse.json({ error: 'Invalid function slug' }, { status: 400 });
    }
    const name = String(body.name ?? slug).trim() || slug;
    const description = String(body.description ?? '').trim();
    const code = String(body.code ?? 'return { ok: true, input };');
    const timeoutMs = Math.max(200, Math.min(5000, Number(body.timeoutMs) || 1500));

    const existing = state.functions.find((f) => f.slug === slug);
    if (existing) {
      existing.name = name;
      existing.description = description;
      existing.code = code;
      existing.timeoutMs = timeoutMs;
      existing.updatedAt = new Date().toISOString();
    } else {
      state.functions.unshift({
        id: `fn_${crypto.randomBytes(5).toString('hex')}`,
        slug,
        name,
        description,
        code,
        enabled: true,
        timeoutMs,
        updatedAt: new Date().toISOString(),
        invocations: 0,
        lastRunAt: null,
      });
    }
    saveState(state);
    return NextResponse.json({ ok: true, slug });
  }

  if (body.action === 'toggle_function') {
    const fn = state.functions.find((f) => f.slug === body.slug);
    if (!fn) return NextResponse.json({ error: 'Function not found' }, { status: 404 });
    fn.enabled = !fn.enabled;
    saveState(state);
    return NextResponse.json({ ok: true, enabled: fn.enabled });
  }

  if (body.action === 'delete_function') {
    state.functions = state.functions.filter((f) => f.slug !== body.slug);
    saveState(state);
    return NextResponse.json({ ok: true });
  }

  if (body.action === 'invoke_function') {
    const result = await runEdgeFunction(String(body.slug ?? ''), body.input ?? {});
    return NextResponse.json(result, { status: result.status });
  }

  return NextResponse.json({ error: 'Unsupported function action' }, { status: 400 });
}
