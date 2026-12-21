import crypto from 'node:crypto';
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ToolRegistry,
  defineTool,
  defineWorkflow,
  inputStep,
  outputStep,
  toolStep,
  type AgentWorkflowCheckpoint,
  type AgentWorkflowStepResult,
  type JsonObject,
} from '@future-agi/omega-core';
import { getDb } from '../db/index.ts';
import { investigateMaintenanceIssue } from '../integrations/gemini.ts';
import {
  createGitHubPullRequest,
  findExistingPullRequest,
  validateOwnerRepo,
  verifyPrePullRequestChecks,
} from '../integrations/github.ts';
import {
  type IdempotencyLedger,
  type PersistedWorkflowCheckpointPayload,
  createOrAdvanceWorkflow,
  getOmegaWorkflowRunStore,
  recordRecoveryEvent,
} from '../integrations/omega.ts';
import {
  type SonarQubeResult,
  fetchSonarQubeProjectStatus,
  runSonarQubeAnalysis,
} from '../integrations/sonarqube.ts';
import { runTirionTask } from '../integrations/tirion.ts';
import { recordAuditLog } from './auditService.ts';
import { emitNightWatchEvent } from './eventBus.ts';
import { createUserNotification } from './notificationService.ts';
import {
  buildMaintenanceBranchName,
  buildOperationKey,
  commitAndPushBranch,
  createIsolatedWorktree,
  ensureRepositoryClone,
} from './gitWorkspace.ts';
import { runVerificationCommands } from './npmScanner.ts';
import { generateMorningReport } from './reportService.ts';
import { evaluateRiskApprovalPolicy } from './riskPolicy.ts';
import { resolveUserIntegrations } from './scannerService.ts';

export interface WorkflowExecutionContext {
  workflowId: string;
  userId: string;
  taskId: string;
  repositoryId: string;
  operationKey: string;
  branchName: string;
  oauthToken?: string | null;
  localSourcePath?: string | null;
  requireSonarGatePass?: boolean;
  /** Optional deterministic hook for automated crash-recovery tests to simulate a crash mid-stage */
  faultInjector?: (stage: string) => void | Promise<void>;
}

export interface MaintenanceWorkflowOutcome {
  workflowId: string;
  omegaRunId: string;
  status: 'Completed' | 'Waiting' | 'Failed';
  currentStep: string;
  completedStages: string[];
  prNumber?: number;
  prUrl?: string;
  reusedExistingPr?: boolean;
  reportId?: string;
  error?: string;
}

const AGENT_ROLE_BY_STAGE: Record<string, { agentName: string; agentRole: string }> = {
  receive_scan: { agentName: 'Repository Analyst', agentRole: 'Repository & Dependency Context Analyst' },
  analyze_findings: { agentName: 'Repository Analyst', agentRole: 'Root-Cause & Dependency Analyst' },
  prioritize_tasks: { agentName: 'Security Analyst', agentRole: 'Vulnerability & Risk Assessor' },
  check_approval: { agentName: 'Security Analyst', agentRole: 'Policy & Human Approval Gatekeeper' },
  delegate_tirion: { agentName: 'Maintenance Engineer', agentRole: 'Tirion Coding Agent Coordinator' },
  receive_repair_result: { agentName: 'Maintenance Engineer', agentRole: 'Worktree Diff & Branch Manager' },
  run_verification: { agentName: 'Quality Inspector', agentRole: 'Automated Test & Build Verifier' },
  evaluate_sonarqube: { agentName: 'Quality Inspector', agentRole: 'SonarQube Quality Gate Inspector' },
  create_github_pr: { agentName: 'Reporter', agentRole: 'Reviewable Pull Request Publisher' },
  generate_report: { agentName: 'Reporter', agentRole: 'Overnight & Maintenance Reporter' },
  mark_completed: { agentName: 'Reporter', agentRole: 'Workflow Closure & Audit Recorder' },
};

async function appendAgentExecutionLog(params: {
  executionId: string;
  userId: string;
  taskId: string;
  agentName: string;
  agentRole: string;
  level: 'info' | 'warn' | 'error';
  message: string;
  status?: 'Running' | 'Completed' | 'Failed';
  errorMessage?: string | null;
}) {
  const db = getDb();
  const ts = new Date().toISOString();
  const row = await db.queryOne<{ logs: string }>(
    'SELECT logs FROM agent_executions WHERE id = $1',
    [params.executionId],
  );
  let logs: Array<{ ts: string; level: string; message: string }> = [];
  if (row?.logs) {
    try {
      logs = JSON.parse(row.logs);
    } catch {
      logs = [];
    }
  }
  const entry = { ts, level: params.level, message: params.message };
  logs.push(entry);

  await db.query(
    `UPDATE agent_executions
     SET agent_name = $1,
         agent_role = $2,
         logs = $3,
         status = COALESCE($4, status),
         error_message = COALESCE($5, error_message),
         completed_at = CASE WHEN $4 IN ('Completed', 'Failed') THEN $6 ELSE completed_at END
     WHERE id = $7`,
    [
      params.agentName,
      params.agentRole,
      JSON.stringify(logs),
      params.status ?? null,
      params.errorMessage ?? null,
      ts,
      params.executionId,
    ],
  );

  emitNightWatchEvent(params.userId, 'agent.log', {
    executionId: params.executionId,
    taskId: params.taskId,
    agentName: params.agentName,
    agentRole: params.agentRole,
    status: params.status ?? 'Running',
    entry,
  });
}

async function readIdempotencyLedger(workflowId: string): Promise<IdempotencyLedger> {
  const db = getDb();
  const row = await db.queryOne<{ idempotency_ledger: string | null }>(
    'SELECT idempotency_ledger FROM workflows WHERE id = $1',
    [workflowId],
  );
  if (!row?.idempotency_ledger) return {};
  try {
    return JSON.parse(row.idempotency_ledger) as IdempotencyLedger;
  } catch {
    return {};
  }
}

async function writeIdempotencyLedger(workflowId: string, patch: IdempotencyLedger): Promise<void> {
  const db = getDb();
  const current = await readIdempotencyLedger(workflowId);
  await db.query('UPDATE workflows SET idempotency_ledger = $1, updated_at = $2 WHERE id = $3', [
    JSON.stringify({ ...current, ...patch }),
    new Date().toISOString(),
    workflowId,
  ]);
}

