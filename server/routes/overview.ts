import { Router } from 'express';
import { getIntegrationEnvStatus } from '../config.ts';
import { getDb } from '../db/index.ts';
import { requireAuth } from '../middleware/auth.ts';

const router = Router();
router.use(requireAuth);

router.get('/', async (req, res, next) => {
  try {
    const db = getDb();
    const userId = req.user!.id;

    const reposRes = await db.query<{
      id: string;
      full_name: string;
      health_score: number | null;
      last_scan_at: string | null;
      default_branch: string;
    }>(
      'SELECT id, full_name, health_score, last_scan_at, default_branch FROM repositories WHERE user_id = $1',
      [userId],
    );

    const tasksRes = await db.query<{ status: string; severity: string }>(
      `SELECT t.status, t.severity
       FROM maintenance_tasks t
       JOIN repositories r ON r.id = t.repository_id
       WHERE r.user_id = $1`,
      [userId],
    );

    const vulnsRes = await db.query<{ severity: string; status: string }>(
      `SELECT sf.severity, sf.status
       FROM security_findings sf
       JOIN repositories r ON r.id = sf.repository_id
       WHERE r.user_id = $1 AND sf.status = 'open'`,
      [userId],
    );

    const prsRes = await db.query<{ status: string; tests_status: string }>(
      `SELECT p.status, p.tests_status
       FROM pull_requests p
       JOIN repositories r ON r.id = p.repository_id
       WHERE r.user_id = $1`,
      [userId],
    );

    const latestExecution = await db.queryOne<{
      id: string;
      agent_name: string;
      status: string;
      started_at: string;
      completed_at: string | null;
      error_message: string | null;
      task_title: string;
      repository_name: string;
    }>(
      `SELECT ae.id, ae.agent_name, ae.status, ae.started_at, ae.completed_at, ae.error_message,
              t.title AS task_title, r.full_name AS repository_name
       FROM agent_executions ae
       JOIN maintenance_tasks t ON t.id = ae.task_id
       JOIN repositories r ON r.id = t.repository_id
       WHERE r.user_id = $1
       ORDER BY ae.started_at DESC
       LIMIT 1`,
      [userId],
    );

    const activeAgentsRow = await db.queryOne<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt
       FROM agent_executions ae
       JOIN maintenance_tasks t ON t.id = ae.task_id
       JOIN repositories r ON r.id = t.repository_id
       WHERE r.user_id = $1 AND ae.status IN ('Running', 'Recovering')`,
      [userId],
    );

    const latestReportRow = await db.queryOne<{
      id: string;
      report_date: string;
      report_data: string;
      created_at: string;
    }>(
      'SELECT id, report_date, report_data, created_at FROM morning_reports WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1',
      [userId],
    );

    const scoredRepos = reposRes.rows.filter((r) => typeof r.health_score === 'number');
    const averageHealthScore =
      scoredRepos.length > 0
        ? Math.round(
            scoredRepos.reduce((sum, r) => sum + (r.health_score ?? 0), 0) / scoredRepos.length,
          )
        : null;

    const failedVerificationChecks =
      prsRes.rows.filter((p) => p.tests_status === 'failed').length +
      tasksRes.rows.filter((t) => t.status === 'Failed').length;

    const vulnerabilityBreakdown = {
      critical: vulnsRes.rows.filter((v) => v.severity === 'critical').length,
      high: vulnsRes.rows.filter((v) => v.severity === 'high').length,
      medium: vulnsRes.rows.filter((v) => v.severity === 'medium').length,
      low: vulnsRes.rows.filter((v) => v.severity === 'low').length,
    };

    res.json({
      hasRepositories: reposRes.rows.length > 0,
      metrics: {
        repositoryHealthScore: averageHealthScore,
        connectedRepositories: reposRes.rows.length,
        activeAgents: Number(activeAgentsRow?.cnt ?? 0),
        totalMaintenanceTasks: tasksRes.rows.length,
        openVulnerabilities: vulnsRes.rows.length,
        successfulRepairs: tasksRes.rows.filter((t) => t.status === 'Completed').length,
        failedVerificationChecks,
        pendingPullRequests: prsRes.rows.filter((p) => p.status === 'open').length,
      },
      vulnerabilityBreakdown,
      repositories: reposRes.rows.map((r) => ({
        id: r.id,
        fullName: r.full_name,
        healthScore: r.health_score,
        lastScanAt: r.last_scan_at,
        defaultBranch: r.default_branch,
      })),
      latestExecution: latestExecution
        ? {
            id: latestExecution.id,
            agentName: latestExecution.agent_name,
            status: latestExecution.status,
            startedAt: latestExecution.started_at,
            completedAt: latestExecution.completed_at,
            errorMessage: latestExecution.error_message,
            taskTitle: latestExecution.task_title,
            repositoryName: latestExecution.repository_name,
          }
        : null,
      latestMorningReport: latestReportRow
        ? (() => {
            try {
              return {
                id: latestReportRow.id,
                reportDate: latestReportRow.report_date,
                reportData: JSON.parse(latestReportRow.report_data),
                createdAt: latestReportRow.created_at,
              };
            } catch {
              return null;
            }
          })()
        : null,
      environmentStatus: getIntegrationEnvStatus(),
    });
  } catch (err) {
    next(err);
  }
});

export default router;
