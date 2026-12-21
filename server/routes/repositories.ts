import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/index.ts';
import {
  OAUTH_SESSION_COOKIE_NAME,
  OAUTH_STATE_COOKIE_NAME,
  createGitHubOAuthState,
  deleteGitHubOAuthSession,
  fetchGitHubRepoDetails,
  fetchGitHubUserRepos,
  getGitHubOAuthSession,
  getGitHubRedirectUri,
  isAllowedRequestOrigin,
  validateOwnerRepo,
} from '../integrations/github.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { AppError } from '../middleware/errorHandler.ts';
import { recordAuditLog } from '../services/auditService.ts';
import { calculateRepositoryHealthScore } from '../services/healthScore.ts';
import { resolveUserIntegrations, runRepositoryScan } from '../services/scannerService.ts';

const router = Router();
router.use(requireAuth);

const connectRepoSchema = z.object({
  fullName: z.string().trim().min(3).max(200),
  scheduledScansEnabled: z.boolean().optional(),
  scanFrequency: z.enum(['hourly', 'daily', 'weekly', 'manual']).optional(),
  sonarqubeProjectKey: z.string().trim().max(200).optional().nullable(),
});

const updateRepoSchema = z.object({
  scheduledScansEnabled: z.boolean().optional(),
  scanFrequency: z.enum(['hourly', 'daily', 'weekly', 'manual']).optional(),
  sonarqubeProjectKey: z.string().trim().max(200).optional().nullable(),
});

function getRequestOAuthToken(req: import('express').Request): string | null {
  const sid = req.cookies?.[OAUTH_SESSION_COOKIE_NAME] as string | undefined;
  const session = getGitHubOAuthSession(sid);
  if (session && req.user && session.userId === req.user.id) {
    return session.accessToken;
  }
  return null;
}

router.get('/github/oauth/url', (req, res, next) => {
  try {
    const clientId = process.env['GITHUB_CLIENT_ID']?.trim();
    if (!clientId) {
      throw new AppError(
        'GITHUB_CLIENT_ID is not configured on the server.',
        400,
        'GITHUB_OAUTH_NOT_CONFIGURED',
      );
    }

    const { state, nonce } = createGitHubOAuthState(req.user!.id);
    res.cookie(OAUTH_STATE_COOKIE_NAME, nonce, {
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      partitioned: true,
      path: '/auth/callback',
      maxAge: 10 * 60 * 1000,
    } as import('express').CookieOptions);

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: getGitHubRedirectUri(),
      scope: 'repo read:user security_events',
      state,
    });

    res.json({ url: `https://github.com/login/oauth/authorize?${params.toString()}` });
  } catch (err) {
    next(err);
  }
});

router.get('/github/oauth/status', async (req, res, next) => {
  try {
    const sid = req.cookies?.[OAUTH_SESSION_COOKIE_NAME] as string | undefined;
    const oauthSession = getGitHubOAuthSession(sid);
    const integrations = await resolveUserIntegrations(req.user!.id);
    const oauthConnected = Boolean(oauthSession && oauthSession.userId === req.user!.id);

    res.json({
      oauthConfigured: Boolean(
        process.env['GITHUB_CLIENT_ID']?.trim() && process.env['GITHUB_CLIENT_SECRET']?.trim(),
      ),
      oauthConnected,
      githubLogin: oauthConnected ? oauthSession?.githubLogin ?? null : null,
      tokenConfigured: Boolean(integrations.githubToken),
    });
  } catch (err) {
    next(err);
  }
});

router.post('/github/oauth/disconnect', (req, res) => {
  if (req.headers.origin && !isAllowedRequestOrigin(req.headers.origin)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }
  const sid = req.cookies?.[OAUTH_SESSION_COOKIE_NAME] as string | undefined;
  deleteGitHubOAuthSession(sid);
  res.clearCookie(OAUTH_SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    partitioned: true,
    path: '/',
  } as import('express').CookieOptions);
  res.json({ ok: true });
});

