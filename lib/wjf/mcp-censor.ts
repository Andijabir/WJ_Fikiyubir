import type { SqlResult } from './sql-engine';
import type {
  AnalyticsEvent,
  AppUser,
  AuthPolicy,
  NotificationItem,
  StorageBucket,
  StorageObject,
  WebhookRule,
} from './types';

export function scrubSensitiveStrings(input: string): string {
  return input
    // Always redact WJF API tokens
    .replace(/\bwjf_(?:pub|srv|mcp|stg)_[A-Za-z0-9_-]{8,}\b/g, '[CENSORED_API_TOKEN]')
    // Redact Bearer tokens / JWTs
    .replace(/\bBearer\s+[A-Za-z0-9._-]{12,}\b/gi, 'Bearer [CENSORED_TOKEN]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9._-]{8,}\b/g, '[CENSORED_JWT]')
    // Redact email addresses
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[CENSORED_EMAIL]');
}

export function validateCensoredSql(sql: string): { ok: true } | { ok: false; error: string } {
  const normalized = sql.trim().replace(/;+\s*$/, '');
  if (/^SHOW\s+TABLES$/i.test(normalized)) {
    return { ok: true };
  }
  if (!/^SELECT\b/i.test(normalized)) {
    return {
      ok: false,
      error: 'Censored MCP mode only permits SHOW TABLES or basic SELECT queries.',
    };
  }
  if (/\bWHERE\b/i.test(normalized)) {
    return {
      ok: false,
      error:
        'Censored MCP mode blocks WHERE filtering on SELECT queries to prevent brute-force value probing.',
    };
  }
  if (
    /\b(SUBSTR|SUBSTRING|LEFT|RIGHT|MID|REPLACE|CONCAT|ASCII|CHAR|HEX|ENCODE|LOWER|UPPER|TRIM|SPLIT)\s*\(/i.test(
      normalized
    )
  ) {
    return {
      ok: false,
      error: 'Censored MCP mode blocks SQL string/encoding functions to prevent data exfiltration.',
    };
  }
  return { ok: true };
}

function maskCellValue(colName: string, val: unknown): unknown {
  if (val === null || val === undefined) return null;
  if (typeof val === 'boolean' || typeof val === 'number') return val;
  if (typeof val === 'object') return '[CENSORED_JSON]';

  const str = String(val);
  const col = colName.toLowerCase();
  if (col.includes('email') || /@/.test(str)) return '[CENSORED_EMAIL]';
  if (col === 'id' || /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(str)) return '[CENSORED_UUID]';
  if (col.includes('url') || /^https?:\/\//i.test(str) || str.startsWith('/api/')) {
    return '[CENSORED_URL]';
  }
  if (col.includes('token') || col.includes('secret') || col.includes('key')) {
    return '[CENSORED_SECRET]';
  }
  return '[CENSORED_TEXT]';
}

export function censorSqlResult(result: SqlResult, sql: string): SqlResult {
  if (/^SHOW\s+TABLES$/i.test(sql.trim().replace(/;+\s*$/, ''))) {
    return result;
  }
  return {
    ...result,
    rows: result.rows.map((row) => {
      const masked: Record<string, unknown> = {};
      for (const col of result.columns) {
        masked[col] = maskCellValue(col, row[col]);
      }
      return masked;
    }),
    message: `${result.message} (values censored for AI)`,
  };
}

export function censorStorageData(
  buckets: StorageBucket[],
  objects: StorageObject[],
  censored: boolean
) {
  return {
    censored,
    buckets: buckets.map((b) => ({
      name: b.name,
      publicRead: b.publicRead,
      createdAt: b.createdAt,
    })),
    objects: objects.map((o, idx) => ({
      bucket: o.bucket,
      key: censored ? `censored_object_${idx + 1}` : o.key,
      mimeType: o.mimeType,
      sizeBytes: o.sizeBytes,
      url: censored
        ? `/api/v1/storage/files/${o.bucket}/[CENSORED]`
        : `/api/v1/storage/files/${o.bucket}/${o.key}`,
    })),
  };
}

export function censorAuthData(
  appUsers: AppUser[],
  authPolicy: AuthPolicy,
  censored: boolean
) {
  return {
    censored,
    authPolicy,
    userCount: appUsers.length,
    users: appUsers.map((u, idx) => ({
      id: censored ? `user_${idx + 1}` : u.id,
      email: censored ? `user_${idx + 1}@censored.local` : u.email,
      name: censored ? `User ${idx + 1}` : u.name,
      role: u.role,
      status: u.status,
      createdAt: u.createdAt,
    })),
  };
}

export function censorAnalyticsData(events: AnalyticsEvent[], censored: boolean) {
  const byStatus: Record<string, number> = {};
  const bySource: Record<string, number> = {};
  let totalLatency = 0;
  for (const ev of events) {
    const bucket = `${Math.floor(ev.status / 100)}xx`;
    byStatus[bucket] = (byStatus[bucket] ?? 0) + 1;
    bySource[ev.source] = (bySource[ev.source] ?? 0) + 1;
    totalLatency += ev.latencyMs;
  }

  return {
    censored,
    totalEvents: events.length,
    avgLatencyMs: events.length > 0 ? Math.round(totalLatency / events.length) : 0,
    byStatus,
    bySource,
    recentEvents: events.slice(0, 20).map((ev) => ({
      method: ev.method,
      path: censored ? ev.path.replace(/(\/files\/[^/]+\/).+$/, '$1[CENSORED]') : ev.path,
      status: ev.status,
      latencyMs: ev.latencyMs,
      source: ev.source,
      createdAt: ev.createdAt,
    })),
  };
}

export function censorNotificationsData(
  items: NotificationItem[],
  webhooks: WebhookRule[],
  censored: boolean
) {
  return {
    censored,
    unreadCount: items.filter((n) => !n.read).length,
    notifications: items.slice(0, 25).map((n) => ({
      id: n.id,
      category: n.category,
      severity: n.severity,
      title: censored ? '[CENSORED_ALERT_TITLE]' : scrubSensitiveStrings(n.title),
      message: censored ? '[CENSORED_ALERT_BODY]' : scrubSensitiveStrings(n.message),
      read: n.read,
      createdAt: n.createdAt,
    })),
    webhooks: webhooks.map((w, idx) => ({
      id: w.id,
      name: censored ? `webhook_${idx + 1}` : w.name,
      event: w.event,
      targetUrl: censored ? '[CENSORED_WEBHOOK_URL]' : w.targetUrl,
      enabled: w.enabled,
    })),
  };
}

export function censorTextOutput(text: string, censored: boolean): string {
  const tokenScrubbed = scrubSensitiveStrings(text);
  if (!censored) return tokenScrubbed;
  return tokenScrubbed
    .replace(/https?:\/\/[^\s"']+/gi, '[CENSORED_URL]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[CENSORED_IP]');
}
