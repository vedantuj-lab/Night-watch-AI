import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  InMemoryWorkflowRunStore,
  SqliteWorkflowRunStore,
  type AgentWorkflowCheckpoint,
  type AgentWorkflowStepResult,
  type WorkflowRunStore,
} from '@future-agi/omega-core';
import { getDb } from '../db/index.ts';
import { emitNightWatchEvent } from '../services/eventBus.ts';

export const MAINTENANCE_WORKFLOW_STAGES = [
  'receive_scan',
  'analyze_findings',
  'prioritize_tasks',
  'check_approval',
  'delegate_tirion',
  'receive_repair_result',
  'run_verification',
  'evaluate_sonarqube',
  'create_github_pr',
  'generate_report',
  'mark_completed',
] as const;

export type OmegaWorkflowStep =
  | (typeof MAINTENANCE_WORKFLOW_STAGES)[number]
  | 'scan_repository'
  | 'analyze_dependencies'
  | 'investigate_issue'
  | 'await_approval'
  | 'verify_tests'
  | 'sonarqube_gate'
  | 'prepare_pull_request'
  | 'completed';

export type OmegaWorkflowStatus = 'Running' | 'Waiting' | 'Recovering' | 'Failed' | 'Completed';

export interface IdempotencyLedger {
  branchCreated?: boolean;
  branchName?: string;
  mirrorDir?: string;
  worktreeDir?: string;
  committedSha?: string;
  pushed?: boolean;
  tirionCompleted?: boolean;
  filesChanged?: string[];
  testsPassed?: boolean;
  buildPassed?: boolean;
  sonarqubeStatus?: string;
  prNumber?: number;
  prUrl?: string;
  prRecordId?: string;
  reportId?: string;
}

export interface PersistedWorkflowCheckpointPayload {
  checkpoint: AgentWorkflowCheckpoint | null;
  previousSteps: AgentWorkflowStepResult[];
  previousCheckpoints: AgentWorkflowCheckpoint[];
  workflowInput: Record<string, unknown>;
}

const globalOmega = globalThis as typeof globalThis & {
  __nwOmegaRunStore?: WorkflowRunStore;
};

export async function getOmegaWorkflowRunStore(): Promise<WorkflowRunStore> {
  if (globalOmega.__nwOmegaRunStore) {
    return globalOmega.__nwOmegaRunStore;
  }
  const dbUrl = (process.env['DATABASE_URL'] || '').trim();
  if (dbUrl === ':memory:' || process.env['NODE_ENV'] === 'test' || process.env['VITEST']) {
    globalOmega.__nwOmegaRunStore = new InMemoryWorkflowRunStore();
    return globalOmega.__nwOmegaRunStore;
  }
  const overrideStore = process.env['NIGHTWATCH_OMEGA_STORE_PATH']?.trim();
  const storePath = overrideStore
    ? path.resolve(overrideStore)
    : await (async () => {
        const dataDir = path.resolve(process.cwd(), 'data');
        await fs.mkdir(dataDir, { recursive: true });
        return path.join(dataDir, 'omega_runs.sqlite');
      })();
  await fs.mkdir(path.dirname(storePath), { recursive: true });
  globalOmega.__nwOmegaRunStore = await SqliteWorkflowRunStore.open(storePath);
  return globalOmega.__nwOmegaRunStore;
}

export function getOmegaStatus(): {
  configured: boolean;
  mode: 'external_cluster' | 'embedded_omega_sdk';
  sdkPackage: string;
  sdkVersion: string;
  stages: readonly string[];
  message: string;
} {
  const raw = process.env['OMEGA_CONFIGURATION']?.trim();
  if (raw) {
    return {
      configured: true,
      mode: 'external_cluster',
      sdkPackage: '@future-agi/omega-core',
      sdkVersion: '1.8.3',
      stages: MAINTENANCE_WORKFLOW_STAGES,
      message: 'Omega SDK (@future-agi/omega-core v1.8.3) active with external cluster configuration.',
    };
  }
  return {
    configured: true,
    mode: 'embedded_omega_sdk',
    sdkPackage: '@future-agi/omega-core',
    sdkVersion: '1.8.3',
    stages: MAINTENANCE_WORKFLOW_STAGES,
    message:
      'Omega SDK (@future-agi/omega-core v1.8.3) durable workflow runner active with persistent SQLite/PostgreSQL checkpoints.',
  };
}

