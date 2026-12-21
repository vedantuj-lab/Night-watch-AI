import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { createDbClient, setDbForTesting } from '../server/db/index.ts';
import { runMigrations } from '../server/db/migrations/001_initial.ts';

describe('Maintenance Workflows, Reports, and Isolation', () => {
  const db = createDbClient(':memory:');
  const app = createApp();
  let userAToken = '';
  let userBToken = '';
  let repoId = '';

  beforeAll(async () => {
    setDbForTesting(db);
    await runMigrations(db);

    const regA = await request(app).post('/api/auth/register').send({
      name: 'User Alpha',
      email: 'alpha@nightwatch.dev',
      password: 'PasswordAlpha123!',
    });
    userAToken = regA.body.token;

    const regB = await request(app).post('/api/auth/register').send({
      name: 'User Beta',
      email: 'beta@nightwatch.dev',
      password: 'PasswordBeta123!',
    });
    userBToken = regB.body.token;

    repoId = crypto.randomUUID();
    await db.query(
      `INSERT INTO repositories (id, user_id, github_repository_id, name, full_name, default_branch, status, connected_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        repoId,
        regA.body.user.id,
        '1001',
        'service-api',
        'acme/service-api',
        'main',
        'connected',
        new Date().toISOString(),
      ],
    );
  });

  afterAll(async () => {
    await db.close();
  });

  it('creates, approves, and isolates maintenance tasks across users', async () => {
    const createRes = await request(app)
      .post('/api/maintenance')
      .set('Authorization', `Bearer ${userAToken}`)
      .send({
        repositoryId: repoId,
        title: 'Patch lodash prototype pollution advisory',
        description: 'Upgrade lodash to >=4.17.21 across API workspace',
        severity: 'high',
      });

    expect(createRes.status).toBe(201);
    const taskId = createRes.body.task.id;

    // Cross-user isolation check: User B must not access or approve User A's task
    const crossApprove = await request(app)
      .post(`/api/maintenance/${taskId}/approve`)
      .set('Authorization', `Bearer ${userBToken}`);
    expect(crossApprove.status).toBe(404);

    // User A approves task
    const approveRes = await request(app)
      .post(`/api/maintenance/${taskId}/approve`)
      .set('Authorization', `Bearer ${userAToken}`);
    expect(approveRes.status).toBe(200);

    // Report generation & markdown export
    const repRes = await request(app)
      .post('/api/reports/generate')
      .set('Authorization', `Bearer ${userAToken}`);
    expect(repRes.status).toBe(201);
    expect(repRes.body.report.reportData.issuesDetected).toBe(1);

    const exportRes = await request(app)
      .get(`/api/reports/${repRes.body.report.id}/export?format=markdown`)
      .set('Authorization', `Bearer ${userAToken}`);
    expect(exportRes.status).toBe(200);
    expect(exportRes.text).toContain('# NightWatch AI Morning Report');

    // Audit trail verification
    const auditRes = await request(app)
      .get('/api/audit')
      .set('Authorization', `Bearer ${userAToken}`);
    expect(auditRes.status).toBe(200);
    const actions = auditRes.body.logs.map((l: { action: string }) => l.action);
    expect(actions).toContain('MAINTENANCE_TASK_CREATED');
    expect(actions).toContain('TASK_APPROVED_BY_HUMAN');
    expect(actions).toContain('MORNING_REPORT_GENERATED');

    // Notifications created on Morning Report generation + mark read / mark all read
    const notifRes = await request(app)
      .get('/api/notifications')
      .set('Authorization', `Bearer ${userAToken}`);
    expect(notifRes.status).toBe(200);
    expect(notifRes.body.unreadCount).toBeGreaterThanOrEqual(1);
    expect(notifRes.body.notifications[0]?.channel).toBe('in_app');
    expect(notifRes.body.notifications[0]?.title).toContain('Morning Report');

    const notifId = notifRes.body.notifications[0].id;
    const readOne = await request(app)
      .post(`/api/notifications/${notifId}/read`)
      .set('Authorization', `Bearer ${userAToken}`);
    expect(readOne.status).toBe(200);

    const readAll = await request(app)
      .post('/api/notifications/read-all')
      .set('Authorization', `Bearer ${userAToken}`);
    expect(readAll.status).toBe(200);

    const notifAfter = await request(app)
      .get('/api/notifications')
      .set('Authorization', `Bearer ${userAToken}`);
    expect(notifAfter.body.unreadCount).toBe(0);

    // Disable morning report notifications and confirm opt-out is honored
    await request(app)
      .put('/api/users/settings')
      .set('Authorization', `Bearer ${userAToken}`)
      .send({ notifyMorningReport: false });

    const beforeOptOutCount = notifAfter.body.notifications.length;
    await request(app)
      .post('/api/reports/generate')
      .set('Authorization', `Bearer ${userAToken}`);

    const notifOptOut = await request(app)
      .get('/api/notifications')
      .set('Authorization', `Bearer ${userAToken}`);
    expect(notifOptOut.body.notifications.length).toBe(beforeOptOutCount);

    // Repository scan frequency & SonarQube project key PATCH + outdatedPackages field
    const patchRepo = await request(app)
      .patch(`/api/repositories/${repoId}`)
      .set('Authorization', `Bearer ${userAToken}`)
      .send({
        scanFrequency: 'hourly',
        scheduledScansEnabled: true,
        sonarqubeProjectKey: 'acme_service-api',
      });
    expect(patchRepo.status).toBe(200);

    const reposRes = await request(app)
      .get('/api/repositories')
      .set('Authorization', `Bearer ${userAToken}`);
    expect(reposRes.status).toBe(200);
    expect(reposRes.body.repositories[0]?.scanFrequency).toBe('hourly');
    expect(reposRes.body.repositories[0]?.sonarqubeProjectKey).toBe('acme_service-api');
    expect(Array.isArray(reposRes.body.repositories[0]?.outdatedPackages)).toBe(true);
  });
});
