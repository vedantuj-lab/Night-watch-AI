import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { getDb } from '../server/db/index.ts';
import { runMigrations } from '../server/db/migrations/001_initial.ts';
import { getTirionStatus } from '../server/integrations/tirion.ts';
import { investigateTaskWithAgent } from '../server/services/agentOrchestrator.ts';
import {
  isTaskWorkflowActive,
  recoverAndResumeMaintenanceWorkflow,
  runMaintenanceWorkflow,
} from '../server/services/omegaMaintenanceWorkflow.ts';
import { generateMorningReport } from '../server/services/reportService.ts';
import { evaluateRiskApprovalPolicy } from '../server/services/riskPolicy.ts';
import { runRepositoryScan } from '../server/services/scannerService.ts';

const rawPollEnv = Number(process.env['WORKER_POLL_INTERVAL_MS']);
const POLL_INTERVAL_MS = Number.isFinite(rawPollEnv) && rawPollEnv > 0
  ? rawPollEnv
  : 5 * 60 * 1000;
const STALE_WORKFLOW_AGE_MS = Number(process.env['WORKER_STALE_WORKFLOW_MS'] || 90_000);
const LOG_MAX_BYTES = 10 * 1024 * 1024;

export interface WorkerTelemetrySnapshot {
  status: 'running' | 'stopped';
  startedAt: string;
  lastCycleAt: string | null;
  lastCycleDurationMs: number | null;
  uptimeSeconds: number;
  cycleCount: number;
  scansCompleted: number;
  workflowsCompleted: number;
  workflowsRecovered: number;
  apiFailures: number;
  agentFailures: number;
  retryCount: number;
  databaseHealthy: boolean;
  databaseLatencyMs: number | null;
  memoryRssMb: number;
  memoryHeapUsedMb: number;
  cpuUserMs: number;
  cpuSystemMs: number;
  tirionConfigured: boolean;
}

const workerStartedAtMs = Date.now();
const workerStartedAtIso = new Date(workerStartedAtMs).toISOString();
let isCycleRunning = false;

const metrics: WorkerTelemetrySnapshot = {
  status: 'running',
  startedAt: workerStartedAtIso,
  lastCycleAt: null,
  lastCycleDurationMs: null,
  uptimeSeconds: 0,
  cycleCount: 0,
  scansCompleted: 0,
  workflowsCompleted: 0,
  workflowsRecovered: 0,
  apiFailures: 0,
  agentFailures: 0,
  retryCount: 0,
  databaseHealthy: true,
  databaseLatencyMs: null,
  memoryRssMb: 0,
  memoryHeapUsedMb: 0,
  cpuUserMs: 0,
  cpuSystemMs: 0,
  tirionConfigured: false,
};

function isScanDue(lastScanAt: string | null, frequency: string): boolean {
  if (!lastScanAt) return true;
  const elapsedMs = Date.now() - new Date(lastScanAt).getTime();
  if (frequency === 'hourly') return elapsedMs >= 60 * 60 * 1000;
  if (frequency === 'weekly') return elapsedMs >= 7 * 24 * 60 * 60 * 1000;
  return elapsedMs >= 24 * 60 * 60 * 1000;
}

function updateResourceMetrics(dbHealthy: boolean, dbLatencyMs: number | null) {
  const mem = process.memoryUsage();
  const cpu = process.cpuUsage();
  metrics.uptimeSeconds = Math.round((Date.now() - workerStartedAtMs) / 1000);
  metrics.databaseHealthy = dbHealthy;
  metrics.databaseLatencyMs = dbLatencyMs;
  metrics.memoryRssMb = Math.round((mem.rss / (1024 * 1024)) * 10) / 10;
  metrics.memoryHeapUsedMb = Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10;
  metrics.cpuUserMs = Math.round(cpu.user / 1000);
  metrics.cpuSystemMs = Math.round(cpu.system / 1000);
  metrics.tirionConfigured = getTirionStatus().configured;
}

async function persistWorkerTelemetry(extra?: Record<string, unknown>): Promise<void> {
  if (process.env['NODE_ENV'] === 'test' || process.env['VITEST']) {
    return;
  }
  const dataDir = process.env['NIGHTWATCH_WORKER_DATA_DIR']?.trim()
    ? path.resolve(process.env['NIGHTWATCH_WORKER_DATA_DIR'])
    : path.resolve(process.cwd(), 'data');
  await fs.mkdir(dataDir, { recursive: true });
  const healthPath = path.join(dataDir, 'worker-health.json');
  const logPath = path.join(dataDir, 'worker-metrics.log');

  await fs.writeFile(healthPath, JSON.stringify(metrics, null, 2), 'utf8');

  try {
    const stat = await fs.stat(logPath);
    if (stat.size >= LOG_MAX_BYTES) {
      await fs.rename(logPath, path.join(dataDir, 'worker-metrics.prev.log')).catch(() => undefined);
    }
  } catch {
    // file does not exist yet
  }

  const entry = JSON.stringify({
    timestamp: new Date().toISOString(),
    ...metrics,
    ...(extra ? { details: extra } : {}),
  });
  await fs.appendFile(logPath, `${entry}\n`, 'utf8');
}

