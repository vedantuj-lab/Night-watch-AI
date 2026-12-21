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

const MIGRATION_003_TABLES = `
CREATE TABLE IF NOT EXISTS repository_assignments (
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assigned_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (repository_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_repo_assign_user_id ON repository_assignments(user_id);
`;

export async function runMigration003(db: DbClient): Promise<void> {
  await db.exec(MIGRATION_003_TABLES);

  // User roles, lifecycle status, profile, and onboarding tracking
  await ensureColumn(db, 'users', 'role', "TEXT NOT NULL DEFAULT 'DEVELOPER'");
  await ensureColumn(db, 'users', 'status', "TEXT NOT NULL DEFAULT 'active'");
  await ensureColumn(db, 'users', 'avatar_url', 'TEXT');
  await ensureColumn(db, 'users', 'job_title', 'TEXT');
  await ensureColumn(db, 'users', 'theme_preference', "TEXT NOT NULL DEFAULT 'dark'");
  await ensureColumn(db, 'users', 'timezone', "TEXT NOT NULL DEFAULT 'UTC'");
  await ensureColumn(db, 'users', 'onboarding_completed', 'INTEGER NOT NULL DEFAULT 0');
  await ensureColumn(db, 'users', 'onboarding_skipped', 'INTEGER NOT NULL DEFAULT 0');
  await ensureColumn(db, 'users', 'last_login_at', 'TEXT');
  await ensureColumn(db, 'users', 'updated_at', 'TEXT');

  // Ensure existing installations without an explicit ADMIN promote their earliest user cleanly
  const adminCountRow = await db.queryOne<{ cnt: number }>(
    "SELECT COUNT(*) AS cnt FROM users WHERE role = 'ADMIN' AND status = 'active'",
  );
  if (Number(adminCountRow?.cnt ?? 0) === 0) {
    const earliest = await db.queryOne<{ id: string }>(
      'SELECT id FROM users ORDER BY created_at ASC LIMIT 1',
    );
    if (earliest) {
      await db.query("UPDATE users SET role = 'ADMIN' WHERE id = $1", [earliest.id]);
    }
  }

  // Session device/activity metadata
  await ensureColumn(db, 'sessions', 'user_agent', 'TEXT');
  await ensureColumn(db, 'sessions', 'ip_address', 'TEXT');
  await ensureColumn(db, 'sessions', 'last_active_at', 'TEXT');

  // Granular notification preferences
  await ensureColumn(db, 'user_settings', 'notify_scan_completed', 'INTEGER NOT NULL DEFAULT 1');
  await ensureColumn(db, 'user_settings', 'notify_task_events', 'INTEGER NOT NULL DEFAULT 1');
  await ensureColumn(db, 'user_settings', 'notify_agent_failed', 'INTEGER NOT NULL DEFAULT 1');
  await ensureColumn(db, 'user_settings', 'notify_approval_required', 'INTEGER NOT NULL DEFAULT 1');
  await ensureColumn(db, 'user_settings', 'notify_crash_recovery', 'INTEGER NOT NULL DEFAULT 1');
  await ensureColumn(db, 'user_settings', 'notify_sonarqube_failed', 'INTEGER NOT NULL DEFAULT 1');

  // Notification event category
  await ensureColumn(db, 'notifications', 'category', "TEXT NOT NULL DEFAULT 'system'");

  // Pull request review sign-off tracking (human-only, never auto-merge)
  await ensureColumn(db, 'pull_requests', 'review_approved_by', 'TEXT');
  await ensureColumn(db, 'pull_requests', 'review_approved_at', 'TEXT');

  const existing = await db.queryOne<{ version: string }>(
    'SELECT version FROM schema_migrations WHERE version = $1',
    ['003_rbac_ux_onboarding'],
  );
  if (!existing) {
    await db.query(
      'INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)',
      ['003_rbac_ux_onboarding', new Date().toISOString()],
    );
  }
}
