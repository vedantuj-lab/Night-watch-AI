import { getDb } from '../db/index.ts';
import type { AuthenticatedUser } from '../middleware/auth.ts';

/**
 * Builds a parameterized SQL condition restricting repository visibility:
 * - ADMIN: full workspace repository access
 * - VIEWER: read-only workspace auditor visibility across repositories
 * - DEVELOPER: repositories created/owned by the user OR explicitly assigned to them
 */
export function buildRepoAccessFilter(
  user: AuthenticatedUser,
  repoAlias = 'r',
  paramStart = 1,
): { sql: string; params: unknown[] } {
  if (user.role === 'ADMIN' || user.role === 'VIEWER') {
    return { sql: '1=1', params: [] };
  }
  const p = `$${paramStart}`;
  return {
    sql: `(${repoAlias}.user_id = ${p} OR EXISTS (SELECT 1 FROM repository_assignments ra WHERE ra.repository_id = ${repoAlias}.id AND ra.user_id = ${p}))`,
    params: [user.id],
  };
}

export async function canAccessRepository(
  user: AuthenticatedUser,
  repositoryId: string,
): Promise<boolean> {
  if (user.role === 'ADMIN' || user.role === 'VIEWER') {
    const exists = await getDb().queryOne<{ id: string }>(
      'SELECT id FROM repositories WHERE id = $1',
      [repositoryId],
    );
    return Boolean(exists);
  }
  const row = await getDb().queryOne<{ id: string }>(
    `SELECT r.id
     FROM repositories r
     WHERE r.id = $1
       AND (r.user_id = $2 OR EXISTS (SELECT 1 FROM repository_assignments ra WHERE ra.repository_id = r.id AND ra.user_id = $2))`,
    [repositoryId, user.id],
  );
  return Boolean(row);
}

export async function getAccessibleRepository(
  user: AuthenticatedUser,
  repositoryId: string,
) {
  const db = getDb();
  const filter = buildRepoAccessFilter(user, 'r', 2);
  return db.queryOne<{
    id: string;
    user_id: string;
    github_repository_id: string;
    name: string;
    full_name: string;
    default_branch: string;
    language: string | null;
    status: string;
    scheduled_scans_enabled: number;
    scan_frequency: string;
    sonarqube_project_key: string | null;
    local_workspace_path: string | null;
    last_scan_at: string | null;
    health_score: number | null;
    health_breakdown_json: string | null;
    connected_at: string;
  }>(
    `SELECT r.* FROM repositories r WHERE r.id = $1 AND ${filter.sql}`,
    [repositoryId, ...filter.params],
  );
}