export function getWorkerHealthSnapshot(): WorkerTelemetrySnapshot {
  return { ...metrics };
}

export async function runWorkerCycle(options?: {
  recoverAllInterrupted?: boolean;
  skipTelemetryDiskWrite?: boolean;
}): Promise<WorkerTelemetrySnapshot> {
  if (isCycleRunning) {
    console.warn('[worker] Previous cycle still running; skipping overlapping tick.');
    return getWorkerHealthSnapshot();
  }

  isCycleRunning = true;
  const cycleStart = Date.now();
  const db = getDb();
  let dbHealthy = false;
  let dbLatencyMs: number | null = null;

  try {
    const dbProbeStart = Date.now();
    await db.queryOne('SELECT 1 AS ok');
    dbHealthy = true;
    dbLatencyMs = Date.now() - dbProbeStart;

    // 1. Recover interrupted Omega workflows left behind after worker restarts or crashes
    const interrupted = await db.query<{
      id: string;
      task_id: string | null;
      user_id: string;
      full_name: string;
      updated_at: string;
      status: string;
      current_step: string;
    }>(
      `SELECT w.id, w.task_id, r.user_id, r.full_name, w.updated_at, w.status, w.current_step
       FROM workflows w
       JOIN repositories r ON r.id = w.repository_id
       WHERE w.task_id IS NOT NULL
         AND w.status IN ('Running', 'Recovering')
       ORDER BY w.updated_at ASC`,
    );

    for (const wf of interrupted.rows) {
      if (!wf.task_id || isTaskWorkflowActive(wf.task_id)) continue;
      const ageMs = Date.now() - new Date(wf.updated_at).getTime();
      if (!options?.recoverAllInterrupted && ageMs < STALE_WORKFLOW_AGE_MS) continue;

      try {
        console.log(
          `[worker] Recovering interrupted Omega workflow ${wf.id} (${wf.full_name}) from ${wf.current_step}`,
        );
        metrics.retryCount += 1;
        const outcome = await recoverAndResumeMaintenanceWorkflow({
          workflowId: wf.id,
          userId: wf.user_id,
          reason: 'Worker startup/cycle detected interrupted workflow and resumed from checkpoint',
        });
        metrics.workflowsRecovered += 1;
        if (outcome.status === 'Completed') {
          metrics.workflowsCompleted += 1;
        } else if (outcome.status === 'Failed') {
          metrics.agentFailures += 1;
        }
      } catch (err) {
        metrics.agentFailures += 1;
        console.error(`[worker] Recovery failed for workflow ${wf.id}:`, err);
      }
    }

    // 2. Scan scheduled repositories
    const repos = await db.query<{
      id: string;
      user_id: string;
      full_name: string;
      last_scan_at: string | null;
      scan_frequency: string;
    }>(
      `SELECT id, user_id, full_name, last_scan_at, scan_frequency
       FROM repositories
       WHERE scheduled_scans_enabled = 1 AND scan_frequency != 'manual'`,
    );

    const activeUsers = new Set<string>();
    for (const repo of repos.rows) {
      if (!isScanDue(repo.last_scan_at, repo.scan_frequency)) continue;
      try {
        console.log(`[worker] Scanning ${repo.full_name}...`);
        await runRepositoryScan({ repositoryId: repo.id, userId: repo.user_id });
        metrics.scansCompleted += 1;
        activeUsers.add(repo.user_id);
      } catch (err) {
        metrics.apiFailures += 1;
        console.error(`[worker] Scan failed for ${repo.full_name}:`, err);
      }
    }

    // 3. Auto-investigate newly detected issues if enabled in user_settings
    const detectedTasks = await db.query<{
      id: string;
      user_id: string;
      title: string;
      auto_investigate: number;
    }>(
      `SELECT t.id, r.user_id, t.title, COALESCE(us.auto_investigate, 1) AS auto_investigate
       FROM maintenance_tasks t
       JOIN repositories r ON r.id = t.repository_id
       LEFT JOIN user_settings us ON us.user_id = r.user_id
       WHERE t.status = 'Detected'
       ORDER BY t.created_at ASC
       LIMIT 10`,
    );

    for (const task of detectedTasks.rows) {
      if (!task.auto_investigate) continue;
      try {
        await investigateTaskWithAgent({ taskId: task.id, userId: task.user_id });
        activeUsers.add(task.user_id);
      } catch (err) {
        metrics.agentFailures += 1;
        console.warn(`[worker] Investigation skipped/failed for task ${task.id}:`, err);
      }
    }

    // 4. Execute authorized maintenance tasks (human-approved 'In progress' or policy-eligible low-risk tasks when Tirion is available)
    if (getTirionStatus().configured) {
      const candidateTasks = await db.query<{
        id: string;
        user_id: string;
        title: string;
        description: string;
        severity: string;
        risk_level: string;
        status: string;
        risk_threshold: string | null;
      }>(
        `SELECT t.id, r.user_id, t.title, t.description, t.severity, t.risk_level, t.status, us.risk_threshold
         FROM maintenance_tasks t
         JOIN repositories r ON r.id = t.repository_id
         LEFT JOIN user_settings us ON us.user_id = r.user_id
         WHERE t.status IN ('In progress', 'Waiting for approval')
         ORDER BY t.updated_at ASC
         LIMIT 5`,
      );

      for (const task of candidateTasks.rows) {
        if (isTaskWorkflowActive(task.id)) continue;
        const humanApproved = task.status === 'In progress';
        const policy = evaluateRiskApprovalPolicy({
          title: task.title,
          description: task.description,
          severity: task.severity,
          declaredRiskLevel: task.risk_level,
          userRiskThreshold: task.risk_threshold,
          humanApproved,
        });
        if (policy.requiresHumanApproval && !humanApproved) continue;

        try {
          const outcome = await runMaintenanceWorkflow({
            userId: task.user_id,
            taskId: task.id,
          });
          activeUsers.add(task.user_id);
          if (outcome.status === 'Completed') {
            metrics.workflowsCompleted += 1;
          } else if (outcome.status === 'Failed') {
            metrics.agentFailures += 1;
          }
        } catch (err) {
          metrics.agentFailures += 1;
          console.error(`[worker] Maintenance workflow failed for task ${task.id}:`, err);
        }
      }
    }

    // 5. Generate daily/overnight Morning Reports for users with cycle activity
    for (const userId of activeUsers) {
      try {
        await generateMorningReport(userId);
      } catch (err) {
        metrics.apiFailures += 1;
        console.error(`[worker] Morning report generation failed for user ${userId}:`, err);
      }
    }
  } catch (err) {
    dbHealthy = false;
    metrics.apiFailures += 1;
    console.error('[worker] Cycle error:', err);
  } finally {
    metrics.cycleCount += 1;
    metrics.lastCycleAt = new Date().toISOString();
    metrics.lastCycleDurationMs = Date.now() - cycleStart;
    updateResourceMetrics(dbHealthy, dbLatencyMs);

    if (!options?.skipTelemetryDiskWrite) {
      await persistWorkerTelemetry().catch((err) => {
        console.error('[worker] Failed to write worker telemetry:', err);
      });
    }
    isCycleRunning = false;
  }

  return getWorkerHealthSnapshot();
}

