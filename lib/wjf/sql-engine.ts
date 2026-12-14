import type { ColumnType, DbTable, TableColumn, WjfState } from './types';
import { sanitizeIdentifier } from './crypto';

export interface SqlResult {
  columns: string[];
  rows: Record<string, unknown>[];
  rowCount: number;
  message: string;
  mutated?: boolean;
}

const PG_TYPE_MAP: Record<ColumnType, string> = {
  uuid: 'UUID',
  text: 'TEXT',
  integer: 'INTEGER',
  boolean: 'BOOLEAN',
  timestamptz: 'TIMESTAMPTZ',
  jsonb: 'JSONB',
};

export function exportToPostgresSql(state: WjfState): string {
  const lines: string[] = [
    '-- WJ_Fikiyubir (WJF) PostgreSQL Schema & Seed Export',
    `-- Exported at ${new Date().toISOString()}`,
    '',
    'CREATE EXTENSION IF NOT EXISTS "pgcrypto";',
    '',
  ];

  for (const table of state.tables) {
    const colDefs = table.columns.map((col) => {
      const pgType = PG_TYPE_MAP[col.type] ?? 'TEXT';
      const nullClause = col.nullable ? '' : ' NOT NULL';
      const pkClause = col.primaryKey ? ' PRIMARY KEY' : '';
      const defaultClause =
        col.primaryKey && col.type === 'uuid'
          ? ' DEFAULT gen_random_uuid()'
          : col.type === 'timestamptz' && !col.nullable
          ? ' DEFAULT NOW()'
          : '';
      return `  "${col.name}" ${pgType}${pkClause}${defaultClause}${nullClause}`;
    });

    lines.push(`CREATE TABLE IF NOT EXISTS "${table.name}" (`);
    lines.push(colDefs.join(',\n'));
    lines.push(');');
    lines.push('');

    for (const row of table.rows) {
      const keys = table.columns.map((c) => c.name).filter((k) => row[k] !== undefined);
      if (keys.length === 0) continue;
      const colsSql = keys.map((k) => `"${k}"`).join(', ');
      const valsSql = keys
        .map((k) => {
          const val = row[k];
          if (val === null) return 'NULL';
          if (typeof val === 'number' || typeof val === 'boolean') return String(val);
          if (typeof val === 'object') {
            return `'${JSON.stringify(val).replace(/'/g, "''")}'::jsonb`;
          }
          return `'${String(val).replace(/'/g, "''")}'`;
        })
        .join(', ');
      lines.push(`INSERT INTO "${table.name}" (${colsSql}) VALUES (${valsSql}) ON CONFLICT DO NOTHING;`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

function parseValueLiteral(raw: string): unknown {
  const trimmed = raw.trim();
  if (/^null$/i.test(trimmed)) return null;
  if (/^true$/i.test(trimmed)) return true;
  if (/^false$/i.test(trimmed)) return false;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function splitCsvRespectingQuotes(input: string): string[] {
  const out: string[] = [];
  let current = '';
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quote) {
      if (ch === quote && input[i + 1] === quote) {
        current += ch + ch;
        i += 1;
      } else if (ch === quote) {
        quote = null;
        current += ch;
      } else {
        current += ch;
      }
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
    } else if (ch === ',') {
      out.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim().length > 0) {
    out.push(current.trim());
  }
  return out;
}

interface SqlScanResult {
  unquotedText: string;
  identifiers: string[];
}

function scanSqlOutsideQuotes(query: string): SqlScanResult {
  let unquoted = '';
  const identifiers: string[] = [];
  let i = 0;

  while (i < query.length) {
    const ch = query[i];
    const next = query[i + 1] ?? '';

    // Single-quoted string literal ('...' with '' escapes)
    if (ch === "'") {
      i += 1;
      let closed = false;
      while (i < query.length) {
        if (query[i] === "'" && query[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (query[i] === "'") {
          closed = true;
          i += 1;
          break;
        }
        i += 1;
      }
      if (!closed) {
        throw new Error('Unterminated SQL string literal');
      }
      unquoted += ' __STR__ ';
      continue;
    }

    // Double-quoted SQL identifier ("..." with "" escapes)
    if (ch === '"') {
      i += 1;
      let ident = '';
      let closed = false;
      while (i < query.length) {
        if (query[i] === '"' && query[i + 1] === '"') {
          ident += '"';
          i += 2;
          continue;
        }
        if (query[i] === '"') {
          closed = true;
          i += 1;
          break;
        }
        ident += query[i];
        i += 1;
      }
      if (!closed) {
        throw new Error('Unterminated SQL quoted identifier');
      }
      if (ident) {
        identifiers.push(ident.toLowerCase());
      }
      unquoted += ` ${ident} `;
      continue;
    }

    // Dollar-quoting ($$ or $tag$) is blocked outside allowlisted grammar
    if (ch === '$') {
      throw new Error('Dollar-quoted SQL blocks ($...$) are blocked by SQL parser policy');
    }

    // Comments outside string literals are blocked
    if (ch === '-' && next === '-') {
      throw new Error('SQL comments (-- or /*) are blocked by SQL parser policy');
    }
    if (ch === '/' && next === '*') {
      throw new Error('SQL comments (-- or /*) are blocked by SQL parser policy');
    }

    // Stacked statements outside quotes are blocked
    if (ch === ';') {
      throw new Error('Stacked multi-statement SQL queries are blocked');
    }

    if (/[a-zA-Z_]/.test(ch)) {
      let word = ch;
      i += 1;
      while (i < query.length && /[a-zA-Z0-9_$]/.test(query[i])) {
        word += query[i];
        i += 1;
      }
      identifiers.push(word.toLowerCase());
      unquoted += word;
      continue;
    }

    unquoted += ch;
    i += 1;
  }

  return { unquotedText: unquoted.trim(), identifiers };
}

const ALLOWED_STATEMENT_PREFIXES = [
  /^SHOW\s+TABLES$/i,
  /^SELECT\b/i,
  /^INSERT\s+INTO\b/i,
  /^UPDATE\b/i,
  /^DELETE\s+FROM\b/i,
  /^CREATE\s+TABLE\b/i,
  /^ALTER\s+TABLE\b/i,
  /^DROP\s+TABLE\b/i,
];

const BLOCKED_SYSTEM_IDENTIFIERS = new Set([
  'pg_sleep',
  'pg_read_file',
  'pg_read_binary_file',
  'pg_ls_dir',
  'pg_stat_file',
  'pg_execute_server_program',
  'lo_import',
  'lo_export',
  'dblink',
  'dblink_exec',
  'dblink_connect',
  'query_to_xml',
  'inet_server_addr',
  'inet_client_addr',
  'current_setting',
  'set_config',
]);

export function assertSafeSql(query: string): void {
  const trimmed = query.trim().replace(/;+\s*$/, '');
  if (!trimmed) {
    throw new Error('SQL query cannot be empty');
  }

  const { unquotedText, identifiers } = scanSqlOutsideQuotes(trimmed);

  const allowedVerb = ALLOWED_STATEMENT_PREFIXES.some((pattern) => pattern.test(unquotedText));
  if (!allowedVerb) {
    throw new Error(
      'SQL statement is not in the allowlisted grammar (SHOW TABLES, SELECT, INSERT, UPDATE, DELETE, CREATE TABLE, ALTER TABLE, DROP TABLE)'
    );
  }

  if (/\b(into\s+outfile|into\s+dumpfile|copy\s+.+\s+program|alter\s+system|drop\s+database)\b/i.test(unquotedText)) {
    throw new Error('Dangerous SQL system operation blocked by SQL parser policy');
  }

  for (const ident of identifiers) {
    if (
      BLOCKED_SYSTEM_IDENTIFIERS.has(ident) ||
      ident.startsWith('pg_') ||
      ident.startsWith('lo_') ||
      ident.startsWith('dblink')
    ) {
      throw new Error(`System identifier "${ident}" is blocked by SQL parser policy`);
    }
  }
}

export function executeEmbeddedSql(tables: DbTable[], query: string): SqlResult {
  assertSafeSql(query);
  const normalized = query.trim().replace(/;+\s*$/, '');

  if (/^SHOW\s+TABLES$/i.test(normalized)) {
    return {
      columns: ['table_name', 'column_count', 'row_count'],
      rows: tables.map((t) => ({
        table_name: t.name,
        column_count: t.columns.length,
        row_count: t.rows.length,
      })),
      rowCount: tables.length,
      message: `${tables.length} table(s) found`,
    };
  }

  const selectMatch = normalized.match(
    /^SELECT\s+(.+?)\s+FROM\s+([a-zA-Z_][a-zA-Z0-9_-]*)(?:\s+WHERE\s+([a-zA-Z_][a-zA-Z0-9_-]*)\s*=\s*(.+?))?(?:\s+ORDER\s+BY\s+([a-zA-Z_][a-zA-Z0-9_-]*)(?:\s+(ASC|DESC))?)?(?:\s+LIMIT\s+(\d+))?$/i
  );
  if (selectMatch) {
    const [, selectColsRaw, tableName, whereCol, whereValRaw, orderCol, orderDirRaw, limitRaw] =
      selectMatch;
    const table = tables.find((t) => t.name === tableName);
    if (!table) {
      throw new Error(`Relation "${tableName}" does not exist`);
    }

    let matched = [...table.rows];
    if (whereCol && whereValRaw !== undefined) {
      const targetVal = parseValueLiteral(whereValRaw);
      matched = matched.filter((r) => String(r[whereCol]) === String(targetVal));
    }

    if (orderCol) {
      const dir = (orderDirRaw ?? 'ASC').toUpperCase() === 'DESC' ? -1 : 1;
      matched.sort((a, b) => {
        const va = a[orderCol];
        const vb = b[orderCol];
        if (va === vb) return 0;
        if (va === null || va === undefined) return 1 * dir;
        if (vb === null || vb === undefined) return -1 * dir;
        if (typeof va === 'number' && typeof vb === 'number') {
          return (va - vb) * dir;
        }
        return String(va).localeCompare(String(vb)) * dir;
      });
    }

    const limit = limitRaw ? Math.min(Number(limitRaw), 500) : 100;
    const sliced = matched.slice(0, limit);

    const requestedCols =
      selectColsRaw.trim() === '*'
        ? table.columns.map((c) => c.name)
        : selectColsRaw.split(',').map((c) => {
            const safe = sanitizeIdentifier(c.trim());
            if (!safe) throw new Error(`Invalid column identifier "${c.trim()}"`);
            return safe;
          });

    const rows = sliced.map((r) => {
      const obj: Record<string, unknown> = {};
      for (const col of requestedCols) {
        obj[col] = r[col] ?? null;
      }
      return obj;
    });

    return {
      columns: requestedCols,
      rows,
      rowCount: rows.length,
      message: `${rows.length} row(s) returned`,
    };
  }

  const insertMatch = normalized.match(
    /^INSERT\s+INTO\s+([a-zA-Z_][a-zA-Z0-9_-]*)\s*\(([^)]+)\)\s+VALUES\s*\((.+)\)$/i
  );
  if (insertMatch) {
    const [, tableName, colsRaw, valsRaw] = insertMatch;
    const table = tables.find((t) => t.name === tableName);
    if (!table) {
      throw new Error(`Relation "${tableName}" does not exist`);
    }
    const cols = colsRaw.split(',').map((c) => {
      const safe = sanitizeIdentifier(c.trim());
      if (!safe) throw new Error(`Invalid column identifier "${c.trim()}"`);
      return safe;
    });
    const vals = splitCsvRespectingQuotes(valsRaw).map(parseValueLiteral);
    if (cols.length !== vals.length) {
      throw new Error('Column count does not match value count');
    }

    const row: Record<string, unknown> = {
      id: crypto.randomUUID(),
      created_at: new Date().toISOString(),
    };
    cols.forEach((col, idx) => {
      row[col] = vals[idx];
    });

    table.rows.unshift(row);
    return {
      columns: Object.keys(row),
      rows: [row],
      rowCount: 1,
      message: `Inserted 1 row into "${tableName}"`,
      mutated: true,
    };
  }

  const updateMatch = normalized.match(
    /^UPDATE\s+([a-zA-Z_][a-zA-Z0-9_-]*)\s+SET\s+(.+?)(?:\s+WHERE\s+([a-zA-Z_][a-zA-Z0-9_-]*)\s*=\s*(.+))?$/i
  );
  if (updateMatch) {
    const [, tableName, setClauseRaw, whereCol, whereValRaw] = updateMatch;
    const table = tables.find((t) => t.name === tableName);
    if (!table) {
      throw new Error(`Relation "${tableName}" does not exist`);
    }

    const assignments = splitCsvRespectingQuotes(setClauseRaw);
    if (assignments.length === 0) {
      throw new Error('UPDATE SET requires at least one column = value assignment');
    }
    const updates: Array<{ col: string; val: unknown }> = [];
    for (const part of assignments) {
      const eqIdx = part.indexOf('=');
      if (eqIdx <= 0) {
        throw new Error(`Invalid assignment "${part}" in UPDATE SET`);
      }
      const col = sanitizeIdentifier(part.slice(0, eqIdx).trim());
      if (!col || col === 'id') {
        throw new Error(`Cannot update column "${part.slice(0, eqIdx).trim()}"`);
      }
      const val = parseValueLiteral(part.slice(eqIdx + 1));
      updates.push({ col, val });
    }

    const targetVal = whereCol && whereValRaw !== undefined ? parseValueLiteral(whereValRaw) : undefined;
    let updatedCount = 0;
    for (const row of table.rows) {
      if (!whereCol || String(row[whereCol]) === String(targetVal)) {
        for (const item of updates) {
          row[item.col] = item.val;
        }
        updatedCount += 1;
      }
    }

    return {
      columns: ['updated_count'],
      rows: [{ updated_count: updatedCount }],
      rowCount: updatedCount,
      message: `Updated ${updatedCount} row(s) in "${tableName}"`,
      mutated: updatedCount > 0,
    };
  }

  const deleteMatch = normalized.match(
    /^DELETE\s+FROM\s+([a-zA-Z_][a-zA-Z0-9_-]*)(?:\s+WHERE\s+([a-zA-Z_][a-zA-Z0-9_-]*)\s*=\s*(.+))?$/i
  );
  if (deleteMatch) {
    const [, tableName, whereCol, whereValRaw] = deleteMatch;
    const table = tables.find((t) => t.name === tableName);
    if (!table) {
      throw new Error(`Relation "${tableName}" does not exist`);
    }
    if (!whereCol || whereValRaw === undefined) {
      const removed = table.rows.length;
      table.rows = [];
      return {
        columns: ['deleted_count'],
        rows: [{ deleted_count: removed }],
        rowCount: removed,
        message: `Deleted ${removed} row(s) from "${tableName}"`,
        mutated: true,
      };
    }
    const targetVal = parseValueLiteral(whereValRaw);
    const before = table.rows.length;
    table.rows = table.rows.filter((r) => String(r[whereCol]) !== String(targetVal));
    const removed = before - table.rows.length;
    return {
      columns: ['deleted_count'],
      rows: [{ deleted_count: removed }],
      rowCount: removed,
      message: `Deleted ${removed} row(s) from "${tableName}"`,
      mutated: true,
    };
  }

  const createMatch = normalized.match(
    /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z_][a-zA-Z0-9_-]*)\s*\((.+)\)$/i
  );
  if (createMatch) {
    const [, rawName, colsRaw] = createMatch;
    const tableName = sanitizeIdentifier(rawName);
    if (!tableName) {
      throw new Error('Invalid table name');
    }
    if (tables.some((t) => t.name === tableName)) {
      return {
        columns: ['table_name'],
        rows: [{ table_name: tableName }],
        rowCount: 0,
        message: `Table "${tableName}" already exists`,
      };
    }

    const colParts = splitCsvRespectingQuotes(colsRaw);
    const columns: TableColumn[] = [
      { name: 'id', type: 'uuid', nullable: false, primaryKey: true },
    ];
    for (const part of colParts) {
      const tokens = part.trim().split(/\s+/);
      const colName = sanitizeIdentifier(tokens[0] ?? '');
      if (!colName || colName === 'id') continue;
      const rawType = (tokens[1] ?? 'text').toLowerCase();
      const mappedType: ColumnType =
        rawType.includes('int')
          ? 'integer'
          : rawType.includes('bool')
          ? 'boolean'
          : rawType.includes('json')
          ? 'jsonb'
          : rawType.includes('time')
          ? 'timestamptz'
          : rawType.includes('uuid')
          ? 'uuid'
          : 'text';
      columns.push({
        name: colName,
        type: mappedType,
        nullable: !/NOT\s+NULL/i.test(part),
      });
    }
    if (!columns.some((c) => c.name === 'created_at')) {
      columns.push({ name: 'created_at', type: 'timestamptz', nullable: false });
    }

    tables.push({
      name: tableName,
      createdAt: new Date().toISOString(),
      columns,
      rows: [],
    });

    return {
      columns: ['table_name', 'columns'],
      rows: [{ table_name: tableName, columns: columns.map((c) => c.name).join(', ') }],
      rowCount: 1,
      message: `Created table "${tableName}"`,
      mutated: true,
    };
  }

  const alterAddMatch = normalized.match(
    /^ALTER\s+TABLE\s+([a-zA-Z_][a-zA-Z0-9_-]*)\s+ADD(?:\s+COLUMN)?\s+([a-zA-Z_][a-zA-Z0-9_-]*)\s+([a-zA-Z]+)(?:\s+(NOT\s+NULL))?$/i
  );
  if (alterAddMatch) {
    const [, rawTable, rawCol, rawTypeToken, notNullFlag] = alterAddMatch;
    const table = tables.find((t) => t.name === rawTable);
    if (!table) {
      throw new Error(`Relation "${rawTable}" does not exist`);
    }
    const colName = sanitizeIdentifier(rawCol);
    if (!colName) {
      throw new Error(`Invalid column identifier "${rawCol}"`);
    }
    if (table.columns.some((c) => c.name === colName)) {
      throw new Error(`Column "${colName}" already exists in "${rawTable}"`);
    }
    const rawType = rawTypeToken.toLowerCase();
    const mappedType: ColumnType =
      rawType.includes('int')
        ? 'integer'
        : rawType.includes('bool')
        ? 'boolean'
        : rawType.includes('json')
        ? 'jsonb'
        : rawType.includes('time')
        ? 'timestamptz'
        : rawType.includes('uuid')
        ? 'uuid'
        : 'text';

    table.columns.push({
      name: colName,
      type: mappedType,
      nullable: !Boolean(notNullFlag),
    });
    for (const row of table.rows) {
      if (row[colName] === undefined) {
        row[colName] = null;
      }
    }

    return {
      columns: ['table_name', 'added_column', 'type'],
      rows: [{ table_name: table.name, added_column: colName, type: mappedType }],
      rowCount: 1,
      message: `Added column "${colName}" (${mappedType}) to "${table.name}"`,
      mutated: true,
    };
  }

  const dropMatch = normalized.match(
    /^DROP\s+TABLE(?:\s+(IF\s+EXISTS))?\s+([a-zA-Z_][a-zA-Z0-9_-]*)$/i
  );
  if (dropMatch) {
    const [, ifExists, rawName] = dropMatch;
    const idx = tables.findIndex((t) => t.name === rawName);
    if (idx === -1) {
      if (ifExists) {
        return {
          columns: ['table_name'],
          rows: [{ table_name: rawName }],
          rowCount: 0,
          message: `Table "${rawName}" does not exist (ignored)`,
        };
      }
      throw new Error(`Relation "${rawName}" does not exist`);
    }
    tables.splice(idx, 1);
    return {
      columns: ['dropped_table'],
      rows: [{ dropped_table: rawName }],
      rowCount: 1,
      message: `Dropped table "${rawName}"`,
      mutated: true,
    };
  }

  throw new Error(
    'Supported SQL statements: SHOW TABLES, SELECT ... FROM ..., INSERT INTO ... VALUES (...), UPDATE ... SET ..., DELETE FROM ..., CREATE TABLE ..., ALTER TABLE ... ADD COLUMN ..., DROP TABLE ...'
  );
}
