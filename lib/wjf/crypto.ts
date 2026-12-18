import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { ApiKeyScope } from './types';

const globalForSecret = globalThis as unknown as {
  __wjfFallbackSecret?: Buffer;
  __wjfFallbackSecretFile?: string;
  __wjfFallbackSecretMtimeMs?: number;
};

function getSessionSecretFilePath(): string {
  const configured = process.env.WJF_DATA_DIR?.trim();
  const baseDir = configured ? path.resolve(configured) : path.join(process.cwd(), '.wjf-data');
  return path.join(baseDir, '.wjf-session.secret');
}

export function getSessionSecret(): Buffer {
  const envSecret = process.env.WJF_SESSION_SECRET;
  if (envSecret && envSecret.trim().length >= 16) {
    return Buffer.from(envSecret.trim(), 'utf8');
  }

  const secretFile = getSessionSecretFilePath();
  if (
    globalForSecret.__wjfFallbackSecret &&
    globalForSecret.__wjfFallbackSecretFile === secretFile &&
    fs.existsSync(secretFile)
  ) {
    try {
      const mtimeMs = fs.statSync(secretFile).mtimeMs;
      if (globalForSecret.__wjfFallbackSecretMtimeMs === mtimeMs) {
        return globalForSecret.__wjfFallbackSecret;
      }
    } catch {
      // Reload from disk if stat fails
    }
  }

  try {
    if (fs.existsSync(secretFile)) {
      const hex = fs.readFileSync(secretFile, 'utf8').trim();
      if (/^[a-f0-9]{64,}$/i.test(hex)) {
        globalForSecret.__wjfFallbackSecret = Buffer.from(hex, 'hex');
        globalForSecret.__wjfFallbackSecretFile = secretFile;
        try {
          globalForSecret.__wjfFallbackSecretMtimeMs = fs.statSync(secretFile).mtimeMs;
        } catch {
          globalForSecret.__wjfFallbackSecretMtimeMs = Date.now();
        }
        return globalForSecret.__wjfFallbackSecret;
      }
    }
  } catch {
    // Fall through to generate a fresh secret
  }

  const fresh = crypto.randomBytes(32);
  globalForSecret.__wjfFallbackSecret = fresh;
  globalForSecret.__wjfFallbackSecretFile = secretFile;
  try {
    fs.mkdirSync(path.dirname(secretFile), { recursive: true });
    fs.writeFileSync(secretFile, fresh.toString('hex'), { mode: 0o600 });
    globalForSecret.__wjfFallbackSecretMtimeMs = fs.statSync(secretFile).mtimeMs;
  } catch {
    globalForSecret.__wjfFallbackSecretMtimeMs = undefined;
  }
  return fresh;
}

export function resetSessionSecret(): void {
  globalForSecret.__wjfFallbackSecret = undefined;
  globalForSecret.__wjfFallbackSecretFile = undefined;
  globalForSecret.__wjfFallbackSecretMtimeMs = undefined;
  const secretFile = getSessionSecretFilePath();
  try {
    if (fs.existsSync(secretFile)) {
      fs.rmSync(secretFile, { force: true });
    }
  } catch {
    // Ignore cleanup errors
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  try {
    const keyBuf = Buffer.from(keyHex, 'hex');
    const derivedBuf = crypto.scryptSync(password, salt, 64);
    if (keyBuf.length !== derivedBuf.length) return false;
    return crypto.timingSafeEqual(keyBuf, derivedBuf);
  } catch {
    return false;
  }
}

export interface SessionPayload {
  sub: string;
  email: string;
  role: 'wjf_admin' | 'app_user';
  exp: number;
  jti?: string;
  sv?: number;
}

export function signToken(
  payload: Omit<SessionPayload, 'exp'>,
  ttlSeconds = 60 * 60 * 24
): string {
  const fullPayload: SessionPayload = {
    ...payload,
    jti: payload.jti ?? crypto.randomBytes(12).toString('hex'),
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(fullPayload)).toString('base64url');
  const signature = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${signature}`;
}

export function verifyToken(token: string): SessionPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed || typeof parsed.exp !== 'number') return null;
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function hashApiKey(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function generateApiKey(scope: ApiKeyScope): {
  rawToken: string;
  prefix: string;
  keyHash: string;
} {
  const scopeTag =
    scope === 'public_anon'
      ? 'pub'
      : scope === 'service_role'
      ? 'srv'
      : scope === 'mcp_agent'
      ? 'mcp'
      : 'stg';
  const randomPart = crypto.randomBytes(24).toString('base64url');
  const rawToken = `wjf_${scopeTag}_${randomPart}`;
  const prefix = rawToken.slice(0, 14);
  const keyHash = hashApiKey(rawToken);
  return { rawToken, prefix, keyHash };
}

export function sanitizeIdentifier(input: string): string | null {
  const trimmed = input.trim();
  if (!/^[a-zA-Z_][a-zA-Z0-9_-]{0,62}$/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function resolveSafePath(baseDir: string, ...segments: string[]): string | null {
  const resolvedBase = path.resolve(baseDir);
  for (const seg of segments) {
    if (!seg || seg.includes('\0') || seg.includes('..')) {
      return null;
    }
  }
  const target = path.resolve(resolvedBase, ...segments);
  if (!target.startsWith(resolvedBase + path.sep)) {
    return null;
  }
  return target;
}

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && c === 0) return true;
  if (a === 192 && b === 0 && c === 2) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

export function isBlockedIp(rawIp: string): boolean {
  const ip = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  const family = net.isIP(ip);
  if (family === 4) {
    return isBlockedIpv4(ip);
  }
  if (family !== 6) {
    return true;
  }

  if (ip === '::' || ip === '::1' || ip === '0:0:0:0:0:0:0:0' || ip === '0:0:0:0:0:0:0:1') {
    return true;
  }

  // Dotted IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:169.254.169.254)
  const v4Dotted = ip.match(/^(?:::ffff:|0:0:0:0:0:ffff:)(\d+\.\d+\.\d+\.\d+)$/);
  if (v4Dotted) {
    return isBlockedIpv4(v4Dotted[1]);
  }

  // Normalized hex IPv4-mapped IPv6 (e.g. ::ffff:7f00:1 or ::ffff:a9fe:a9fe)
  const v4Hex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (v4Hex) {
    const hi = parseInt(v4Hex[1], 16);
    const lo = parseInt(v4Hex[2], 16);
    const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    return isBlockedIpv4(v4);
  }

  // Unique local IPv6 (fc00::/7), link-local (fe80::/10), multicast (ff00::/8)
  const firstWordHex = ip.split(':')[0] || '0';
  const firstWord = parseInt(firstWordHex, 16);
  if (!Number.isNaN(firstWord)) {
    if ((firstWord & 0xfe00) === 0xfc00) return true;
    if ((firstWord & 0xffc0) === 0xfe80) return true;
    if ((firstWord & 0xff00) === 0xff00) return true;
  }
  return false;
}

export function isSafeExternalUrl(rawUrl: string): { ok: boolean; reason?: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'Invalid URL format' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, reason: 'Only http:// and https:// schemes are allowed' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'Embedded URL credentials are not allowed' };
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host === 'metadata' ||
    host === 'metadata.google.internal' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return { ok: false, reason: 'Loopback, metadata, and local network hosts are blocked' };
  }

  if (net.isIP(host) && isBlockedIp(host)) {
    return { ok: false, reason: 'Private, loopback, and link-local IP ranges are blocked' };
  }

  return { ok: true };
}