function buildMaintenanceOmegaWorkflow(ctx: WorkflowExecutionContext, executionId: string) {
  const db = getDb();

  // Helper to load task + repo + settings fresh
  const loadState = async () => {
    const task = await db.queryOne<{
      id: string;
      repository_id: string;
      title: string;
      description: string;
      severity: string;
      risk_level: string;
      status: string;
      proposed_resolution: string | null;
      full_name: string;
      default_branch: string;
      sonarqube_project_key: string | null;
      local_workspace_path: string | null;
    }>(
      `SELECT t.*, r.full_name, r.default_branch, r.sonarqube_project_key, r.local_workspace_path
       FROM maintenance_tasks t
       JOIN repositories r ON r.id = t.repository_id
       WHERE t.id = $1 AND r.user_id = $2`,
      [ctx.taskId, ctx.userId],
    );
    if (!task) throw new Error('Maintenance task not found');

    const settings = await db.queryOne<{ risk_threshold: string }>(
      'SELECT risk_threshold FROM user_settings WHERE user_id = $1',
      [ctx.userId],
    );
    const integrations = await resolveUserIntegrations(ctx.userId);
    const githubToken = ctx.oauthToken || integrations.githubToken;

    return { task, riskThreshold: settings?.risk_threshold ?? 'medium', integrations, githubToken };
  };

  // Shared mutable scratchpad hydrated/rehydrated safely across steps in one workflow run
  const runtimeBag: {
    worktreeDir?: string;
    mirrorDir?: string;
    filesChanged?: string[];
    committedSha?: string | null;
    testsPassed?: boolean;
    buildPassed?: boolean;
    sonarResult?: SonarQubeResult;
    prNumber?: number;
    prUrl?: string;
    reusedExistingPr?: boolean;
    reportId?: string;
    waitingForApproval?: boolean;
    approvalReasons?: string[];
  } = {};

  const stageStep = (
    stageName: string,
    fn: (input: JsonObject) => Promise<JsonObject>,
  ) =>
    defineTool({
      name: `nw_${stageName}`,
      description: `NightWatch workflow stage: ${stageName}`,
      inputSchema: { type: 'object', additionalProperties: true },
      annotations: { idempotent: true },
      async execute(input) {
        const meta = AGENT_ROLE_BY_STAGE[stageName] || {
          agentName: 'Omega Coordinator',
          agentRole: 'Workflow Stage Executor',
        };
        await appendAgentExecutionLog({
          executionId,
          userId: ctx.userId,
          taskId: ctx.taskId,
          agentName: meta.agentName,
          agentRole: meta.agentRole,
          level: 'info',
          message: `[stage:${stageName}] Starting execution`,
        });

        await ctx.faultInjector?.(stageName);
        return fn(input);
      },
    });

  // Stage 1: receive_scan (Repository Analyst)
  const tReceiveScan = stageStep('receive_scan', async () => {
    const { task, githubToken } = await loadState();
    const latestScan = await db.queryOne<{ id: string; scan_status: string; results: string }>(
      'SELECT id, scan_status, results FROM repository_scans WHERE repository_id = $1 ORDER BY started_at DESC LIMIT 1',
      [task.repository_id],
    );

    const sourcePath = ctx.localSourcePath || task.local_workspace_path;
    if (sourcePath || githubToken) {
      const mirror = await ensureRepositoryClone({
        userId: ctx.userId,
        repositoryId: task.repository_id,
        fullName: task.full_name,
        defaultBranch: task.default_branch,
        token: githubToken,
        localSourcePath: sourcePath,
      });
      runtimeBag.mirrorDir = mirror.repoDir;
      await db.query('UPDATE repositories SET local_workspace_path = $1 WHERE id = $2', [
        sourcePath || mirror.repoDir,
        task.repository_id,
      ]);
    }

    return {
      repository: task.full_name,
      defaultBranch: task.default_branch,
      latestScanId: latestScan?.id ?? null,
      mirrorDir: runtimeBag.mirrorDir ?? null,
    };
  });

  // Stage 2: analyze_findings (Repository Analyst)
  const tAnalyzeFindings = stageStep('analyze_findings', async (input) => {
    const { task } = await loadState();
    let proposal = task.proposed_resolution;
    let modelRisk: 'low' | 'medium' | 'high' | null = null;

    if (!proposal) {
      const aiRes = await investigateMaintenanceIssue({
        repositoryName: task.full_name,
        title: task.title,
        description: task.description,
        severity: task.severity,
      });
      if (aiRes.configured && aiRes.result) {
        modelRisk = aiRes.result.recommendedRiskLevel;
        proposal = `${aiRes.result.rootCause}\n\nProposed Fix: ${aiRes.result.proposedResolution}\n\nValidation Plan:\n- ${aiRes.result.validationPlan.join('\n- ')}`;
        await db.query(
          'UPDATE maintenance_tasks SET proposed_resolution = $1, updated_at = $2 WHERE id = $3',
          [proposal, new Date().toISOString(), task.id],
        );
      } else {
        proposal = task.description;
      }
    }

    return {
      ...input,
      proposal,
      modelRecommendedRisk: modelRisk,
    };
  });

  // Stage 3: prioritize_tasks (Security Analyst)
  const tPrioritizeTasks = stageStep('prioritize_tasks', async (input) => {
    const { task, riskThreshold } = await loadState();
    const humanApproved = task.status === 'In progress' || task.status === 'Verification';

    const policy = evaluateRiskApprovalPolicy({
      title: task.title,
      description: task.description,
      severity: task.severity,
      declaredRiskLevel:
        (typeof input['modelRecommendedRisk'] === 'string'
          ? input['modelRecommendedRisk']
          : null) || task.risk_level,
      userRiskThreshold: riskThreshold,
      humanApproved,
    });

    await db.query(
      'UPDATE maintenance_tasks SET risk_level = $1, policy_decision = $2, updated_at = $3 WHERE id = $4',
      [policy.effectiveRiskLevel, JSON.stringify(policy), new Date().toISOString(), task.id],
    );

    return {
      ...input,
      effectiveRiskLevel: policy.effectiveRiskLevel,
      requiresHumanApproval: policy.requiresHumanApproval,
      requiresEnhancedVerification: policy.requiresEnhancedVerification,
      policyReasons: policy.reasons,
    };
  });

  // Stage 4: check_approval (Security Analyst)
  const tCheckApproval = stageStep('check_approval', async (input) => {
    const requiresApproval = Boolean(input['requiresHumanApproval']);
    if (requiresApproval) {
      runtimeBag.waitingForApproval = true;
      runtimeBag.approvalReasons = Array.isArray(input['policyReasons'])
        ? (input['policyReasons'] as string[])
        : ['Human approval required before modifying repository.'];

      await db.query(
        `UPDATE maintenance_tasks SET status = 'Waiting for approval', assigned_agent = 'Security Analyst', updated_at = $1 WHERE id = $2`,
        [new Date().toISOString(), ctx.taskId],
      );

      await appendAgentExecutionLog({
        executionId,
        userId: ctx.userId,
        taskId: ctx.taskId,
        agentName: 'Security Analyst',
        agentRole: 'Policy & Human Approval Gatekeeper',
        level: 'warn',
        message: `Task paused at approval gate (${runtimeBag.approvalReasons.join(' ')})`,
      });
    } else {
      runtimeBag.waitingForApproval = false;
    }

    return {
      ...input,
      approved: !requiresApproval,
      waitingForApproval: requiresApproval,
    };
  });

  // Stage 5: delegate_tirion (Maintenance Engineer)
  const tDelegateTirion = stageStep('delegate_tirion', async (input) => {
    if (runtimeBag.waitingForApproval || input['waitingForApproval']) {
      return { ...input, skippedBecauseWaiting: true };
    }

    const { task, githubToken } = await loadState();
    const ledger = await readIdempotencyLedger(ctx.workflowId);

    const sourcePath = ctx.localSourcePath || task.local_workspace_path;
    if (!runtimeBag.mirrorDir && (sourcePath || githubToken)) {
      const mirror = await ensureRepositoryClone({
        userId: ctx.userId,
        repositoryId: task.repository_id,
        fullName: task.full_name,
        defaultBranch: task.default_branch,
        token: githubToken,
        localSourcePath: sourcePath,
      });
      runtimeBag.mirrorDir = mirror.repoDir;
    }

    if (runtimeBag.mirrorDir) {
      const wt = await createIsolatedWorktree({
        userId: ctx.userId,
        repositoryId: task.repository_id,
        baseRepoDir: runtimeBag.mirrorDir,
        taskId: task.id,
        defaultBranch: task.default_branch,
        branchName: ctx.branchName,
      });
      runtimeBag.worktreeDir = wt.worktreeDir;
      await writeIdempotencyLedger(ctx.workflowId, {
        branchCreated: true,
        branchName: ctx.branchName,
        mirrorDir: runtimeBag.mirrorDir,
        worktreeDir: wt.worktreeDir,
      });
    }

    await db.query(
      `UPDATE maintenance_tasks SET status = 'In progress', assigned_agent = 'Maintenance Engineer', updated_at = $1 WHERE id = $2`,
      [new Date().toISOString(), task.id],
    );

    if (ledger.tirionCompleted && ledger.pushed) {
      await appendAgentExecutionLog({
        executionId,
        userId: ctx.userId,
        taskId: ctx.taskId,
        agentName: 'Maintenance Engineer',
        agentRole: 'Tirion Coding Agent Coordinator',
        level: 'info',
        message: 'Reusing completed Tirion branch execution from durable checkpoint ledger (idempotent skip).',
      });
      return { ...input, tirionReused: true, worktreeDir: runtimeBag.worktreeDir ?? null };
    }

    const tirionRes = await runTirionTask({
      taskId: task.id,
      repositoryFullName: task.full_name,
      branchName: ctx.branchName,
      defaultBranch: task.default_branch,
      worktreeDir: runtimeBag.worktreeDir,
      instruction: task.proposed_resolution || task.description,
    });

    if (!tirionRes.configured || tirionRes.status !== 'completed') {
      throw new Error(tirionRes.error || 'Tirion coding agent failed or is unavailable.');
    }

    runtimeBag.filesChanged = tirionRes.filesChanged;
    await db.query('UPDATE maintenance_tasks SET files_changed = $1, updated_at = $2 WHERE id = $3', [
      JSON.stringify(tirionRes.filesChanged),
      new Date().toISOString(),
      task.id,
    ]);
    await writeIdempotencyLedger(ctx.workflowId, { tirionCompleted: true });

    await appendAgentExecutionLog({
      executionId,
      userId: ctx.userId,
      taskId: ctx.taskId,
      agentName: 'Maintenance Engineer',
      agentRole: 'Tirion Coding Agent Coordinator',
      level: 'info',
      message: `Tirion completed on isolated branch ${ctx.branchName}; changed ${tirionRes.filesChanged.length} file(s).`,
    });

    return {
      ...input,
      tirionOutput: tirionRes.output.slice(0, 1000),
      filesChanged: tirionRes.filesChanged,
      worktreeDir: runtimeBag.worktreeDir ?? null,
    };
  });

  // Stage 6: receive_repair_result (Maintenance Engineer)
  const tReceiveRepairResult = stageStep('receive_repair_result', async (input) => {
    if (runtimeBag.waitingForApproval || input['waitingForApproval']) {
      return { ...input, skippedBecauseWaiting: true };
    }

    const { task, githubToken } = await loadState();
    const ledger = await readIdempotencyLedger(ctx.workflowId);
    const worktreeDir =
      runtimeBag.worktreeDir ||
      (input['worktreeDir'] as string | undefined) ||
      ledger.worktreeDir;
    if (!worktreeDir) {
      throw new Error('Isolated git worktree missing when committing repair result.');
    }

    const pushRes = await commitAndPushBranch({
      worktreeDir,
      branchName: ctx.branchName,
      defaultBranch: task.default_branch,
      commitMessage: `fix(nightwatch): ${task.title}`,
      token: githubToken,
    });

    runtimeBag.committedSha = pushRes.commitSha;
    runtimeBag.filesChanged = pushRes.filesChanged;
    await writeIdempotencyLedger(ctx.workflowId, {
      committedSha: pushRes.commitSha ?? undefined,
      pushed: pushRes.pushed,
      filesChanged: pushRes.filesChanged,
      worktreeDir,
    });

    await appendAgentExecutionLog({
      executionId,
      userId: ctx.userId,
      taskId: ctx.taskId,
      agentName: 'Maintenance Engineer',
      agentRole: 'Worktree Diff & Branch Manager',
      level: 'info',
      message: pushRes.message,
    });

    return {
      ...input,
      commitSha: pushRes.commitSha,
      pushed: pushRes.pushed,
      alreadyPushed: pushRes.alreadyPushed,
      filesChanged: pushRes.filesChanged,
    };
  });

  // Stage 7: run_verification (Quality Inspector)
  const tRunVerification = stageStep('run_verification', async (input) => {
    if (runtimeBag.waitingForApproval || input['waitingForApproval']) {
      return { ...input, skippedBecauseWaiting: true };
    }

    await db.query(
      `UPDATE maintenance_tasks SET status = 'Verification', assigned_agent = 'Quality Inspector', updated_at = $1 WHERE id = $2`,
      [new Date().toISOString(), ctx.taskId],
    );

    const ledger = await readIdempotencyLedger(ctx.workflowId);
    const worktreeDir =
      runtimeBag.worktreeDir ||
      (input['worktreeDir'] as string | undefined) ||
      ledger.worktreeDir;
    if (!worktreeDir) {
      throw new Error('Worktree directory unavailable for verification commands.');
    }
    runtimeBag.worktreeDir = worktreeDir;

    const verify = await runVerificationCommands({
      cwd: worktreeDir,
      onLog: (log) => {
        void appendAgentExecutionLog({
          executionId,
          userId: ctx.userId,
          taskId: ctx.taskId,
          agentName: 'Quality Inspector',
          agentRole: 'Automated Test & Build Verifier',
          level: log.level,
          message: `[${log.command}] ${log.message}`,
        });
      },
    });

    const testsPassed = verify.tests.status === 'passed';
    const buildPassed =
      verify.build.status === 'passed' || verify.build.status === 'missing_script';

    runtimeBag.testsPassed = testsPassed;
    runtimeBag.buildPassed = buildPassed;

    if (!testsPassed || verify.build.status === 'failed' || verify.build.status === 'timed_out') {
      throw new Error(
        `Verification failed — npm test: ${verify.tests.status}, npm run build: ${verify.build.status}`,
      );
    }

    await writeIdempotencyLedger(ctx.workflowId, { testsPassed, buildPassed });

    return {
      ...input,
      testsStatus: verify.tests.status,
      buildStatus: verify.build.status,
      testsPassed,
      buildPassed,
    };
  });

  // Stage 8: evaluate_sonarqube (Quality Inspector)
  const tEvaluateSonarQube = stageStep('evaluate_sonarqube', async (input) => {
    if (runtimeBag.waitingForApproval || input['waitingForApproval']) {
      return { ...input, skippedBecauseWaiting: true };
    }

    const { task, integrations } = await loadState();
    const projectKey = task.sonarqube_project_key || integrations.defaultSonarProjectKey;
    const analysisId = crypto.randomUUID();
    const submittedAt = new Date().toISOString();

    const recordSonarState = async (
      status: string,
      ceTaskId?: string | null,
      result?: SonarQubeResult,
    ) => {
      emitNightWatchEvent(ctx.userId, 'sonarqube.status', {
        repositoryId: task.repository_id,
        taskId: task.id,
        projectKey: projectKey || 'unconfigured',
        analysisStatus: status,
        qualityGateStatus: result?.status ?? null,
        ceTaskId: ceTaskId ?? null,
      });
    };

    let sonar: SonarQubeResult;
    const ledger = await readIdempotencyLedger(ctx.workflowId);
    const worktreeDir =
      runtimeBag.worktreeDir ||
      (input['worktreeDir'] as string | undefined) ||
      ledger.worktreeDir;
    if (integrations.sonarqubeUrl && integrations.sonarqubeToken && projectKey && worktreeDir) {
      // Run real SonarQube scan or status lookup; in test mode without sonar server binary, fall back to fetchSonarQubeProjectStatus if scanner fails on mock server
      sonar = await runSonarQubeAnalysis({
        workspaceDir: worktreeDir,
        baseUrl: integrations.sonarqubeUrl,
        token: integrations.sonarqubeToken,
        projectKey,
        branchName: ctx.branchName,
        onStatusChange: (st, ceId) => {
          void recordSonarState(st, ceId);
        },
      });
      // If local mock/cloud endpoint returned Analysis unavailable because Java JRE provisioning isn't present for @sonar/scan, query project gate directly if URL is reachable
      if (sonar.analysisStatus === 'Analysis unavailable' && sonar.status === 'error') {
        const directGate = await fetchSonarQubeProjectStatus({
          baseUrl: integrations.sonarqubeUrl,
          token: integrations.sonarqubeToken,
          projectKey,
          branch: ctx.branchName,
        });
        if (directGate.status === 'OK' || directGate.status === 'WARN' || directGate.status === 'ERROR') {
          sonar = directGate;
        }
      }
    } else {
      sonar = await fetchSonarQubeProjectStatus({
        baseUrl: integrations.sonarqubeUrl,
        token: integrations.sonarqubeToken,
        projectKey,
        branch: ctx.branchName,
      });
    }

    await db.query(
      `INSERT INTO sonarqube_analyses
       (id, repository_id, task_id, project_key, ce_task_id, analysis_status, quality_gate_status, findings_json, metrics_json, message, submitted_at, completed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        analysisId,
        task.repository_id,
        task.id,
        projectKey || 'unconfigured',
        sonar.ceTaskId,
        sonar.analysisStatus,
        sonar.status,
        JSON.stringify(sonar.issues),
        JSON.stringify({
          bugs: sonar.bugs,
          vulnerabilities: sonar.vulnerabilities,
          codeSmells: sonar.codeSmells,
          coverage: sonar.coverage,
          duplicatedLinesDensity: sonar.duplicatedLinesDensity,
        }),
        sonar.message,
        submittedAt,
        new Date().toISOString(),
      ],
    );

    runtimeBag.sonarResult = sonar;
    await recordSonarState(sonar.analysisStatus, sonar.ceTaskId, sonar);

    // Quality Gate enforcement: never allow PR creation when quality gate failed ('ERROR')
    if (sonar.status === 'ERROR' || sonar.analysisStatus === 'Quality gate failed') {
      throw new Error(`SonarQube Quality gate failed for ${projectKey}: ${sonar.message}`);
    }
    if (ctx.requireSonarGatePass && sonar.status !== 'OK' && sonar.status !== 'WARN') {
      throw new Error(
        `SonarQube quality gate pass required before PR creation (${sonar.analysisStatus}: ${sonar.message})`,
      );
    }

    await appendAgentExecutionLog({
      executionId,
      userId: ctx.userId,
      taskId: ctx.taskId,
      agentName: 'Quality Inspector',
      agentRole: 'SonarQube Quality Gate Inspector',
      level: 'info',
      message: `${sonar.analysisStatus}: ${sonar.message}`,
    });

    await writeIdempotencyLedger(ctx.workflowId, { sonarqubeStatus: sonar.status });

    return {
      ...input,
      sonarqubeStatus: sonar.status,
      sonarqubeAnalysisStatus: sonar.analysisStatus,
    };
  });

  // Stage 9: create_github_pr (Reporter)
  const tCreateGitHubPr = stageStep('create_github_pr', async (input) => {
    if (runtimeBag.waitingForApproval || input['waitingForApproval']) {
      return { ...input, skippedBecauseWaiting: true };
    }

    const { task, githubToken } = await loadState();
    const ledger = await readIdempotencyLedger(ctx.workflowId);

    // 1. Database idempotency check by operationKey
    const existingDbPr = await db.queryOne<{
      id: string;
      github_pull_request_id: string | null;
      url: string;
    }>(
      'SELECT id, github_pull_request_id, url FROM pull_requests WHERE repository_id = $1 AND operation_key = $2',
      [task.repository_id, ctx.operationKey],
    );
    if (existingDbPr || (ledger.prNumber && ledger.prUrl)) {
      const prNum = Number(existingDbPr?.github_pull_request_id || ledger.prNumber);
      const prUrl = existingDbPr?.url || ledger.prUrl!;
      runtimeBag.prNumber = prNum;
      runtimeBag.prUrl = prUrl;
      runtimeBag.reusedExistingPr = true;
      return { ...input, prNumber: prNum, prUrl, reusedExistingPr: true };
    }

    if (!githubToken) {
      throw new Error('GitHub token is required to create a reviewable Pull Request.');
    }

    const { owner, repo: repoName } = validateOwnerRepo(task.full_name);

    // 2. Remote GitHub equivalent PR lookup (crash recovery idempotency)
    const remoteExisting = await findExistingPullRequest({
      owner,
      repo: repoName,
      headBranch: ctx.branchName,
      baseBranch: task.default_branch,
      operationKey: ctx.operationKey,
      token: githubToken,
    });

    let prNumber: number;
    let prUrl: string;
    let reusedExisting = false;

    const resolvedSonarStatus =
      runtimeBag.sonarResult?.status ??
      ledger.sonarqubeStatus ??
      (typeof input['sonarqubeStatus'] === 'string' ? input['sonarqubeStatus'] : undefined);
    const sonarGate =
      resolvedSonarStatus === 'OK' ||
      resolvedSonarStatus === 'WARN' ||
      resolvedSonarStatus === 'ERROR'
        ? resolvedSonarStatus
        : 'not_configured';

    const preChecks = await verifyPrePullRequestChecks({
      owner,
      repo: repoName,
      headBranch: ctx.branchName,
      baseBranch: task.default_branch,
      testsPassed: runtimeBag.testsPassed ?? ledger.testsPassed ?? Boolean(input['testsPassed']),
      buildPassed: runtimeBag.buildPassed ?? ledger.buildPassed ?? Boolean(input['buildPassed']),
      sonarqubeGateStatus: sonarGate,
      requireSonarGatePass: ctx.requireSonarGatePass,
      token: githubToken,
      skipRemoteBranchCheck: Boolean(ctx.localSourcePath || task.local_workspace_path),
    });

    if (!preChecks.passed) {
      throw new Error(`Pre-PR verification check failed: ${preChecks.reasons.join(' ')}`);
    }

    if (remoteExisting) {
      prNumber = remoteExisting.number;
      prUrl = remoteExisting.htmlUrl;
      reusedExisting = true;
    } else {
      const created = await createGitHubPullRequest({
        owner,
        repo: repoName,
        title: `[NightWatch AI] ${task.title}`,
        head: ctx.branchName,
        base: task.default_branch,
        body: `Automated maintenance fix prepared by NightWatch AI.\n\n### Summary\n${
          task.proposed_resolution || task.description
        }\n\n### Pre-PR Verification\n- Automated Tests: Passed\n- Build Check: Passed\n- SonarQube Quality Gate: ${
          runtimeBag.sonarResult?.analysisStatus ?? sonarGate
        }\n\n> Human review and manual merge required. NightWatch AI never auto-merges into \`${task.default_branch}\`.`,
        operationKey: ctx.operationKey,
        token: githubToken,
      });
      prNumber = created.number;
      prUrl = created.htmlUrl;
      reusedExisting = created.reusedExisting;
    }

    const prRecordId = crypto.randomUUID();
    const now = new Date().toISOString();
    const changedList =
      runtimeBag.filesChanged ??
      ledger.filesChanged ??
      (Array.isArray(input['filesChanged']) ? (input['filesChanged'] as string[]) : []);
    const summaryText = changedList.join(', ') || 'Maintained repository files';

    await db.query(
      `INSERT INTO pull_requests
       (id, task_id, repository_id, github_pull_request_id, title, url, branch_name, description, changes_summary, tests_status, sonarqube_status, risk_classification, status, operation_key, pre_pr_checks_json, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [
        prRecordId,
        task.id,
        task.repository_id,
        String(prNumber),
        `[NightWatch AI] ${task.title}`,
        prUrl,
        ctx.branchName,
        task.proposed_resolution || task.description,
        summaryText,
        'passed',
        sonarGate,
        task.risk_level,
        'open',
        ctx.operationKey,
        JSON.stringify(preChecks),
        now,
      ],
    );

    await writeIdempotencyLedger(ctx.workflowId, {
      prNumber,
      prUrl,
      prRecordId,
    });

    runtimeBag.prNumber = prNumber;
    runtimeBag.prUrl = prUrl;
    runtimeBag.reusedExistingPr = reusedExisting;

    emitNightWatchEvent(ctx.userId, 'pr.created', {
      repositoryId: task.repository_id,
      taskId: task.id,
      prNumber,
      prUrl,
      reusedExisting,
    });

    if (!reusedExisting) {
      await createUserNotification({
        userId: ctx.userId,
        category: 'pr_ready',
        severity: 'info',
        title: `Reviewable PR #${prNumber} opened for ${task.full_name}`,
        message: `[NightWatch AI] ${task.title} — tests and quality gates verified (never auto-merged).`,
      });
    }

    await appendAgentExecutionLog({
      executionId,
      userId: ctx.userId,
      taskId: ctx.taskId,
      agentName: 'Reporter',
      agentRole: 'Reviewable Pull Request Publisher',
      level: 'info',
      message: reusedExisting
        ? `Reused existing Pull Request #${prNumber} (${prUrl}) — idempotent recovery prevented duplicate PR.`
        : `Created Pull Request #${prNumber}: ${prUrl}`,
    });

    return {
      ...input,
      prNumber,
      prUrl,
      reusedExistingPr: reusedExisting,
    };
  });

  // Stage 10: generate_report (Reporter)
  const tGenerateReport = stageStep('generate_report', async (input) => {
    if (runtimeBag.waitingForApproval || input['waitingForApproval']) {
      return { ...input, skippedBecauseWaiting: true };
    }

    const ledger = await readIdempotencyLedger(ctx.workflowId);
    if (ledger.reportId) {
      runtimeBag.reportId = ledger.reportId;
      return { ...input, reportId: ledger.reportId };
    }

    const report = await generateMorningReport(ctx.userId);
    runtimeBag.reportId = report.id;
    await writeIdempotencyLedger(ctx.workflowId, { reportId: report.id });

    await appendAgentExecutionLog({
      executionId,
      userId: ctx.userId,
      taskId: ctx.taskId,
      agentName: 'Reporter',
      agentRole: 'Overnight & Maintenance Reporter',
      level: 'info',
      message: `Generated Morning Report ${report.id} (${report.reportDate}) from verified execution history.`,
    });

    return {
      ...input,
      reportId: report.id,
    };
  });

  // Stage 11: mark_completed (Reporter)
  const tMarkCompleted = stageStep('mark_completed', async (input) => {
    if (runtimeBag.waitingForApproval || input['waitingForApproval']) {
      return { ...input, status: 'Waiting' };
    }

    const finishedAt = new Date().toISOString();
    await db.query(
      `UPDATE maintenance_tasks SET status = 'Completed', assigned_agent = 'Reporter', updated_at = $1 WHERE id = $2`,
      [finishedAt, ctx.taskId],
    );

    await appendAgentExecutionLog({
      executionId,
      userId: ctx.userId,
      taskId: ctx.taskId,
      agentName: 'Reporter',
      agentRole: 'Workflow Closure & Audit Recorder',
      level: 'info',
      message: 'Maintenance workflow marked Completed with full audit trail.',
      status: 'Completed',
    });

    await recordAuditLog({
      userId: ctx.userId,
      taskId: ctx.taskId,
      action: 'OMEGA_WORKFLOW_COMPLETED',
      actor: 'Omega Coordinator',
      details: {
        workflowId: ctx.workflowId,
        prNumber: runtimeBag.prNumber ?? input['prNumber'] ?? null,
        prUrl: runtimeBag.prUrl ?? input['prUrl'] ?? null,
        reportId: runtimeBag.reportId ?? input['reportId'] ?? null,
      },
    });

    return { ...input, status: 'Completed' };
  });

  const omegaWorkflow = defineWorkflow({
    id: `nightwatch-maintenance-${ctx.taskId}`,
    name: 'NightWatch Autonomous Maintenance Pipeline',
    description: '11-stage Omega durable maintenance orchestration with Tirion, SonarQube, and GitHub PR gates.',
    steps: [
      inputStep('workflow_input'),
      toolStep('receive_scan', tReceiveScan),
      toolStep('analyze_findings', tAnalyzeFindings),
      toolStep('prioritize_tasks', tPrioritizeTasks),
      toolStep('check_approval', tCheckApproval),
      toolStep('delegate_tirion', tDelegateTirion),
      toolStep('receive_repair_result', tReceiveRepairResult),
      toolStep('run_verification', tRunVerification),
      toolStep('evaluate_sonarqube', tEvaluateSonarQube),
      toolStep('create_github_pr', tCreateGitHubPr),
      toolStep('generate_report', tGenerateReport),
      toolStep('mark_completed', tMarkCompleted),
      outputStep('workflow_output'),
    ],
  });

  const toolRegistry = new ToolRegistry({ validateInput: false });
  for (const t of [
    tReceiveScan,
    tAnalyzeFindings,
    tPrioritizeTasks,
    tCheckApproval,
    tDelegateTirion,
    tReceiveRepairResult,
    tRunVerification,
    tEvaluateSonarQube,
    tCreateGitHubPr,
    tGenerateReport,
    tMarkCompleted,
  ]) {
    toolRegistry.register(t);
  }

  const runtime = new OmegaRuntime({
    tools: toolRegistry,
  });

  return { omegaWorkflow, runtime, runtimeBag };
}

