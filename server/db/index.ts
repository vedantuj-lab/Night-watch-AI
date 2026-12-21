import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { Pool } from 'pg';

export type DbDialect = 'postgresql' | 'sqlite';

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface DbClient {
  dialect: DbDialect;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  queryOne<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

function translateParamsForSqlite(sql: string, params: unknown[]): { sql: string; args: unknown[] } {
  const args: unknown[] = [];
  const translated = sql.replace(/\$(\d+)/g, (_match, indexStr) => {
    const idx = Number(indexStr) - 1;
    const val = params[idx];
    if (val instanceof Date) {
      args.push(val.toISOString());
    } else if (typeof val === 'boolean') {
      args.push(val ? 1 : 0);
    } else {
      args.push(val ?? null);
    }
    return '?';
  });
  return { sql: translated, args };
}

class SqliteDbClient implements DbClient {
  readonly dialect: DbDialect = 'sqlite';
  private db: Database.Database;

  constructor(filename: string) {
    if (filename !== ':memory:') {
      const dir = path.dirname(filename);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
    }
    this.db = new Database(filename);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    const { sql: translated, args } = translateParamsForSqlite(sql, params);
    const trimmed = translated.trim().toUpperCase();
    const stmt = this.db.prepare(translated);
    const returnsRows =
      stmt.reader ||
      trimmed.startsWith('SELECT') ||
      trimmed.startsWith('WITH') ||
      /\bRETURNING\b/i.test(translated);

    if (returnsRows) {
      const rows = stmt.all(...args) as T[];
      return { rows, rowCount: rows.length };
    }
    const info = stmt.run(...args);
    return { rows: [], rowCount: info.changes };
  }

  async queryOne<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | null> {
    const res = await this.query<T>(sql, params);
    return res.rows[0] ?? null;
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async close(): Promise<void> {
    this.db.close();
  }
}

class PostgresDbClient implements DbClient {
  readonly dialect: DbDialect = 'postgresql';
  private pool: Pool;

  constructor(connectionString: string) {
    this.pool = new Pool({
      connectionString,
      max: 10,
      idleTimeoutMillis: 30_000,
    });
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    const res = await this.pool.query(sql, params);
    return {
      rows: res.rows as T[],
      rowCount: res.rowCount ?? res.rows.length,
    };
  }

  async queryOne<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | null> {
    const res = await this.query<T>(sql, params);
    return res.rows[0] ?? null;
  }

  async exec(sql: string): Promise<void> {
    await this.pool.query(sql);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

const globalDb = globalThis as typeof globalThis & {
  __nightwatchDb?: DbClient;
};

export function createDbClient(overrideUrl?: string): DbClient {
  const url = (overrideUrl ?? process.env['DATABASE_URL'] ?? '').trim();
  if (url.startsWith('postgres://') || url.startsWith('postgresql://')) {
    return new PostgresDbClient(url);
  }
  if (url === ':memory:') {
    return new SqliteDbClient(':memory:');
  }
  const filePath = url.startsWith('sqlite:')
    ? url.replace(/^sqlite:(\/\/)?/, '')
    : url.startsWith('file:')
      ? url.replace(/^file:(\/\/)?/, '')
      : url && (url.startsWith('/') || url.endsWith('.db') || url.endsWith('.sqlite'))
        ? url
        : path.resolve(process.cwd(), 'data', 'nightwatch.db');
  return new SqliteDbClient(filePath);
}

export function getDb(): DbClient {
  if (!globalDb.__nightwatchDb) {
    globalDb.__nightwatchDb = createDbClient();
  }
  return globalDb.__nightwatchDb;
}

export function setDbForTesting(client: DbClient): void {
  globalDb.__nightwatchDb = client;
}
