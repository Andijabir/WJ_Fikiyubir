'use client';

import { useState, type FormEvent } from 'react';
import { Bell, CheckCheck, Plus, Send, Trash2 } from 'lucide-react';
import type { OverviewData } from './types';

interface NotificationsSectionProps {
  data: OverviewData;
  onAdminAction: (endpoint: string, body: unknown) => Promise<boolean>;
}

export default function NotificationsSection({
  data,
  onAdminAction,
}: NotificationsSectionProps) {
  const [name, setName] = useState('');
  const [event, setEvent] = useState<'auth.signup' | 'storage.upload' | 'retention.run' | 'error.spike'>('error.spike');
  const [targetUrl, setTargetUrl] = useState('');

  async function handleCreateWebhook(e: FormEvent) {
    e.preventDefault();
    const ok = await onAdminAction('/api/admin/notifications', {
      action: 'create_webhook',
      name,
      event,
      targetUrl,
    });
    if (ok) {
      setName('');
      setTargetUrl('');
    }
  }

  const unreadCount = data.notifications.filter((n) => !n.read).length;

  return (
    <div className="space-y-6">
      {/* Notification Feed */}
      <div className="bg-white border border-slate-200 rounded-lg">
        <div className="p-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <Bell className="w-4 h-4 text-slate-700" aria-hidden="true" />
            <h2 className="font-display text-base font-semibold text-slate-900">
              System Notifications ({unreadCount} unread)
            </h2>
          </div>
          <button
            type="button"
            onClick={() =>
              onAdminAction('/api/admin/notifications', { action: 'mark_all_read' })
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md whitespace-nowrap"
          >
            <CheckCheck className="w-3.5 h-3.5" aria-hidden="true" />
            Mark All Read
          </button>
        </div>

        {data.notifications.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No notifications recorded.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {data.notifications.map((n) => (
              <div
                key={n.id}
                className={`px-4 py-3 flex flex-wrap items-start justify-between gap-3 ${
                  n.read ? 'bg-white' : 'bg-teal-50/40'
                }`}
              >
                <div>
                  <div className="flex items-center gap-2 text-xs">
                    <span
                      className={`font-semibold ${
                        n.severity === 'error'
                          ? 'text-red-700'
                          : n.severity === 'warning'
                          ? 'text-amber-700'
                          : 'text-teal-700'
                      }`}
                    >
                      {n.severity.toUpperCase()}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono text-slate-500">{n.category}</span>
                    {!n.read && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-medium text-slate-900">Unread</span>
                      </>
                    )}
                  </div>
                  <div className="text-sm font-medium text-slate-900 mt-0.5">{n.title}</div>
                  <div className="text-xs text-slate-600 mt-0.5">{n.message}</div>
                </div>
                <span className="text-xs font-mono text-slate-500 tabular-nums">
                  {new Date(n.createdAt).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Outbound Alert Webhooks */}
      <form
        onSubmit={handleCreateWebhook}
        className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
      >
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900">
            Outbound Notification Webhooks
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Forward real-time alerts to Discord, Slack, or custom HTTPS endpoints. Private/loopback IPs are blocked.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <input
            type="text"
            required
            aria-label="Webhook name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ops Slack Alert"
            className="px-3 py-2 text-xs border border-slate-300 rounded-md"
          />
          <select
            aria-label="Webhook trigger event"
            value={event}
            onChange={(e) => setEvent(e.target.value as typeof event)}
            className="px-3 py-2 text-xs font-mono border border-slate-300 rounded-md bg-white"
          >
            <option value="error.spike">error.spike</option>
            <option value="auth.signup">auth.signup</option>
            <option value="storage.upload">storage.upload</option>
            <option value="retention.run">retention.run</option>
          </select>
          <input
            type="url"
            required
            aria-label="Webhook HTTPS URL"
            value={targetUrl}
            onChange={(e) => setTargetUrl(e.target.value)}
            placeholder="https://hooks.example.com/wjf"
            className="px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
          />
          <button
            type="submit"
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            Add Webhook
          </button>
        </div>

        {data.webhooks.length > 0 && (
          <div className="pt-2 divide-y divide-slate-100 border-t border-slate-200">
            {data.webhooks.map((wh) => (
              <div
                key={wh.id}
                className="py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs"
              >
                <div>
                  <span className="font-semibold text-slate-900">{wh.name}</span>
                  <span className="mx-2 text-slate-400">·</span>
                  <span className="font-mono text-slate-600">{wh.event}</span>
                  <span className="mx-2 text-slate-400">·</span>
                  <span className="font-mono text-slate-500">{wh.targetUrl}</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      onAdminAction('/api/admin/notifications', {
                        action: 'test_webhook',
                        webhookId: wh.id,
                      })
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-slate-700 border border-slate-300 hover:bg-slate-50 rounded"
                  >
                    <Send className="w-3 h-3" aria-hidden="true" />
                    Test
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete webhook ${wh.name}`}
                    onClick={() =>
                      onAdminAction('/api/admin/notifications', {
                        action: 'delete_webhook',
                        webhookId: wh.id,
                      })
                    }
                    className="p-1 text-slate-400 hover:text-red-700"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </form>
    </div>
  );
}
