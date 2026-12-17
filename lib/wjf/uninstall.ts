import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getSessionSecret, resetSessionSecret, verifyPassword } from './crypto';
import { clearAllRateLimits } from './rate-limit';
import { exportToPostgresSql } from './sql-engine';
import {
  getBackupStateFilePath,
  getDataDir,
  getStateFilePath,
  readStorageFile,
  resetInMemoryState,
} from './store';
import { stopCloudflaredTunnelSync } from './tunnel';
import type { WjfState } from './types';
import { createZipArchive, type ZipEntryInput } from './zip';

const SEED_WORDS = [
  'anchor', 'apricot', 'atlas', 'aurora', 'badge', 'bamboo', 'beacon', 'birch',
  'bison', 'blossom', 'boulder', 'breeze', 'bridge', 'bronze', 'canyon', 'canvas',
  'cedar', 'chalice', 'cipher', 'citadel', 'clover', 'cobalt', 'compass', 'copper',
  'coral', 'cosmos', 'crater', 'crest', 'crimson', 'crystal', 'cypress', 'dagger',
  'dawn', 'delta', 'desert', 'diamond', 'dolphin', 'dragon', 'drift', 'dune',
  'eagle', 'echo', 'eclipse', 'emerald', 'ember', 'enigma', 'falcon', 'feather',
  'fern', 'flint', 'forest', 'forge', 'fossil', 'frost', 'galaxy', 'garnet',
  'geyser', 'glacier', 'granite', 'gravel', 'harbor', 'harvest', 'haven', 'hawk',
  'hazel', 'horizon', 'indigo', 'iris', 'island', 'ivory', 'jade', 'jasper',
  'juniper', 'kestrel', 'lagoon', 'lantern', 'lapis', 'laurel', 'legend', 'lichen',
  'lilac', 'linden', 'lotus', 'lunar', 'lynx', 'magnet', 'maple', 'marble',
  'meadow', 'meteor', 'mirage', 'monarch', 'monolith', 'mosaic', 'moss', 'nebula',
  'nectar', 'nickel', 'nimbus', 'north', 'obsidian', 'ocean', 'olive', 'omega',
  'onyx', 'opal', 'orbit', 'orchid', 'osprey', 'otter', 'panther', 'pebble',
  'pelican', 'pendulum', 'pepper', 'phoenix', 'pine', 'planet', 'platinum', 'plume',
  'polar', 'prairie', 'prism', 'pulse', 'quartz', 'quiver', 'raven', 'redwood',
];

function getUninstallSecret(): Buffer {
  return getSessionSecret();
}

export function generateDeletionSeed(): string {
  const words: string[] = [];
  for (let i = 0; i < 8; i += 1) {
    words.push(SEED_WORDS[crypto.randomInt(0, SEED_WORDS.length)]);
  }
  return words.join(' ');
}

export function normalizeDeletionSeed(raw: string): string | null {
  const words = raw
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length !== 8) return null;
  if (words.some((w) => !/^[a-z]{2,20}$/.test(w))) return null;
  return words.join(' ');
}

export function verifyDeletionSeed(raw: string, storedHash: string): boolean {
  const normalized = normalizeDeletionSeed(raw);
  if (!normalized || !storedHash) return false;
  return verifyPassword(normalized, storedHash);
}

export interface UninstallTokenPayload {
  sub: string;
  step: 1 | 2;
  exp: number;
}