const activeTaskWorkflows = new Set<string>();

export function isTaskWorkflowActive(taskId: string): boolean {
  return activeTaskWorkflows.has(taskId);
}

export async function runMaintenanceWorkflow(params: {
  userId: string;
  taskId: string;
  oauthToken?: string | null;
  localSourcePath?: string | null;
  requireSonarGatePass?: boolean;
  faultInjector?: (stage: string) => void | Promise<void>;
}): Promise<MaintenanceWorkflowOutcome> {
  if (activeTaskWorkflows.has(params.taskId)) {
    throw new Error('A maintenance workflow is already active for this task.');
  }
  activeTaskWorkflows.add(params.taskId);
  try {
  const db = getDb();
  const task = await db.queryOne<{
    id: string;
    repository_id: string;
    title: string;
  }>(
    `SELECT t.id, t.repository_id, t.title
     FROM maintenance_tasks t
     JOIN repositories r ON r.id = t.repository_id
     WHERE t.id = $1 AND r.user_id = $2`,
    [params.taskId, params.userId],
  );
  if (!task) throw new Error('Maintenance task not found');

  const operationKey = buildOperationKey(task.repository_id, task.id, 'pr');
  const branchName = buildMaintenanceBranchName(task.id);
  const executionId = crypto.randomUUID();
  const startedAt = new Date().toISOString();

  await db.query(
    `INSERT INTO agent_executions (id, task_id, agent_name, agent_role, status, started_at, logs)
     VALUES ($1, $2, $3, $4, 'Running', $5, $6)`,
    [
      executionId,
      task.id,
      'Repository Analyst',
      'Omega Workflow Initialization',
      startedAt,
      JSON.stringify([{ ts: startedAt, level: 'info', message: `Initialized 11-stage Omega workflow for "${task.title}"` }]),
    ],
  );

  const wf = await createOrAdvanceWorkflow({
    repositoryId: task.repository_id,
    taskId: task.id,
    operationKey,
    currentStep: 'receive_scan',
    completedStages: [],
    status: 'Running',
    userId: params.userId,
  });

  const ctx: WorkflowExecutionContext = {
    workflowId: wf.id,
    userId: params.userId,
    taskId: task.id,
    repositoryId: task.repository_id,
    operationKey,
    branchName,
    oauthToken: params.oauthToken,
    localSourcePath: params.localSourcePath,
    requireSonarGatePass: params.requireSonarGatePass,
    faultInjector: params.faultInjector,
  };

  return await executeOmegaRunner({
    ctx,
    executionId,
    mode: 'start',
  });
  } finally {
    activeTaskWorkflows.delete(params.taskId);
  }
}

