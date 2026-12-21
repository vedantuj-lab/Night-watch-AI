import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { createDbClient, setDbForTesting } from '../server/db/index.ts';
import { runMigrations } from '../server/db/migrations/001_initial.ts';
import { validateOwnerRepo } from '../server/integrations/github.ts';
import { validateSonarQubeUrl } from '../server/integrations/sonarqube.ts';

describe('Authentication & Security Controls', () => {
  const db = createDbClient(':memory:');
  const app = createApp();

  beforeAll(async () => {
    setDbForTesting(db);
    await runMigrations(db);
  });

  afterAll(async () => {
    await db.close();
  });

  it('rejects unauthenticated access to protected routes', async () => {
    const res = await request(app).get('/api/overview');
    expect(res.status).toBe(401);
  });

  it('registers user with salted scrypt passwordHash, logs in, and supports logout', async () => {
    const reg = await request(app).post('/api/auth/register').send({
      name: 'Ada Lovelace',
      email: 'ada@nightwatch.dev',
      password: 'StrongPassword123!',
    });

    expect(reg.status).toBe(201);
    expect(reg.body.token).toBeTruthy();
    expect(reg.body.user.email).toBe('ada@nightwatch.dev');

    const storedUser = await db.queryOne<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE email = $1',
      ['ada@nightwatch.dev'],
    );
    expect(storedUser?.password_hash).toBeTruthy();
    expect(storedUser?.password_hash).not.toContain('StrongPassword123!');
    expect(storedUser?.password_hash.includes(':')).toBe(true);

    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${reg.body.token}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.name).toBe('Ada Lovelace');

    const logoutRes = await request(app)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${reg.body.token}`);
    expect(logoutRes.status).toBe(200);

    const afterLogout = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${reg.body.token}`);
    expect(afterLogout.status).toBe(401);
  });

  it('blocks SSRF internal/metadata hosts in SonarQube URL validation and rejects malformed repo names', () => {
    expect(() => validateSonarQubeUrl('http://169.254.169.254/latest/meta-data')).toThrow();
    expect(() => validateSonarQubeUrl('http://169.254.1.1/status')).toThrow();
    expect(() => validateSonarQubeUrl('http://metadata.google.internal/computeMetadata/v1')).toThrow();
    expect(() => validateSonarQubeUrl('http://0.0.0.0:9000')).toThrow();
    expect(() => validateSonarQubeUrl('http://[::1]:9000')).toThrow();
    expect(() => validateSonarQubeUrl('http://127.0.0.1:9000')).toThrow();
    expect(() => validateSonarQubeUrl('https://sonarcloud.io')).not.toThrow();

    expect(() => validateOwnerRepo('owner/repo; rm -rf /')).toThrow();
    expect(() => validateOwnerRepo('../etc')).toThrow();
    expect(() => validateOwnerRepo('owner/..')).toThrow();
    expect(validateOwnerRepo('https://github.com/octocat/Hello-World.git')).toEqual({
      owner: 'octocat',
      repo: 'Hello-World',
    });
  });
});
