import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/index.ts';
import { OAUTH_SESSION_COOKIE_NAME, getGitHubOAuthSession } from '../integrations/github.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { AppError } from '../middleware/errorHandler.ts';
import {
  executeTaskWithTirion,
  investigateTaskWithAgent,
} from '../services/agentOrchestrator.ts';
import { recordAuditLog } from '../services/auditService.ts';
import { emitNightWatchEvent } from '../services/eventBus.ts';
import { buildOperationKey } from '../services/gitWorkspace.ts';
import { classifyMaintenanceRisk } from '../services/riskPolicy.ts';

const router = Router();
router.use(requireAuth);

const TASK_STATUSES = [
  'Detected',
  'Investigating',
  'Waiting for approval',
  'In progress',
  'Verification',
  'Completed',
  'Failed',
  'Cancelled',
] as const;

const createTaskSchema = z.object({
  repositoryId: z.string().min(1),
  title: z.string().trim().min(3).max(200),
  description: z.string().trim().min(5).max(4000),
  severity: z.enum(['critical', 'high', 'medium', 'low']),
  riskLevel: z.enum(['low', 'medium', 'high']).optional(),
  proposedResolution: z.string().trim().max(4000).optional(),
});

const updateTaskSchema = z.object({
  status: z.enum(TASK_STATUSES).optional(),
  assignedAgent: z.string().trim().max(120).optional().nullable(),
  proposedResolution: z.string().trim().max(4000).optional().nullable(),
});