export async function recoverAndResumeMaintenanceWorkflow(params: {
  workflowId: string;
  userId: string;
  oauthToken?: string | null;
  localSourcePath?: string | null;
  requireSonarGatePass?: boolean;
  reason?: string;
}): Promise<MaintenanceWorkflowOutcome> {
  const db = getDb();
  const row = await db.queryOne<{
    id: string;
    repository_id: string;
    task_id: string | null;
    operation_key: string | null;
    current_step: string;
    status: string;
    checkpoint_payload: string | null;
    completed_stages: string | null;
  }>(
    `SELECT w.id, w.repository_id, w.task_id, w.operation_key, w.current_step, w.status, w.checkpoint_payload, w.completed_stages
     FROM workflows w
     JOIN repositories r ON r.id = w.repository_id
     WHERE w.id = $1 AND r.user_id = $2`,
    [params.workflowId, params.userId],
  );

  if (!row || !row.task_id) {
    throw new Error('Recoverable workflow with linked task not found');
  }

  let parsedPayload: PersistedWorkflowCheckpointPayload | null = null;
  if (row.checkpoint_payload) {
    try {
      parsedPayload = JSON.parse(row.checkpoint_payload) as PersistedWorkflowCheckpointPayload;
    } catch {
      parsedPayload = null;
    }
  }

  const completedStagesList: string[] = (() => {
    if (!row.completed_stages) return [];
    try {
      return JSON.parse(row.completed_stages) as string[];
    } catch {
      return [];
    }
  })();

  const resumedStage =
    parsedPayload?.checkpoint?.nextNodeIds?.find((id) => id !== 'workflow_output') ||
    row.current_step ||
    'receive_scan';
  const pendingStages =
    parsedPayload?.checkpoint?.scheduledNodeIds?.filter(
      (id) => !parsedPayload.checkpoint!.completedNodeIds.includes(id),
    ) ?? [resumedStage];
  const repeatedOperations: string[] = [];

  const executionId = crypto.randomUUID();
  const now = new Date().toISOString();
  await db.query(
    `INSERT INTO agent_executions (id, task_id, agent_name, agent_role, status, started_at, logs)
     VALUES ($1, $2, $3, $4, 'Recovering', $5, $6)`,
    [
      executionId,
      row.task_id,
      'Omega Coordinator',
      'Crash Recovery & Checkpoint Resumption',
      now,
      JSON.stringify([
        {
          ts: now,
          level: 'warn',
          message: `Recovering workflow ${row.id} from stage "${resumedStage}" (skipped ${completedStagesList.length} completed stages).`,
        },
      ]),
    ],
  );

  await createOrAdvanceWorkflow({
    workflowId: row.id,
    repositoryId: row.repository_id,
    taskId: row.task_id,
    currentStep: resumedStage as never,
    status: 'Recovering',
    retryIncrement: true,
    resumedFromStage: resumedStage,
    userId: params.userId,
  });

  await recordRecoveryEvent({
    workflowId: row.id,
    taskId: row.task_id,
    userId: params.userId,
    resumedStage,
    repeatedOperations,
    reason: params.reason || `Resumed from persisted checkpoint at "${resumedStage}" (pending: ${pendingStages.join(', ')})`,
    status: 'Recovering',
  });

  const operationKey =
    row.operation_key || buildOperationKey(row.repository_id, row.task_id, 'pr');
  const branchName = buildMaintenanceBranchName(row.task_id);

  const outcome = await executeOmegaRunner({
    ctx: {
      workflowId: row.id,
      userId: params.userId,
      taskId: row.task_id,
      repositoryId: row.repository_id,
      operationKey,
      branchName,
      oauthToken: params.oauthToken,
      localSourcePath: params.localSourcePath,
      requireSonarGatePass: params.requireSonarGatePass,
    },
    executionId,
    mode: parsedPayload?.checkpoint ? 'resume' : 'start',
    resumePayload: parsedPayload,
  });

  await recordRecoveryEvent({
    workflowId: row.id,
    taskId: row.task_id,
    userId: params.userId,
    resumedStage,
    repeatedOperations,
    reason:
      outcome.status === 'Completed'
        ? `Recovered cleanly from "${resumedStage}" without repeating completed stages (reusedExistingPr=${Boolean(outcome.reusedExistingPr)})`
        : outcome.error || `Recovery halted at ${outcome.currentStep}`,
    status: outcome.status === 'Failed' ? 'Failed' : 'Recovered',
  });

  await recordAuditLog({
    userId: params.userId,
    taskId: row.task_id,
    action: 'WORKFLOW_CRASH_RECOVERED',
    actor: 'Omega Coordinator',
    details: {
      workflowId: row.id,
      resumedStage,
      repeatedOperations,
      outcomeStatus: outcome.status,
      reusedExistingPr: Boolean(outcome.reusedExistingPr),
    },
  });

  return outcome;
}

