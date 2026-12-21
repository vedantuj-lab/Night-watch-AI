import { Router } from 'express';
import { z } from 'zod';
import { getIntegrationEnvStatus } from '../config.ts';
import { getDb } from '../db/index.ts';
import { validateSonarQubeUrl } from '../integrations/sonarqube.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { AppError } from '../middleware/errorHandler.ts';
import { recordAuditLog } from '../services/auditService.ts';
import {
  createUserByAdmin,
  deleteUserById,
  encryptSecret,
  hashPassword,
  listUserSessions,
  listUsers,
  revokeOtherSessions,
  revokeSessionById,
  setOnboardingState,
  updateUserRole,
  updateUserStatus,
  verifyPassword,
} from '../services/authService.ts';

const router = Router();
router.use(requireAuth);

const profileSchema = z.object({
  name: z.string().trim().min(2).max(100),
});

const passwordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8).max(128),
});

const createUserSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(160),
  password: z.string().min(8).max(128),
  role: z.enum(['ADMIN', 'DEVELOPER', 'VIEWER']).default('DEVELOPER'),
});

const updateUserSchema = z.object({
  role: z.enum(['ADMIN', 'DEVELOPER', 'VIEWER']).optional(),
  status: z.enum(['active', 'deactivated']).optional(),
});

const settingsSchema = z.object({
  githubToken: z.string().trim().max(300).optional().nullable(),
  clearGithubToken: z.boolean().optional(),
  sonarqubeUrl: z.string().trim().max(300).optional().nullable(),
  sonarqubeToken: z.string().trim().max(300).optional().nullable(),
  clearSonarqubeToken: z.boolean().optional(),
  sonarqubeProjectKey: z.string().trim().max(200).optional().nullable(),
  scanSchedule: z.enum(['hourly', 'daily', 'weekly', 'manual']).optional(),
  riskThreshold: z.enum(['low', 'medium', 'high']).optional(),
  autoInvestigate: z.boolean().optional(),
  notifyCritical: z.boolean().optional(),
  notifyPrReady: z.boolean().optional(),
  notifyMorningReport: z.boolean().optional(),
});

// Admin User Management Routes
router.get('/', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const search = typeof req.query['search'] === 'string' ? req.query['search'] : undefined;
    const role = typeof req.query['role'] === 'string' ? req.query['role'] : undefined;
    const status = typeof req.query['status'] === 'string' ? req.query['status'] : undefined;

    const users = await listUsers({ search, role, status });
    res.json({ users });
  } catch (err) {
    next(err);
  }
});

router.post('/', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const body = createUserSchema.parse(req.body);
    const user = await createUserByAdmin(body);

    await recordAuditLog({
      userId: req.user!.id,
      action: 'USER_CREATED',
      actor: req.user!.email,
      details: { createdUserId: user.id, email: user.email, role: user.role },
    });

    res.status(201).json({ user });
  } catch (err) {
    next(err);
  }
});

router.patch('/:id', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const body = updateUserSchema.parse(req.body);
    const targetUserId = req.params.id;

    if (body.role) {
      await updateUserRole(targetUserId, body.role);
    }
    if (body.status) {
      await updateUserStatus(targetUserId, body.status);
    }

    await recordAuditLog({
      userId: req.user!.id,
      action: 'USER_UPDATED',
      actor: req.user!.email,
      details: { targetUserId, changes: body },
    });

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/deactivate', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const targetUserId = req.params.id;
    await updateUserStatus(targetUserId, 'deactivated');

    await recordAuditLog({
      userId: req.user!.id,
      action: 'USER_DEACTIVATED',
      actor: req.user!.email,
      details: { targetUserId },
    });

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/reactivate', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const targetUserId = req.params.id;
    await updateUserStatus(targetUserId, 'active');

    await recordAuditLog({
      userId: req.user!.id,
      action: 'USER_REACTIVATED',
      actor: req.user!.email,
      details: { targetUserId },
    });

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const targetUserId = req.params.id;
    await deleteUserById(targetUserId);

    await recordAuditLog({
      userId: req.user!.id,
      action: 'USER_DELETED',
      actor: req.user!.email,
      details: { deletedUserId: targetUserId },
    });

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.get('/:id/activity', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const db = getDb();
    const rows = await db.query<{
      id: string;
      task_id: string | null;
      action: string;
      actor: string;
      details: unknown;
      timestamp: string;
    }>(
      'SELECT * FROM audit_logs WHERE user_id = $1 ORDER BY timestamp DESC LIMIT 100',
      [req.params.id],
    );

    res.json({
      logs: rows.rows.map((r) => ({
        id: r.id,
        taskId: r.task_id,
        action: r.action,
        actor: r.actor,
        details: typeof r.details === 'string' ? JSON.parse(r.details) : r.details,
        timestamp: r.timestamp,
      })),
    });
  } catch (err) {
    next(err);
  }
});

