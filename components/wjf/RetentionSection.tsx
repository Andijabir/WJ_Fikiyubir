'use client';

import { useState, type FormEvent } from 'react';
import { Download, Play, Plus, Trash2 } from 'lucide-react';
import type { OverviewData } from './types';

interface RetentionSectionProps {
  data: OverviewData;
  onAdminAction: (endpoint: string, body: unknown) => Promise<boolean>;
  onDownloadExport: (format: 'sql' | 'json') => void;
}

export default function RetentionSection({
  data,
  onAdminAction,
  onDownloadExport,
}: RetentionSectionProps) {
  const [name, setName] = useState('');
  const [target, setTarget] = useState<'analytics_logs' | 'function_logs' | 'notifications' | 'storage_temp'>('analytics_logs');
  const [cronExpression, setCronExpression] = useState('0 2 * * *');
  const [maxAgeDays, setMaxAgeDays] = useState(30);

  async function handleCreatePolicy(e: FormEvent) {
    e.preventDefault();
    const ok = await onAdminAction('/api/admin/retention', {
      action: 'create_policy',
      name,
      target,
      cronExpression,
      maxAgeDays,
    });
    if (ok) {
      setName('');
    }
  }

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleCreatePolicy}
        className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
      >
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900">
            Data Retention Cron Policies
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Schedule automatic log pruning and temporary storage cleanup, or trigger any policy immediately.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <div>
            <label htmlFor="ret-name" className="block text-xs font-medium text-slate-700 mb-1">
              Policy Name
            </label>
            <input
              id="ret-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Weekly Temp Purge"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
            />
          </div>

          <div>
            <label htmlFor="ret-target" className="block text-xs font-medium text-slate-700 mb-1">
              Target Store
            </label>
            <select
              id="ret-target"
              value={target}
              onChange={(e) => setTarget(e.target.value as typeof target)}
              className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md bg-white"
            >
              <option value="analytics_logs">analytics_logs</option>
              <option value="function_logs">function_logs</option>
              <option value="storage_temp">storage_temp</option>
              <option value="notifications">notifications (read)</option>
            </select>
          </div>

          <div>
            <label htmlFor="ret-cron" className="block text-xs font-medium text-slate-700 mb-1">
              Cron Schedule
            </label>
            <input
              id="ret-cron"
              type="text"
              required
              value={cronExpression}
              onChange={(e) => setCronExpression(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
            />
          </div>

          <div>
            <label htmlFor="ret-days" className="block text-xs font-medium text-slate-700 mb-1">
              Max Age (Days)
            </label>
            <input
              id="ret-days"
              type="number"
              min={0}
              max={3650}
              value={maxAgeDays}
              onChange={(e) => setMaxAgeDays(Number(e.target.value))}
              className="w-full px-3 py-2 text-xs font-mono tabular-nums border border-slate-300 rounded-md"
            />
          </div>
        </div>

        <button
          type="submit"
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          Add Retention Cron
        </button>
      </form>

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="p-4 border-b border-slate-200">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Active Retention Jobs ({data.retentionPolicies.length})
          </h2>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 font-medium">
                <th className="py-2.5 px-4">Policy</th>
                <th className="py-2.5 px-4">Target</th>
                <th className="py-2.5 px-4">Cron</th>
                <th className="py-2.5 px-4">Max Age</th>
                <th className="py-2.5 px-4">Last Run</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.retentionPolicies.map((pol) => (
                <tr key={pol.id} className="hover:bg-slate-50">
                  <td className="py-2.5 px-4">
                    <div className="font-medium text-slate-900">{pol.name}</div>
                    <div className={pol.enabled ? 'text-green-700' : 'text-slate-500'}>
                      {pol.enabled ? 'Scheduled' : 'Paused'}
                    </div>
                  </td>
                  <td className="py-2.5 px-4 font-mono text-slate-700">{pol.target}</td>
                  <td className="py-2.5 px-4 font-mono text-slate-700 tabular-nums">
                    {pol.cronExpression}
                  </td>
                  <td className="py-2.5 px-4 font-mono text-slate-700 tabular-nums">
                    {pol.maxAgeDays}d
                  </td>
                  <td className="py-2.5 px-4 font-mono text-slate-500 tabular-nums">
                    {pol.lastRunAt
                      ? `${new Date(pol.lastRunAt).toLocaleString()} (${pol.lastDeletedCount} purged)`
                      : 'Never'}
                  </td>
                  <td className="py-2.5 px-4 text-right space-x-2 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() =>
                        onAdminAction('/api/admin/retention', {
                          action: 'run_now',
                          policyId: pol.id,
                        })
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-slate-800 border border-slate-300 hover:bg-slate-100 rounded"
                    >
                      <Play className="w-3 h-3" aria-hidden="true" />
                      Run Now
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onAdminAction('/api/admin/retention', {
                          action: 'toggle_policy',
                          policyId: pol.id,
                        })
                      }
                      className="text-slate-700 hover:text-slate-900 underline"
                    >
                      {pol.enabled ? 'Pause' : 'Enable'}
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete policy ${pol.name}`}
                      onClick={() =>
                        onAdminAction('/api/admin/retention', {
                          action: 'delete_policy',
                          policyId: pol.id,
                        })
                      }
                      className="inline-flex items-center p-1 text-slate-400 hover:text-red-700"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Zero Vendor Lock-in Portability Box */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h3 className="font-display text-sm font-semibold text-slate-900">
            Zero Vendor Lock-In Data Portability
          </h3>
          <p className="text-xs text-slate-600 mt-0.5">
            Download standard PostgreSQL SQL dumps or portable JSON archives to migrate to any provider at any time.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onDownloadExport('sql')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Export SQL Dump
          </button>
          <button
            type="button"
            onClick={() => onDownloadExport('json')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Export JSON Archive
          </button>
        </div>
      </div>
    </div>
  );
}