router.get('/github/repos', async (req, res, next) => {
  try {
    const integrations = await resolveUserIntegrations(req.user!.id);
    const token = getRequestOAuthToken(req) || integrations.githubToken;
    if (!token) {
      throw new AppError(
        'GitHub is not authenticated. Connect GitHub OAuth or save a GitHub token in Settings.',
        400,
        'GITHUB_NOT_CONNECTED',
      );
    }
    const repos = await fetchGitHubUserRepos(token);
    res.json({ repositories: repos });
  } catch (err) {
    next(err);
  }
});

router.get('/', async (req, res, next) => {
  try {
    const db = getDb();
    const rows = await db.query<{
      id: string;
      github_repository_id: string;
      name: string;
      full_name: string;
      default_branch: string;
      language: string | null;
      status: string;
      scheduled_scans_enabled: number;
      scan_frequency: string;
      sonarqube_project_key: string | null;
      last_scan_at: string | null;
      health_score: number | null;
      health_breakdown_json: string | null;
      connected_at: string;
    }>(
      'SELECT * FROM repositories WHERE user_id = $1 ORDER BY connected_at DESC',
      [req.user!.id],
    );

    const enriched = await Promise.all(
      rows.rows.map(async (r) => {
        const latestScan = await db.queryOne<{
          id: string;
          scan_status: string;
          started_at: string;
          completed_at: string | null;
          results: string;
          execution_logs: string | null;
          package_manager: string | null;
          commit_sha: string | null;
        }>(
          `SELECT id, scan_status, started_at, completed_at, results, execution_logs, package_manager, commit_sha
           FROM repository_scans
           WHERE repository_id = $1
           ORDER BY started_at DESC
           LIMIT 1`,
          [r.id],
        );
        const latestSonar = await db.queryOne<{
          analysis_status: string;
          quality_gate_status: string | null;
          ce_task_id: string | null;
          message: string | null;
          completed_at: string | null;
        }>(
          `SELECT analysis_status, quality_gate_status, ce_task_id, message, completed_at
           FROM sonarqube_analyses
           WHERE repository_id = $1
           ORDER BY submitted_at DESC
           LIMIT 1`,
          [r.id],
        );
        const openVulns = await db.queryOne<{ cnt: number }>(
          "SELECT COUNT(*) AS cnt FROM security_findings WHERE repository_id = $1 AND status = 'open'",
          [r.id],
        );

        let buildStatus = 'unknown';
        let dependencyStatus = 'not_scanned';
        let sonarStatus = latestSonar?.quality_gate_status || 'not_configured';
        let sonarAnalysisStatus = latestSonar?.analysis_status || 'Analysis unavailable';
        let outdatedPackages: Array<{ name: string; current: string; wanted: string; latest: string }> = [];
        if (latestScan?.results) {
          try {
            const parsed = JSON.parse(latestScan.results) as {
              buildStatus?: string;
              outdatedCount?: number;
              outdatedPackages?: Array<{ name: string; current: string; wanted: string; latest: string }>;
              totalDependencies?: number;
              sonarqube?: { status?: string; analysisStatus?: string };
            };
            buildStatus = parsed.buildStatus || 'unknown';
            if (Array.isArray(parsed.outdatedPackages)) {
              outdatedPackages = parsed.outdatedPackages;
            }
            if (!latestSonar && parsed.sonarqube?.status) {
              sonarStatus = parsed.sonarqube.status;
            }
            if (!latestSonar && parsed.sonarqube?.analysisStatus) {
              sonarAnalysisStatus = parsed.sonarqube.analysisStatus;
            }
            if (typeof parsed.outdatedCount === 'number') {
              dependencyStatus =
                parsed.outdatedCount === 0
                  ? 'up_to_date'
                  : `${parsed.outdatedCount} outdated`;
            }
          } catch {
            // ignore
          }
        }

        let executionLogs: Array<{
          ts: string;
          command: string;
          level: string;
          exitCode: number | null;
          durationMs: number;
          message: string;
        }> = [];
        if (latestScan?.execution_logs) {
          try {
            executionLogs = JSON.parse(latestScan.execution_logs);
          } catch {
            executionLogs = [];
          }
        }

        let parsedHealthReport = null;
        if (r.health_breakdown_json) {
          try {
            parsedHealthReport = JSON.parse(r.health_breakdown_json);
          } catch {
            parsedHealthReport = null;
          }
        }
        const healthReport =
          parsedHealthReport ??
          calculateRepositoryHealthScore({
            hasCompletedScan: false,
            totalDependencies: 0,
            outdatedDependencies: 0,
            openVulnerabilities: { critical: 0, high: 0, medium: 0, low: 0 },
            buildStatus: 'unknown',
            testsPassed: null,
            testsFailed: null,
            sonarqubeQualityGate: 'not_configured',
            unresolvedMaintenanceTasks: 0,
          });

        return {
          id: r.id,
          githubRepositoryId: r.github_repository_id,
          name: r.name,
          fullName: r.full_name,
          defaultBranch: r.default_branch,
          language: r.language,
          status: r.status,
          scheduledScansEnabled: Boolean(r.scheduled_scans_enabled),
          scanFrequency: r.scan_frequency,
          sonarqubeProjectKey: r.sonarqube_project_key,
          lastScanAt: r.last_scan_at,
          healthScore: r.health_score,
          healthReport,
          openVulnerabilities: Number(openVulns?.cnt ?? 0),
          dependencyStatus,
          securityStatus:
            !r.last_scan_at
              ? 'not_scanned'
              : Number(openVulns?.cnt ?? 0) === 0
                ? 'clean'
                : `${openVulns?.cnt ?? 0} open`,
          buildStatus,
          sonarStatus,
          sonarAnalysisStatus,
          packageManager: latestScan?.package_manager ?? null,
          commitSha: latestScan?.commit_sha ?? null,
          outdatedPackages,
          executionLogs,
          connectedAt: r.connected_at,
        };
      }),
    );

    res.json({ repositories: enriched });
  } catch (err) {
    next(err);
  }
});