// User Onboarding State Routes
router.post('/onboarding/complete', async (req, res, next) => {
  try {
    await setOnboardingState(req.user!.id, true, false);
    await recordAuditLog({
      userId: req.user!.id,
      action: 'ONBOARDING_COMPLETED',
      actor: req.user!.email,
      details: {},
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.post('/onboarding/skip', async (req, res, next) => {
  try {
    await setOnboardingState(req.user!.id, false, true);
    await recordAuditLog({
      userId: req.user!.id,
      action: 'ONBOARDING_SKIPPED',
      actor: req.user!.email,
      details: {},
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// User Session Management Routes
router.get('/sessions', async (req, res, next) => {
  try {
    const sessions = await listUserSessions(req.user!.id, req.sessionId);
    res.json({ sessions });
  } catch (err) {
    next(err);
  }
});

router.delete('/sessions/:sessionId', async (req, res, next) => {
  try {
    const ok = await revokeSessionById(req.user!.id, req.params.sessionId);
    if (!ok) {
      throw new AppError('Session not found or already revoked', 404, 'SESSION_NOT_FOUND');
    }
    await recordAuditLog({
      userId: req.user!.id,
      action: 'SESSION_REVOKED',
      actor: req.user!.email,
      details: { revokedSessionId: req.params.sessionId },
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.post('/sessions/revoke-others', async (req, res, next) => {
  try {
    const count = req.sessionId ? await revokeOtherSessions(req.user!.id, req.sessionId) : 0;
    await recordAuditLog({
      userId: req.user!.id,
      action: 'OTHER_SESSIONS_REVOKED',
      actor: req.user!.email,
      details: { revokedCount: count },
    });
    res.json({ ok: true, revokedCount: count });
  } catch (err) {
    next(err);
  }
});

router.patch('/profile', async (req, res, next) => {
  try {
    const body = profileSchema.parse(req.body);
    const db = getDb();
    await db.query('UPDATE users SET name = $1 WHERE id = $2', [body.name, req.user!.id]);
    await recordAuditLog({
      userId: req.user!.id,
      action: 'PROFILE_UPDATED',
      actor: req.user!.email,
      details: { name: body.name },
    });
    res.json({ user: { ...req.user!, name: body.name } });
  } catch (err) {
    next(err);
  }
});

router.post('/password', async (req, res, next) => {
  try {
    const body = passwordSchema.parse(req.body);
    const db = getDb();
    const row = await db.queryOne<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE id = $1',
      [req.user!.id],
    );
    if (!row || !(await verifyPassword(body.currentPassword, row.password_hash))) {
      throw new AppError('Current password is incorrect', 400, 'INVALID_PASSWORD');
    }
    const nextHash = await hashPassword(body.newPassword);
    await db.query('UPDATE users SET password_hash = $1 WHERE id = $2', [nextHash, req.user!.id]);
    await recordAuditLog({
      userId: req.user!.id,
      action: 'PASSWORD_CHANGED',
      actor: req.user!.email,
      details: {},
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.get('/settings', async (req, res, next) => {
  try {
    const db = getDb();
    const row = await db.queryOne<{
      github_token_encrypted: string | null;
      sonarqube_url: string | null;
      sonarqube_token_encrypted: string | null;
      sonarqube_project_key: string | null;
      scan_schedule: string;
      risk_threshold: string;
      auto_investigate: number;
      notify_critical: number;
      notify_pr_ready: number;
      notify_morning_report: number;
      updated_at: string;
    }>('SELECT * FROM user_settings WHERE user_id = $1', [req.user!.id]);

    const envStatus = getIntegrationEnvStatus();

    res.json({
      settings: {
        hasUserGithubToken: Boolean(row?.github_token_encrypted),
        sonarqubeUrl: row?.sonarqube_url ?? '',
        hasUserSonarqubeToken: Boolean(row?.sonarqube_token_encrypted),
        sonarqubeProjectKey: row?.sonarqube_project_key ?? '',
        scanSchedule: row?.scan_schedule ?? 'daily',
        riskThreshold: row?.risk_threshold ?? 'medium',
        autoInvestigate: Boolean(row?.auto_investigate ?? 1),
        notifyCritical: Boolean(row?.notify_critical ?? 1),
        notifyPrReady: Boolean(row?.notify_pr_ready ?? 1),
        notifyMorningReport: Boolean(row?.notify_morning_report ?? 1),
        updatedAt: row?.updated_at ?? null,
      },
      environmentStatus: envStatus,
    });
  } catch (err) {
    next(err);
  }
});

router.put('/settings', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const body = settingsSchema.parse(req.body);
    const db = getDb();

    if (body.sonarqubeUrl) {
      try {
        validateSonarQubeUrl(body.sonarqubeUrl);
      } catch (err) {
        throw new AppError(
          err instanceof Error ? err.message : 'Invalid SonarQube URL',
          400,
          'INVALID_URL',
        );
      }
    }

    const existing = await db.queryOne<{
      github_token_encrypted: string | null;
      sonarqube_url: string | null;
      sonarqube_token_encrypted: string | null;
      sonarqube_project_key: string | null;
      scan_schedule: string;
      risk_threshold: string;
      auto_investigate: number;
      notify_critical: number;
      notify_pr_ready: number;
      notify_morning_report: number;
    }>('SELECT * FROM user_settings WHERE user_id = $1', [req.user!.id]);

    const nextGithubToken = body.clearGithubToken
      ? null
      : body.githubToken
        ? encryptSecret(body.githubToken)
        : existing?.github_token_encrypted ?? null;

    const nextSonarToken = body.clearSonarqubeToken
      ? null
      : body.sonarqubeToken
        ? encryptSecret(body.sonarqubeToken)
        : existing?.sonarqube_token_encrypted ?? null;

    const now = new Date().toISOString();

    if (!existing) {
      await db.query(
        `INSERT INTO user_settings
         (user_id, github_token_encrypted, sonarqube_url, sonarqube_token_encrypted, sonarqube_project_key, scan_schedule, risk_threshold, auto_investigate, notify_critical, notify_pr_ready, notify_morning_report, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          req.user!.id,
          nextGithubToken,
          body.sonarqubeUrl ?? null,
          nextSonarToken,
          body.sonarqubeProjectKey ?? null,
          body.scanSchedule ?? 'daily',
          body.riskThreshold ?? 'medium',
          body.autoInvestigate === false ? 0 : 1,
          body.notifyCritical === false ? 0 : 1,
          body.notifyPrReady === false ? 0 : 1,
          body.notifyMorningReport === false ? 0 : 1,
          now,
        ],
      );
    } else {
      await db.query(
        `UPDATE user_settings
         SET github_token_encrypted = $1, sonarqube_url = $2, sonarqube_token_encrypted = $3,
             sonarqube_project_key = $4, scan_schedule = $5, risk_threshold = $6,
             auto_investigate = $7, notify_critical = $8, notify_pr_ready = $9,
             notify_morning_report = $10, updated_at = $11
         WHERE user_id = $12`,
        [
          nextGithubToken,
          body.sonarqubeUrl !== undefined ? body.sonarqubeUrl : existing.sonarqube_url,
          nextSonarToken,
          body.sonarqubeProjectKey !== undefined
            ? body.sonarqubeProjectKey
            : existing.sonarqube_project_key,
          body.scanSchedule ?? existing.scan_schedule,
          body.riskThreshold ?? existing.risk_threshold,
          body.autoInvestigate !== undefined ? (body.autoInvestigate ? 1 : 0) : existing.auto_investigate,
          body.notifyCritical !== undefined ? (body.notifyCritical ? 1 : 0) : existing.notify_critical,
          body.notifyPrReady !== undefined ? (body.notifyPrReady ? 1 : 0) : existing.notify_pr_ready,
          body.notifyMorningReport !== undefined
            ? (body.notifyMorningReport ? 1 : 0)
            : existing.notify_morning_report,
          now,
          req.user!.id,
        ],
      );
    }

    await recordAuditLog({
      userId: req.user!.id,
      action: 'SETTINGS_UPDATED',
      actor: req.user!.email,
      details: {
        scanSchedule: body.scanSchedule ?? existing?.scan_schedule,
        riskThreshold: body.riskThreshold ?? existing?.risk_threshold,
      },
    });

    res.json({ ok: true, updatedAt: now });
  } catch (err) {
    next(err);
  }
});

export default router;