export async function createOrAdvanceWorkflow(params: {
  workflowId?: string;
  repositoryId: string;
  taskId?: string | null;
  operationKey?: string | null;
  currentStep: OmegaWorkflowStep;
  completedStages?: string[];
  status: OmegaWorkflowStatus;
  retryIncrement?: boolean;
  checkpointReference?: string;
  checkpointPayload?: PersistedWorkflowCheckpointPayload | null;
  idempotencyLedger?: IdempotencyLedger;
  errorInfo?: string | null;
  resumedFromStage?: string | null;
  omegaRunId?: string | null;
  userId?: string;
}): Promise<{
  id: string;
  currentStep: string;
  status: string;
  checkpointReference: string;
  retryCount: number;
  completedStages: string[];
}> {
  const db = getDb();
  const now = new Date().toISOString();
  const checkpointReference =
    params.checkpointReference || `chk_${crypto.randomBytes(6).toString('hex')}`;

  if (params.workflowId) {
    const existing = await db.queryOne<{
      retry_count: number;
      completed_stages: string | null;
      stage_history: string | null;
      idempotency_ledger: string | null;
    }>(
      'SELECT retry_count, completed_stages, stage_history, idempotency_ledger FROM workflows WHERE id = $1',
      [params.workflowId],
    );
    const nextRetry = (existing?.retry_count ?? 0) + (params.retryIncrement ? 1 : 0);

    let completedStages: string[] = [];
    if (params.completedStages) {
      completedStages = [...params.completedStages];
    } else if (existing?.completed_stages) {
      try {
        completedStages = JSON.parse(existing.completed_stages) as string[];
      } catch {
        completedStages = [];
      }
    }

    let stageHistory: Array<{ step: string; status: string; checkpointRef: string; ts: string }> =
      [];
    if (existing?.stage_history) {
      try {
        stageHistory = JSON.parse(existing.stage_history) as typeof stageHistory;
      } catch {
        stageHistory = [];
      }
    }
    stageHistory.push({
      step: params.currentStep,
      status: params.status,
      checkpointRef: checkpointReference,
      ts: now,
    });

    let mergedLedger: IdempotencyLedger = {};
    if (existing?.idempotency_ledger) {
      try {
        mergedLedger = JSON.parse(existing.idempotency_ledger) as IdempotencyLedger;
      } catch {
        mergedLedger = {};
      }
    }
    if (params.idempotencyLedger) {
      mergedLedger = { ...mergedLedger, ...params.idempotencyLedger };
    }

    await db.query(
      `UPDATE workflows
       SET current_step = $1,
           status = $2,
           checkpoint_reference = $3,
           retry_count = $4,
           completed_stages = $5,
           stage_history = $6,
           idempotency_ledger = $7,
           error_info = $8,
           updated_at = $9
       WHERE id = $10`,
      [
        params.currentStep,
        params.status,
        checkpointReference,
        nextRetry,
        JSON.stringify(completedStages),
        JSON.stringify(stageHistory.slice(-50)),
        JSON.stringify(mergedLedger),
        params.errorInfo ?? null,
        now,
        params.workflowId,
      ],
    );

    if (params.checkpointPayload !== undefined) {
      await db.query('UPDATE workflows SET checkpoint_payload = $1 WHERE id = $2', [
        params.checkpointPayload ? JSON.stringify(params.checkpointPayload) : null,
        params.workflowId,
      ]);
    }
    if (params.resumedFromStage !== undefined) {
      await db.query('UPDATE workflows SET resumed_from_stage = $1 WHERE id = $2', [
        params.resumedFromStage,
        params.workflowId,
      ]);
    }
    if (params.omegaRunId !== undefined) {
      await db.query('UPDATE workflows SET omega_run_id = $1 WHERE id = $2', [
        params.omegaRunId,
        params.workflowId,
      ]);
    }

    if (params.userId) {
      emitNightWatchEvent(params.userId, 'workflow.stage', {
        workflowId: params.workflowId,
        repositoryId: params.repositoryId,
        taskId: params.taskId ?? null,
        stage: params.currentStep,
        status: params.status,
        checkpointReference,
        completedStages,
        retryCount: nextRetry,
      });
    }

    return {
      id: params.workflowId,
      currentStep: params.currentStep,
      status: params.status,
      checkpointReference,
      retryCount: nextRetry,
      completedStages,
    };
  }

  const id = crypto.randomUUID();
  const completedStages = params.completedStages ?? [];
  const stageHistory = [
    {
      step: params.currentStep,
      status: params.status,
      checkpointRef: checkpointReference,
      ts: now,
    },
  ];
  const ledger = params.idempotencyLedger ?? {};

  await db.query(
    `INSERT INTO workflows
     (id, repository_id, task_id, operation_key, current_step, status, checkpoint_reference, retry_count, completed_stages, stage_history, checkpoint_payload, idempotency_ledger, error_info, resumed_from_stage, omega_run_id, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
    [
      id,
      params.repositoryId,
      params.taskId ?? null,
      params.operationKey ?? null,
      params.currentStep,
      params.status,
      checkpointReference,
      0,
      JSON.stringify(completedStages),
      JSON.stringify(stageHistory),
      params.checkpointPayload ? JSON.stringify(params.checkpointPayload) : null,
      JSON.stringify(ledger),
      params.errorInfo ?? null,
      params.resumedFromStage ?? null,
      params.omegaRunId ?? null,
      now,
      now,
    ],
  );

  if (params.userId) {
    emitNightWatchEvent(params.userId, 'workflow.stage', {
      workflowId: id,
      repositoryId: params.repositoryId,
      taskId: params.taskId ?? null,
      stage: params.currentStep,
      status: params.status,
      checkpointReference,
      completedStages,
      retryCount: 0,
    });
  }

  return {
    id,
    currentStep: params.currentStep,
    status: params.status,
    checkpointReference,
    retryCount: 0,
    completedStages,
  };
}

export async function recordRecoveryEvent(params: {
  workflowId: string;
  taskId?: string | null;
  userId?: string;
  resumedStage: string;
  repeatedOperations: string[];
  reason: string;
  status: 'Recovered' | 'Recovering' | 'Failed';
}): Promise<string> {
  const db = getDb();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await db.query(
    `INSERT INTO recovery_events
     (id, workflow_id, task_id, resumed_stage, repeated_operations, reason, status, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      id,
      params.workflowId,
      params.taskId ?? null,
      params.resumedStage,
      JSON.stringify(params.repeatedOperations),
      params.reason,
      params.status,
      now,
    ],
  );

  if (params.userId) {
    emitNightWatchEvent(params.userId, 'recovery.event', {
      id,
      workflowId: params.workflowId,
      taskId: params.taskId ?? null,
      resumedStage: params.resumedStage,
      repeatedOperations: params.repeatedOperations,
      reason: params.reason,
      status: params.status,
      createdAt: now,
    });
  }

  return id;
}
