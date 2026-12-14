'use client';

import { useState, type FormEvent } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { OverviewData } from './types';

interface GatewaySectionProps {
  data: OverviewData;
  origin: string;
  onAdminAction: (endpoint: string, body: unknown) => Promise<boolean>;
}

export default function GatewaySection({
  data,
  origin,
  onAdminAction,
}: GatewaySectionProps) {
  const [pathPrefix, setPathPrefix] = useState('/custom-feed');
  const [method, setMethod] = useState<'ALL' | 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'>('GET');
  const [targetType, setTargetType] = useState<'table' | 'function' | 'upstream'>('table');
  const [targetValue, setTargetValue] = useState(data.tables[0]?.name ?? 'posts');
  const [requireApiKey, setRequireApiKey] = useState(false);
  const [rateLimitPerMin, setRateLimitPerMin] = useState(120);

  async function handleCreateRoute(e: FormEvent) {
    e.preventDefault();
    const ok = await onAdminAction('/api/admin/gateway', {
      action: 'create_route',
      pathPrefix,
      method,
      targetType,
      targetValue,
      requireApiKey,
      rateLimitPerMin,
    });
    if (ok) {
      setPathPrefix('/route-' + Math.floor(Math.random() * 100));
    }
  }

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleCreateRoute}
        className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
      >
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900">
            Create Gateway Route
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Routes expose <span className="font-mono">/api/v1/gw&lt;prefix&gt;</span> directly to tables, edge functions, or external HTTPS upstreams.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div>
            <label htmlFor="gw-method" className="block text-xs font-medium text-slate-700 mb-1">
              Method
            </label>
            <select
              id="gw-method"
              value={method}
              onChange={(e) => setMethod(e.target.value as typeof method)}
              className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md bg-white"
            >
              <option value="GET">GET</option>
              <option value="POST">POST</option>
              <option value="PUT">PUT</option>
              <option value="PATCH">PATCH</option>
              <option value="DELETE">DELETE</option>
              <option value="ALL">ALL</option>
            </select>
          </div>

          <div>
            <label htmlFor="gw-prefix" className="block text-xs font-medium text-slate-700 mb-1">
              Path Prefix
            </label>
            <input
              id="gw-prefix"
              type="text"
              required
              value={pathPrefix}
              onChange={(e) => setPathPrefix(e.target.value)}
              placeholder="/public-posts"
              className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
            />
          </div>

          <div>
            <label htmlFor="gw-type" className="block text-xs font-medium text-slate-700 mb-1">
              Target Type
            </label>
            <select
              id="gw-type"
              value={targetType}
              onChange={(e) => setTargetType(e.target.value as typeof targetType)}
              className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md bg-white"
            >
              <option value="table">Table</option>
              <option value="function">Function</option>
              <option value="upstream">Upstream URL</option>
            </select>
          </div>

          <div>
            <label htmlFor="gw-target" className="block text-xs font-medium text-slate-700 mb-1">
              Target Name / URL
            </label>
            <input
              id="gw-target"
              type="text"
              required
              value={targetValue}
              onChange={(e) => setTargetValue(e.target.value)}
              placeholder="posts"
              className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
            />
          </div>

          <div>
            <label htmlFor="gw-rate" className="block text-xs font-medium text-slate-700 mb-1">
              Rate Limit / Min
            </label>
            <input
              id="gw-rate"
              type="number"
              min={10}
              max={10000}
              value={rateLimitPerMin}
              onChange={(e) => setRateLimitPerMin(Number(e.target.value))}
              className="w-full px-3 py-2 text-xs font-mono tabular-nums border border-slate-300 rounded-md"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4">
          <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={requireApiKey}
              onChange={(e) => setRequireApiKey(e.target.checked)}
              className="accent-teal-700"
            />
            Require WJF API Token on this gateway route
          </label>
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            Add Gateway Route
          </button>
        </div>
      </form>

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="p-4 border-b border-slate-200">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Configured Gateway Rules ({data.gatewayRoutes.length})
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 font-medium">
                <th className="py-2.5 px-4">Method & Route</th>
                <th className="py-2.5 px-4">Target</th>
                <th className="py-2.5 px-4">Auth</th>
                <th className="py-2.5 px-4">Rate Limit</th>
                <th className="py-2.5 px-4">State</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono">
              {data.gatewayRoutes.map((route) => (
                <tr key={route.id} className="hover:bg-slate-50">
                  <td className="py-2.5 px-4 text-slate-900">
                    <span className="font-semibold">{route.method}</span>{' '}
                    <span>{origin ? `${origin}` : ''}/api/v1/gw{route.pathPrefix}</span>
                  </td>
                  <td className="py-2.5 px-4 text-slate-700">
                    {route.targetType}: {route.targetValue}
                  </td>
                  <td className="py-2.5 px-4 font-sans text-slate-700">
                    {route.requireApiKey ? 'API Key' : 'Open'}
                  </td>
                  <td className="py-2.5 px-4 tabular-nums text-slate-700">
                    {route.rateLimitPerMin}/min
                  </td>
                  <td className="py-2.5 px-4 font-sans">
                    <span className={route.enabled ? 'text-green-700 font-medium' : 'text-slate-500'}>
                      {route.enabled ? 'Enabled' : 'Disabled'}
                    </span>
                  </td>
                  <td className="py-2.5 px-4 text-right font-sans space-x-2">
                    <button
                      type="button"
                      onClick={() =>
                        onAdminAction('/api/admin/gateway', {
                          action: 'toggle_route',
                          routeId: route.id,
                        })
                      }
                      className="text-slate-700 hover:text-slate-900 underline"
                    >
                      {route.enabled ? 'Disable' : 'Enable'}
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete gateway route ${route.pathPrefix}`}
                      onClick={() =>
                        onAdminAction('/api/admin/gateway', {
                          action: 'delete_route',
                          routeId: route.id,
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
    </div>
  );
}
