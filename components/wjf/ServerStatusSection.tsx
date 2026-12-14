'use client';

import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { WJF_VERSION_LABEL } from '@/lib/wjf/version';
import type { SystemMetrics } from './types';

interface ServerStatusSectionProps {
  authToken: string;
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatDuration(seconds: number): string {
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  return `${hrs}h ${mins}m ${secs}s`;
}

export default function ServerStatusSection({ authToken }: ServerStatusSectionProps) {
  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [autoRefresh, setAutoRefresh] = useState(false);

  const fetchMetrics = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/system', {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.ok) {
        const data = (await res.json()) as SystemMetrics;
        setMetrics(data);
      }
    } finally {
      setLoading(false);
    }
  }, [authToken]);

  useEffect(() => {
    void fetchMetrics();
  }, [fetchMetrics]);

  useEffect(() => {
    if (!autoRefresh) return;
    const id = setInterval(() => {
      void fetchMetrics();
    }, 3000);
    return () => clearInterval(id);
  }, [autoRefresh, fetchMetrics]);

  if (loading && !metrics) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8 text-sm text-slate-500">
        Reading host system metrics...
      </div>
    );
  }

  if (!metrics) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8 text-sm text-red-700">
        Unable to retrieve server telemetry.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900">
            Host: {metrics.hostname}
          </h2>
          <p className="text-xs text-slate-500 font-mono mt-0.5">
            WJ_Fikiyubir {metrics.wjfVersion ? `v${metrics.wjfVersion} ${metrics.releaseStage || 'BETA'}` : WJF_VERSION_LABEL} · {metrics.platform} · Node {metrics.nodeVersion} · Updated {new Date(metrics.timestamp).toLocaleTimeString()}
          </p>
        </div>

        <div className="flex items-center gap-3">
          <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
              className="accent-teal-700"
            />
            Auto-poll (3s)
          </label>
          <button
            type="button"
            onClick={() => void fetchMetrics()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      {/* Telemetry Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <span className="text-xs text-slate-500">CPU Load Average (1m / 5m / 15m)</span>
          <div className="mt-1 text-lg font-mono font-bold text-slate-900 tabular-nums">
            {metrics.loadAvg.join(' / ')}
          </div>
          <span className="mt-1 block text-xs text-slate-600 truncate" title={metrics.cpuModel}>
            {metrics.cpuCount} cores · {metrics.cpuModel}
          </span>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <span className="text-xs text-slate-500">System Memory</span>
          <div className="mt-1 text-2xl font-display font-bold text-slate-900 tabular-nums">
            {metrics.memory.usedPercent}%
          </div>
          <div className="mt-2 h-1.5 bg-slate-100 rounded-full overflow-hidden">
            <div
              className={`h-full rounded-full ${
                metrics.memory.usedPercent > 85 ? 'bg-red-600' : 'bg-teal-700'
              }`}
              style={{ width: `${metrics.memory.usedPercent}%` }}
            />
          </div>
          <span className="mt-1.5 block text-xs font-mono text-slate-600 tabular-nums">
            {formatBytes(metrics.memory.usedBytes)} / {formatBytes(metrics.memory.totalBytes)}
          </span>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <span className="text-xs text-slate-500">WJF Data Footprint</span>
          <div className="mt-1 text-2xl font-display font-bold text-slate-900 tabular-nums">
            {formatBytes(metrics.disk.wjfUsedBytes)}
          </div>
          <div className="mt-2 h-1.5 bg-slate-100 rounded-full overflow-hidden">
            <div
              className="h-full bg-teal-700 rounded-full"
              style={{ width: `${Math.max(2, metrics.disk.usedPercent)}%` }}
            />
          </div>
          <span className="mt-1.5 block text-xs font-mono text-slate-600 tabular-nums">
            Host FS: {formatBytes(metrics.disk.freeBytes)} avail ({metrics.disk.usedPercent}% used)
          </span>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <span className="text-xs text-slate-500">Runtime Uptime</span>
          <div className="mt-1 text-xl font-mono font-bold text-slate-900 tabular-nums">
            {formatDuration(metrics.processUptimeSec)}
          </div>
          <span className="mt-1 block text-xs font-mono text-slate-600 tabular-nums">
            Host: {formatDuration(metrics.systemUptimeSec)}
          </span>
        </div>
      </div>

      {/* Process & Database Health */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h3 className="font-display text-sm font-semibold text-slate-900">
            Service & Process Health
          </h3>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-slate-200 text-xs">
          <div className="p-4">
            <div className="text-slate-500">WJF Backend RSS / Heap</div>
            <div className="mt-1 font-mono font-semibold text-slate-900 tabular-nums">
              {formatBytes(metrics.memory.processRssBytes)} /{' '}
              {formatBytes(metrics.memory.processHeapUsedBytes)}
            </div>
          </div>
          <div className="p-4">
            <div className="text-slate-500">Data Directory Path</div>
            <div className="mt-1 font-mono text-slate-900 truncate" title={metrics.disk.dataDir}>
              {metrics.disk.dataDir}
            </div>
          </div>
          <div className="p-4">
            <div className="text-slate-500">Database Engine Status</div>
            <div
              className={`mt-1 font-medium ${
                metrics.postgres.connected ? 'text-green-700' : 'text-red-700'
              }`}
            >
              {metrics.postgres.mode === 'postgresql' ? 'PostgreSQL' : 'Embedded SQL'} ·{' '}
              {metrics.postgres.connected ? 'Nominal' : 'Degraded'}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
