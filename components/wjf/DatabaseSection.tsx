'use client';

import { useState, type FormEvent } from 'react';
import { Download, Play, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import type { DbTable, RlsReadPolicy, RlsWritePolicy } from '@/lib/wjf/types';
import type { ColumnType, OverviewData } from './types';

function RlsPolicyBar({
  table,
  onAdminAction,
}: {
  table: DbTable;
  onAdminAction: (endpoint: string, body: unknown) => Promise<boolean>;
}) {
  const [enabled, setEnabled] = useState(table.rls?.enabled ?? true);
  const [readPolicy, setReadPolicy] = useState<RlsReadPolicy>(
    table.rls?.readPolicy ?? 'authenticated'
  );
  const [writePolicy, setWritePolicy] = useState<RlsWritePolicy>(
    table.rls?.writePolicy ?? 'authenticated'
  );
  const [ownerColumn, setOwnerColumn] = useState(table.rls?.ownerColumn ?? 'owner_id');
  const [saving, setSaving] = useState(false);

  async function handleSave() {
    setSaving(true);
    try {
      await onAdminAction('/api/admin/db', {
        action: 'update_rls',
        tableName: table.name,
        enabled,
        readPolicy,
        writePolicy,
        ownerColumn,
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center gap-3 text-xs">
      <div className="flex items-center gap-1.5 font-medium text-slate-800 mr-1">
        <ShieldCheck className="w-3.5 h-3.5 text-teal-700" aria-hidden="true" />
        <span>RLS</span>
      </div>

      <label className="inline-flex items-center gap-1.5 text-slate-700 cursor-pointer">
        <input
          type="checkbox"
          aria-label={`Enable RLS for ${table.name}`}
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
          className="accent-teal-700"
        />
        <span>Enforced</span>
      </label>

      <label className="inline-flex items-center gap-1.5 text-slate-600">
        <span>Read:</span>
        <select
          aria-label={`Read RLS policy for ${table.name}`}
          value={readPolicy}
          onChange={(e) => setReadPolicy(e.target.value as RlsReadPolicy)}
          className="px-2 py-1 text-xs font-mono border border-slate-300 rounded bg-white text-slate-900"
        >
          <option value="public">public</option>
          <option value="authenticated">authenticated</option>
          <option value="owner_only">owner_only</option>
          <option value="admin_only">admin_only</option>
        </select>
      </label>

      <label className="inline-flex items-center gap-1.5 text-slate-600">
        <span>Write:</span>
        <select
          aria-label={`Write RLS policy for ${table.name}`}
          value={writePolicy}
          onChange={(e) => setWritePolicy(e.target.value as RlsWritePolicy)}
          className="px-2 py-1 text-xs font-mono border border-slate-300 rounded bg-white text-slate-900"
        >
          <option value="authenticated">authenticated</option>
          <option value="owner_only">owner_only</option>
          <option value="admin_only">admin_only</option>
        </select>
      </label>

      <label className="inline-flex items-center gap-1.5 text-slate-600">
        <span>Owner Col:</span>
        <input
          type="text"
          aria-label={`Owner column for ${table.name}`}
          value={ownerColumn}
          onChange={(e) => setOwnerColumn(e.target.value)}
          className="w-24 px-2 py-1 text-xs font-mono border border-slate-300 rounded bg-white text-slate-900"
        />
      </label>

      <button
        type="button"
        disabled={saving}
        onClick={handleSave}
        className="ml-auto px-3 py-1 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded whitespace-nowrap"
      >
        {saving ? 'Saving...' : 'Save RLS'}
      </button>
    </div>
  );
}

interface DatabaseSectionProps {
  data: OverviewData;
  authToken: string;
  onAdminAction: (endpoint: string, body: unknown) => Promise<boolean>;
  onDownloadExport: (format: 'sql' | 'json') => void;
  onRefresh: () => Promise<void>;
}

export default function DatabaseSection({
  data,
  authToken,
  onAdminAction,
  onDownloadExport,
  onRefresh,
}: DatabaseSectionProps) {
  const [activeTable, setActiveTable] = useState<string>(data.tables[0]?.name ?? '');
  const [newTableName, setNewTableName] = useState('');
  const [newColName, setNewColName] = useState('title');
  const [newColType, setNewColType] = useState<ColumnType>('text');
  const [rowDraft, setRowDraft] = useState<Record<string, string>>({});

  const [sqlInput, setSqlInput] = useState('SELECT * FROM posts LIMIT 20;');
  const [sqlOutput, setSqlOutput] = useState<{
    columns: string[];
    rows: Record<string, unknown>[];
    message: string;
    engine?: string;
  } | null>(null);
  const [sqlError, setSqlError] = useState<string | null>(null);
  const [runningSql, setRunningSql] = useState(false);
  const [refreshingTables, setRefreshingTables] = useState(false);

  const selectedTable = data.tables.find((t) => t.name === activeTable) ?? data.tables[0] ?? null;

  async function handleRefreshTables() {
    setRefreshingTables(true);
    try {
      await onRefresh();
    } finally {
      setRefreshingTables(false);
    }
  }

  async function handleCreateTable(e: FormEvent) {
    e.preventDefault();
    const ok = await onAdminAction('/api/admin/db', {
      action: 'create_table',
      name: newTableName,
      columns: [{ name: newColName, type: newColType, nullable: false }],
    });
    if (ok) {
      setActiveTable(newTableName.trim());
      setNewTableName('');
    }
  }

  async function handleInsertRow(e: FormEvent) {
    e.preventDefault();
    if (!selectedTable) return;
    const ok = await onAdminAction('/api/admin/db', {
      action: 'insert_row',
      tableName: selectedTable.name,
      row: rowDraft,
    });
    if (ok) {
      setRowDraft({});
    }
  }

  async function handleRunSql(e: FormEvent) {
    e.preventDefault();
    setSqlError(null);
    setRunningSql(true);
    try {
      const res = await fetch('/api/admin/db', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          action: 'run_sql',
          query: sqlInput,
          target: data.postgres.mode === 'postgresql' && data.postgres.connected ? 'postgresql' : 'embedded',
        }),
      });
      const out = await res.json();
      if (!res.ok) {
        setSqlError(out.error || 'SQL execution failed');
        return;
      }
      setSqlOutput(out);
      if (out.mutated) {
        await onRefresh();
      }
    } catch {
      setSqlError('Network error running SQL query');
    } finally {
      setRunningSql(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* PostgreSQL Engine Status Banner */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <span>
              {data.postgres.mode === 'postgresql'
                ? 'PostgreSQL External Cluster'
                : 'WJF Embedded Relational Engine'}
            </span>
            <span aria-hidden="true">·</span>
            <span
              className={`text-xs font-medium ${
                data.postgres.connected ? 'text-green-700' : 'text-red-700'
              }`}
            >
              {data.postgres.connected ? 'Connected' : 'Connection Error'}
            </span>
          </div>
          <p className="text-xs text-slate-500 font-mono mt-0.5">
            {data.postgres.version || data.postgres.error}
          </p>
        </div>
        <button
          type="button"
          onClick={() => onDownloadExport('sql')}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md whitespace-nowrap"
        >
          <Download className="w-3.5 h-3.5" aria-hidden="true" />
          Export PostgreSQL DDL (.sql)
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
        {/* Table List & Create Table */}
        <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-4">
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Tables ({data.tables.length})
              </h2>
              <button
                type="button"
                aria-label="Refresh tables"
                disabled={refreshingTables}
                onClick={() => void handleRefreshTables()}
                className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-teal-700 hover:text-teal-800 hover:bg-teal-50 rounded whitespace-nowrap"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${refreshingTables ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                Refresh
              </button>
            </div>
            <div className="space-y-1">
              {data.tables.map((t) => (
                <button
                  key={t.name}
                  type="button"
                  onClick={() => setActiveTable(t.name)}
                  className={`w-full flex items-center justify-between px-3 py-2 text-xs rounded-md transition-colors ${
                    selectedTable?.name === t.name
                      ? 'bg-teal-50 text-teal-900 font-semibold'
                      : 'text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <span className="font-mono truncate">{t.name}</span>
                  <span className="font-mono tabular-nums text-slate-500">
                    {t.rows.length}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <form onSubmit={handleCreateTable} className="pt-4 border-t border-slate-200 space-y-2.5">
            <h3 className="text-xs font-semibold text-slate-800">New Table</h3>
            <input
              type="text"
              required
              aria-label="New table name"
              value={newTableName}
              onChange={(e) => setNewTableName(e.target.value)}
              placeholder="table_name"
              className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                required
                aria-label="Initial column name"
                value={newColName}
                onChange={(e) => setNewColName(e.target.value)}
                placeholder="column"
                className="px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
              />
              <select
                aria-label="Initial column type"
                value={newColType}
                onChange={(e) => setNewColType(e.target.value as ColumnType)}
                className="px-2 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white"
              >
                <option value="text">text</option>
                <option value="integer">integer</option>
                <option value="boolean">boolean</option>
                <option value="jsonb">jsonb</option>
                <option value="timestamptz">timestamptz</option>
              </select>
            </div>
            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              Create Table
            </button>
          </form>
        </div>

        {/* Selected Table Rows & Insert */}
        <div className="lg:col-span-3 space-y-6">
          {selectedTable ? (
            <div className="bg-white border border-slate-200 rounded-lg">
              <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-base font-semibold text-slate-900 font-mono">
                    {selectedTable.name}
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {selectedTable.columns.map((c) => `${c.name}:${c.type}`).join(' · ')}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-xs font-mono text-slate-500 tabular-nums">
                    Endpoint: /api/v1/db/{selectedTable.name}
                  </span>
                  <button
                    type="button"
                    aria-label={`Refresh rows for ${selectedTable.name}`}
                    disabled={refreshingTables}
                    onClick={() => void handleRefreshTables()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${refreshingTables ? 'animate-spin text-teal-700' : ''}`}
                      aria-hidden="true"
                    />
                    Refresh Rows
                  </button>
                </div>
              </div>

              <RlsPolicyBar
                key={selectedTable.name}
                table={selectedTable}
                onAdminAction={onAdminAction}
              />

              {/* Insert Row Inline Form */}
              <form
                onSubmit={handleInsertRow}
                className="p-4 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-end gap-3"
              >
                {selectedTable.columns
                  .filter((c) => c.name !== 'id' && c.name !== 'created_at')
                  .map((col) => (
                    <div key={col.name} className="flex-1 min-w-[140px]">
                      <label className="block text-xs font-mono text-slate-600 mb-1">
                        {col.name} ({col.type})
                      </label>
                      {col.type === 'boolean' ? (
                        <select
                          value={rowDraft[col.name] ?? 'true'}
                          onChange={(e) =>
                            setRowDraft((prev) => ({ ...prev, [col.name]: e.target.value }))
                          }
                          className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                        >
                          <option value="true">true</option>
                          <option value="false">false</option>
                        </select>
                      ) : (
                        <input
                          type={col.type === 'integer' ? 'number' : 'text'}
                          required={!col.nullable}
                          value={rowDraft[col.name] ?? ''}
                          onChange={(e) =>
                            setRowDraft((prev) => ({ ...prev, [col.name]: e.target.value }))
                          }
                          placeholder={col.type}
                          className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                        />
                      )}
                    </div>
                  ))}
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  Insert Row
                </button>
              </form>

              {/* Rows Grid */}
              {selectedTable.rows.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500">
                  Table &ldquo;{selectedTable.name}&rdquo; has no rows yet. Insert one above or via <span className="font-mono">POST /api/v1/db/{selectedTable.name}</span>.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500 font-mono">
                        {selectedTable.columns.map((c) => (
                          <th key={c.name} className="py-2 px-2.5 font-medium whitespace-nowrap">
                            {c.name}
                          </th>
                        ))}
                        <th className="py-2 px-2.5 text-right whitespace-nowrap">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 font-mono">
                      {selectedTable.rows.map((row, idx) => (
                        <tr key={String(row.id ?? idx)} className="hover:bg-slate-50">
                          {selectedTable.columns.map((c) => (
                            <td
                              key={c.name}
                              className={`py-2 px-2.5 text-slate-700 truncate tabular-nums ${
                                c.name === 'id' || c.name === 'created_at'
                                  ? 'max-w-[112px]'
                                  : 'max-w-[165px]'
                              }`}
                              title={
                                row[c.name] === null || row[c.name] === undefined
                                  ? 'null'
                                  : String(row[c.name])
                              }
                            >
                              {row[c.name] === null || row[c.name] === undefined
                                ? 'null'
                                : typeof row[c.name] === 'object'
                                ? JSON.stringify(row[c.name])
                                : String(row[c.name])}
                            </td>
                          ))}
                          <td className="py-2 px-2.5 text-right whitespace-nowrap">
                            <button
                              type="button"
                              aria-label={`Delete row ${String(row.id ?? idx)}`}
                              onClick={() =>
                                onAdminAction('/api/admin/db', {
                                  action: 'delete_row',
                                  tableName: selectedTable.name,
                                  rowId: row.id,
                                })
                              }
                              className="text-slate-400 hover:text-red-700 p-1"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : null}

          {/* SQL Console */}
          <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                SQL Query Console
              </h3>
              <span className="text-xs text-slate-500">
                Supports SELECT (ORDER BY / LIMIT), INSERT, UPDATE, DELETE, CREATE/ALTER/DROP TABLE, SHOW TABLES
              </span>
            </div>
            <form onSubmit={handleRunSql} className="space-y-3">
              <textarea
                rows={3}
                aria-label="SQL query editor"
                value={sqlInput}
                onChange={(e) => setSqlInput(e.target.value)}
                className="w-full p-3 text-xs font-mono bg-slate-900 text-slate-100 rounded-md focus:outline-none"
              />
              <div className="flex items-center justify-between">
                <button
                  type="submit"
                  disabled={runningSql}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md whitespace-nowrap"
                >
                  <Play className="w-3.5 h-3.5" aria-hidden="true" />
                  {runningSql ? 'Executing...' : 'Run Query'}
                </button>
                {sqlOutput && (
                  <span className="text-xs text-slate-600">{sqlOutput.message}</span>
                )}
              </div>
            </form>

            {sqlError && (
              <div className="text-xs text-red-700 bg-red-50 border border-red-200 px-3 py-2 rounded-md">
                {sqlError}
              </div>
            )}

            {sqlOutput && sqlOutput.rows.length > 0 && (
              <div className="overflow-x-auto border border-slate-200 rounded-md">
                <table className="w-full text-left border-collapse text-xs font-mono">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      {sqlOutput.columns.map((c) => (
                        <th key={c} className="py-2 px-3 font-medium">
                          {c}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {sqlOutput.rows.map((r, idx) => (
                      <tr key={idx}>
                        {sqlOutput.columns.map((c) => (
                          <td key={c} className="py-2 px-3 text-slate-800 max-w-[240px] truncate">
                            {String(r[c] ?? 'null')}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
