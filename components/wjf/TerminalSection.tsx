'use client';

import { useState, type FormEvent } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import type { OverviewData } from './types';

interface TerminalSectionProps {
  data: OverviewData;
  onAdminAction: (endpoint: string, body: unknown) => Promise<boolean>;
}

const QUICK_COMMANDS = [
  'wjf status',
  'wjf db tables',
  'wjf storage ls',
  'wjf fn list',
  'uptime',
  'free -m',
  'df -h',
  'help',
];

export default function TerminalSection({ data, onAdminAction }: TerminalSectionProps) {
  const [activeId, setActiveId] = useState(data.terminalSessions[0]?.id ?? 'term_main');
  const [commandInput, setCommandInput] = useState('');
  const [newTabName, setNewTabName] = useState('');
  const [running, setRunning] = useState(false);

  const activeSession =
    data.terminalSessions.find((s) => s.id === activeId) ?? data.terminalSessions[0];

  async function runCommand(cmd: string) {
    if (!activeSession || !cmd.trim()) return;
    setRunning(true);
    await onAdminAction('/api/admin/terminal', {
      action: 'exec',
      sessionId: activeSession.id,
      command: cmd,
    });
    setRunning(false);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const cmd = commandInput;
    setCommandInput('');
    await runCommand(cmd);
  }

  async function handleCreateSession(e: FormEvent) {
    e.preventDefault();
    await onAdminAction('/api/admin/terminal', {
      action: 'create_session',
      name: newTabName || `shell-${data.terminalSessions.length + 1}`,
    });
    setNewTabName('');
  }

  return (
    <div className="space-y-4">
      {/* Manage Terminal Sessions Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1.5">
          {data.terminalSessions.map((session) => (
            <div
              key={session.id}
              className={`inline-flex items-center rounded-md border text-xs ${
                activeSession?.id === session.id
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
              }`}
            >
              <button
                type="button"
                onClick={() => setActiveId(session.id)}
                className="px-3 py-1.5 font-mono whitespace-nowrap"
              >
                {session.name}
              </button>
              {data.terminalSessions.length > 1 && (
                <button
                  type="button"
                  aria-label={`Close terminal ${session.name}`}
                  onClick={() =>
                    onAdminAction('/api/admin/terminal', {
                      action: 'delete_session',
                      sessionId: session.id,
                    })
                  }
                  className="pr-2 opacity-70 hover:opacity-100"
                >
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              )}
            </div>
          ))}
        </div>

        <form onSubmit={handleCreateSession} className="flex items-center gap-2">
          <input
            type="text"
            aria-label="New terminal session name"
            value={newTabName}
            onChange={(e) => setNewTabName(e.target.value)}
            placeholder="New tab name"
            className="px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md w-36"
          />
          <button
            type="submit"
            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            New Terminal
          </button>
          {activeSession && (
            <button
              type="button"
              onClick={() =>
                onAdminAction('/api/admin/terminal', {
                  action: 'clear_session',
                  sessionId: activeSession.id,
                })
              }
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              Clear
            </button>
          )}
        </form>
      </div>

      {/* Quick Commands */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-slate-500">Quick commands:</span>
        {QUICK_COMMANDS.map((cmd) => (
          <button
            key={cmd}
            type="button"
            onClick={() => void runCommand(cmd)}
            className="px-2.5 py-1 text-xs font-mono bg-white border border-slate-200 hover:border-slate-400 text-slate-700 rounded-md whitespace-nowrap"
          >
            {cmd}
          </button>
        ))}
      </div>

      {/* Terminal Console Window */}
      {activeSession && (
        <div className="bg-slate-950 text-slate-100 rounded-lg border border-slate-800 overflow-hidden">
          <div className="px-4 py-2.5 bg-slate-900 border-b border-slate-800 flex items-center justify-between text-xs font-mono text-slate-400">
            <span>
              {activeSession.name} — {activeSession.cwd}
            </span>
            <span className="tabular-nums">{activeSession.history.length} command(s)</span>
          </div>

          <div className="p-4 font-mono text-xs space-y-3 min-h-[320px] max-h-[480px] overflow-y-auto">
            {activeSession.history.length === 0 ? (
              <div className="text-slate-400">
                Managed WJF shell ready. Type &ldquo;help&rdquo; or &ldquo;wjf status&rdquo; below.
              </div>
            ) : (
              activeSession.history.map((entry) => (
                <div key={entry.id} className="space-y-1">
                  <div className="text-teal-400">
                    wjf@host:{activeSession.cwd}${' '}
                    <span className="text-slate-100">{entry.command}</span>
                  </div>
                  {entry.output && (
                    <pre
                      className={`whitespace-pre-wrap leading-relaxed ${
                        entry.exitCode === 0 ? 'text-slate-300' : 'text-red-400'
                      }`}
                    >
                      {entry.output}
                    </pre>
                  )}
                </div>
              ))
            )}
          </div>

          <form
            onSubmit={handleSubmit}
            className="border-t border-slate-800 bg-slate-900/60 px-4 py-2.5 flex items-center gap-2"
          >
            <span className="font-mono text-xs text-teal-400 shrink-0">
              wjf@host:{activeSession.cwd}$
            </span>
            <input
              type="text"
              aria-label="Terminal command input"
              value={commandInput}
              onChange={(e) => setCommandInput(e.target.value)}
              disabled={running}
              placeholder="wjf status"
              className="flex-1 bg-transparent text-xs font-mono text-slate-100 focus:outline-none"
            />
            <button
              type="submit"
              disabled={running}
              className="px-3 py-1 text-xs font-medium bg-teal-700 hover:bg-teal-600 text-white rounded whitespace-nowrap"
            >
              Run
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
