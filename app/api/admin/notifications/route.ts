import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdmin } from '@/lib/wjf/auth';
import { isSafeExternalUrl } from '@/lib/wjf/crypto';
import { resolveAndValidateExternalUrl, safeExternalFetch } from '@/lib/wjf/ssrf';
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

  if (body.action === 'mark_all_read') {
    for (const n of state.notifications) {
      n.read = true;
    }
    saveState(state);
    return NextResponse.json({ ok: true });
  }

  if (body.action === 'create_webhook') {
    const name = String(body.name ?? '').trim();
    const targetUrl = String(body.targetUrl ?? '').trim();
    if (!name) return NextResponse.json({ error: 'Webhook name is required' }, { status: 400 });

    const urlCheck = isSafeExternalUrl(targetUrl);
    if (!urlCheck.ok) {
      return NextResponse.json({ error: urlCheck.reason }, { status: 400 });
    }
    try {
      await resolveAndValidateExternalUrl(targetUrl);
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : 'Unsafe webhook target URL' },
        { status: 400 }
      );
    }

    const rawEvent = String(body.event ?? 'error.spike');
    const event: 'auth.signup' | 'storage.upload' | 'retention.run' | 'error.spike' =
      rawEvent === 'auth.signup' ||
      rawEvent === 'storage.upload' ||
      rawEvent === 'retention.run' ||
      rawEvent === 'error.spike'
        ? rawEvent
        : 'error.spike';

    state.webhooks.unshift({
      id: `wh_${crypto.randomBytes(5).toString('hex')}`,
      name,
      event,
      targetUrl,
      enabled: true,
      lastTriggeredAt: null,
    });
    saveState(state);
    return NextResponse.json({ ok: true });
  }

  if (body.action === 'toggle_webhook') {
    const wh = state.webhooks.find((w) => w.id === body.webhookId);
    if (!wh) return NextResponse.json({ error: 'Webhook not found' }, { status: 404 });
    wh.enabled = !wh.enabled;
    saveState(state);
    return NextResponse.json({ ok: true });
  }

  if (body.action === 'delete_webhook') {
    state.webhooks = state.webhooks.filter((w) => w.id !== body.webhookId);
    saveState(state);
    return NextResponse.json({ ok: true });
  }

  if (body.action === 'test_webhook') {
    const wh = state.webhooks.find((w) => w.id === body.webhookId);
    if (!wh) return NextResponse.json({ error: 'Webhook not found' }, { status: 404 });
    const urlCheck = isSafeExternalUrl(wh.targetUrl);
    if (!urlCheck.ok) {
      return NextResponse.json({ error: urlCheck.reason }, { status: 400 });
    }

    try {
      const res = await safeExternalFetch(wh.targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: 'WJ_Fikiyubir',
          event: wh.event,
          test: true,
          timestamp: new Date().toISOString(),
        }),
        timeoutMs: 4000,
      });
      wh.lastTriggeredAt = new Date().toISOString();
      saveState(state);
      return NextResponse.json({ ok: true, remoteStatus: res.status });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : 'Webhook delivery failed' },
        { status: 502 }
      );
    }
  }

  return NextResponse.json({ error: 'Unsupported notification action' }, { status: 400 });
}
