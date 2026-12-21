import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express from 'express';
import { getDb } from './db/index.ts';
import {
  OAUTH_SESSION_COOKIE_NAME,
  OAUTH_STATE_COOKIE_NAME,
  consumeGitHubOAuthState,
  getGitHubRedirectUri,
  renderOAuthCallbackHtml,
  saveGitHubOAuthSession,
} from './integrations/github.ts';
import { errorHandler } from './middleware/errorHandler.ts';
import agentsRouter from './routes/agents.ts';
import auditRouter from './routes/audit.ts';
import authRouter from './routes/auth.ts';
import eventsRouter from './routes/events.ts';
import maintenanceRouter from './routes/maintenance.ts';
import notificationsRouter from './routes/notifications.ts';
import overviewRouter from './routes/overview.ts';
import pullRequestsRouter from './routes/pullRequests.ts';
import reportsRouter from './routes/reports.ts';
import repositoriesRouter from './routes/repositories.ts';
import securityRouter from './routes/security.ts';
import sonarqubeRouter from './routes/sonarqube.ts';
import usersRouter from './routes/users.ts';
import workflowsRouter from './routes/workflows.ts';

function createAuthRateLimiter() {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  const windowMs = 5 * 60 * 1000;
  const maxAttempts = 40;

  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (process.env['NODE_ENV'] === 'test' || process.env['VITEST']) {
      next();
      return;
    }
    const key = `${req.ip || 'unknown'}:${req.path}`;
    const now = Date.now();
    const existing = buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      if (buckets.size > 2000) buckets.clear();
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    if (existing.count >= maxAttempts) {
      res.status(429).json({
        error: 'Too many authentication attempts. Please wait a few minutes and try again.',
        code: 'RATE_LIMITED',
      });
      return;
    }
    existing.count += 1;
    next();
  };
}

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  app.get('/api/health', async (_req, res) => {
    let databaseHealthy = false;
    let databaseLatencyMs: number | null = null;
    const t0 = Date.now();
    try {
      await getDb().queryOne('SELECT 1 AS ok');
      databaseHealthy = true;
      databaseLatencyMs = Date.now() - t0;
    } catch {
      databaseHealthy = false;
    }

    let workerStatus: Record<string, unknown> | null = null;
    try {
      const raw = await fs.readFile(path.resolve(process.cwd(), 'data', 'worker-health.json'), 'utf8');
      workerStatus = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      workerStatus = null;
    }

    res.status(databaseHealthy ? 200 : 503).json({
      status: databaseHealthy ? 'ok' : 'degraded',
      service: 'nightwatch-api',
      database: {
        healthy: databaseHealthy,
        latencyMs: databaseLatencyMs,
      },
      worker: workerStatus,
      timestamp: new Date().toISOString(),
    });
  });

  // GitHub OAuth callback (registered both with and without trailing slash)
  app.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
    const error = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
    const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
    const stateNonce = req.cookies?.[OAUTH_STATE_COOKIE_NAME] as string | undefined;

    res.clearCookie(OAUTH_STATE_COOKIE_NAME, {
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      partitioned: true,
      path: '/auth/callback',
    } as express.CookieOptions);

    const verification = consumeGitHubOAuthState(state, stateNonce);
    if (error || !code || !verification.valid || !verification.userId) {
      res
        .status(400)
        .type('html')
        .send(renderOAuthCallbackHtml(false, error || 'Invalid or expired OAuth state'));
      return;
    }

    try {
      const tokenResp = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          client_id: process.env['GITHUB_CLIENT_ID'] || '',
          client_secret: process.env['GITHUB_CLIENT_SECRET'] || '',
          code,
          redirect_uri: getGitHubRedirectUri(),
        }),
        signal: AbortSignal.timeout(12_000),
      });

      const tokenData = (await tokenResp.json()) as { access_token?: string; error?: string };
      if (!tokenResp.ok || !tokenData.access_token) {
        throw new Error(tokenData.error || 'GitHub token exchange failed');
      }

      let githubLogin: string | undefined;
      try {
        const userResp = await fetch('https://api.github.com/user', {
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${tokenData.access_token}`,
            'User-Agent': 'NightWatch-AI-Platform',
          },
          signal: AbortSignal.timeout(8_000),
        });
        if (userResp.ok) {
          const ghUser = (await userResp.json()) as { login?: string };
          githubLogin = ghUser.login;
        }
      } catch {
        // optional login metadata
      }

      const sessionId = crypto.randomBytes(32).toString('hex');
      saveGitHubOAuthSession(sessionId, verification.userId, tokenData.access_token, githubLogin);
      res.cookie(OAUTH_SESSION_COOKIE_NAME, sessionId, {
        httpOnly: true,
        secure: true,
        sameSite: 'none',
        partitioned: true,
        path: '/',
        maxAge: 7 * 24 * 60 * 60 * 1000,
      } as express.CookieOptions);
      res.type('html').send(renderOAuthCallbackHtml(true));
    } catch (err) {
      console.error('GitHub OAuth callback error:', err);
      res
        .status(500)
        .type('html')
        .send(renderOAuthCallbackHtml(false, 'GitHub token exchange failed'));
    }
  });

  app.use('/api/auth', createAuthRateLimiter(), authRouter);
  app.use('/api/users', usersRouter);
  app.use('/api/overview', overviewRouter);
  app.use('/api/repositories', repositoriesRouter);
  app.use('/api/security', securityRouter);
  app.use('/api/maintenance', maintenanceRouter);
  app.use('/api/agents', agentsRouter);
  app.use('/api/workflows', workflowsRouter);
  app.use('/api/pull-requests', pullRequestsRouter);
  app.use('/api/sonarqube', sonarqubeRouter);
  app.use('/api/reports', reportsRouter);
  app.use('/api/notifications', notificationsRouter);
  app.use('/api/audit', auditRouter);
  app.use('/api/events', eventsRouter);

  app.use('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found', code: 'NOT_FOUND' });
  });

  app.use(errorHandler);
  return app;
}