router.get('/', async (req, res, next) => {
  try {
    const db = getDb();
    const statusFilter = typeof req.query['status'] === 'string' ? req.query['status'] : null;

    let sql = `
      SELECT t.*, r.full_name AS repository_name
      FROM maintenance_tasks t
      JOIN repositories r ON r.id = t.repository_id
      WHERE r.user_id = $1
    `;
    const params: unknown[] = [req.user!.id];
    if (statusFilter && statusFilter !== 'all') {
      sql += ' AND t.status = $2';
      params.push(statusFilter);
    }
    sql += ' ORDER BY t.updated_at DESC';

    const rows = await db.query<{
      id: string;
      repository_id: string;
      repository_name: string;
      title: string;
      description: string;
      severity: string;
      risk_level: string;
      status: string;
      assigned_agent: string | null;
      proposed_resolution: string | null;
      operation_key: string | null;
      files_changed: string | null;
      policy_decision: string | null;
      created_at: string;
      updated_at: string;
    }>(sql, params);

    const parseJson = <T,>(raw: string | null, fallback: T): T => {
      if (!raw) return fallback;
      try {
        return JSON.parse(raw) as T;
      } catch {
        return fallback;
      }
    };

    res.json({
      tasks: rows.rows.map((t) => ({
        id: t.id,
        repositoryId: t.repository_id,
        repositoryName: t.repository_name,
        title: t.title,
        description: t.description,
        severity: t.severity,
        riskLevel: t.risk_level,
        status: t.status,
        assignedAgent: t.assigned_agent,
        proposedResolution: t.proposed_resolution,
        operationKey: t.operation_key,
        filesChanged: parseJson<string[]>(t.files_changed, []),
        policyDecision: parseJson<Record<string, unknown> | null>(t.policy_decision, null),
        createdAt: t.created_at,
        updatedAt: t.updated_at,
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.post('/', requireRole('ADMIN', 'DEVELOPER'), async (req, res, next) => {
  try {
    const body = createTaskSchema.parse(req.body);
    const db = getDb();
    const repo = await db.queryOne<{ id: string; full_name: string }>(
      'SELECT id, full_name FROM repositories WHERE id = $1',
      [body.repositoryId],
    );
    if (!repo) {
      throw new AppError('Repository not found', 404, 'NOT_FOUND');
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const riskLevel = classifyMaintenanceRisk({
      title: body.title,
      description: body.description,
      severity: body.severity,
      declaredRiskLevel: body.riskLevel,
    });
    const operationKey = buildOperationKey(repo.id, id, 'pr');

    await db.query(
      `INSERT INTO maintenance_tasks
       (id, repository_id, title, description, severity, risk_level, status, assigned_agent, proposed_resolution, operation_key, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'Detected', 'Triage Queue', $7, $8, $9, $10)`,
      [
        id,
        repo.id,
        body.title,
        body.description,
        body.severity,
        riskLevel,
        body.proposedResolution ?? null,
        operationKey,
        now,
        now,
      ],
    );

    emitNightWatchEvent(req.user!.id, 'task.updated', {
      taskId: id,
      repositoryId: repo.id,
      status: 'Detected',
      riskLevel,
      title: body.title,
    });

    await recordAuditLog({
      userId: req.user!.id,
      taskId: id,
      action: 'MAINTENANCE_TASK_CREATED',
      actor: req.user!.email,
      details: { repository: repo.full_name, title: body.title, severity: body.severity, riskLevel },
    });

    res.status(201).json({
      task: {
        id,
        repositoryId: repo.id,
        repositoryName: repo.full_name,
        title: body.title,
        description: body.description,
        severity: body.severity,
        riskLevel,
        status: 'Detected',
        assignedAgent: 'Triage Queue',
        proposedResolution: body.proposedResolution ?? null,
        operationKey,
        filesChanged: [],
        policyDecision: null,
        createdAt: now,
        updatedAt: now,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.patch('/:id', requireRole('ADMIN', 'DEVELOPER'), async (req, res, next) => {
  try {
    const body = updateTaskSchema.parse(req.body);
    const db = getDb();
    const existing = await db.queryOne<{ id: string; status: string }>(
      `SELECT t.id, t.status
       FROM maintenance_tasks t
       JOIN repositories r ON r.id = t.repository_id
       WHERE t.id = $1 AND (r.user_id = $2 OR $3 = 'ADMIN')`,
      [req.params.id, req.user!.id, req.user!.role],
    );
    if (!existing) {
      throw new AppError('Maintenance task not found', 404, 'NOT_FOUND');
    }

    const now = new Date().toISOString();
    if (body.status !== undefined) {
      await db.query('UPDATE maintenance_tasks SET status = $1, updated_at = $2 WHERE id = $3', [
        body.status,
        now,
        req.params.id,
      ]);
    }
    if (body.assignedAgent !== undefined) {
      await db.query(
        'UPDATE maintenance_tasks SET assigned_agent = $1, updated_at = $2 WHERE id = $3',
        [body.assignedAgent, now, req.params.id],
      );
    }
    if (body.proposedResolution !== undefined) {
      await db.query(
        'UPDATE maintenance_tasks SET proposed_resolution = $1, updated_at = $2 WHERE id = $3',
        [body.proposedResolution, now, req.params.id],
      );
    }

    await recordAuditLog({
      userId: req.user!.id,
      taskId: req.params.id,
      action: 'MAINTENANCE_TASK_UPDATED',
      actor: req.user!.email,
      details: body,
    });

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/investigate', requireRole('ADMIN', 'DEVELOPER'), async (req, res, next) => {
  try {
    const resData = await investigateTaskWithAgent({
      taskId: req.params.id,
      userId: req.user!.id,
    });
    res.json(resData);
  } catch (err) {
    if (err instanceof Error && err.message === 'Maintenance task not found') {
      next(new AppError('Maintenance task not found', 404, 'NOT_FOUND'));
      return;
    }
    next(new AppError(err instanceof Error ? err.message : 'Investigation failed', 400, 'INVESTIGATION_FAILED'));
  }
});

router.post('/:id/approve', requireRole('ADMIN', 'DEVELOPER'), async (req, res, next) => {
  try {
    const db = getDb();
    const task = await db.queryOne<{ id: string }>(
      `SELECT t.id
       FROM maintenance_tasks t
       JOIN repositories r ON r.id = t.repository_id
       WHERE t.id = $1 AND (r.user_id = $2 OR $3 = 'ADMIN')`,
      [req.params.id, req.user!.id, req.user!.role],
    );
    if (!task) {
      throw new AppError('Maintenance task not found', 404, 'NOT_FOUND');
    }

    const now = new Date().toISOString();
    await db.query(
      `UPDATE maintenance_tasks SET status = 'In progress', assigned_agent = 'Maintenance Engineer', updated_at = $1 WHERE id = $2`,
      [now, task.id],
    );

    emitNightWatchEvent(req.user!.id, 'task.updated', {
      taskId: task.id,
      status: 'In progress',
    });

    await recordAuditLog({
      userId: req.user!.id,
      taskId: task.id,
      action: 'TASK_APPROVED_BY_HUMAN',
      actor: req.user!.email,
      details: {},
    });

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/execute', requireRole('ADMIN', 'DEVELOPER'), async (req, res, next) => {
  try {
    const sid = req.cookies?.[OAUTH_SESSION_COOKIE_NAME] as string | undefined;
    const session = getGitHubOAuthSession(sid);
    const oauthToken = session && session.userId === req.user!.id ? session.accessToken : null;

    const result = await executeTaskWithTirion({
      taskId: req.params.id,
      userId: req.user!.id,
      oauthToken,
    });
    res.json(result);
  } catch (err) {
    if (err instanceof Error && err.message === 'Maintenance task not found') {
      next(new AppError('Maintenance task not found', 404, 'NOT_FOUND'));
      return;
    }
    next(new AppError(err instanceof Error ? err.message : 'Execution failed', 400, 'TIRION_EXECUTION_ERROR'));
  }
});

router.post('/:id/run-workflow', requireRole('ADMIN', 'DEVELOPER'), async (req, res, next) => {
  try {
    const sid = req.cookies?.[OAUTH_SESSION_COOKIE_NAME] as string | undefined;
    const session = getGitHubOAuthSession(sid);
    const oauthToken = session && session.userId === req.user!.id ? session.accessToken : null;

    const result = await executeTaskWithTirion({
      taskId: req.params.id,
      userId: req.user!.id,
      oauthToken,
    });
    res.json(result);
  } catch (err) {
    if (err instanceof Error && err.message === 'Maintenance task not found') {
      next(new AppError('Maintenance task not found', 404, 'NOT_FOUND'));
      return;
    }
    next(new AppError(err instanceof Error ? err.message : 'Workflow failed', 400, 'OMEGA_WORKFLOW_ERROR'));
  }
});

export default router;
