'use client';

import { useState } from 'react';
import type { OverviewData } from './types';

interface AnalyticsSectionProps {
  data: OverviewData;
}

export default function AnalyticsSection({ data }: AnalyticsSectionProps) {
  const [sourceFilter, setSourceFilter] = useState<string>('all');

  const events =
    sourceFilter === 'all'
      ? data.analytics
      : data.analytics.filter((e) => e.source === sourceFilter);

  const totalCount = events.length;
  const errorCount = events.filter((e) => e.status >= 400).length;
  const avgLatency =
    totalCount > 0
      ? Math.round(events.reduce((sum, e) => sum + e.latencyMs, 0) / totalCount)
      : 0;

  // Group requests by source for visual bar distribution
  const sources = ['public_api', 'storage', 'function', 'gateway', 'mcp'] as const;
  const sourceCounts = sources.map((src) => ({
    src,
    count: data.analytics.filter((e) => e.source === src).length,
  }));
  const maxSourceCount = Math.max(1, ...sourceCounts.map((s) => s.count));

  return (
    <div className="space-y-6">
      {/* KPI Row */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <span className="text-xs text-slate-500">Captured Requests</span>
          <div className="mt-1 text-2xl font-display font-bold text-slate-900 tabular-nums">
            {totalCount}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <span className="text-xs text-slate-500">Average Latency</span>
          <div className="mt-1 text-2xl font-display font-bold text-slate-900 tabular-nums">
            {avgLatency} ms
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <span className="text-xs text-slate-500">4xx / 5xx Responses</span>
          <div
            className={`mt-1 text-2xl font-display font-bold tabular-nums ${
              errorCount > 0 ? 'text-amber-700' : 'text-green-700'
            }`}
          >
            {errorCount}
          </div>
        </div>
      </div>

      {/* Distribution Bar Chart */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Traffic by Subsystem
          </h2>
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {(['all', ...sources] as const).map((src) => (
              <button
                key={src}
                type="button"
                onClick={() => setSourceFilter(src)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap ${
                  sourceFilter === src
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {src}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-2.5">
          {sourceCounts.map((item) => {
            const pct = Math.round((item.count / maxSourceCount) * 100);
            return (
              <div key={item.src} className="flex items-center gap-3 text-xs">
                <span className="w-24 font-mono text-slate-700">{item.src}</span>
                <div className="flex-1 h-2.5 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-teal-700 rounded-full"
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <span className="w-10 text-right font-mono tabular-nums text-slate-700">
                  {item.count}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Live Request Log Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="p-4 border-b border-slate-200">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Recent API Telemetry
          </h2>
        </div>
        {events.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No requests recorded for this filter yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs font-mono">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 px-4 font-medium">Method</th>
                  <th className="py-2 px-4 font-medium">Path</th>
                  <th className="py-2 px-4 font-medium">Status</th>
                  <th className="py-2 px-4 font-medium text-right">Latency</th>
                  <th className="py-2 px-4 font-medium text-right">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {events.slice(0, 40).map((ev) => (
                  <tr key={ev.id} className="hover:bg-slate-50">
                    <td className="py-2 px-4 font-semibold text-slate-800">{ev.method}</td>
                    <td className="py-2 px-4 text-slate-700 max-w-sm truncate">{ev.path}</td>
                    <td className="py-2 px-4">
                      <span
                        className={
                          ev.status >= 400 ? 'text-red-700 font-semibold' : 'text-green-700 font-semibold'
                        }
                      >
                        {ev.status}
                      </span>
                    </td>
                    <td className="py-2 px-4 text-right tabular-nums text-slate-700">
                      {ev.latencyMs}ms
                    </td>
                    <td className="py-2 px-4 text-right tabular-nums text-slate-500">
                      {new Date(ev.createdAt).toLocaleTimeString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
