import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import { createDbClient } from '../server/db/index.ts';
import { runMigrations } from '../server/db/migrations/001_initial.ts';
import { buildMaintenanceBranchName } from '../server/services/gitWorkspace.ts';

const execFileAsync = promisify(execFile);

async function waitForCondition(
  checkFn: () => Promise<boolean>,
  timeoutMs: number,
  pollMs = 200,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await checkFn()) return true;
    await new Promise((r) => setTimeout(r, pollMs));
  }
  return false;
}

describe('Real OS-Process SIGKILL Worker Crash Recovery (Omega + Tirion + SQLite)', () => {
  let tmpRoot = '';
  let mockGitHubServer: http.Server | null = null;
  const childPidsToCleanup: number[] = [];

  afterAll(async () => {
    for (const pid of childPidsToCleanup) {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        // already exited
      }
    }
    if (mockGitHubServer) {
      await new Promise<void>((resolve) => mockGitHubServer!.close(() => resolve()));
    }
    if (tmpRoot) {
      await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it(
    'survives unexpected SIGKILL of background worker process and resumes cleanly without repeating Tirion or PR creation',
    async () => {
      tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nw-sigkill-recovery-'));
      const dbPath = path.join(tmpRoot, 'nightwatch.db');
      const dbUrl = `sqlite://${dbPath}`;
      const omegaStorePath = path.join(tmpRoot, 'omega_runs.sqlite');
      const workspacesDir = path.join(tmpRoot, 'workspaces');
      const workerDataDir = path.join(tmpRoot, 'worker-data');
      const bareDir = path.join(tmpRoot, 'origin.git');
      const seedWorkDir = path.join(tmpRoot, 'seed-work');
      const gateFile = path.join(tmpRoot, 'pause-at-verify.lock');
      const readyMarkerFile = path.join(tmpRoot, 'worker1-at-verify.ready');
      const tirionCallsLog = path.join(tmpRoot, 'tirion_calls.log');

      await fs.mkdir(bareDir, { recursive: true });
      await fs.mkdir(seedWorkDir, { recursive: true });
      await fs.writeFile(gateFile, 'hold-for-sigkill\n', 'utf8');

      // 1. Seed a real bare Git repository whose test script pauses while gateFile exists
      await execFileAsync('git', ['init', '--bare', bareDir]);
      await execFileAsync('git', ['init', '-b', 'main', seedWorkDir]).catch(async () => {
        await execFileAsync('git', ['init', seedWorkDir]);
        await execFileAsync('git', ['checkout', '-B', 'main'], { cwd: seedWorkDir });
      });
      await execFileAsync('git', ['config', 'user.email', 'ci@nightwatch.local'], {
        cwd: seedWorkDir,
      });
      await execFileAsync('git', ['config', 'user.name', 'NightWatch Fixture'], {
        cwd: seedWorkDir,
      });

      const testScript = [
        `const fs = require('fs');`,
        `if (fs.existsSync(${JSON.stringify(gateFile)})) {`,
        `  fs.writeFileSync(${JSON.stringify(readyMarkerFile)}, 'ready');`,
        `  setInterval(() => {}, 1000);`,
        `} else {`,
        `  console.log('verification tests ok');`,
        `}`,
      ].join(' ');

      await fs.writeFile(
        path.join(seedWorkDir, 'package.json'),
        JSON.stringify(
          {
            name: 'worker-recovery-fixture',
            version: '1.0.0',
            scripts: {
              test: `node -e "${testScript.replace(/"/g, '\\"')}"`,
              build: `node -e "console.log('verification build ok')"`,
            },
            dependencies: {},
          },
          null,
          2,
        ),
      );
      await fs.writeFile(
        path.join(seedWorkDir, 'package-lock.json'),
        JSON.stringify(
          {
            name: 'worker-recovery-fixture',
            version: '1.0.0',
            lockfileVersion: 3,
            requires: true,
            packages: { '': { name: 'worker-recovery-fixture', version: '1.0.0' } },
          },
          null,
          2,
        ),
      );
      await fs.writeFile(path.join(seedWorkDir, 'index.js'), 'export const healthy = false;\n');
      await execFileAsync('git', ['add', '.'], { cwd: seedWorkDir });
      await execFileAsync('git', ['commit', '-m', 'chore: initial fixture'], { cwd: seedWorkDir });
      await execFileAsync('git', ['remote', 'add', 'origin', bareDir], { cwd: seedWorkDir });
      await execFileAsync('git', ['push', '-u', 'origin', 'main'], { cwd: seedWorkDir });
      await execFileAsync('git', ['--git-dir', bareDir, 'symbolic-ref', 'HEAD', 'refs/heads/main']);

      // 2. Seed SQLite database using production schema & migrations
      const db = createDbClient(dbUrl);
      await runMigrations(db);

      const userId = crypto.randomUUID();
      const repoId = crypto.randomUUID();
      const taskId = crypto.randomUUID();
      const now = new Date().toISOString();

      await db.query(
        `INSERT INTO users (id, name, email, password_hash, created_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [userId, 'Recovery Test Operator', 'sigkill@nightwatch.dev', 'hashed-pw', now],
      );
      await db.query(
        `INSERT INTO user_settings (user_id, scan_schedule, risk_threshold, auto_investigate, notify_critical, notify_pr_ready, notify_morning_report, updated_at)
         VALUES ($1, 'manual', 'low', 0, 1, 1, 1, $2)`,
        [userId, now],
      );
      await db.query(
        `INSERT INTO repositories
         (id, user_id, github_repository_id, name, full_name, default_branch, status, scheduled_scans_enabled, scan_frequency, local_workspace_path, connected_at)
         VALUES ($1, $2, '888', 'worker-recovery-fixture', 'acme/worker-recovery-fixture', 'main', 'connected', 0, 'manual', $3, $4)`,
        [repoId, userId, bareDir, now],
      );
      await db.query(
        `INSERT INTO maintenance_tasks
         (id, repository_id, title, description, severity, risk_level, status, assigned_agent, proposed_resolution, created_at, updated_at)
         VALUES ($1, $2, 'Patch index export safely', 'Set healthy export flag to true in index.js', 'low', 'low', 'In progress', 'Maintenance Engineer', 'Update index.js so healthy is true', $3, $4)`,
        [taskId, repoId, now, now],
      );
      await db.close();

      // 3. Create executable Tirion CLI stub that logs every OS invocation
      const isWin = process.platform === 'win32';
      const tirionStubPath = path.join(tmpRoot, isWin ? 'tirion-stub.cmd' : 'tirion-stub.sh');
      if (isWin) {
        await fs.writeFile(
          tirionStubPath,
          `@echo off
echo invoked_at=%time% branch=main >> ${JSON.stringify(tirionCallsLog)}
echo export const healthy = true; > index.js
`,
          { mode: 0o755 },
        );
      } else {
        await fs.writeFile(
          tirionStubPath,
          `#!/bin/sh
printf "invoked_at=%s branch=%s\n" "$(date +%s)" "$(git rev-parse --abbrev-ref HEAD)" >> ${JSON.stringify(tirionCallsLog)}
printf "export const healthy = true;\n" > index.js
`,
          { mode: 0o755 },
        );
      }

      // 4. Start local mock GitHub HTTP API server
      let createPrCount = 0;
      const prs: Array<{
        id: number;
        number: number;
        html_url: string;
        state: string;
        title: string;
        body: string;
        head: { ref: string };
        base: { ref: string };
      }> = [];

      mockGitHubServer = http.createServer((req, res) => {
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        let body = '';
        req.on('data', (c) => {
          body += c;
        });
        req.on('end', () => {
          res.setHeader('Content-Type', 'application/json');
          if (req.method === 'GET' && url.pathname.endsWith('/check-runs')) {
            res.end(
              JSON.stringify({
                total_count: 1,
                check_runs: [{ status: 'completed', conclusion: 'success' }],
              }),
            );
            return;
          }
          if (req.method === 'GET' && url.pathname.endsWith('/pulls')) {
            const headParam = url.searchParams.get('head') || '';
            const headBranch = headParam.includes(':') ? headParam.split(':')[1] : headParam;
            res.end(JSON.stringify(prs.filter((p) => !headBranch || p.head.ref === headBranch)));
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
            const pr = {
              id: 500 + createPrCount,
              number: 100 + createPrCount,
              html_url: `https://github.com/acme/worker-recovery-fixture/pull/${100 + createPrCount}`,
              state: 'open',
              title: parsed.title,
              body: parsed.body || '',
              head: { ref: parsed.head },
              base: { ref: parsed.base },
            };
            prs.push(pr);
            res.statusCode = 201;
            res.end(JSON.stringify(pr));
            return;
          }
          res.statusCode = 200;
          res.end(JSON.stringify({}));
        });
      });

      await new Promise<void>((resolve) => mockGitHubServer!.listen(0, '127.0.0.1', () => resolve()));
      const ghAddr = mockGitHubServer.address() as { port: number };
      const mockGitHubUrl = `http://127.0.0.1:${ghAddr.port}`;

      // Build clean child worker environment (explicitly strip VITEST markers so worker behaves as production daemon)
      const childEnv: Record<string, string> = {};
      for (const [k, v] of Object.entries(process.env)) {
        if (
          v !== undefined &&
          !k.startsWith('VITEST') &&
          k !== 'NODE_ENV' &&
          k !== 'TEST'
        ) {
          childEnv[k] = v;
        }
      }
      childEnv['NODE_ENV'] = 'production';
      childEnv['DATABASE_URL'] = dbUrl;
      childEnv['NIGHTWATCH_WORKSPACES_DIR'] = workspacesDir;
      childEnv['NIGHTWATCH_OMEGA_STORE_PATH'] = omegaStorePath;
      childEnv['NIGHTWATCH_WORKER_DATA_DIR'] = workerDataDir;
      childEnv['TIRION_EXECUTABLE_PATH'] = tirionStubPath;
      childEnv['GITHUB_TOKEN'] = 'ghp_sigkill_worker_test_token';
      childEnv['GITHUB_API_BASE_URL'] = mockGitHubUrl;
      childEnv['ALLOW_LOCAL_GITHUB_TEST'] = '1';
      childEnv['SESSION_SECRET'] = 'sigkill_recovery_session_secret_value_1234';
      childEnv['WORKER_POLL_INTERVAL_MS'] = '500';

      const tsxCli = path.resolve(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs');

      // 5. Launch Worker Process #1 and wait until it completes delegate_tirion + receive_repair_result and enters run_verification
      const child1Logs: string[] = [];
      const child1 = spawn(process.execPath, [tsxCli, 'worker/index.ts'], {
        cwd: process.cwd(),
        env: childEnv,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (child1.pid) childPidsToCleanup.push(child1.pid);
      child1.stdout?.on('data', (d) => child1Logs.push(String(d)));
      child1.stderr?.on('data', (d) => child1Logs.push(String(d)));

      const reachedVerify = await waitForCondition(async () => {
        try {
          await fs.access(readyMarkerFile);
          return true;
        } catch {
          return false;
        }
      }, 35_000);

      expect(reachedVerify, `Worker #1 never reached run_verification. Logs:\n${child1Logs.join('')}`).toBe(
        true,
      );

      // Unlock test verification script BEFORE killing Worker #1 so Worker #2 can complete tests
      await fs.unlink(gateFile);

      // 6. Real OS-level crash: kill Worker #1 process group unexpectedly with SIGKILL
      const exitPromise1 = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
        (resolve) => {
          child1.once('exit', (code, signal) => resolve({ code, signal }));
        },
      );
      if (child1.pid) {
        try {
          process.kill(-child1.pid, 'SIGKILL');
        } catch {
          child1.kill('SIGKILL');
        }
      } else {
        child1.kill('SIGKILL');
      }
      const exit1 = await exitPromise1;
      expect(exit1.signal).toBe('SIGKILL');
      expect(exit1.code).toBeNull();

      // Verify state left in SQLite right after SIGKILL (before recovery)
      const inspectDb1 = createDbClient(dbUrl);
      const interruptedWf = await inspectDb1.queryOne<{
        id: string;
        status: string;
        current_step: string;
        completed_stages: string;
        retry_count: number;
        checkpoint_payload: string | null;
      }>('SELECT id, status, current_step, completed_stages, retry_count, checkpoint_payload FROM workflows WHERE task_id = $1', [
        taskId,
      ]);
      await inspectDb1.close();

      expect(interruptedWf).toBeTruthy();
      expect(interruptedWf!.status).toBe('Running');
      expect(interruptedWf!.checkpoint_payload).toBeTruthy();
      const completedBeforeKill = JSON.parse(interruptedWf!.completed_stages) as string[];
      expect(completedBeforeKill).toContain('delegate_tirion');
      expect(completedBeforeKill).toContain('receive_repair_result');
      expect(createPrCount).toBe(0);

      const tirionLogAfterKill = (await fs.readFile(tirionCallsLog, 'utf8')).trim().split('\n');
      expect(tirionLogAfterKill).toHaveLength(1);

      // Verify branch pushed cleanly to origin.git and main remained untouched
      const expectedBranch = buildMaintenanceBranchName(taskId);
      const remoteRefs = (
        await execFileAsync('git', ['--git-dir', bareDir, 'show-ref'])
      ).stdout;
      expect(remoteRefs).toContain(`refs/heads/${expectedBranch}`);

      // 7. Launch fresh Worker Process #2 — it must discover the interrupted Running workflow and resume automatically
      const child2Logs: string[] = [];
      const child2 = spawn(process.execPath, [tsxCli, 'worker/index.ts'], {
        cwd: process.cwd(),
        env: childEnv,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (child2.pid) childPidsToCleanup.push(child2.pid);
      child2.stdout?.on('data', (d) => child2Logs.push(String(d)));
      child2.stderr?.on('data', (d) => child2Logs.push(String(d)));

      const recoveredOk = await waitForCondition(async () => {
        const probeDb = createDbClient(dbUrl);
        try {
          const row = await probeDb.queryOne<{ status: string }>(
            'SELECT status FROM workflows WHERE id = $1',
            [interruptedWf!.id],
          );
          return row?.status === 'Completed' || row?.status === 'Failed';
        } finally {
          await probeDb.close();
        }
      }, 35_000);

      // Clean shutdown of Worker #2
      const exitPromise2 = new Promise<void>((resolve) => {
        child2.once('exit', () => resolve());
      });
      child2.kill('SIGTERM');
      await Promise.race([exitPromise2, new Promise((r) => setTimeout(r, 4000))]);

      expect(recoveredOk, `Worker #2 did not finish recovery in time. Logs:\n${child2Logs.join('')}`).toBe(
        true,
      );

      // 8. Inspect final persisted database + filesystem artifacts
      const finalDb = createDbClient(dbUrl);
      const finalWf = await finalDb.queryOne<{
        status: string;
        retry_count: number;
        resumed_from_stage: string | null;
        completed_stages: string;
        error_info: string | null;
      }>(
        'SELECT status, retry_count, resumed_from_stage, completed_stages, error_info FROM workflows WHERE id = $1',
        [interruptedWf!.id],
      );
      const finalTask = await finalDb.queryOne<{ status: string }>(
        'SELECT status FROM maintenance_tasks WHERE id = $1',
        [taskId],
      );
      const recEvents = await finalDb.query<{
        status: string;
        resumed_stage: string;
        repeated_operations: string;
      }>('SELECT status, resumed_stage, repeated_operations FROM recovery_events WHERE workflow_id = $1', [
        interruptedWf!.id,
      ]);
      const auditActions = await finalDb.query<{ action: string }>(
        'SELECT action FROM audit_logs WHERE task_id = $1',
        [taskId],
      );
      const notifs = await finalDb.query<{ channel: string; title: string; severity: string }>(
        'SELECT channel, title, severity FROM notifications WHERE user_id = $1',
        [userId],
      );
      const dbPrs = await finalDb.query<{ branch_name: string; status: string }>(
        'SELECT branch_name, status FROM pull_requests WHERE task_id = $1',
        [taskId],
      );
      await finalDb.close();

      expect(
        finalWf?.status,
        `Workflow failed on resume: error_info="${finalWf?.error_info}", child2Logs=\n${child2Logs.join('')}`,
      ).toBe('Completed');
      expect(finalWf?.retry_count).toBeGreaterThanOrEqual(1);
      expect(finalWf?.resumed_from_stage).toBe('run_verification');
      expect(finalTask?.status).toBe('Completed');

      // Crucial idempotency checks: Tirion ran ONLY ONCE across crash + recovery, and PR was created ONLY ONCE
      const tirionLogAfterRecovery = (await fs.readFile(tirionCallsLog, 'utf8')).trim().split('\n');
      expect(tirionLogAfterRecovery).toHaveLength(1);
      expect(createPrCount).toBe(1);
      expect(dbPrs.rows).toHaveLength(1);
      expect(dbPrs.rows[0]?.branch_name).toBe(expectedBranch);
      expect(dbPrs.rows[0]?.status).toBe('open');

      expect(recEvents.rows.some((r) => r.status === 'Recovering')).toBe(true);
      expect(recEvents.rows.some((r) => r.status === 'Recovered' && r.repeated_operations === '[]')).toBe(
        true,
      );
      const actions = auditActions.rows.map((a) => a.action);
      expect(actions).toContain('WORKFLOW_CRASH_RECOVERED');
      expect(actions).toContain('OMEGA_WORKFLOW_COMPLETED');

      expect(notifs.rows.some((n) => n.channel === 'in_app' && n.title.includes('Reviewable PR'))).toBe(
        true,
      );

      // Real persistent Omega SQLite store and worker telemetry files created by standalone worker
      const omegaStat = await fs.stat(omegaStorePath);
      expect(omegaStat.size).toBeGreaterThan(0);
      const healthRaw = await fs.readFile(path.join(workerDataDir, 'worker-health.json'), 'utf8');
      const healthJson = JSON.parse(healthRaw) as { workflowsRecovered: number; workflowsCompleted: number };
      expect(healthJson.workflowsRecovered).toBeGreaterThanOrEqual(1);
      expect(healthJson.workflowsCompleted).toBeGreaterThanOrEqual(1);
    },
    60_000,
  );
});
