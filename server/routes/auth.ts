import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/index.ts';
import { requireAuth } from '../middleware/auth.ts';
import { AppError } from '../middleware/errorHandler.ts';
import { recordAuditLog } from '../services/auditService.ts';
import {
  consumePasswordResetToken,
  createPasswordResetToken,
  createSession,
  hashPassword,
  normalizeRole,
  normalizeStatus,
  revokeSessionToken,
  verifyPassword,
} from '../services/authService.ts';

const router = Router();

const registerSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(160),
  password: z.string().min(8).max(128),
});

const loginSchema = z.object({
  email: z.string().trim().email().max(160),
  password: z.string().min(1).max(128),
});

const forgotSchema = z.object({
  email: z.string().trim().email().max(160),
});

const resetSchema = z.object({
  token: z.string().trim().min(10).max(200),
  newPassword: z.string().min(8).max(128),
});

router.post('/register', async (req, res, next) => {
  try {
    const body = registerSchema.parse(req.body);
    const db = getDb();
    const email = body.email.toLowerCase();

    const existing = await db.queryOne<{ id: string }>(
      'SELECT id FROM users WHERE email = $1',
      [email],
    );
    if (existing) {
      throw new AppError('An account with this email already exists', 409, 'EMAIL_EXISTS');
    }

    const userId = crypto.randomUUID();
    const passwordHash = await hashPassword(body.password);
    const now = new Date().toISOString();

    // Promoted to ADMIN if first user in system
    const userCountRow = await db.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM users');
    const role = Number(userCountRow?.cnt ?? 0) === 0 ? 'ADMIN' : 'DEVELOPER';

    await db.query(
      `INSERT INTO users (id, name, email, password_hash, role, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'active', $6, $6)`,
      [userId, body.name, email, passwordHash, role, now],
    );

    await db.query(
      `INSERT INTO user_settings (user_id, scan_schedule, risk_threshold, auto_investigate, notify_critical, notify_pr_ready, notify_morning_report, updated_at)
       VALUES ($1, 'daily', 'medium', 1, 1, 1, 1, $2)`,
      [userId, now],
    );

    const session = await createSession(userId, {
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });
    await recordAuditLog({
      userId,
      action: 'USER_REGISTERED',
      actor: email,
      details: { email, role },
    });

    res.status(201).json({
      token: session.token,
      expiresAt: session.expiresAt,
      user: {
        id: userId,
        name: body.name,
        email,
        role,
        status: 'active',
        avatarUrl: null,
        jobTitle: null,
        themePreference: 'dark',
        timezone: 'UTC',
        onboardingCompleted: false,
        onboardingSkipped: false,
        lastLoginAt: null,
        createdAt: now,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.post('/login', async (req, res, next) => {
  try {
    const body = loginSchema.parse(req.body);
    const db = getDb();
    const email = body.email.toLowerCase();

    const user = await db.queryOne<{
      id: string;
      name: string;
      email: string;
      password_hash: string;
      role: string | null;
      status: string | null;
      avatar_url: string | null;
      job_title: string | null;
      theme_preference: string | null;
      timezone: string | null;
      onboarding_completed: number | null;
      onboarding_skipped: number | null;
      last_login_at: string | null;
      created_at: string;
    }>(
      `SELECT id, name, email, password_hash, role, status, avatar_url, job_title,
              theme_preference, timezone, onboarding_completed, onboarding_skipped,
              last_login_at, created_at
       FROM users WHERE email = $1`,
      [email],
    );

    if (!user || !(await verifyPassword(body.password, user.password_hash))) {
      throw new AppError('Invalid email or password', 401, 'INVALID_CREDENTIALS');
    }

    if (normalizeStatus(user.status) !== 'active') {
      throw new AppError(
        'Your account has been deactivated. Please contact an administrator.',
        403,
        'ACCOUNT_DEACTIVATED',
      );
    }

    const now = new Date().toISOString();
    await db.query('UPDATE users SET last_login_at = $1 WHERE id = $2', [now, user.id]);

    const session = await createSession(user.id, {
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });

    await recordAuditLog({
      userId: user.id,
      action: 'USER_LOGGED_IN',
      actor: user.email,
      details: { email: user.email },
    });

    res.json({
      token: session.token,
      expiresAt: session.expiresAt,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: normalizeRole(user.role),
        status: 'active',
        avatarUrl: user.avatar_url ?? null,
        jobTitle: user.job_title ?? null,
        themePreference: user.theme_preference || 'dark',
        timezone: user.timezone || 'UTC',
        onboardingCompleted: Boolean(user.onboarding_completed),
        onboardingSkipped: Boolean(user.onboarding_skipped),
        lastLoginAt: now,
        createdAt: user.created_at,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.post('/logout', requireAuth, async (req, res, next) => {
  try {
    if (req.authToken) {
      await revokeSessionToken(req.authToken);
    }
    if (req.user) {
      await recordAuditLog({
        userId: req.user.id,
        action: 'USER_LOGGED_OUT',
        actor: req.user.email,
        details: {},
      });
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

router.post('/forgot-password', async (req, res, next) => {
  try {
    const body = forgotSchema.parse(req.body);
    const db = getDb();
    const email = body.email.toLowerCase();
    const user = await db.queryOne<{ id: string }>('SELECT id FROM users WHERE email = $1', [
      email,
    ]);

    let previewResetToken: string | undefined;
    if (user) {
      const token = await createPasswordResetToken(user.id);
      await recordAuditLog({
        userId: user.id,
        action: 'PASSWORD_RESET_REQUESTED',
        actor: email,
        details: {},
      });
      const appUrl = (process.env['APP_URL'] || 'http://localhost:3000').trim();
      const isLocalLoopback =
        appUrl.startsWith('http://localhost') || appUrl.startsWith('http://127.0.0.1');
      const isTest = process.env['NODE_ENV'] === 'test' || Boolean(process.env['VITEST']);
      if (
        (isTest || (process.env['NODE_ENV'] !== 'production' && isLocalLoopback)) &&
        !process.env['SMTP_HOST']
      ) {
        previewResetToken = token;
      }
    }

    res.json({
      ok: true,
      message:
        'If an account exists for that email address, a password reset instruction has been issued.',
      ...(previewResetToken ? { developmentResetToken: previewResetToken } : {}),
    });
  } catch (err) {
    next(err);
  }
});

router.post('/reset-password', async (req, res, next) => {
  try {
    const body = resetSchema.parse(req.body);
    const ok = await consumePasswordResetToken(body.token, body.newPassword);
    if (!ok) {
      throw new AppError('Invalid or expired password reset token', 400, 'INVALID_RESET_TOKEN');
    }
    res.json({ ok: true, message: 'Password updated successfully. Please sign in.' });
  } catch (err) {
    next(err);
  }
});

export default router;