router.post('/', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const body = connectRepoSchema.parse(req.body);
    let owner: string;
    let repoName: string;
    try {
      ({ owner, repo: repoName } = validateOwnerRepo(body.fullName));
    } catch (err) {
      throw new AppError(
        err instanceof Error ? err.message : 'Invalid repository name',
        400,
        'INVALID_REPOSITORY',
      );
    }

    const db = getDb();
    const integrations = await resolveUserIntegrations(req.user!.id);
    const token = getRequestOAuthToken(req) || integrations.githubToken;

    const details = await fetchGitHubRepoDetails(owner, repoName, token).catch((err) => {
      throw new AppError(
        err instanceof Error ? err.message : 'Failed to fetch repository from GitHub',
        400,
        'GITHUB_LOOKUP_FAILED',
      );
    });

    const existing = await db.queryOne<{ id: string }>(
      'SELECT id FROM repositories WHERE full_name = $1',
      [details.fullName],
    );
    if (existing) {
      throw new AppError('Repository is already connected', 409, 'REPO_ALREADY_CONNECTED');
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await db.query(
      `INSERT INTO repositories
       (id, user_id, github_repository_id, name, full_name, default_branch, language, status, scheduled_scans_enabled, scan_frequency, sonarqube_project_key, connected_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        id,
        req.user!.id,
        String(details.id),
        details.name,
        details.fullName,
        details.defaultBranch,
        details.language,
        'connected',
        body.scheduledScansEnabled === false ? 0 : 1,
        body.scanFrequency ?? 'daily',
        body.sonarqubeProjectKey ?? null,
        now,
      ],
    );

    await recordAuditLog({
      userId: req.user!.id,
      action: 'REPOSITORY_CONNECTED',
      actor: req.user!.email,
      details: { fullName: details.fullName, defaultBranch: details.defaultBranch },
    });

    res.status(201).json({
      repository: {
        id,
        githubRepositoryId: String(details.id),
        name: details.name,
        fullName: details.fullName,
        defaultBranch: details.defaultBranch,
        language: details.language,
        status: 'connected',
        connectedAt: now,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.patch('/:id', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const body = updateRepoSchema.parse(req.body);
    const db = getDb();
    const existing = await db.queryOne<{ id: string }>(
      'SELECT id FROM repositories WHERE id = $1',
      [req.params.id],
    );
    if (!existing) {
      throw new AppError('Repository not found', 404, 'NOT_FOUND');
    }

    if (body.scheduledScansEnabled !== undefined) {
      await db.query('UPDATE repositories SET scheduled_scans_enabled = $1 WHERE id = $2', [
        body.scheduledScansEnabled ? 1 : 0,
        req.params.id,
      ]);
    }
    if (body.scanFrequency !== undefined) {
      await db.query('UPDATE repositories SET scan_frequency = $1 WHERE id = $2', [
        body.scanFrequency,
        req.params.id,
      ]);
    }
    if (body.sonarqubeProjectKey !== undefined) {
      await db.query('UPDATE repositories SET sonarqube_project_key = $1 WHERE id = $2', [
        body.sonarqubeProjectKey,
        req.params.id,
      ]);
    }

    await recordAuditLog({
      userId: req.user!.id,
      action: 'REPOSITORY_CONFIG_UPDATED',
      actor: req.user!.email,
      details: { repositoryId: req.params.id, ...body },
    });

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const db = getDb();
    const existing = await db.queryOne<{ id: string; full_name: string }>(
      'SELECT id, full_name FROM repositories WHERE id = $1',
      [req.params.id],
    );
    if (!existing) {
      throw new AppError('Repository not found', 404, 'NOT_FOUND');
    }
    await db.query('DELETE FROM repositories WHERE id = $1', [req.params.id]);
    await recordAuditLog({
      userId: req.user!.id,
      action: 'REPOSITORY_DISCONNECTED',
      actor: req.user!.email,
      details: { fullName: existing.full_name },
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.get('/:id/scans', async (req, res, next) => {
  try {
    const db = getDb();
    const repo = await db.queryOne<{ id: string }>(
      'SELECT id FROM repositories WHERE id = $1',
      [req.params.id],
    );
    if (!repo) {
      throw new AppError('Repository not found', 404, 'NOT_FOUND');
    }
    const scans = await db.query<{
      id: string;
      scan_status: string;
      started_at: string;
      completed_at: string | null;
      results: string;
      execution_logs: string | null;
      package_manager: string | null;
      commit_sha: string | null;
    }>(
      'SELECT * FROM repository_scans WHERE repository_id = $1 ORDER BY started_at DESC LIMIT 20',
      [repo.id],
    );
    res.json({
      scans: scans.rows.map((s) => ({
        id: s.id,
        scanStatus: s.scan_status,
        startedAt: s.started_at,
        completedAt: s.completed_at,
        packageManager: s.package_manager,
        commitSha: s.commit_sha,
        results: (() => {
          try {
            return JSON.parse(s.results);
          } catch {
            return {};
          }
        })(),
        executionLogs: (() => {
          try {
            return s.execution_logs ? JSON.parse(s.execution_logs) : [];
          } catch {
            return [];
          }
        })(),
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/scan', requireRole('ADMIN', 'DEVELOPER'), async (req, res, next) => {
  try {
    const oauthToken = getRequestOAuthToken(req);
    const result = await runRepositoryScan({
      repositoryId: req.params.id,
      userId: req.user!.id,
      oauthToken,
    });
    res.json(result);
  } catch (err) {
    if (err instanceof Error && err.message === 'Repository not found') {
      next(new AppError('Repository not found', 404, 'NOT_FOUND'));
      return;
    }
    next(err);
  }
});

export default router;
