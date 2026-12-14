import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { getState, recordAnalytics, saveState } from './store';

const SANDBOX_BOOTSTRAP = `'use strict';
const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', async () => {
  const emit = (payload) => {
    process.stdout.write('__WJF_FN_RES__:' + JSON.stringify(payload) + '\\n');
  };
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const code = String(parsed.code ?? '');
    const input = parsed.input;
    const context = parsed.context;

    const blockEgress = () => {
      throw new Error('Outbound network egress is disabled inside WJF Edge Functions');
    };
    try { delete globalThis.fetch; } catch {}
    try { delete globalThis.WebSocket; } catch {}
    try { delete globalThis.EventSource; } catch {}
    try { delete globalThis.XMLHttpRequest; } catch {}
    try {
      const netMod = require('node:net');
      netMod.Socket.prototype.connect = blockEgress;
      netMod.connect = blockEgress;
      netMod.createConnection = blockEgress;
    } catch {}
    try {
      const tlsMod = require('node:tls');
      tlsMod.connect = blockEgress;
    } catch {}
    try {
      const dgramMod = require('node:dgram');
      dgramMod.Socket.prototype.send = blockEgress;
      dgramMod.Socket.prototype.connect = blockEgress;
    } catch {}
    try {
      const dnsMod = require('node:dns');
      dnsMod.lookup = blockEgress;
      if (dnsMod.promises) dnsMod.promises.lookup = blockEgress;
    } catch {}
    try {
      const httpMod = require('node:http');
      httpMod.request = blockEgress;
      httpMod.get = blockEgress;
    } catch {}
    try {
      const httpsMod = require('node:https');
      httpsMod.request = blockEgress;
      httpsMod.get = blockEgress;
    } catch {}
    try {
      const http2Mod = require('node:http2');
      http2Mod.connect = blockEgress;
    } catch {}
    try {
      const moduleMod = require('node:module');
      if (typeof moduleMod.syncBuiltinESMExports === 'function') {
        moduleMod.syncBuiltinESMExports();
      }
    } catch {}

    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const fn = new AsyncFunction(
      'input',
      'context',
      'process',
      'require',
      'module',
      'exports',
      'global',
      'globalThis',
      'Buffer',
      'fetch',
      'WebSocket',
      'EventSource',
      code
    );
    const result = await fn(
      input,
      context,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined
    );
    emit({ ok: true, result: result === undefined ? null : result });
  } catch (err) {
    emit({ ok: false, error: err && err.message ? String(err.message) : 'Execution error' });
  }
});`;

function runIsolatedSubprocess(
  code: string,
  input: unknown,
  contextData: unknown,
  timeoutMs: number
): Promise<unknown> {
  const majorNode = Number(process.versions.node.split('.')[0]) || 20;
  const permFlag = majorNode >= 22 ? '--permission' : '--experimental-permission';
  const clampedTimeout = Math.min(Math.max(Number(timeoutMs) || 1500, 100), 10_000);

  return new Promise((resolve, reject) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const child = spawn(
      process.execPath,
      [permFlag, '--max-old-space-size=64', '-e', SANDBOX_BOOTSTRAP],
      {
        env: {} as NodeJS.ProcessEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
      }
    );

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore already-exited child
      }
    }, clampedTimeout);

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < 262_144) {
        stdout += chunk.toString('utf8');
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 16_384) {
        stderr += chunk.toString('utf8');
      }
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);

      if (timedOut) {
        reject(new Error(`Execution timed out after ${clampedTimeout}ms`));
        return;
      }

      const marker = '__WJF_FN_RES__:';
      const lines = stdout.split(/\r?\n/);
      const resultLine = [...lines].reverse().find((line) => line.startsWith(marker));
      if (!resultLine) {
        reject(new Error(stderr.trim() || 'Edge function process exited without returning a result'));
        return;
      }

      try {
        const parsed = JSON.parse(resultLine.slice(marker.length)) as {
          ok: boolean;
          result?: unknown;
          error?: string;
        };
        if (!parsed.ok) {
          reject(new Error(parsed.error || 'Execution error'));
          return;
        }
        resolve(parsed.result ?? null);
      } catch {
        reject(new Error('Edge function returned invalid JSON payload'));
      }
    });

    child.stdin?.end(JSON.stringify({ code, input, context: contextData }));
  });
}

export async function runEdgeFunction(
  slug: string,
  input: unknown
): Promise<{ status: number; durationMs: number; result: unknown; error?: string }> {
  const start = Date.now();
  const state = getState();
  const fn = state.functions.find((f) => f.slug === slug);

  if (!fn) {
    return { status: 404, durationMs: Date.now() - start, result: null, error: 'Function not found' };
  }
  if (!fn.enabled) {
    return { status: 403, durationMs: Date.now() - start, result: null, error: 'Function is disabled' };
  }

  const contextData = {
    tables: state.tables.map((t) => ({ name: t.name, rowCount: t.rows.length })),
    buckets: state.buckets.map((b) => b.name),
    instance: state.instanceName,
  };

  try {
    const output = await runIsolatedSubprocess(fn.code, input, contextData, fn.timeoutMs);

    const durationMs = Math.max(1, Date.now() - start);
    fn.invocations += 1;
    fn.lastRunAt = new Date().toISOString();
    state.functionLogs.unshift({
      id: `flog_${crypto.randomBytes(5).toString('hex')}`,
      functionSlug: fn.slug,
      status: 200,
      durationMs,
      output: JSON.stringify(output ?? null).slice(0, 500),
      createdAt: new Date().toISOString(),
    });
    if (state.functionLogs.length > 200) {
      state.functionLogs = state.functionLogs.slice(0, 200);
    }
    saveState(state);
    recordAnalytics({
      method: 'POST',
      path: `/api/v1/fn/${fn.slug}`,
      status: 200,
      latencyMs: durationMs,
      source: 'function',
    });

    return { status: 200, durationMs, result: output ?? null };
  } catch (err) {
    const durationMs = Math.max(1, Date.now() - start);
    const msg = err instanceof Error ? err.message : 'Execution error';
    fn.invocations += 1;
    fn.lastRunAt = new Date().toISOString();
    state.functionLogs.unshift({
      id: `flog_${crypto.randomBytes(5).toString('hex')}`,
      functionSlug: fn.slug,
      status: 500,
      durationMs,
      output: '',
      error: msg,
      createdAt: new Date().toISOString(),
    });
    saveState(state);
    recordAnalytics({
      method: 'POST',
      path: `/api/v1/fn/${fn.slug}`,
      status: 500,
      latencyMs: durationMs,
      source: 'function',
    });

    return { status: 500, durationMs, result: null, error: msg };
  }
}
