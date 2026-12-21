import type { DbClient } from '../index.ts';

async function hasColumn(db: DbClient, table: string, column: string): Promise<boolean> {
  if (db.dialect === 'sqlite') {
    const res = await db.query<{ name: string }>(`PRAGMA table_info(${table})`);
    return res.rows.some((r) => r.name === column);
  }
  const res = await db.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns WHERE table_name = $1 AND column_name = $2`,
    [table, column],
  );
  return res.rows.length > 0;
}

async function ensureColumn(
  db: DbClient,
  table: string,
  column: string,
  definition: string,
): Promise<void> {
  const exists = await hasColumn(db, table, column);
  if (!exists) {
    await db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

const MIGRATION_002_TABLES = `
CREATE TABLE IF NOT EXISTS recovery_events (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES maintenance_tasks(id) ON DELETE SET NULL,
  resumed_stage TEXT NOT NULL,
  repeated_operations TEXT NOT NULL DEFAULT '[]',
  reason TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_recovery_events_workflow_id ON recovery_events(workflow_id);

CREATE TABLE IF NOT EXISTS sonarqube_analyses (
  id TEXT PRIMARY KEY,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES maintenance_tasks(id) ON DELETE SET NULL,
  project_key TEXT NOT NULL,
  ce_task_id TEXT,
  analysis_status TEXT NOT NULL,
  quality_gate_status TEXT,
  findings_json TEXT NOT NULL DEFAULT '[]',
  metrics_json TEXT NOT NULL DEFAULT '{}',
  message TEXT,
  submitted_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_sonarqube_analyses_repo_id ON sonarqube_analyses(repository_id);
CREATE INDEX IF NOT EXISTS idx_sonarqube_analyses_task_id ON sonarqube_analyses(task_id);
`;

export async function runMigration002(db: DbClient): Promise<void> {
  await db.exec(MIGRATION_002_TABLES);

  await ensureColumn(db, 'workflows', 'operation_key', 'TEXT');
  await ensureColumn(db, 'workflows', 'completed_stages', "TEXT NOT NULL DEFAULT '[]'");
  await ensureColumn(db, 'workflows', 'stage_history', "TEXT NOT NULL DEFAULT '[]'");
  await ensureColumn(db, 'workflows', 'checkpoint_payload', 'TEXT');
  await ensureColumn(db, 'workflows', 'idempotency_ledger', "TEXT NOT NULL DEFAULT '{}'");
  await ensureColumn(db, 'workflows', 'error_info', 'TEXT');
  await ensureColumn(db, 'workflows', 'resumed_from_stage', 'TEXT');
  await ensureColumn(db, 'workflows', 'omega_run_id', 'TEXT');

  await ensureColumn(db, 'pull_requests', 'operation_key', 'TEXT');
  await ensureColumn(db, 'pull_requests', 'pre_pr_checks_json', 'TEXT');
  await db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_pr_repo_operation_key ON pull_requests(repository_id, operation_key)',
  );

  await ensureColumn(db, 'repository_scans', 'execution_logs', "TEXT NOT NULL DEFAULT '[]'");
  await ensureColumn(db, 'repository_scans', 'package_manager', 'TEXT');
  await ensureColumn(db, 'repository_scans', 'commit_sha', 'TEXT');

  await ensureColumn(db, 'maintenance_tasks', 'operation_key', 'TEXT');
  await ensureColumn(db, 'maintenance_tasks', 'files_changed', 'TEXT');
  await ensureColumn(db, 'maintenance_tasks', 'policy_decision', 'TEXT');

  await ensureColumn(db, 'repositories', 'local_workspace_path', 'TEXT');

  const existing = await db.queryOne<{ version: string }>(
    'SELECT version FROM schema_migrations WHERE version = $1',
    ['002_real_integrations'],
  );
  if (!existing) {
    await db.query(
      'INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)',
      ['002_real_integrations', new Date().toISOString()],
    );
  }
}
