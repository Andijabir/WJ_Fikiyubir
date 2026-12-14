import vm from 'node:vm';
import crypto from 'node:crypto';
import { getState, recordAnalytics, saveState } from './store';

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
    const wrapped = `(async function(input, context) { ${fn.code}\n })`;
    const script = new vm.Script(wrapped, { filename: `${fn.slug}.js` });
    const sandbox = {
      JSON,
      Math,
      Date,
      Array,
      Object,
      String,
      Number,
      Boolean,
      RegExp,
      Promise,
    };
    const ctx = vm.createContext(sandbox);
    const compiled = script.runInContext(ctx, { timeout: fn.timeoutMs }) as (
      inp: unknown,
      c: typeof contextData
    ) => Promise<unknown>;

    const output = await Promise.race([
      compiled(input, contextData),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`Execution timed out after ${fn.timeoutMs}ms`)), fn.timeoutMs)
      ),
    ]);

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
