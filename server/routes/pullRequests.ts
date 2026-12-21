import { Router } from 'express';
import { getDb } from '../db/index.ts';
import {
  OAUTH_SESSION_COOKIE_NAME,
  getGitHubApiBase,
  getGitHubOAuthSession,
  validateOwnerRepo,
} from '../integrations/github.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { AppError } from '../middleware/errorHandler.ts';
import { recordAuditLog } from '../services/auditService.ts';
import { resolveUserIntegrations } from '../services/scannerService.ts';

const router = Router();
router.use(requireAuth);

router.get('/', async (req, res, next) => {
  try {
    const db = getDb();
    const rows = await db.query<{
      id: string;
      task_id: string;
      repository_id: string;
      repository_name: string;
      github_pull_request_id: string | null;
      title: string;
      url: string;
      branch_name: string;
      description: string;
      changes_summary: string;
      tests_status: string;
      sonarqube_status: string;
      risk_classification: string;
      status: string;
      operation_key: string | null;
      pre_pr_checks_json: string | null;
      created_at: string;
    }>(
      `SELECT p.*, r.full_name AS repository_name
       FROM pull_requests p
       JOIN repositories r ON r.id = p.repository_id
       ORDER BY p.created_at DESC`,
    );

    res.json({
      pullRequests: rows.rows.map((p) => ({
        id: p.id,
        taskId: p.task_id,
        repositoryId: p.repository_id,
        repositoryName: p.repository_name,
        githubPullRequestId: p.github_pull_request_id,
        title: p.title,
        url: p.url,
        branchName: p.branch_name,
        description: p.description,
        changesSummary: p.changes_summary,
        testsStatus: p.tests_status,
        sonarqubeStatus: p.sonarqube_status,
        riskClassification: p.risk_classification,
        status: p.status,
        operationKey: p.operation_key,
        prePrChecks: (() => {
          try {
            return p.pre_pr_checks_json ? JSON.parse(p.pre_pr_checks_json) : null;
          } catch {
            return null;
          }
        })(),
        createdAt: p.created_at,
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/sync', requireRole('ADMIN', 'DEVELOPER'), async (req, res, next) => {
  try {
    const db = getDb();
    const pr = await db.queryOne<{
      id: string;
      github_pull_request_id: string | null;
      full_name: string;
    }>(
      `SELECT p.id, p.github_pull_request_id, r.full_name
       FROM pull_requests p
       JOIN repositories r ON r.id = p.repository_id
       WHERE p.id = $1`,
      [req.params.id],
    );

    if (!pr || !pr.github_pull_request_id) {
      throw new AppError('Pull request not found or missing GitHub PR number', 404, 'NOT_FOUND');
    }

    const sid = req.cookies?.[OAUTH_SESSION_COOKIE_NAME] as string | undefined;
    const session = getGitHubOAuthSession(sid);
    const integrations = await resolveUserIntegrations(req.user!.id);
    const token =
      (session && session.userId === req.user!.id ? session.accessToken : null) ||
      integrations.githubToken;

    const { owner, repo } = validateOwnerRepo(pr.full_name);
    const resp = await fetch(
      `${getGitHubApiBase()}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${encodeURIComponent(pr.github_pull_request_id)}`,
      {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'NightWatch-AI-Platform',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        signal: AbortSignal.timeout(10_000),
      },
    );

    if (!resp.ok) {
      throw new AppError(`GitHub PR sync failed (${resp.status})`, 400, 'GITHUB_SYNC_FAILED');
    }

    const ghPr = (await resp.json()) as { state: string; merged?: boolean };
    const status = ghPr.merged ? 'merged' : ghPr.state;

    await db.query('UPDATE pull_requests SET status = $1 WHERE id = $2', [status, pr.id]);
    res.json({ status });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/approve', requireRole('ADMIN', 'DEVELOPER'), async (req, res, next) => {
  try {
    const db = getDb();
    const pr = await db.queryOne<{ id: string; title: string }>(
      'SELECT id, title FROM pull_requests WHERE id = $1',
      [req.params.id],
    );
    if (!pr) {
      throw new AppError('Pull request not found', 404, 'NOT_FOUND');
    }

    const now = new Date().toISOString();
    await db.query(
      'UPDATE pull_requests SET review_approved_by = $1, review_approved_at = $2, status = $3 WHERE id = $4',
      [req.user!.id, now, 'approved', pr.id],
    );

    await recordAuditLog({
      userId: req.user!.id,
      action: 'PULL_REQUEST_APPROVED',
      actor: req.user!.email,
      details: { pullRequestId: pr.id, title: pr.title },
    });

    res.json({ ok: true, approvedAt: now });
  } catch (err) {
    next(err);
  }
});

export default router;
