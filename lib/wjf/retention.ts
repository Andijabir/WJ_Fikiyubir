import type { RetentionPolicy, WjfState } from './types';

export interface RetentionExecutionSummary {
  policyId: string;
  target: RetentionPolicy['target'];
  deletedCount: number;
  executedAt: string;
  removedStorageKeys: Array<{ bucket: string; key: string }>;
}

export function isRecordExpired(isoTimestamp: string, maxAgeDays: number, nowMs = Date.now()): boolean {
  const ts = Date.parse(isoTimestamp);
  if (Number.isNaN(ts)) return false;
  const maxAgeMs = Math.max(0, maxAgeDays) * 24 * 60 * 60 * 1000;
  return nowMs - ts >= maxAgeMs;
}

export function applyRetentionPolicy(
  state: WjfState,
  policyId: string,
  nowMs = Date.now()
): RetentionExecutionSummary {
  const policy = state.retentionPolicies.find((p) => p.id === policyId);
  if (!policy) {
    throw new Error(`Retention policy "${policyId}" not found`);
  }

  let deletedCount = 0;
  const removedStorageKeys: Array<{ bucket: string; key: string }> = [];

  if (policy.target === 'analytics_logs') {
    const before = state.analytics.length;
    state.analytics = state.analytics.filter(
      (ev) => !isRecordExpired(ev.createdAt, policy.maxAgeDays, nowMs)
    );
    deletedCount = before - state.analytics.length;
  } else if (policy.target === 'function_logs') {
    const before = state.functionLogs.length;
    state.functionLogs = state.functionLogs.filter(
      (log) => !isRecordExpired(log.createdAt, policy.maxAgeDays, nowMs)
    );
    deletedCount = before - state.functionLogs.length;
  } else if (policy.target === 'notifications') {
    const before = state.notifications.length;
    state.notifications = state.notifications.filter(
      (n) => !n.read || !isRecordExpired(n.createdAt, policy.maxAgeDays, nowMs)
    );
    deletedCount = before - state.notifications.length;
  } else if (policy.target === 'storage_temp') {
    const kept = [];
    for (const obj of state.objects) {
      if (obj.temporary && isRecordExpired(obj.uploadedAt, policy.maxAgeDays, nowMs)) {
        deletedCount += 1;
        removedStorageKeys.push({ bucket: obj.bucket, key: obj.key });
      } else {
        kept.push(obj);
      }
    }
    state.objects = kept;
  }

  const executedAt = new Date(nowMs).toISOString();
  policy.lastRunAt = executedAt;
  policy.lastDeletedCount = deletedCount;

  return {
    policyId: policy.id,
    target: policy.target,
    deletedCount,
    executedAt,
    removedStorageKeys,
  };
}