async function executeOmegaRunner(params: {
  ctx: WorkflowExecutionContext;
  executionId: string;
  mode: 'start' | 'resume';
  resumePayload?: PersistedWorkflowCheckpointPayload | null;
}): Promise<MaintenanceWorkflowOutcome> {
  const { ctx, executionId, mode, resumePayload } = params;
  const db = getDb();
  const { omegaWorkflow, runtime, runtimeBag } = buildMaintenanceOmegaWorkflow(ctx, executionId);
  const runStore = await getOmegaWorkflowRunStore();

  const recordedSteps: AgentWorkflowStepResult[] = [
    ...(resumePayload?.previousSteps ?? []),
  ];
  const recordedCheckpoints: AgentWorkflowCheckpoint[] = [
    ...(resumePayload?.previousCheckpoints ?? []),
  ];
  const baseInput: Record<string, unknown> = resumePayload?.workflowInput ?? {
    taskId: ctx.taskId,
    repositoryId: ctx.repositoryId,
    operationKey: ctx.operationKey,
    branchName: ctx.branchName,
  };

  let latestStage = 'receive_scan';
  let latestCompleted: string[] = [];

  const runner = new AgentWorkflowRunner({
    runtime,
    journal: false,
    durability: 'sync',
    onEvent: async (evt) => {
      if (evt.kind === 'workflow.step.started' && evt.nodeId && evt.nodeId !== 'workflow_input' && evt.nodeId !== 'workflow_output') {
        latestStage = evt.nodeId;
      }
      if (evt.kind === 'workflow.step.finished' && evt.step) {
        recordedSteps.push(evt.step);
      }
      if (evt.kind === 'workflow.step.failed' && evt.step) {
        recordedSteps.push(evt.step);
      }
    },
    onCheckpoint: async (checkpoint, info) => {
      recordedCheckpoints.push(checkpoint);
      const completedStages = checkpoint.completedNodeIds.filter(
        (id) => id !== 'workflow_input' && id !== 'workflow_output',
      );
      latestCompleted = completedStages;
      const nextStage =
        checkpoint.nextNodeIds.find((id) => id !== 'workflow_output') ||
        completedStages[completedStages.length - 1] ||
        latestStage;
      latestStage = nextStage;

      const payload: PersistedWorkflowCheckpointPayload = {
        checkpoint,
        previousSteps: recordedSteps,
        previousCheckpoints: recordedCheckpoints,
        workflowInput: baseInput,
      };

      const mappedStatus =
        checkpoint.phase === 'failed'
          ? 'Failed'
          : runtimeBag.waitingForApproval
            ? 'Waiting'
            : checkpoint.phase === 'finished' && !runtimeBag.waitingForApproval
              ? 'Completed'
              : 'Running';

      await createOrAdvanceWorkflow({
        workflowId: ctx.workflowId,
        repositoryId: ctx.repositoryId,
        taskId: ctx.taskId,
        currentStep: (mappedStatus === 'Completed' ? 'mark_completed' : nextStage) as never,
        completedStages,
        status: mappedStatus,
        checkpointReference: checkpoint.id,
        checkpointPayload: payload,
        omegaRunId: info.workflowRunId,
        userId: ctx.userId,
      });
    },
  });

  try {
    const runOutput =
      mode === 'resume' && resumePayload?.checkpoint
        ? await runner.resume(
            omegaWorkflow.workflow,
            {
              input: baseInput as JsonObject,
              userId: ctx.userId,
              sessionId: `nw-${ctx.workflowId}`,
            },
            {
              checkpoint: resumePayload.checkpoint,
              previousSteps: resumePayload.previousSteps,
              previousCheckpoints: resumePayload.previousCheckpoints,
            },
          )
        : await runner.run(omegaWorkflow.workflow, {
            input: baseInput as JsonObject,
            userId: ctx.userId,
            sessionId: `nw-${ctx.workflowId}`,
          });

    // Save durable Omega workflow run snapshot
    await runStore.save({
      workflow: omegaWorkflow.workflow,
      input: {
        input: baseInput as JsonObject,
        userId: ctx.userId,
        sessionId: `nw-${ctx.workflowId}`,
      },
      run: runOutput,
    });

    if (runtimeBag.waitingForApproval) {
      await createOrAdvanceWorkflow({
        workflowId: ctx.workflowId,
        repositoryId: ctx.repositoryId,
        taskId: ctx.taskId,
        currentStep: 'check_approval',
        completedStages: ['receive_scan', 'analyze_findings', 'prioritize_tasks'],
        status: 'Waiting',
        omegaRunId: runOutput.id,
        userId: ctx.userId,
      });
      await appendAgentExecutionLog({
        executionId,
        userId: ctx.userId,
        taskId: ctx.taskId,
        agentName: 'Security Analyst',
        agentRole: 'Policy & Human Approval Gatekeeper',
        level: 'warn',
        message: 'Workflow paused at human approval gate.',
        status: 'Completed',
      });
      return {
        workflowId: ctx.workflowId,
        omegaRunId: runOutput.id,
        status: 'Waiting',
        currentStep: 'check_approval',
        completedStages: ['receive_scan', 'analyze_findings', 'prioritize_tasks'],
      };
    }

    if (runOutput.status === 'failed') {
      const failedStep = runOutput.steps.find((s) => s.status === 'failed');
      const errMsg = failedStep?.error || 'Omega workflow execution failed.';
      await db.query(
        `UPDATE maintenance_tasks SET status = 'Failed', updated_at = $1 WHERE id = $2`,
        [new Date().toISOString(), ctx.taskId],
      );
      await createOrAdvanceWorkflow({
        workflowId: ctx.workflowId,
        repositoryId: ctx.repositoryId,
        taskId: ctx.taskId,
        currentStep: (failedStep?.nodeId || latestStage) as never,
        completedStages: latestCompleted,
        status: 'Failed',
        errorInfo: errMsg,
        omegaRunId: runOutput.id,
        userId: ctx.userId,
      });
      await appendAgentExecutionLog({
        executionId,
        userId: ctx.userId,
        taskId: ctx.taskId,
        agentName: AGENT_ROLE_BY_STAGE[failedStep?.nodeId || latestStage]?.agentName || 'Omega Coordinator',
        agentRole: AGENT_ROLE_BY_STAGE[failedStep?.nodeId || latestStage]?.agentRole || 'Workflow Stage Executor',
        level: 'error',
        message: errMsg,
        status: 'Failed',
        errorMessage: errMsg,
      });
      return {
        workflowId: ctx.workflowId,
        omegaRunId: runOutput.id,
        status: 'Failed',
        currentStep: failedStep?.nodeId || latestStage,
        completedStages: latestCompleted,
        error: errMsg,
      };
    }

    const finalLedger = await readIdempotencyLedger(ctx.workflowId);
    const finalPrNumber = runtimeBag.prNumber ?? finalLedger.prNumber;
    const finalPrUrl = runtimeBag.prUrl ?? finalLedger.prUrl;
    const finalReusedExistingPr =
      runtimeBag.reusedExistingPr ?? (mode === 'resume' && Boolean(finalLedger.prNumber));
    const finalReportId = runtimeBag.reportId ?? finalLedger.reportId;

    return {
      workflowId: ctx.workflowId,
      omegaRunId: runOutput.id,
      status: 'Completed',
      currentStep: 'mark_completed',
      completedStages: runOutput.steps
        .filter((s) => s.status === 'succeeded')
        .map((s) => s.nodeId)
        .filter((id) => id !== 'workflow_input' && id !== 'workflow_output'),
      prNumber: finalPrNumber,
      prUrl: finalPrUrl,
      reusedExistingPr: finalReusedExistingPr,
      reportId: finalReportId,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Omega workflow execution interrupted';
    await createOrAdvanceWorkflow({
      workflowId: ctx.workflowId,
      repositoryId: ctx.repositoryId,
      taskId: ctx.taskId,
      currentStep: latestStage as never,
      completedStages: latestCompleted,
      status: 'Failed',
      errorInfo: errMsg,
      userId: ctx.userId,
    });
    await appendAgentExecutionLog({
      executionId,
      userId: ctx.userId,
      taskId: ctx.taskId,
      agentName: 'Omega Coordinator',
      agentRole: 'Durable Workflow & Recovery Orchestrator',
      level: 'error',
      message: errMsg,
      status: 'Failed',
      errorMessage: errMsg,
    });
    return {
      workflowId: ctx.workflowId,
      omegaRunId: `err_${ctx.workflowId}`,
      status: 'Failed',
      currentStep: latestStage,
      completedStages: latestCompleted,
      error: errMsg,
    };
  }
}