export function signUninstallToken(step: 1 | 2, adminEmail: string, ttlSeconds = 600): string {
  const payload: UninstallTokenPayload = {
    sub: adminEmail,
    step,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getUninstallSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyUninstallToken(token: string): UninstallTokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;
  const expected = crypto
    .createHmac('sha256', getUninstallSecret())
    .update(encoded)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as UninstallTokenPayload;
    if (!parsed || (parsed.step !== 1 && parsed.step !== 2)) return null;
    if (typeof parsed.exp !== 'number' || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function getServerBackupDir(): string {
  const configured = process.env.WJF_BACKUP_DIR?.trim();
  if (configured) return path.resolve(configured);
  const siblingDir = path.join(path.dirname(getDataDir()), '.wjf-backups');
  try {
    fs.mkdirSync(siblingDir, { recursive: true });
    return siblingDir;
  } catch {
    return path.join(os.tmpdir(), 'wjf-backups');
  }
}

export function buildFullBackupArchive(
  state: WjfState,
  options: { prefix?: string; includeRawDisasterState?: boolean } = {}
): {
  buffer: Buffer;
  fileName: string;
  serverDir: string;
  serverFilePath: string;
} {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const prefix = (options.prefix || 'wjf-full-backup').replace(/[^a-zA-Z0-9._-]/g, '-');
  const fileName = `${prefix}-${timestamp}.zip`;
  const entries: ZipEntryInput[] = [];

  const portableState = {
    exportedAt: new Date().toISOString(),
    instanceName: state.instanceName,
    authPolicy: state.authPolicy,
    appUsers: state.appUsers.map((u) => ({
      id: u.id,
      email: u.email,
      name: u.name,
      role: u.role,
      status: u.status,
      createdAt: u.createdAt,
      lastSignInAt: u.lastSignInAt,
    })),
    tables: state.tables,
    buckets: state.buckets,
    objects: state.objects,
    functions: state.functions,
    gatewayRoutes: state.gatewayRoutes,
    retentionPolicies: state.retentionPolicies,
    webhooks: state.webhooks,
  };

  const manifest = {
    instanceName: state.instanceName,
    exportedAt: portableState.exportedAt,
    tableCount: state.tables.length,
    objectCount: state.objects.length,
    functionCount: state.functions.length,
    routeCount: state.gatewayRoutes.length,
    userCount: state.appUsers.length,
  };

  entries.push({
    name: 'manifest.json',
    data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'),
  });
  entries.push({
    name: 'wjf-portable-export.json',
    data: Buffer.from(JSON.stringify(portableState, null, 2), 'utf8'),
  });
  entries.push({
    name: 'wjf-export.sql',
    data: Buffer.from(exportToPostgresSql(state), 'utf8'),
  });

  for (const obj of state.objects) {
    const fileBytes = readStorageFile(obj.bucket, obj.key);
    if (fileBytes) {
      entries.push({
        name: `storage/${obj.bucket}/${obj.key}`,
        data: fileBytes,
      });
    }
  }

  if (options.includeRawDisasterState) {
    entries.push({
      name: 'raw/wjf-state.json',
      data: Buffer.from(JSON.stringify(state, null, 2), 'utf8'),
    });
    const diskStatePath = getStateFilePath();
    if (fs.existsSync(diskStatePath)) {
      entries.push({
        name: 'raw/wjf-state.disk.json',
        data: fs.readFileSync(diskStatePath),
      });
    }
    const bakPath = getBackupStateFilePath();
    if (fs.existsSync(bakPath)) {
      entries.push({
        name: 'raw/wjf-state.bak.json',
        data: fs.readFileSync(bakPath),
      });
    }
  }

  const buffer = createZipArchive(entries);
  const serverDir = getServerBackupDir();
  fs.mkdirSync(serverDir, { recursive: true });
  const serverFilePath = path.join(serverDir, fileName);
  fs.writeFileSync(serverFilePath, buffer);
  try {
    fs.chmodSync(serverFilePath, 0o600);
  } catch {
    // ignore chmod error on non-POSIX filesystems
  }

  return {
    buffer,
    fileName,
    serverDir,
    serverFilePath,
  };
}

export function wipeWjfInstance(): void {
  stopCloudflaredTunnelSync();
  const dataDir = getDataDir();
  if (fs.existsSync(dataDir)) {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 120 });
  }
  resetSessionSecret();
  resetInMemoryState();
  clearAllRateLimits();
}
