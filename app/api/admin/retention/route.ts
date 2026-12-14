import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdmin } from '@/lib/wjf/auth';
import { applyRetentionPolicy } from '@/lib/wjf/retention';
import { addNotification, deleteStorageFile, getState, saveState } from '@/lib/wjf/store';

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

  if (body.action === 'create_policy') {
    const name = String(body.name ?? '').trim();
    const cronExpression = String(body.cronExpression ?? '0 2 * * *').trim() || '0 2 * * *';
    const maxAgeDays = Math.max(0, Math.min(3650, Number(body.maxAgeDays) || 30));
    const rawTarget = String(body.target ?? 'analytics_logs');
    const target: 'analytics_logs' | 'function_logs' | 'notifications' | 'storage_temp' =
      rawTarget === 'analytics_logs' ||
      rawTarget === 'function_logs' ||
      rawTarget === 'notifications' ||
      rawTarget === 'storage_temp'
        ? rawTarget
        : 'analytics_logs';

    if (!name) {
      return NextResponse.json({ error: 'Policy name is required' }, { status: 400 });
    }

    state.retentionPolicies.unshift({
      id: `ret_${crypto.randomBytes(5).toString('hex')}`,
      name,
      target,
      cronExpression,
      maxAgeDays,
      enabled: true,
      lastRunAt: null,
      lastDeletedCount: 0,
    });
    saveState(state);
    return NextResponse.json({ ok: true });
  }

  if (body.action === 'toggle_policy') {
    const policy = state.retentionPolicies.find((p) => p.id === body.policyId);
    if (!policy) return NextResponse.json({ error: 'Policy not found' }, { status: 404 });
    policy.enabled = !policy.enabled;
    saveState(state);
    return NextResponse.json({ ok: true });
  }

  if (body.action === 'run_now') {
    try {
      const summary = applyRetentionPolicy(state, String(body.policyId ?? ''));
      for (const item of summary.removedStorageKeys) {
        deleteStorageFile(item.bucket, item.key);
      }
      saveState(state);
      addNotification({
        category: 'retention',
        severity: 'info',
        title: 'Retention Cron Executed',
        message: `Policy "${summary.policyId}" purged ${summary.deletedCount} expired record(s).`,
      });
      return NextResponse.json({ ok: true, summary });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : 'Retention execution failed' },
        { status: 400 }
      );
    }
  }

  if (body.action === 'delete_policy') {
    state.retentionPolicies = state.retentionPolicies.filter((p) => p.id !== body.policyId);
    saveState(state);
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: 'Unsupported retention action' }, { status: 400 });
}
