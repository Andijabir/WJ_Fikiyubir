import os from 'node:os';
import fs from 'node:fs';
import { sanitizeIdentifier } from './crypto';
import { buildWjfMcpDocsMarkdown, type McpDocsTopic } from './mcp-docs';
import { deleteStorageFile, getDataDir, getState, saveState } from './store';
import { applyRetentionPolicy } from './retention';
import type { McpMode } from './types';
import { WJF_VERSION_LABEL } from './version';

export interface TerminalCommandResult {
  output: string;
  exitCode: number;
  clear?: boolean;
}

export function isDestructiveRmCommand(rawCommand: string): boolean {
  const normalized = rawCommand.trim().toLowerCase();
  if (!normalized) return false;
  // Detect standalone rm, chained shell rm, or wjf storage rm
  const tokens = normalized.split(/(?:&&|\|\||;|\||\n|`|\$\()/).map((seg) => seg.trim());
  for (const seg of tokens) {
    const cleaned = seg.replace(/^(sudo|doas|env|command)\s+/, '').trim();
    if (/(^|\s)(\/bin\/|\/usr\/bin\/)?rm(\s|$)/.test(cleaned)) {
      if (
        /\s-[a-z]*[rf][a-z]*/.test(cleaned) ||
        /--recursive|--force|--no-preserve-root/.test(cleaned) ||
        /^rm\b/.test(cleaned)
      ) {
        return true;
      }
    }
    if (/^wjf\s+storage\s+rm(\s|$)/.test(cleaned)) {
      return true;
    }
    if (/^(rmdir|shred|mkfs)\b/.test(cleaned)) {
      return true;
    }
  }
  return false;
}

function executeSandboxStorageDelete(rawTarget: string): TerminalCommandResult {
  const cleaned = rawTarget
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .replace(/^\.\//, '')
    .replace(/^storage\//, '');
  if (
    !cleaned ||
    cleaned === '/' ||
    cleaned.startsWith('/') ||
    cleaned.includes('..') ||
    cleaned.includes('*')
  ) {
    return {
      exitCode: 403,
      output:
        'Rejected: Host filesystem paths and wildcards are never permitted. Specify a storage object as <bucket>/<key> (e.g. "public-assets/wjf-sample-banner.svg").',
    };
  }

  const slashIdx = cleaned.indexOf('/');
  if (slashIdx <= 0 || slashIdx === cleaned.length - 1) {
    return {
      exitCode: 1,
      output:
        'Invalid target. Expected <bucket>/<key> (e.g. "rm -rf public-assets/wjf-sample-banner.svg").',
    };
  }

  const bucket = sanitizeIdentifier(cleaned.slice(0, slashIdx));
  const key = cleaned.slice(slashIdx + 1).trim();
  if (!bucket || !key || key.includes('/') || key.includes('\\')) {
    return {
      exitCode: 1,
      output: 'Invalid storage object path. Expected <bucket>/<key>.',
    };
  }

  const state = getState();
  const obj = state.objects.find((o) => o.bucket === bucket && o.key === key);
  if (!obj) {
    return {
      exitCode: 1,
      output: `Storage object "${bucket}/${key}" not found.`,
    };
  }

  deleteStorageFile(obj.bucket, obj.key);
  state.objects = state.objects.filter((o) => o.id !== obj.id);
  saveState(state);
  return {
    exitCode: 0,
    output: `Deleted storage object "${obj.bucket}/${obj.key}" (${obj.sizeBytes} bytes).`,
  };
}

export function runAiTerminalCommand(
  rawCommand: string,
  options: { mode: McpMode }
):
  | { ok: true; result: TerminalCommandResult }
  | { ok: false; error: string } {
  const trimmed = rawCommand.trim();
  if (!trimmed) {
    return { ok: false, error: 'Command is required' };
  }

  const lower = trimmed.toLowerCase();
  if (
    options.mode === 'read_only' &&
    (/^wjf\s+retention\s+run\b/.test(lower) || isDestructiveRmCommand(trimmed))
  ) {
    return {
      ok: false,
      error:
        'Blocked: MCP is in read_only mode. Mutating terminal commands require read_propose or full_authority.',
    };
  }

  if (isDestructiveRmCommand(trimmed)) {
    if (options.mode !== 'full_authority') {
      return {
        ok: false,
        error:
          'Direct rm / storage delete in terminal requires full_authority mode. In read_propose mode, call propose_change with kind "storage_delete" and payload { bucket, key }.',
      };
    }

    const parts = trimmed.split(/\s+/);
    if (/^wjf\s+storage\s+rm\b/i.test(trimmed)) {
      const target = parts.slice(3).join(' ');
      return { ok: true, result: executeSandboxStorageDelete(target) };
    }
    if (/^rm\b/i.test(trimmed)) {
      const nonFlagArgs = parts.slice(1).filter((p) => !p.startsWith('-'));
      if (nonFlagArgs.length !== 1) {
        return {
          ok: true,
          result: {
            exitCode: 403,
            output:
              'Rejected: Specify a single WJF storage object as <bucket>/<key> (e.g. "rm -rf public-assets/wjf-sample-banner.svg").',
          },
        };
      }
      return { ok: true, result: executeSandboxStorageDelete(nonFlagArgs[0]) };
    }
    return {
      ok: false,
      error:
        'Command not permitted in managed web shell. Only WJF storage <bucket>/<key> deletion is supported.',
    };
  }

  const result = runSafeTerminalCommand(trimmed);
  return { ok: true, result };
}

export function runSafeTerminalCommand(rawCommand: string): TerminalCommandResult {
  const trimmed = rawCommand.trim();
  if (!trimmed) {
    return { output: '', exitCode: 0 };
  }

  const parts = trimmed.split(/\s+/);
  const cmd = parts[0].toLowerCase();
  const args = parts.slice(1);
  const state = getState();

  if (cmd === 'clear') {
    return { output: '', exitCode: 0, clear: true };
  }

  if (cmd === 'help') {
    return {
      exitCode: 0,
      output: [
        'WJ_Fikiyubir (WJF) Managed Shell — Built-in Commands:',
        '  wjf docs [topic]        Show MCP & API docs (topics: modes, payloads, handler, storage, ui)',
        '  wjf status              Show engine, database, storage & token counts',
        '  wjf db tables           List all database tables and row counts',
        '  wjf storage ls          List storage buckets and object sizes',
        '  wjf storage rm <b/k>    Delete a storage object (<bucket>/<key>)',
        '  wjf fn list             List backend functions and invocation counts',
        '  wjf retention run <id>  Execute a data retention policy immediately',
        '  wjf tokens              List active API token prefixes & scopes',
        '  uname -a                Print host kernel & architecture details',
        '  uptime                  Print system and Node process uptime',
        '  free -m                 Display memory allocation (MB)',
        '  df -h                   Display data directory filesystem stats',
        '  node -v                 Display Node.js runtime version',
        '  pwd                     Print current workspace directory',
        '  clear                   Clear this terminal session buffer',
      ].join('\n'),
    };
  }

  if (cmd === 'pwd') {
    return { exitCode: 0, output: '/srv/wjf' };
  }

  if (cmd === 'node' && (args[0] === '-v' || args[0] === '--version')) {
    return { exitCode: 0, output: process.version };
  }

  if (cmd === 'uname') {
    return {
      exitCode: 0,
      output: `${os.type()} ${os.hostname()} ${os.release()} ${os.arch()}`,
    };
  }

  if (cmd === 'uptime') {
    const sysSec = Math.floor(os.uptime());
    const procSec = Math.floor(process.uptime());
    const [l1, l5, l15] = os.loadavg().map((n) => n.toFixed(2));
    return {
      exitCode: 0,
      output: `system uptime: ${sysSec}s · process uptime: ${procSec}s · load average: ${l1}, ${l5}, ${l15}`,
    };
  }

  if (cmd === 'free') {
    const totalMb = Math.round(os.totalmem() / 1024 / 1024);
    const freeMb = Math.round(os.freemem() / 1024 / 1024);
    const usedMb = totalMb - freeMb;
    const rssMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
    return {
      exitCode: 0,
      output: [
        '              total        used        free    wjf_rss',
        `Mem:      ${String(totalMb).padStart(7)}M   ${String(usedMb).padStart(7)}M   ${String(freeMb).padStart(7)}M   ${String(rssMb).padStart(7)}M`,
      ].join('\n'),
    };
  }

  if (cmd === 'df') {
    try {
      const stats = fs.statfsSync(getDataDir());
      const totalGb = ((stats.blocks * stats.bsize) / 1024 / 1024 / 1024).toFixed(2);
      const freeGb = ((stats.bfree * stats.bsize) / 1024 / 1024 / 1024).toFixed(2);
      return {
        exitCode: 0,
        output: `Filesystem: ${getDataDir()}\nTotal: ${totalGb} GiB · Available: ${freeGb} GiB`,
      };
    } catch {
      return { exitCode: 0, output: `Data directory: ${getDataDir()}` };
    }
  }

  if (cmd === 'wjf') {
    const sub = (args[0] ?? 'status').toLowerCase();

    if (sub === 'docs') {
      const rawTopic = (args[1] ?? 'all').toLowerCase();
      const allowed: McpDocsTopic[] = ['all', 'modes', 'payloads', 'handler', 'storage', 'ui'];
      const topic: McpDocsTopic = allowed.includes(rawTopic as McpDocsTopic)
        ? (rawTopic as McpDocsTopic)
        : 'all';
      return {
        exitCode: 0,
        output: buildWjfMcpDocsMarkdown(state.mcp.publicBaseUrl || 'http://localhost:3000', topic),
      };
    }

    if (sub === 'status') {
      const activeTokens = state.apiTokens.filter((t) => !t.revoked).length;
      return {
        exitCode: 0,
        output: [
          `Instance: ${state.instanceName} (${WJF_VERSION_LABEL})`,
          `Database: ${state.postgresUrlConfigured ? 'PostgreSQL (External)' : 'Embedded Relational Store'} (${state.tables.length} tables)`,
          `Auth Users: ${state.appUsers.length}`,
          `Storage: ${state.buckets.length} buckets, ${state.objects.length} objects`,
          `Functions: ${state.functions.length} deployed`,
          `Gateway Routes: ${state.gatewayRoutes.length} configured`,
          `API Tokens: ${activeTokens} active`,
          `MCP Bridge: ${state.mcp.enabled ? 'ENABLED' : 'DISABLED'} (mode=${state.mcp.mode}, censored=${state.mcp.censored})`,
        ].join('\n'),
      };
    }

    if (sub === 'db' && args[1] === 'tables') {
      if (state.tables.length === 0) {
        return { exitCode: 0, output: '(no tables)' };
      }
      return {
        exitCode: 0,
        output: state.tables
          .map((t) => `${t.name.padEnd(24)} cols=${t.columns.length} rows=${t.rows.length}`)
          .join('\n'),
      };
    }

    if (sub === 'storage' && args[1] === 'ls') {
      if (state.objects.length === 0) {
        return { exitCode: 0, output: '(no objects stored)' };
      }
      return {
        exitCode: 0,
        output: state.objects
          .map((o) => `${o.bucket}/${o.key}`.padEnd(40) + `${o.sizeBytes} bytes  (${o.mimeType})`)
          .join('\n'),
      };
    }

    if (sub === 'storage' && args[1] === 'rm' && args[2]) {
      return executeSandboxStorageDelete(args.slice(2).join(' '));
    }

    if (sub === 'fn' && args[1] === 'list') {
      return {
        exitCode: 0,
        output: state.functions
          .map((f) => `${f.slug.padEnd(22)} enabled=${f.enabled} invocations=${f.invocations}`)
          .join('\n'),
      };
    }

    if (sub === 'tokens') {
      const active = state.apiTokens.filter((t) => !t.revoked);
      if (active.length === 0) {
        return { exitCode: 0, output: '(no active API tokens)' };
      }
      return {
        exitCode: 0,
        output: active
          .map((t) => `${t.prefix}...  scope=${t.scope}  name="${t.name}"`)
          .join('\n'),
      };
    }

    if (sub === 'retention' && args[1] === 'run' && args[2]) {
      try {
        const res = applyRetentionPolicy(state, args[2]);
        saveState(state);
        return {
          exitCode: 0,
          output: `Policy "${res.policyId}" executed: purged ${res.deletedCount} expired item(s).`,
        };
      } catch (err) {
        return {
          exitCode: 1,
          output: err instanceof Error ? err.message : 'Retention execution failed',
        };
      }
    }

    return {
      exitCode: 1,
      output: `Unknown wjf subcommand "${args.join(' ')}". Type "help" for valid commands.`,
    };
  }

  return {
    exitCode: 127,
    output: `Command not permitted in managed web shell: "${cmd}". Type "help" for supported commands.`,
  };
}
