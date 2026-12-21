import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { createDbClient, setDbForTesting } from '../server/db/index.ts';
import { runMigrations } from '../server/db/migrations/001_initial.ts';
import {
  createGitHubBranch,
  createGitHubPullRequest,
  verifyPrePullRequestChecks,
} from '../server/integrations/github.ts';
import { getTirionStatus, runTirionTask } from '../server/integrations/tirion.ts';
import { emitNightWatchEvent } from '../server/services/eventBus.ts';
import {
  assertProtectedBranchUntouched,
  createIsolatedWorktree,
  ensureRepositoryClone,
  resolveConfinedPath,
} from '../server/services/gitWorkspace.ts';
import { runNpmWorkspaceScan } from '../server/services/npmScanner.ts';
import {
  recoverAndResumeMaintenanceWorkflow,
  runMaintenanceWorkflow,
} from '../server/services/omegaMaintenanceWorkflow.ts';
import { generateMorningReport } from '../server/services/reportService.ts';
import { evaluateRiskApprovalPolicy } from '../server/services/riskPolicy.ts';
import { runRepositoryScan } from '../server/services/scannerService.ts';
import { runWorkerCycle } from '../worker/index.ts';

const execFileAsync = promisify(execFile);
const isWin = process.platform === 'win32';

async function createSeededBareGitRepo(rootDir: string, options?: { lockfile?: boolean }): Promise<string> {
  const bareDir = path.join(rootDir, 'origin.git');
  const workDir = path.join(rootDir, 'seed-work');
  await fs.mkdir(bareDir, { recursive: true });
  await fs.mkdir(workDir, { recursive: true });

  await execFileAsync('git', ['init', '--bare', bareDir]);
  await execFileAsync('git', ['init', '-b', 'main', workDir]).catch(async () => {
    await execFileAsync('git', ['init', workDir]);
    await execFileAsync('git', ['checkout', '-B', 'main'], { cwd: workDir });
  });
  await execFileAsync('git', ['config', 'user.email', 'ci@nightwatch.local'], { cwd: workDir });
  await execFileAsync('git', ['config', 'user.name', 'NightWatch Fixture'], { cwd: workDir });

  await fs.writeFile(
    path.join(workDir, 'package.json'),
    JSON.stringify(
      {
        name: 'fixture-service',
        version: '1.0.0',
        scripts: {
          test: 'node -e "console.log(\'tests ok\')"',
          build: 'node -e "console.log(\'build ok\')"',
        },
        dependencies: {},
      },
      null,
      2,
    ),
  );

  if (options?.lockfile !== false) {
    await fs.writeFile(
      path.join(workDir, 'package-lock.json'),
      JSON.stringify(
        {
          name: 'fixture-service',
          version: '1.0.0',
          lockfileVersion: 3,
          requires: true,
          packages: {
            '': {
              name: 'fixture-service',
              version: '1.0.0',
            },
          },
        },
        null,
        2,
      ),
    );
  }

  await fs.writeFile(path.join(workDir, 'index.js'), 'export const healthy = true;\n');
  await execFileAsync('git', ['add', '.'], { cwd: workDir });
  await execFileAsync('git', ['commit', '-m', 'chore: initial fixture commit'], { cwd: workDir });
  await execFileAsync('git', ['remote', 'add', 'origin', bareDir], { cwd: workDir });
  await execFileAsync('git', ['push', '-u', 'origin', 'main'], { cwd: workDir });
  await execFileAsync('git', ['--git-dir', bareDir, 'symbolic-ref', 'HEAD', 'refs/heads/main']);

  return bareDir;
}