export async function startWorker() {
  const db = getDb();
  await runMigrations(db);
  metrics.status = 'running';
  console.log(
    `NightWatch AI background worker started (interval=${POLL_INTERVAL_MS}ms, tirionConfigured=${getTirionStatus().configured})`,
  );

  // Recover any crashed/interrupted workflows immediately on boot
  await runWorkerCycle({ recoverAllInterrupted: true });

  const timer = setInterval(() => {
    runWorkerCycle().catch((err) => console.error('[worker] Scheduled cycle error:', err));
  }, POLL_INTERVAL_MS);

  const maxHoursRaw = Number(process.env['WORKER_MAX_HOURS'] || 0);
  let maxDurationTimer: NodeJS.Timeout | null = null;
  const shutdown = async (signal = 'SIGTERM') => {
    console.log(`[worker] Received ${signal}, shutting down cleanly after ${metrics.uptimeSeconds}s uptime.`);
    clearInterval(timer);
    if (maxDurationTimer) clearTimeout(maxDurationTimer);
    metrics.status = 'stopped';
    updateResourceMetrics(metrics.databaseHealthy, metrics.databaseLatencyMs);
    await persistWorkerTelemetry({ shutdownSignal: signal }).catch(() => undefined);
    await db.close();
    process.exit(0);
  };

  if (Number.isFinite(maxHoursRaw) && maxHoursRaw > 0) {
    maxDurationTimer = setTimeout(() => {
      void shutdown('MAX_HOURS_COMPLETE');
    }, maxHoursRaw * 60 * 60 * 1000);
  }

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

const isMainEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainEntry && process.env['WORKER_AUTOSTART'] !== 'false') {
  startWorker().catch((err) => {
    console.error('Fatal worker startup error:', err);
    process.exit(1);
  });
}
