export function normalizePublicBaseUrl(
  raw: string | null | undefined
): { ok: true; url?: string } | { ok: false; error: string } {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return { ok: true, url: undefined };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Public URL must be a valid http:// or https:// URL' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Public URL must use http:// or https://' };
  }

  if (parsed.search || parsed.hash) {
    return { ok: false, error: 'Public URL must not include query parameters or hash fragments' };
  }

  const cleanPath = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
  return { ok: true, url: `${parsed.origin}${cleanPath}` };
}

export function isAiStudioPreviewOrigin(origin: string): boolean {
  if (!origin) return false;
  try {
    const host = new URL(origin).hostname.toLowerCase();
    return /^ais-(dev|pre)-.+\.run\.app$/.test(host) || host.endsWith('.aistudio.google.com');
  } catch {
    return false;
  }
}

export function isLocalhostOrigin(origin: string): boolean {
  if (!origin) return false;
  try {
    const host = new URL(origin).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1';
  } catch {
    return false;
  }
}

export function wantsSseStreamOnGet(acceptHeader: string | null): boolean {
  if (!acceptHeader) return false;
  return acceptHeader.toLowerCase().includes('text/event-stream');
}

export function wantsSseOnlyOnPost(acceptHeader: string | null, forceSse = false): boolean {
  if (forceSse) return true;
  if (!acceptHeader) return false;
  const lower = acceptHeader.toLowerCase();
  return lower.includes('text/event-stream') && !lower.includes('application/json');
}

export function formatSseEvent(event: string, data: unknown): string {
  const serialized = typeof data === 'string' ? data : JSON.stringify(data);
  return `event: ${event}\ndata: ${serialized}\n\n`;
}

export function resolveMcpSessionId(headerValue: string | null): string {
  const trimmed = (headerValue ?? '').trim();
  if (trimmed && /^[a-zA-Z0-9._-]{6,96}$/.test(trimmed)) {
    return trimmed;
  }
  const randomSuffix =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 20)
      : Math.random().toString(36).slice(2, 14);
  return `wjf_mcp_${randomSuffix}`;
}
