import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { getDataDir } from './store';
import type { TunnelStatus } from './types';

interface TunnelRuntime {
  status: TunnelStatus['status'];
  url: string | null;
  startedAt: string | null;
  error: string | null;
  binarySource: TunnelStatus['binarySource'];
  process: ChildProcess | null;
  proxyServer: http.Server | null;
}

const globalForTunnel = globalThis as unknown as {
  __wjfTunnelRuntime?: TunnelRuntime;
};

function getRuntime(): TunnelRuntime {
  if (!globalForTunnel.__wjfTunnelRuntime) {
    globalForTunnel.__wjfTunnelRuntime = {
      status: 'stopped',
      url: null,
      startedAt: null,
      error: null,
      binarySource: null,
      process: null,
      proxyServer: null,
    };
  }
  return globalForTunnel.__wjfTunnelRuntime;
}

const ALLOWED_TUNNEL_PATHS = new Set(['/api/v1/mcp', '/api/v1/mcp/docs', '/api/v1/health']);

export function isTunnelAllowedPath(rawPathname: string): boolean {
  let decoded = rawPathname;
  try {
    decoded = decodeURIComponent(rawPathname);
  } catch {
    return false;
  }
  const normalized = path.posix.normalize(decoded).replace(/\/+$/, '') || '/';
  return ALLOWED_TUNNEL_PATHS.has(normalized);
}

export async function startMcpOnlyTunnelProxy(appPort: number): Promise<{
  server: http.Server;
  port: number;
}> {
  const server = http.createServer((req, res) => {
    let parsed: URL;
    try {
      parsed = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: 'Malformed tunnel request URL' }));
      return;
    }

    if (!isTunnelAllowedPath(parsed.pathname)) {
      res.writeHead(403, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(
        JSON.stringify({
          error:
            'Tunnel restricted: only /api/v1/mcp, /api/v1/mcp/docs, and /api/v1/health are exposed. Admin Console and other endpoints are blocked.',
        })
      );
      return;
    }

    const forwardHeaders: http.OutgoingHttpHeaders = {
      ...req.headers,
      host: `127.0.0.1:${appPort}`,
    };

    const proxyReq = http.request(
      {
        hostname: '127.0.0.1',
        port: appPort,
        path: `${parsed.pathname}${parsed.search}`,
        method: req.method,
        headers: forwardHeaders,
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
        proxyRes.pipe(res);
      }
    );

    proxyReq.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ error: 'Upstream WJF MCP server unavailable' }));
      } else {
        res.end();
      }
    });

    req.pipe(proxyReq);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    server.close();
    throw new Error('Failed to bind local MCP-only tunnel proxy');
  }
  return { server, port: addr.port };
}

export function getTunnelStatus(): TunnelStatus {
  const rt = getRuntime();
  if (rt.status === 'running' && (!rt.process || rt.process.killed || rt.process.exitCode !== null)) {
    rt.status = 'stopped';
    rt.url = null;
    rt.startedAt = null;
    rt.process = null;
  }
  return {
    status: rt.status,
    url: rt.url,
    startedAt: rt.startedAt,
    error: rt.error,
    binarySource: rt.binarySource,
  };
}

export function resolveCloudflaredArtifact(
  platform: NodeJS.Platform,
  arch: string
): { filename: string; downloadUrl: string } | null {
  if (platform !== 'linux') return null;
  let artifact: string | null = null;
  if (arch === 'x64') artifact = 'cloudflared-linux-amd64';
  else if (arch === 'arm64') artifact = 'cloudflared-linux-arm64';
  else if (arch === 'arm') artifact = 'cloudflared-linux-arm';
  if (!artifact) return null;
  return {
    filename: artifact,
    downloadUrl: `https://github.com/cloudflare/cloudflared/releases/latest/download/${artifact}`,
  };
}

export function extractTryCloudflareUrl(text: string): string | null {
  const match = text.match(/https:\/\/(?!api\.|www\.)([a-z0-9-]+)\.trycloudflare\.com\b/i);
  return match ? match[0].toLowerCase() : null;
}

export function formatCloudflaredError(rawOutput: string): string {
  if (/status\s*429|Tunnelstore request failed/i.test(rawOutput)) {
    return 'Cloudflare Quick Tunnel returned HTTP 429 (rate-limited on this host IP). Wait a few minutes and retry, or run WJF on your own VPS/home server.';
  }
  const lines = rawOutput
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const errLine = [...lines].reverse().find((l) => /\bERR\b|failed|error/i.test(l));
  return errLine || lines[lines.length - 1] || 'Cloudflared exited before opening a tunnel URL.';
}

function findExistingCloudflared(): { path: string; source: 'system' | 'managed' } | null {
  const managedPath = path.join(getDataDir(), 'bin', 'cloudflared');
  if (fs.existsSync(managedPath)) {
    return { path: managedPath, source: 'managed' };
  }

  for (const candidate of ['/usr/local/bin/cloudflared', '/usr/bin/cloudflared']) {
    if (fs.existsSync(candidate)) {
      return { path: candidate, source: 'system' };
    }
  }

  try {
    const resolved = execFileSync('which', ['cloudflared'], { encoding: 'utf8', timeout: 2000 }).trim();
    if (resolved && fs.existsSync(resolved)) {
      return { path: resolved, source: 'system' };
    }
  } catch {
    // Not in PATH
  }

  return null;
}

