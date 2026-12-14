import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdmin } from '@/lib/wjf/auth';
import { sanitizeIdentifier } from '@/lib/wjf/crypto';
import { assertSafeSql, executeEmbeddedSql } from '@/lib/wjf/sql-engine';
import { addNotification, getPostgresPool, getState, saveState } from '@/lib/wjf/store';
import type {
  ColumnType,
  RlsReadPolicy,
  RlsWritePolicy,
  TableColumn,
} from '@/lib/wjf/types';

export async function POST(req: NextRequest) {
  const admin = authenticateAdmin(req);
  if (!admin) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
  }
  const state = getState();

  if (body.action === 'create_table') {
    const tableName = sanitizeIdentifier(String(body.name ?? ''));
    if (!tableName) {
      return NextResponse.json(
        { error: 'Table name must start with a letter/underscore and use alphanumeric/underscore characters' },
        { status: 400 }
      );
    }
    if (state.tables.some((t) => t.name === tableName)) {
      return NextResponse.json({ error: `Table "${tableName}" already exists` }, { status: 409 });
    }

    const rawCols = Array.isArray(body.columns) ? body.columns : [];
    const columns: TableColumn[] = [
      { name: 'id', type: 'uuid', nullable: false, primaryKey: true },
    ];
    const allowedTypes = new Set<ColumnType>([
      'uuid',
      'text',
      'integer',
      'boolean',
      'timestamptz',
      'jsonb',
    ]);

    for (const col of rawCols) {
      const colName = sanitizeIdentifier(String(col?.name ?? ''));
      if (!colName || colName === 'id' || colName === 'created_at') continue;
      const colType: ColumnType = allowedTypes.has(col?.type) ? col.type : 'text';
      columns.push({
        name: colName,
        type: colType,
        nullable: Boolean(col?.nullable ?? true),
      });
    }
    columns.push({ name: 'created_at', type: 'timestamptz', nullable: false });

    state.tables.push({
      name: tableName,
      createdAt: new Date().toISOString(),
      columns,
      rows: [],
      rls: {
        enabled: true,
        readPolicy: 'authenticated',
        writePolicy: 'authenticated',
        ownerColumn: 'owner_id',
      },
    });
    saveState(state);

    return NextResponse.json({ ok: true, tableName });
  }

  if (body.action === 'update_rls') {
    const table = state.tables.find((t) => t.name === body.tableName);
    if (!table) {
      return NextResponse.json({ error: 'Table not found' }, { status: 404 });
    }
    const rawRead = String(body.readPolicy ?? '');
    const rawWrite = String(body.writePolicy ?? '');
    const readPolicy: RlsReadPolicy =
      rawRead === 'public' || rawRead === 'authenticated' || rawRead === 'owner_only' || rawRead === 'admin_only'
        ? rawRead
        : 'authenticated';
    const writePolicy: RlsWritePolicy =
      rawWrite === 'authenticated' || rawWrite === 'owner_only' || rawWrite === 'admin_only'
        ? rawWrite
        : 'authenticated';
    const ownerColumn = sanitizeIdentifier(String(body.ownerColumn ?? 'owner_id')) ?? 'owner_id';

    table.rls = {
      enabled: Boolean(body.enabled),
      readPolicy,
      writePolicy,
      ownerColumn,
    };
    saveState(state);
    addNotification({
      category: 'security',
      severity: 'info',
      title: `RLS Updated: ${table.name}`,
      message: `RLS=${table.rls.enabled ? 'ON' : 'OFF'} (read: ${readPolicy}, write: ${writePolicy})`,
    });
    return NextResponse.json({ ok: true, rls: table.rls });
  }

  if (body.action === 'insert_row') {
    const table = state.tables.find((t) => t.name === body.tableName);
    if (!table) {
      return NextResponse.json({ error: 'Table not found' }, { status: 404 });
    }

    const rowInput = (body.row && typeof body.row === 'object' ? body.row : {}) as Record<
      string,
      unknown
    >;
    const newRow: Record<string, unknown> = {
      id: crypto.randomUUID(),
      created_at: new Date().toISOString(),
    };

    for (const col of table.columns) {
      if (col.name === 'id' || col.name === 'created_at') continue;
      const rawVal = rowInput[col.name];
      if (rawVal === undefined || rawVal === '') {
        if (!col.nullable) {
          return NextResponse.json(
            { error: `Column "${col.name}" cannot be empty` },
            { status: 400 }
          );
        }
        newRow[col.name] = null;
      } else if (col.type === 'integer') {
        const parsed = Number(rawVal);
        if (Number.isNaN(parsed)) {
          return NextResponse.json(
            { error: `Column "${col.name}" requires an integer` },
            { status: 400 }
          );
        }
        newRow[col.name] = Math.trunc(parsed);
      } else if (col.type === 'boolean') {
        newRow[col.name] = rawVal === true || rawVal === 'true' || rawVal === '1';
      } else if (col.type === 'jsonb' && typeof rawVal === 'string') {
        try {
          newRow[col.name] = JSON.parse(rawVal);
        } catch {
          return NextResponse.json(
            { error: `Column "${col.name}" must be valid JSON` },
            { status: 400 }
          );
        }
      } else {
        newRow[col.name] = rawVal;
      }
    }

    table.rows.unshift(newRow);
    saveState(state);
    return NextResponse.json({ ok: true, row: newRow });
  }

  if (body.action === 'delete_row') {
    const table = state.tables.find((t) => t.name === body.tableName);
    if (!table) {
      return NextResponse.json({ error: 'Table not found' }, { status: 404 });
    }
    table.rows = table.rows.filter((r) => r.id !== body.rowId);
    saveState(state);
    return NextResponse.json({ ok: true });
  }

  if (body.action === 'delete_table') {
    state.tables = state.tables.filter((t) => t.name !== body.tableName);
    saveState(state);
    return NextResponse.json({ ok: true });
  }

  if (body.action === 'run_sql') {
    const query = String(body.query ?? '');
    try {
      assertSafeSql(query);
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : 'SQL anti-injection policy blocked query' },
        { status: 400 }
      );
    }

    const pool = getPostgresPool();
    if (pool && body.target === 'postgresql') {
      let client: PoolClient | null = null;
      try {
        client = await pool.connect();
        await client.query('SET statement_timeout = 5000');
        const result = await client.query(query);
        const columns = result.fields.map((f) => f.name);
        return NextResponse.json({
          ok: true,
          engine: 'postgresql',
          columns,
          rows: result.rows,
          rowCount: result.rowCount ?? result.rows.length,
          message: `Executed on PostgreSQL (${result.rowCount ?? result.rows.length} row(s))`,
        });
      } catch (err) {
        return NextResponse.json(
          { error: err instanceof Error ? err.message : 'PostgreSQL query error' },
          { status: 400 }
        );
      } finally {
        if (client) {
          await client.query('RESET statement_timeout').catch(() => {});
          client.release();
        }
      }
    }

    try {
      const result = executeEmbeddedSql(state.tables, query);
      if (result.mutated) {
        saveState(state);
      }
      return NextResponse.json({
        ok: true,
        engine: 'embedded',
        ...result,
      });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : 'SQL execution error' },
        { status: 400 }
      );
    }
  }

  return NextResponse.json({ error: 'Unsupported database action' }, { status: 400 });
}
