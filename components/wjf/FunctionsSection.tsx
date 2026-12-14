'use client';

import { useState, type FormEvent } from 'react';
import { Play, Plus, RefreshCw, Save, Trash2 } from 'lucide-react';
import type { OverviewData } from './types';

interface FunctionsSectionProps {
  data: OverviewData;
  authToken: string;
  onAdminAction: (endpoint: string, body: unknown) => Promise<boolean>;
  onRefresh: () => Promise<void>;
}

export default function FunctionsSection({
  data,
  authToken,
  onAdminAction,
  onRefresh,
}: FunctionsSectionProps) {
  const firstFn = data.functions[0];
  const [slug, setSlug] = useState(firstFn?.slug ?? 'hello-world');
  const [name, setName] = useState(firstFn?.name ?? 'Hello World Handler');
  const [description, setDescription] = useState(firstFn?.description ?? '');
  const [code, setCode] = useState(
    firstFn?.code ?? 'return { ok: true, input, time: new Date().toISOString() };'
  );
  const [testInput, setTestInput] = useState('{"user": "wjf", "action": "ping"}');
  const [invokeOutput, setInvokeOutput] = useState<string | null>(null);
  const [invoking, setInvoking] = useState(false);
  const [refreshingFunctions, setRefreshingFunctions] = useState(false);

  async function handleRefreshFunctions() {
    setRefreshingFunctions(true);
    try {
      await onRefresh();
    } finally {
      setRefreshingFunctions(false);
    }
  }

  function selectFunction(targetSlug: string) {
    const found = data.functions.find((f) => f.slug === targetSlug);
    if (!found) return;
    setSlug(found.slug);
    setName(found.name);
    setDescription(found.description);
    setCode(found.code);
    setInvokeOutput(null);
  }

  function startNewFunction() {
    setSlug('custom-handler');
    setName('Custom Handler');
    setDescription('Handles custom backend logic');
    setCode(`return {
  ok: true,
  received: input,
  tables: context.tables.length,
};`);
    setInvokeOutput(null);
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    await onAdminAction('/api/admin/functions', {
      action: 'save_function',
      slug,
      name,
      description,
      code,
    });
  }

  async function handleInvoke() {
    setInvoking(true);
    setInvokeOutput(null);
    let parsedInput: unknown = {};
    try {
      parsedInput = JSON.parse(testInput);
    } catch {
      setInvokeOutput('Invalid JSON test input');
      setInvoking(false);
      return;
    }

    try {
      const res = await fetch('/api/admin/functions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          action: 'invoke_function',
          slug,
          input: parsedInput,
        }),
      });
      const out = await res.json();
      setInvokeOutput(JSON.stringify(out, null, 2));
      await onRefresh();
    } catch {
      setInvokeOutput('Invocation request failed');
    } finally {
      setInvoking(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
        {/* Deployed Functions List */}
        <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Functions ({data.functions.length})
            </h2>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label="Refresh functions"
                disabled={refreshingFunctions}
                onClick={() => void handleRefreshFunctions()}
                className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-700 hover:text-slate-900 hover:bg-slate-100 rounded whitespace-nowrap"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${refreshingFunctions ? 'animate-spin text-teal-700' : ''}`}
                  aria-hidden="true"
                />
                Refresh
              </button>
              <button
                type="button"
                onClick={startNewFunction}
                className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-800 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                New
              </button>
            </div>
          </div>
          <div className="space-y-1">
            {data.functions.map((fn) => (
              <div
                key={fn.id}
                className={`flex items-center justify-between px-2.5 py-2 rounded-md ${
                  slug === fn.slug ? 'bg-teal-50 text-teal-950' : 'hover:bg-slate-50'
                }`}
              >
                <button
                  type="button"
                  onClick={() => selectFunction(fn.slug)}
                  className="text-left flex-1 min-w-0"
                >
                  <div className="text-xs font-mono font-medium truncate">{fn.slug}</div>
                  <div className="text-[11px] text-slate-500 tabular-nums">
                    {fn.enabled ? 'Active' : 'Paused'} · {fn.invocations} runs
                  </div>
                </button>
                <button
                  type="button"
                  aria-label={`Delete function ${fn.slug}`}
                  onClick={() =>
                    onAdminAction('/api/admin/functions', {
                      action: 'delete_function',
                      slug: fn.slug,
                    })
                  }
                  className="p-1 text-slate-400 hover:text-red-700"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* Function Editor & Live Runner */}
        <div className="lg:col-span-3 space-y-6">
          <form
            onSubmit={handleSave}
            className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="fn-slug" className="block text-xs font-medium text-slate-700 mb-1">
                  Endpoint Slug (<span className="font-mono">/api/v1/fn/{slug}</span>)
                </label>
                <input
                  id="fn-slug"
                  type="text"
                  required
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                  className="w-full px-3 py-1.5 text-sm font-mono border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label htmlFor="fn-name" className="block text-xs font-medium text-slate-700 mb-1">
                  Display Name
                </label>
                <input
                  id="fn-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md"
                />
              </div>
            </div>

            <div>
              <label htmlFor="fn-code" className="block text-xs font-medium text-slate-700 mb-1">
                Handler Body (receives <span className="font-mono">input, context</span>)
              </label>
              <textarea
                id="fn-code"
                rows={7}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                className="w-full p-3 text-xs font-mono bg-slate-900 text-slate-100 rounded-md focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap"
              >
                <Save className="w-3.5 h-3.5" aria-hidden="true" />
                Deploy Function
              </button>

              {data.functions.some((f) => f.slug === slug) && (
                <button
                  type="button"
                  onClick={() =>
                    onAdminAction('/api/admin/functions', {
                      action: 'toggle_function',
                      slug,
                    })
                  }
                  className="px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
                >
                  Toggle Enable / Disable
                </button>
              )}
            </div>
          </form>

          {/* Test Invocation */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Test Execution
              </h3>
              <button
                type="button"
                disabled={invoking}
                onClick={handleInvoke}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md whitespace-nowrap"
              >
                <Play className="w-3.5 h-3.5" aria-hidden="true" />
                {invoking ? 'Running...' : 'Invoke Function'}
              </button>
            </div>
            <textarea
              rows={2}
              aria-label="JSON payload for function test"
              value={testInput}
              onChange={(e) => setTestInput(e.target.value)}
              className="w-full p-2.5 text-xs font-mono border border-slate-300 rounded-md"
            />
            {invokeOutput && (
              <pre className="bg-slate-900 text-slate-100 text-xs font-mono p-3 rounded-md overflow-x-auto">
                {invokeOutput}
              </pre>
            )}
          </div>

          {/* Invocation Logs */}
          <div className="bg-white border border-slate-200 rounded-lg">
            <div className="p-4 border-b border-slate-200">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Recent Invocation Logs
              </h3>
            </div>
            <div className="divide-y divide-slate-100">
              {data.functionLogs.slice(0, 8).map((log) => (
                <div
                  key={log.id}
                  className="px-4 py-2.5 text-xs font-mono flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className={log.status >= 400 ? 'text-red-700' : 'text-green-700'}>
                      {log.status}
                    </span>
                    <span className="font-semibold text-slate-900">{log.functionSlug}</span>
                    <span className="text-slate-600 truncate max-w-md">
                      {log.error || log.output}
                    </span>
                  </div>
                  <span className="text-slate-500 tabular-nums">
                    {log.durationMs}ms · {new Date(log.createdAt).toLocaleTimeString()}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