export async function ensureCloudflaredBinary(): Promise<{
  path: string;
  source: 'system' | 'managed';
}> {
  const existing = findExistingCloudflared();
  if (existing) return existing;

  const artifact = resolveCloudflaredArtifact(process.platform, process.arch);
  if (!artifact) {
    throw new Error(
      `Automatic cloudflared download is only supported on Linux x64/arm64 (detected ${process.platform}/${process.arch}). Install cloudflared manually on this host.`
    );
  }

  const binDir = path.join(getDataDir(), 'bin');
  const destPath = path.join(binDir, 'cloudflared');
  const tmpPath = `${destPath}.tmp`;
  fs.mkdirSync(binDir, { recursive: true });

  const res = await fetch(artifact.downloadUrl, {
    redirect: 'follow',
    signal: AbortSignal.timeout(45_000),
  });
  if (!res.ok) {
    throw new Error(`Failed to download cloudflared (${res.status} ${res.statusText})`);
  }

  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(tmpPath, buf);
  fs.chmodSync(tmpPath, 0o755);
  fs.renameSync(tmpPath, destPath);

  return { path: destPath, source: 'managed' };
}

export function stopCloudflaredTunnelSync(): TunnelStatus {
  const rt = getRuntime();
  if (rt.process && !rt.process.killed && rt.process.exitCode === null) {
    try {
      rt.process.kill('SIGTERM');
    } catch {
      // Ignore already-exited process
    }
  }
  if (rt.proxyServer) {
    try {
      rt.proxyServer.close();
    } catch {
      // Ignore already-closed proxy
    }
  }
  rt.process = null;
  rt.proxyServer = null;
  rt.status = 'stopped';
  rt.url = null;
  rt.startedAt = null;
  rt.error = null;
  return getTunnelStatus();
}

export async function startCloudflaredTunnel(
  targetPort = Number(process.env.PORT) || 3000
): Promise<TunnelStatus> {
  const rt = getRuntime();
  if (rt.status === 'running' && rt.url && rt.process && rt.process.exitCode === null) {
    return getTunnelStatus();
  }

  stopCloudflaredTunnelSync();
  rt.status = 'starting';
  rt.error = null;

  let bin: { path: string; source: 'system' | 'managed' };
  let proxy: { server: http.Server; port: number };
  try {
    bin = await ensureCloudflaredBinary();
    rt.binarySource = bin.source;
    proxy = await startMcpOnlyTunnelProxy(targetPort);
    rt.proxyServer = proxy.server;
  } catch (err) {
    stopCloudflaredTunnelSync();
    rt.status = 'error';
    rt.error = err instanceof Error ? err.message : 'Unable to prepare cloudflared tunnel';
    return getTunnelStatus();
  }

  const args = [
    'tunnel',
    '--no-autoupdate',
    '--protocol',
    'http2',
    '--url',
    `http://127.0.0.1:${proxy.port}`,
  ];

  return new Promise<TunnelStatus>((resolve) => {
    let settled = false;
    let combinedLogs = '';

    const child = spawn(bin.path, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    rt.process = child;

    const finish = (nextStatus: TunnelStatus) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(nextStatus);
    };

    const onChunk = (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      combinedLogs = `${combinedLogs}\n${text}`.slice(-8000);
      const foundUrl = extractTryCloudflareUrl(text);
      if (foundUrl && rt.status !== 'running') {
        rt.status = 'running';
        rt.url = foundUrl;
        rt.startedAt = new Date().toISOString();
        rt.error = null;
        finish(getTunnelStatus());
      }
    };

    child.stdout?.on('data', onChunk);
    child.stderr?.on('data', onChunk);

    child.on('error', (err) => {
      stopCloudflaredTunnelSync();
      rt.status = 'error';
      rt.error = err.message;
      finish(getTunnelStatus());
    });

    child.on('exit', () => {
      const wasRunning = rt.status === 'running';
      if (rt.proxyServer) {
        try {
          rt.proxyServer.close();
        } catch {
          // Ignore close error
        }
        rt.proxyServer = null;
      }
      rt.process = null;
      if (!settled) {
        rt.status = 'error';
        rt.url = null;
        rt.startedAt = null;
        rt.error = formatCloudflaredError(combinedLogs);
        finish(getTunnelStatus());
      } else if (wasRunning) {
        rt.status = 'stopped';
        rt.url = null;
        rt.startedAt = null;
      }
    });

    const timer = setTimeout(() => {
      if (!settled) {
        const errMsg = formatCloudflaredError(combinedLogs || 'Timed out waiting for trycloudflare.com URL');
        stopCloudflaredTunnelSync();
        rt.status = 'error';
        rt.error = errMsg;
        finish(getTunnelStatus());
      }
    }, 15_000);
  });
}