describe('Real Backend Integrations, Sandboxing, SonarQube Gates & Crash Recovery', () => {
  const db = createDbClient(':memory:');
  const app = createApp();
  let tmpRoot = '';
  let workspacesDir = '';
  let authToken = '';
  let userId = '';
  let repoId = '';

  let mockGitHubServer: http.Server;
  let mockGitHubUrl = '';
  let githubPullRequests: Array<{
    id: number;
    number: number;
    html_url: string;
    state: string;
    title: string;
    body: string;
    head: { ref: string };
    base: { ref: string };
  }> = [];
  let createPrCount = 0;

  let mockSonarServer: http.Server;
  let mockSonarUrl = '';
  let mockSonarGateStatus: 'OK' | 'WARN' | 'ERROR' = 'OK';

  beforeAll(async () => {
    setDbForTesting(db);
    await runMigrations(db);

    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nw-real-tests-'));
    workspacesDir = path.join(tmpRoot, 'workspaces');
    process.env['NIGHTWATCH_WORKSPACES_DIR'] = workspacesDir;
    process.env['ALLOW_LOCAL_SONARQUBE_TEST'] = '1';
    process.env['SESSION_SECRET'] = 'test_session_secret_for_nightwatch_suite';

    // Spin up real local mock GitHub HTTP server
    mockGitHubServer = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        if (req.method === 'GET' && url.pathname.endsWith('/check-runs')) {
          res.end(JSON.stringify({ total_count: 1, check_runs: [{ status: 'completed', conclusion: 'success' }] }));
          return;
        }
        if (req.method === 'GET' && url.pathname.includes('/git/ref/heads/')) {
          const branch = decodeURIComponent(url.pathname.split('/git/ref/heads/')[1] || '');
          if (branch === 'main' || branch === 'nightwatch/existing') {
            res.end(JSON.stringify({ ref: `refs/heads/${branch}`, object: { sha: 'abc123def456' } }));
          } else {
            res.statusCode = 404;
            res.end(JSON.stringify({ message: 'Not Found' }));
          }
          return;
        }
        if (req.method === 'GET' && url.pathname.endsWith('/pulls')) {
          const headParam = url.searchParams.get('head') || '';
          const headBranch = headParam.includes(':') ? headParam.split(':')[1] : headParam;
          const matches = githubPullRequests.filter((p) => !headBranch || p.head.ref === headBranch);
          res.end(JSON.stringify(matches));
          return;
        }
        if (req.method === 'POST' && url.pathname.endsWith('/pulls')) {
          createPrCount += 1;
          const parsed = JSON.parse(body || '{}') as {
            title: string;
            head: string;
            base: string;
            body: string;
          };
          const prNum = 40 + createPrCount;
          const pr = {
            id: 9000 + prNum,
            number: prNum,
            html_url: `https://github.com/acme/fixture-service/pull/${prNum}`,
            state: 'open',
            title: parsed.title,
            body: parsed.body || '',
            head: { ref: parsed.head },
            base: { ref: parsed.base },
          };
          githubPullRequests.push(pr);
          res.statusCode = 201;
          res.end(JSON.stringify(pr));
          return;
        }
        if (req.method === 'GET' && /\/repos\/[^/]+\/[^/]+$/.test(url.pathname)) {
          res.end(
            JSON.stringify({
              id: 777,
              name: 'fixture-service',
              full_name: 'acme/fixture-service',
              default_branch: 'main',
              language: 'JavaScript',
              private: false,
              html_url: 'https://github.com/acme/fixture-service',
              updated_at: new Date().toISOString(),
            }),
          );
          return;
        }
        res.statusCode = 200;
        res.end(JSON.stringify([]));
      });
    });

    await new Promise<void>((resolve) => {
      mockGitHubServer.listen(0, '127.0.0.1', () => resolve());
    });
    const ghAddr = mockGitHubServer.address() as { port: number };
    mockGitHubUrl = `http://127.0.0.1:${ghAddr.port}`;
    process.env['GITHUB_API_BASE_URL'] = mockGitHubUrl;

    // Spin up real local mock SonarQube HTTP server
    mockSonarServer = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      res.setHeader('Content-Type', 'application/json');
      if (url.pathname === '/api/qualitygates/project_status') {
        res.end(JSON.stringify({ projectStatus: { status: mockSonarGateStatus } }));
        return;
      }
      if (url.pathname === '/api/measures/component') {
        res.end(
          JSON.stringify({
            component: {
              measures: [
                { metric: 'bugs', value: mockSonarGateStatus === 'ERROR' ? '4' : '0' },
                { metric: 'vulnerabilities', value: mockSonarGateStatus === 'ERROR' ? '2' : '0' },
                { metric: 'code_smells', value: '1' },
                { metric: 'coverage', value: '86.5' },
                { metric: 'duplicated_lines_density', value: '0.5' },
              ],
            },
          }),
        );
        return;
      }
      if (url.pathname === '/api/issues/search') {
        res.end(
          JSON.stringify({
            issues:
              mockSonarGateStatus === 'ERROR'
                ? [
                    {
                      key: 'SONAR-101',
                      severity: 'BLOCKER',
                      type: 'VULNERABILITY',
                      message: 'Critical security flaw blocks quality gate',
                      component: 'acme:fixture-service:index.js',
                      line: 1,
                    },
                  ]
                : [],
          }),
        );
        return;
      }
      res.end(JSON.stringify({}));
    });

    await new Promise<void>((resolve) => {
      mockSonarServer.listen(0, '127.0.0.1', () => resolve());
    });
    const sonarAddr = mockSonarServer.address() as { port: number };
    mockSonarUrl = `http://127.0.0.1:${sonarAddr.port}`;

    // Register test user
    const reg = await request(app).post('/api/auth/register').send({
      name: 'Integration Engineer',
      email: 'integrations@nightwatch.dev',
      password: 'PasswordIntegration123!',
    });
    authToken = reg.body.token;
    userId = reg.body.user.id;

    // Save SonarQube & GitHub settings (server-side only)
    process.env['GITHUB_TOKEN'] = 'ghp_test_super_secret_token';
    await db.query(
      `UPDATE user_settings SET sonarqube_url = $1, sonarqube_token_encrypted = NULL, sonarqube_project_key = $2 WHERE user_id = $3`,
      [mockSonarUrl, 'acme_fixture-service', userId],
    );
    process.env['SONARQUBE_TOKEN'] = 'sqp_test_token_value';

    repoId = crypto.randomUUID();
    await db.query(
      `INSERT INTO repositories (id, user_id, github_repository_id, name, full_name, default_branch, sonarqube_project_key, status, connected_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        repoId,
        userId,
        '777',
        'fixture-service',
        'acme/fixture-service',
        'main',
        'acme_fixture-service',
        'connected',
        new Date().toISOString(),
      ],
    );
  });

  beforeEach(() => {
    githubPullRequests = [];
    createPrCount = 0;
    mockSonarGateStatus = 'OK';
    delete process.env['TIRION_EXECUTABLE_PATH'];
  });

  afterAll(async () => {
    delete process.env['GITHUB_API_BASE_URL'];
    delete process.env['NIGHTWATCH_WORKSPACES_DIR'];
    delete process.env['ALLOW_LOCAL_SONARQUBE_TEST'];
    delete process.env['SESSION_SECRET'];
    delete process.env['TIRION_EXECUTABLE_PATH'];
    delete process.env['GITHUB_TOKEN'];
    delete process.env['SONARQUBE_TOKEN'];
    await new Promise<void>((r) => mockGitHubServer.close(() => r()));
    await new Promise<void>((r) => mockSonarServer.close(() => r()));
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
    await db.close();
  });

  it('enforces protected branch guards, path traversal confinement, and PR duplicate prevention', async () => {
    expect(() => assertProtectedBranchUntouched('main', 'main')).toThrow(/protected branch/i);
    expect(() => assertProtectedBranchUntouched('master', 'develop')).toThrow(/protected branch/i);
    expect(() => resolveConfinedPath(workspacesDir, '../escape')).toThrow(/Unsafe workspace path/i);

    await expect(
      createGitHubBranch({
        owner: 'acme',
        repo: 'fixture-service',
        baseBranch: 'main',
        newBranch: 'main',
        token: 'ghp_test',
      }),
    ).rejects.toThrow(/protected branches/i);

    const pr1 = await createGitHubPullRequest({
      owner: 'acme',
      repo: 'fixture-service',
      title: 'First PR',
      head: 'nightwatch/fix-dup-test',
      base: 'main',
      body: 'Fix issue',
      operationKey: 'op-dup-check-1',
      token: 'ghp_test',
    });
    expect(pr1.reusedExisting).toBe(false);

    // Calling again with same head/operationKey returns existing PR without creating a duplicate
    const pr2 = await createGitHubPullRequest({
      owner: 'acme',
      repo: 'fixture-service',
      title: 'Second PR',
      head: 'nightwatch/fix-dup-test',
      base: 'main',
      body: 'Fix issue',
      operationKey: 'op-dup-check-1',
      token: 'ghp_test',
    });
    expect(pr2.reusedExisting).toBe(true);
    expect(pr2.number).toBe(pr1.number);
    expect(createPrCount).toBe(1);

    const blockedPrChecks = await verifyPrePullRequestChecks({
      owner: 'acme',
      repo: 'fixture-service',
      headBranch: 'nightwatch/missing-branch',
      baseBranch: 'main',
      testsPassed: true,
      buildPassed: true,
      sonarqubeGateStatus: 'OK',
      token: 'ghp_test',
    });
    expect(blockedPrChecks.passed).toBe(false);
    expect(blockedPrChecks.remoteBranchExists).toBe(false);
  });

  it('runs real npm scanner commands on a repository fixture and handles edge cases cleanly', async () => {
    const fixtureSub = path.join(tmpRoot, 'scan-fixture');
    const bareRepo = await createSeededBareGitRepo(fixtureSub);

    const scanRes = await runRepositoryScan({
      repositoryId: repoId,
      userId,
      localSourcePath: bareRepo,
    });

    expect(scanRes.results.packageManager).toBe('npm');
    expect(scanRes.results.lockfileName).toBe('package-lock.json');
    expect(scanRes.results.npmChecks?.tests?.status).toBe('passed');
    expect(scanRes.results.npmChecks?.build?.status).toBe('passed');
    expect(scanRes.executionLogs.length).toBeGreaterThanOrEqual(2);

    // Edge cases in runNpmWorkspaceScan: missing package.json, malformed JSON, yarn.lock, missing scripts
    const emptyDir = path.join(tmpRoot, 'empty-dir');
    await fs.mkdir(emptyDir, { recursive: true });
    const missingPkg = await runNpmWorkspaceScan({ cwd: emptyDir });
    expect(missingPkg.hasPackageJson).toBe(false);
    expect(missingPkg.supported).toBe(false);

    const badJsonDir = path.join(tmpRoot, 'bad-json-dir');
    await fs.mkdir(badJsonDir, { recursive: true });
    await fs.writeFile(path.join(badJsonDir, 'package.json'), '{ invalid json');
    const badJsonRes = await runNpmWorkspaceScan({ cwd: badJsonDir });
    expect(badJsonRes.supported).toBe(false);
    expect(badJsonRes.executionLogs.some((l) => l.level === 'error')).toBe(true);

    const yarnDir = path.join(tmpRoot, 'yarn-dir');
    await fs.mkdir(yarnDir, { recursive: true });
    await fs.writeFile(path.join(yarnDir, 'package.json'), '{"name":"y","version":"1.0.0"}');
    await fs.writeFile(path.join(yarnDir, 'yarn.lock'), '# yarn lockfile');
    const yarnRes = await runNpmWorkspaceScan({ cwd: yarnDir });
    expect(yarnRes.packageManager).toBe('yarn');
    expect(yarnRes.supported).toBe(false);
  }, 30_000);

  it('enforces Tirion sandbox environment stripping, worktree isolation, and honest unavailability', async () => {
    process.env['TIRION_EXECUTABLE_PATH'] = '/nonexistent/tirion-bin';
    const unavailableStatus = getTirionStatus();
    expect(unavailableStatus.configured).toBe(false);

    const unavailRun = await runTirionTask({
      taskId: 't-unavail',
      repositoryFullName: 'acme/fixture-service',
      branchName: 'nightwatch/fix-unavail',
      defaultBranch: 'main',
      instruction: 'Fix bug',
    });
    expect(unavailRun.status).toBe('unavailable');
    expect(unavailRun.executed).toBe(false);

    // Create a safe temporary Tirion executable stub that asserts scrubbed env & edits isolated worktree
    const fixtureSub = path.join(tmpRoot, 'tirion-sandbox-fixture');
    const bareRepo = await createSeededBareGitRepo(fixtureSub);
    const mirror = await ensureRepositoryClone({
      userId,
      repositoryId: repoId,
      fullName: 'acme/fixture-service',
      defaultBranch: 'main',
      localSourcePath: bareRepo,
    });
    const wt = await createIsolatedWorktree({
      userId,
      repositoryId: repoId,
      baseRepoDir: mirror.repoDir,
      taskId: 'sandbox1234',
      defaultBranch: 'main',
    });

    const isWin = process.platform === 'win32';
    const scriptPath = path.join(tmpRoot, isWin ? 'fake-tirion.cjs' : 'fake-tirion.sh');
    if (isWin) {
      await fs.writeFile(
        scriptPath,
        `const fs = require('fs');
if (process.env.GITHUB_TOKEN || process.env.SONARQUBE_TOKEN || process.env.SESSION_SECRET) {
  console.error('SECRET_LEAK_DETECTED');
  process.exit(9);
}
fs.writeFileSync('.tirion_check.txt', 'PROMPT=' + (process.argv[3] || ''));
fs.writeFileSync('index.js', '// patched by tirion sandbox\\nexport const healthy = true;\\n');
`,
        { mode: 0o755 },
      );
    } else {
      await fs.writeFile(
        scriptPath,
        `#!/bin/sh
if [ -n "$GITHUB_TOKEN" ] || [ -n "$SONARQUBE_TOKEN" ] || [ -n "$SESSION_SECRET" ]; then
  echo "SECRET_LEAK_DETECTED" >&2
  exit 9
fi
printf "PROMPT=%s\\n" "$2" > .tirion_check.txt
printf "// patched by tirion sandbox\\nexport const healthy = true;\\n" > index.js
`,
        { mode: 0o755 },
      );
    }
    process.env['TIRION_EXECUTABLE_PATH'] = scriptPath;

    const okRun = await runTirionTask({
      taskId: 'sandbox1234',
      repositoryFullName: 'acme/fixture-service',
      branchName: wt.branchName,
      defaultBranch: 'main',
      worktreeDir: wt.worktreeDir,
      instruction: 'Patch exported constant safely',
    });

    expect(okRun.configured).toBe(true);
    expect(okRun.status).toBe('completed');
    expect(okRun.filesChanged).toContain('index.js');
    expect(okRun.filesChanged).toContain('.tirion_check.txt');
  }, 30_000);

  it('enforces 3-tier risk policy so high-risk issues always require human approval', () => {
    const highBypassAttempt = evaluateRiskApprovalPolicy({
      title: 'Remediate CVE-2025-1234 prototype pollution',
      description: 'Major breaking upgrade in authentication middleware',
      severity: 'critical',
      declaredRiskLevel: 'low',
      userRiskThreshold: 'high',
      humanApproved: false,
    });
    expect(highBypassAttempt.effectiveRiskLevel).toBe('high');
    expect(highBypassAttempt.requiresHumanApproval).toBe(true);
    expect(highBypassAttempt.eligibleForAutonomousExecution).toBe(false);

    const lowRiskPatch = evaluateRiskApprovalPolicy({
      title: 'Bump patch version of tiny utility',
      description: 'Minor patch version update without breaking API changes',
      severity: 'low',
      declaredRiskLevel: 'low',
      userRiskThreshold: 'medium',
      humanApproved: false,
    });
    expect(lowRiskPatch.effectiveRiskLevel).toBe('low');
    expect(lowRiskPatch.requiresHumanApproval).toBe(false);
    expect(lowRiskPatch.eligibleForAutonomousExecution).toBe(true);
  });

  it(
    'survives pull-the-plug mid-workflow crash, resumes from Omega checkpoint without duplicate PR, and records recovery',
    async () => {
    const fixtureSub = path.join(tmpRoot, 'recovery-fixture');
    const bareRepo = await createSeededBareGitRepo(fixtureSub);

    const scriptPath = path.join(tmpRoot, isWin ? 'tirion-recover.cmd' : 'tirion-recover.sh');
    if (isWin) {
      await fs.writeFile(
        scriptPath,
        `@echo off
echo export const repaired = true; > index.js
`,
        { mode: 0o755 },
      );
    } else {
      await fs.writeFile(
        scriptPath,
        `#!/bin/sh
printf "export const repaired = true;\\n" > index.js
`,
        { mode: 0o755 },
      );
    }
    process.env['TIRION_EXECUTABLE_PATH'] = scriptPath;

    const taskId = crypto.randomUUID();
    const now = new Date().toISOString();
    await db.query(
      `INSERT INTO maintenance_tasks
       (id, repository_id, title, description, severity, risk_level, status, assigned_agent, proposed_resolution, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'In progress', 'Maintenance Engineer', $7, $8, $9)`,
      [
        taskId,
        repoId,
        'Apply safe patch to index module',
        'Patch index.js and verify test + build checks',
        'low',
        'low',
        'Update index.js export and verify tests',
        now,
        now,
      ],
    );

    // Pull-the-plug fault injection right inside generate_report AFTER GitHub PR #41 was already created
    const interrupted = await runMaintenanceWorkflow({
      userId,
      taskId,
      oauthToken: 'ghp_test_oauth',
      localSourcePath: bareRepo,
      faultInjector: async (stage) => {
        if (stage === 'generate_report') {
          throw new Error('SIMULATED_CRASH: SIGKILL mid-workflow after PR creation');
        }
      },
    });

    expect(interrupted.status).toBe('Failed');
    expect(interrupted.error).toContain('SIMULATED_CRASH');
    expect(createPrCount).toBe(1);

    // Verify durable checkpoint exists in DB
    const wfRow = await db.queryOne<{
      id: string;
      status: string;
      checkpoint_payload: string | null;
      completed_stages: string;
    }>('SELECT id, status, checkpoint_payload, completed_stages FROM workflows WHERE id = $1', [
      interrupted.workflowId,
    ]);
    expect(wfRow?.status).toBe('Failed');
    expect(wfRow?.checkpoint_payload).toBeTruthy();

    // Recover and resume from persisted Omega checkpoint
    const recovered = await recoverAndResumeMaintenanceWorkflow({
      workflowId: interrupted.workflowId,
      userId,
      oauthToken: 'ghp_test_oauth',
      localSourcePath: bareRepo,
      reason: 'Automated crash recovery verification',
    });

    expect(recovered.status).toBe('Completed');
    expect(recovered.reusedExistingPr).toBe(true);
    expect(recovered.prNumber).toBe(41);
    expect(createPrCount).toBe(1); // Zero duplicate PRs created!

    // Verify recovery_events & retry_count & Morning Report
    const recEvents = await db.query<{ status: string; resumed_stage: string; repeated_operations: string }>(
      'SELECT status, resumed_stage, repeated_operations FROM recovery_events WHERE workflow_id = $1 ORDER BY created_at ASC',
      [interrupted.workflowId],
    );
    expect(recEvents.rows.some((r) => r.status === 'Recovered')).toBe(true);

    const wfAfter = await db.queryOne<{ retry_count: number; status: string }>(
      'SELECT retry_count, status FROM workflows WHERE id = $1',
      [interrupted.workflowId],
    );
    expect(wfAfter?.retry_count).toBeGreaterThanOrEqual(1);
    expect(wfAfter?.status).toBe('Completed');

    const report = await generateMorningReport(userId);
    expect(report.reportData.recoveredJobs).toBeGreaterThanOrEqual(1);

    const wfApi = await request(app)
      .get('/api/workflows')
      .set('Authorization', `Bearer ${authToken}`);
    expect(wfApi.status).toBe(200);
    expect(wfApi.body.recoveryEvents.length).toBeGreaterThanOrEqual(1);
  }, 30_000);

  it('blocks Pull Request creation when SonarQube Quality Gate fails (ERROR)', async () => {
    const fixtureSub = path.join(tmpRoot, 'sonar-gate-fixture');
    const bareRepo = await createSeededBareGitRepo(fixtureSub);

    const scriptPath = path.join(tmpRoot, isWin ? 'tirion-sonar.cmd' : 'tirion-sonar.sh');
    if (isWin) {
      await fs.writeFile(
        scriptPath,
        `@echo off
echo export const repaired = true; > index.js
`,
        { mode: 0o755 },
      );
    } else {
      await fs.writeFile(
        scriptPath,
        `#!/bin/sh
printf "export const repaired = true;\\n" > index.js
`,
        { mode: 0o755 },
      );
    }
    process.env['TIRION_EXECUTABLE_PATH'] = scriptPath;
    mockSonarGateStatus = 'ERROR';

    const taskId = crypto.randomUUID();
    const now = new Date().toISOString();
    await db.query(
      `INSERT INTO maintenance_tasks
       (id, repository_id, title, description, severity, risk_level, status, assigned_agent, proposed_resolution, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'In progress', 'Maintenance Engineer', $7, $8, $9)`,
      [
        taskId,
        repoId,
        'Refactor helper utility',
        'Minor refactor blocked by SonarQube quality gate',
        'low',
        'low',
        'Refactor helper safely',
        now,
        now,
      ],
    );

    const outcome = await runMaintenanceWorkflow({
      userId,
      taskId,
      oauthToken: 'ghp_test_oauth',
      localSourcePath: bareRepo,
      requireSonarGatePass: true,
    });

    expect(outcome.status).toBe('Failed');
    expect(outcome.error).toContain('Quality gate failed');
    expect(createPrCount).toBe(0);

    const sonarRows = await db.query<{ analysis_status: string; quality_gate_status: string }>(
      'SELECT analysis_status, quality_gate_status FROM sonarqube_analyses WHERE task_id = $1',
      [taskId],
    );
    expect(sonarRows.rows[0]?.analysis_status).toBe('Quality gate failed');
    expect(sonarRows.rows[0]?.quality_gate_status).toBe('ERROR');
  }, 30_000);

  it('exposes 5 specialized agents and authenticated SSE event streaming', async () => {
    const agentsRes = await request(app)
      .get('/api/agents')
      .set('Authorization', `Bearer ${authToken}`);
    expect(agentsRes.status).toBe(200);
    expect(agentsRes.body.agents.map((a: { name: string }) => a.name)).toEqual([
      'Repository Analyst',
      'Security Analyst',
      'Maintenance Engineer',
      'Quality Inspector',
      'Reporter',
    ]);

    const unauthSse = await request(app).get('/api/events/stream');
    expect(unauthSse.status).toBe(401);

    // Emit an event into user's ring buffer and verify /api/events/recent & live SSE stream
    emitNightWatchEvent(userId, 'agent.log', { message: 'Live stream verification ping' });

    const recentRes = await request(app)
      .get('/api/events/recent')
      .set('Authorization', `Bearer ${authToken}`);
    expect(recentRes.status).toBe(200);
    expect(
      recentRes.body.events.some(
        (e: { type: string; payload: { message?: string } }) =>
          e.type === 'agent.log' && e.payload.message === 'Live stream verification ping',
      ),
    ).toBe(true);

    // Live SSE streaming check over real HTTP socket with Authorization Bearer header
    const sseServer = http.createServer(app);
    await new Promise<void>((resolve) => sseServer.listen(0, '127.0.0.1', () => resolve()));
    try {
      const addr = sseServer.address() as { port: number };
      const controller = new AbortController();
      const resp = await fetch(`http://127.0.0.1:${addr.port}/api/events/stream`, {
        headers: { Authorization: `Bearer ${authToken}` },
        signal: controller.signal,
      });
      expect(resp.status).toBe(200);
      expect(resp.headers.get('content-type')).toContain('text/event-stream');

      const reader = resp.body!.getReader();
      const decoder = new TextDecoder();
      let received = '';

      emitNightWatchEvent(userId, 'workflow.stage', {
        stage: 'mark_completed',
        status: 'Completed',
      });

      const deadline = Date.now() + 2000;
      while (Date.now() < deadline && !received.includes('mark_completed')) {
        const chunk = await reader.read();
        if (chunk.done) break;
        received += decoder.decode(chunk.value, { stream: true });
      }
      controller.abort();
      expect(received).toContain('event: connected');
      expect(received).toContain('event: workflow.stage');
      expect(received).toContain('mark_completed');
    } finally {
      await new Promise<void>((r) => sseServer.close(() => r()));
    }
  });

  it(
    'recovers interrupted Omega workflows via runWorkerCycle, tracks resource telemetry, and probes DB in /api/health',
    async () => {
    const healthRes = await request(app).get('/api/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.body.status).toBe('ok');
    expect(healthRes.body.database?.healthy).toBe(true);

    const fixtureSub = path.join(tmpRoot, 'worker-recovery-fixture');
    const bareRepo = await createSeededBareGitRepo(fixtureSub);

    const scriptPath = path.join(tmpRoot, isWin ? 'tirion-worker-recover.cmd' : 'tirion-worker-recover.sh');
    if (isWin) {
      await fs.writeFile(
        scriptPath,
        `@echo off
echo export const workerRecovered = true; > index.js
`,
        { mode: 0o755 },
      );
    } else {
      await fs.writeFile(
        scriptPath,
        `#!/bin/sh
printf "export const workerRecovered = true;\\n" > index.js
`,
        { mode: 0o755 },
      );
    }
    process.env['TIRION_EXECUTABLE_PATH'] = scriptPath;

    const taskId = crypto.randomUUID();
    const now = new Date().toISOString();
    await db.query(
      `INSERT INTO maintenance_tasks
       (id, repository_id, title, description, severity, risk_level, status, assigned_agent, proposed_resolution, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'In progress', 'Maintenance Engineer', $7, $8, $9)`,
      [
        taskId,
        repoId,
        'Worker crash recovery patch',
        'Verify background worker resumes interrupted Omega workflow',
        'low',
        'low',
        'Apply patch in index.js',
        now,
        now,
      ],
    );

    const interrupted = await runMaintenanceWorkflow({
      userId,
      taskId,
      oauthToken: 'ghp_test_oauth',
      localSourcePath: bareRepo,
      faultInjector: async (stage) => {
        if (stage === 'generate_report') {
          throw new Error('SIMULATED_CRASH: Worker process died before generate_report');
        }
      },
    });
    expect(interrupted.status).toBe('Failed');

    // Simulate worker discovering an interrupted 'Running' workflow row in DB
    await db.query(`UPDATE workflows SET status = 'Running' WHERE id = $1`, [interrupted.workflowId]);

    // Ensure repo has workspace path pointing to our bare fixture so worker cycle resumes cleanly without GitHub HTTPS clone
    await db.query(`UPDATE repositories SET local_workspace_path = $1 WHERE id = $2`, [bareRepo, repoId]);

    const snapshot = await runWorkerCycle({
      recoverAllInterrupted: true,
      skipTelemetryDiskWrite: true,
    });

    expect(snapshot.cycleCount).toBeGreaterThanOrEqual(1);
    expect(snapshot.workflowsRecovered).toBeGreaterThanOrEqual(1);
    expect(snapshot.databaseHealthy).toBe(true);
    expect(snapshot.memoryRssMb).toBeGreaterThan(0);

    const wfRow = await db.queryOne<{ status: string }>(
      'SELECT status FROM workflows WHERE id = $1',
      [interrupted.workflowId],
    );
    expect(wfRow?.status).toBe('Completed');
  }, 30_000);
});
