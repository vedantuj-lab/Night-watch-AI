import { Router } from 'express';
import { getDb } from '../db/index.ts';
import { OAUTH_SESSION_COOKIE_NAME, getGitHubOAuthSession } from '../integrations/github.ts';
import { createOrAdvanceWorkflow, getOmegaStatus } from '../integrations/omega.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { AppError } from '../middleware/errorHandler.ts';
import { recordAuditLog } from '../services/auditService.ts';
import { recoverAndResumeMaintenanceWorkflow } from '../services/omegaMaintenanceWorkflow.ts';

const router = Router();
router.use(requireAuth);

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

router.get('/', async (req, res, next) => {
  try {
    const db = getDb();
    const rows = await db.query<{
      id: string;
      repository_id: string;
      repository_name: string;
      task_id: string | null;
      operation_key: string | null;
      current_step: string;
      completed_stages: string | null;
      stage_history: string | null;
      status: string;
      checkpoint_reference: string;
      retry_count: number;
      error_info: string | null;
      resumed_from_stage: string | null;
      omega_run_id: string | null;
      created_at: string;
      updated_at: string;
    }>(
      `SELECT w.*, r.full_name AS repository_name
       FROM workflows w
       JOIN repositories r ON r.id = w.repository_id
       WHERE r.user_id = $1
       ORDER BY w.updated_at DESC
       LIMIT 100`,
      [req.user!.id],
    );

    const recoveryRows = await db.query<{
      id: string;
      workflow_id: string;
      task_id: string | null;
      resumed_stage: string;
      repeated_operations: string;
      reason: string;
      status: string;
      created_at: string;
      repository_name: string;
    }>(
      `SELECT re.*, r.full_name AS repository_name
       FROM recovery_events re
       JOIN workflows w ON w.id = re.workflow_id
       JOIN repositories r ON r.id = w.repository_id
       WHERE r.user_id = $1
       ORDER BY re.created_at DESC
       LIMIT 50`,
      [req.user!.id],
    );

    res.json({
      omegaStatus: getOmegaStatus(),
      workflows: rows.rows.map((w) => ({
        id: w.id,
        repositoryId: w.repository_id,
        repositoryName: w.repository_name,
        taskId: w.task_id,
        operationKey: w.operation_key,
        currentStep: w.current_step,
        completedStages: safeJsonParse<string[]>(w.completed_stages, []),
        stageHistory: safeJsonParse<
          Array<{ step: string; status: string; checkpointRef: string; ts: string }>
        >(w.stage_history, []),
        status: w.status,
        checkpointReference: w.checkpoint_reference,
        retryCount: w.retry_count,
        errorInfo: w.error_info,
        resumedFromStage: w.resumed_from_stage,
        omegaRunId: w.omega_run_id,
        createdAt: w.created_at,
        updatedAt: w.updated_at,
      })),
      recoveryEvents: recoveryRows.rows.map((ev) => ({
        id: ev.id,
        workflowId: ev.workflow_id,
        taskId: ev.task_id,
        repositoryName: ev.repository_name,
        resumedStage: ev.resumed_stage,
        repeatedOperations: safeJsonParse<string[]>(ev.repeated_operations, []),
        reason: ev.reason,
        status: ev.status,
        createdAt: ev.created_at,
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/recover', requireRole('ADMIN', 'DEVELOPER'), async (req, res, next) => {
  try {
    const db = getDb();
    const wf = await db.queryOne<{
      id: string;
      repository_id: string;
      task_id: string | null;
      current_step: string;
      status: string;
    }>(
      `SELECT w.id, w.repository_id, w.task_id, w.current_step, w.status
       FROM workflows w
       JOIN repositories r ON r.id = w.repository_id
       WHERE w.id = $1 AND r.user_id = $2`,
      [req.params.id, req.user!.id],
    );

    if (!wf) {
      throw new AppError('Workflow not found', 404, 'NOT_FOUND');
    }

    if (wf.task_id) {
      const sid = req.cookies?.[OAUTH_SESSION_COOKIE_NAME] as string | undefined;
      const session = getGitHubOAuthSession(sid);
      const oauthToken = session && session.userId === req.user!.id ? session.accessToken : null;

      const outcome = await recoverAndResumeMaintenanceWorkflow({
        workflowId: wf.id,
        userId: req.user!.id,
        oauthToken,
        reason: 'Manual crash recovery requested from NightWatch dashboard',
      });

      res.json({ outcome });
      return;
    }

    const advanced = await createOrAdvanceWorkflow({
      workflowId: wf.id,
      repositoryId: wf.repository_id,
      taskId: wf.task_id,
      currentStep: 'receive_scan',
      status: 'Recovering',
      retryIncrement: true,
      userId: req.user!.id,
    });

    await recordAuditLog({
      userId: req.user!.id,
      taskId: wf.task_id,
      action: 'WORKFLOW_RECOVERY_TRIGGERED',
      actor: 'Omega Coordinator',
      details: { workflowId: wf.id, checkpoint: advanced.checkpointReference, retryCount: advanced.retryCount },
    });

    res.json({ workflow: advanced });
  } catch (err) {
    next(err);
  }
});

export default router;
