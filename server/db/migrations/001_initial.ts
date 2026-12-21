import type { DbClient } from '../index.ts';

const MIGRATION_001_TABLES = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reset_tokens_user_id ON password_reset_tokens(user_id);

CREATE TABLE IF NOT EXISTS user_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  github_token_encrypted TEXT,
  sonarqube_url TEXT,
  sonarqube_token_encrypted TEXT,
  sonarqube_project_key TEXT,
  scan_schedule TEXT NOT NULL DEFAULT 'daily',
  risk_threshold TEXT NOT NULL DEFAULT 'medium',
  auto_investigate INTEGER NOT NULL DEFAULT 1,
  notify_critical INTEGER NOT NULL DEFAULT 1,
  notify_pr_ready INTEGER NOT NULL DEFAULT 1,
  notify_morning_report INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS repositories (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  github_repository_id TEXT NOT NULL,
  name TEXT NOT NULL,
  full_name TEXT NOT NULL,
  default_branch TEXT NOT NULL DEFAULT 'main',
  language TEXT,
  status TEXT NOT NULL DEFAULT 'connected',
  scheduled_scans_enabled INTEGER NOT NULL DEFAULT 1,
  scan_frequency TEXT NOT NULL DEFAULT 'daily',
  sonarqube_project_key TEXT,
  last_scan_at TEXT,
  health_score INTEGER,
  health_breakdown_json TEXT,
  connected_at TEXT NOT NULL,
  UNIQUE(user_id, full_name)
);
CREATE INDEX IF NOT EXISTS idx_repositories_user_id ON repositories(user_id);

CREATE TABLE IF NOT EXISTS repository_scans (
  id TEXT PRIMARY KEY,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  scan_status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  completed_at TEXT,
  results TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_repository_scans_repo_id ON repository_scans(repository_id);

CREATE TABLE IF NOT EXISTS security_findings (
  id TEXT PRIMARY KEY,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  package_name TEXT NOT NULL,
  severity TEXT NOT NULL,
  advisory_id TEXT,
  title TEXT NOT NULL,
  installed_version TEXT NOT NULL,
  recommended_version TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  detected_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_security_findings_repo_id ON security_findings(repository_id);
CREATE INDEX IF NOT EXISTS idx_security_findings_severity ON security_findings(severity);

CREATE TABLE IF NOT EXISTS maintenance_tasks (
  id TEXT PRIMARY KEY,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  severity TEXT NOT NULL,
  risk_level TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Detected',
  assigned_agent TEXT,
  proposed_resolution TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_maintenance_tasks_repo_id ON maintenance_tasks(repository_id);
CREATE INDEX IF NOT EXISTS idx_maintenance_tasks_status ON maintenance_tasks(status);

CREATE TABLE IF NOT EXISTS agent_executions (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES maintenance_tasks(id) ON DELETE CASCADE,
  agent_name TEXT NOT NULL,
  agent_role TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  completed_at TEXT,
  logs TEXT NOT NULL DEFAULT '[]',
  error_message TEXT
);
CREATE INDEX IF NOT EXISTS idx_agent_executions_task_id ON agent_executions(task_id);

CREATE TABLE IF NOT EXISTS workflows (
  id TEXT PRIMARY KEY,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES maintenance_tasks(id) ON DELETE SET NULL,
  current_step TEXT NOT NULL,
  status TEXT NOT NULL,
  checkpoint_reference TEXT NOT NULL,
  retry_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workflows_repo_id ON workflows(repository_id);

CREATE TABLE IF NOT EXISTS pull_requests (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES maintenance_tasks(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  github_pull_request_id TEXT,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  branch_name TEXT NOT NULL,
  description TEXT NOT NULL,
  changes_summary TEXT NOT NULL,
  tests_status TEXT NOT NULL DEFAULT 'pending',
  sonarqube_status TEXT NOT NULL DEFAULT 'not_configured',
  risk_classification TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pull_requests_repo_id ON pull_requests(repository_id);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES maintenance_tasks(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  details TEXT NOT NULL,
  timestamp TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user_id ON audit_logs(user_id);

CREATE TABLE IF NOT EXISTS morning_reports (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  report_date TEXT NOT NULL,
  report_data TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_morning_reports_user_id ON morning_reports(user_id);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel TEXT NOT NULL,
  severity TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  read_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notifications_user_id ON notifications(user_id);
`;

import { runMigration002 } from './002_real_integrations.ts';
import { runMigration003 } from './003_rbac_ux_onboarding.ts';

export async function runMigrations(db: DbClient): Promise<void> {
  await db.exec(MIGRATION_001_TABLES);
  const existing = await db.queryOne<{ version: string }>(
    'SELECT version FROM schema_migrations WHERE version = $1',
    ['001_initial'],
  );
  if (!existing) {
    await db.query(
      'INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)',
      ['001_initial', new Date().toISOString()],
    );
  }
  await runMigration002(db);
  await runMigration003(db);
}
