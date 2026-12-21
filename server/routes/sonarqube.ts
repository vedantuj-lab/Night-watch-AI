import crypto from 'node:crypto';
import { Router } from 'express';
import { getDb } from '../db/index.ts';
import { fetchSonarQubeProjectStatus } from '../integrations/sonarqube.ts';
import { requireAuth } from '../middleware/auth.ts';
import { AppError } from '../middleware/errorHandler.ts';
import { emitNightWatchEvent } from '../services/eventBus.ts';
import { resolveUserIntegrations } from '../services/scannerService.ts';

const router = Router();
router.use(requireAuth);

router.get('/status', async (req, res, next) => {
  try {
    const db = getDb();
    const integrations = await resolveUserIntegrations(req.user!.id);
    const configured = Boolean(integrations.sonarqubeUrl && integrations.sonarqubeToken);

    const recent = await db.query<{
      id: string;
      repository_id: string;
      repository_name: string;
      task_id: string | null;
      project_key: string;
      ce_task_id: string | null;
      analysis_status: string;
      quality_gate_status: string | null;
      message: string | null;
      submitted_at: string;
      completed_at: string | null;
    }>(
      `SELECT sa.*, r.full_name AS repository_name
       FROM sonarqube_analyses sa
       JOIN repositories r ON r.id = sa.repository_id
       WHERE r.user_id = $1
       ORDER BY sa.submitted_at DESC
       LIMIT 30`,
      [req.user!.id],
    );

    res.json({
      configured,
      url: integrations.sonarqubeUrl,
      defaultProjectKey: integrations.defaultSonarProjectKey,
      analyses: recent.rows.map((a) => ({
        id: a.id,
        repositoryId: a.repository_id,
        repositoryName: a.repository_name,
        taskId: a.task_id,
        projectKey: a.project_key,
        ceTaskId: a.ce_task_id,
        analysisStatus: a.analysis_status,
        qualityGateStatus: a.quality_gate_status,
        message: a.message,
        submittedAt: a.submitted_at,
        completedAt: a.completed_at,
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.get('/evaluate/:repositoryId', async (req, res, next) => {
  try {
    const db = getDb();
    const repo = await db.queryOne<{
      id: string;
      full_name: string;
      default_branch: string;
      sonarqube_project_key: string | null;
    }>(
      'SELECT id, full_name, default_branch, sonarqube_project_key FROM repositories WHERE id = $1 AND user_id = $2',
      [req.params.repositoryId, req.user!.id],
    );

    if (!repo) {
      throw new AppError('Repository not found', 404, 'NOT_FOUND');
    }

    const integrations = await resolveUserIntegrations(req.user!.id);
    const projectKey = repo.sonarqube_project_key || integrations.defaultSonarProjectKey;
    const result = await fetchSonarQubeProjectStatus({
      baseUrl: integrations.sonarqubeUrl,
      token: integrations.sonarqubeToken,
      projectKey,
      branch: repo.default_branch,
    });

    const now = new Date().toISOString();
    await db.query(
      `INSERT INTO sonarqube_analyses
       (id, repository_id, project_key, ce_task_id, analysis_status, quality_gate_status, findings_json, metrics_json, message, submitted_at, completed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        crypto.randomUUID(),
        repo.id,
        projectKey || 'unconfigured',
        result.ceTaskId,
        result.analysisStatus,
        result.status,
        JSON.stringify(result.issues),
        JSON.stringify({
          bugs: result.bugs,
          vulnerabilities: result.vulnerabilities,
          codeSmells: result.codeSmells,
          coverage: result.coverage,
          duplicatedLinesDensity: result.duplicatedLinesDensity,
        }),
        result.message,
        now,
        now,
      ],
    );

    emitNightWatchEvent(req.user!.id, 'sonarqube.status', {
      repositoryId: repo.id,
      projectKey: projectKey || 'unconfigured',
      analysisStatus: result.analysisStatus,
      qualityGateStatus: result.status,
      ceTaskId: result.ceTaskId,
    });

    res.json({ repository: repo.full_name, sonarqube: result });
  } catch (err) {
    next(err);
  }
});

export default router;
