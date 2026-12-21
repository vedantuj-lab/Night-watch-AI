import { Router } from 'express';
import { getIntegrationEnvStatus } from '../config.ts';
import { getDb } from '../db/index.ts';
import { getOmegaStatus } from '../integrations/omega.ts';
import { getTirionStatus } from '../integrations/tirion.ts';
import { requireAuth } from '../middleware/auth.ts';
import { resolveUserIntegrations } from '../services/scannerService.ts';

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
    const executions = await db.query<{
      id: string;
      task_id: string;
      task_title: string;
      repository_name: string;
      agent_name: string;
      agent_role: string;
      status: string;
      started_at: string;
      completed_at: string | null;
      logs: string;
      error_message: string | null;
    }>(
      `SELECT ae.*, t.title AS task_title, r.full_name AS repository_name
       FROM agent_executions ae
       JOIN maintenance_tasks t ON t.id = ae.task_id
       JOIN repositories r ON r.id = t.repository_id
       WHERE r.user_id = $1
       ORDER BY ae.started_at DESC
       LIMIT 100`,
      [req.user!.id],
    );

    const env = getIntegrationEnvStatus();
    const tirion = getTirionStatus();
    const omega = getOmegaStatus();
    const userIntegrations = await resolveUserIntegrations(req.user!.id);

    const latestByAgent = new Map<
      string,
      {
        status: string;
        taskTitle: string | null;
        startedAt: string | null;
        completedAt: string | null;
      }
    >();

    for (const ex of executions.rows) {
      if (!latestByAgent.has(ex.agent_name)) {
        latestByAgent.set(ex.agent_name, {
          status: ex.status,
          taskTitle: ex.task_title,
          startedAt: ex.started_at,
          completedAt: ex.completed_at,
        });
      }
    }

    const pickLatest = (...names: string[]) => {
      for (const n of names) {
        const hit = latestByAgent.get(n);
        if (hit) return hit;
      }
      return null;
    };

    const repoAnalyst = pickLatest('Repository Analyst', 'Sentinel Scanner', 'Gemini Investigator');
    const secAnalyst = pickLatest('Security Analyst');
    const maintEng = pickLatest('Maintenance Engineer', 'Tirion Executor');
    const qualityInsp = pickLatest('Quality Inspector');
    const reporter = pickLatest('Reporter', 'Omega Coordinator');

    const agents = [
      {
        name: 'Repository Analyst',
        role: 'Repository Scanning, Dependency Tree & Root-Cause Context',
        configured: true,
        status: repoAnalyst?.status ?? 'Idle',
        currentTask: repoAnalyst?.taskTitle ?? null,
        lastActivity: repoAnalyst?.completedAt ?? repoAnalyst?.startedAt ?? null,
      },
      {
        name: 'Security Analyst',
        role: 'Vulnerability Advisory Triage, Risk Policy & Approval Gatekeeper',
        configured: true,
        status: secAnalyst?.status ?? 'Idle',
        currentTask: secAnalyst?.taskTitle ?? null,
        lastActivity: secAnalyst?.completedAt ?? secAnalyst?.startedAt ?? null,
      },
      {
        name: 'Maintenance Engineer',
        role: 'Tirion Coding Agent Sandbox & Isolated Git Worktree Fixes',
        configured: tirion.configured,
        status: maintEng?.status ?? 'Idle',
        currentTask: maintEng?.taskTitle ?? null,
        lastActivity: maintEng?.completedAt ?? maintEng?.startedAt ?? null,
      },
      {
        name: 'Quality Inspector',
        role: 'Automated Test/Build Runner & SonarQube Quality Gate Enforcement',
        configured: Boolean(userIntegrations.sonarqubeUrl && userIntegrations.sonarqubeToken),
        status: qualityInsp?.status ?? 'Idle',
        currentTask: qualityInsp?.taskTitle ?? null,
        lastActivity: qualityInsp?.completedAt ?? qualityInsp?.startedAt ?? null,
      },
      {
        name: 'Reporter',
        role: 'Reviewable GitHub PR Publisher, Morning Reports & Audit Trail',
        configured: omega.configured,
        status: reporter?.status ?? 'Idle',
        currentTask: reporter?.taskTitle ?? null,
        lastActivity: reporter?.completedAt ?? reporter?.startedAt ?? null,
      },
    ];

    res.json({
      agents,
      integrations: {
        tirion,
        omega,
        gemini: env.gemini,
        sonarqube: {
          configured: Boolean(userIntegrations.sonarqubeUrl && userIntegrations.sonarqubeToken),
          url: userIntegrations.sonarqubeUrl,
          defaultProjectKey: userIntegrations.defaultSonarProjectKey,
        },
      },
      executions: executions.rows.map((e) => {
        const parsedLogs = safeJsonParse<Array<{ ts: string; level: string; message: string }>>(
          e.logs,
          [],
        );
        const durationMs =
          e.completed_at && e.started_at
            ? Math.max(0, new Date(e.completed_at).getTime() - new Date(e.started_at).getTime())
            : null;
        return {
          id: e.id,
          taskId: e.task_id,
          taskTitle: e.task_title,
          repositoryName: e.repository_name,
          agentName: e.agent_name,
          agentRole: e.agent_role,
          status: e.status,
          startedAt: e.started_at,
          completedAt: e.completed_at,
          durationMs,
          logs: parsedLogs,
          errorMessage: e.error_message,
        };
      }),
    });
  } catch (err) {
    next(err);
  }
});

export default router;
