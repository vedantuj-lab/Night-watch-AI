import crypto from 'node:crypto';
import { getDb } from '../db/index.ts';
import { investigateMaintenanceIssue } from '../integrations/gemini.ts';
import { createOrAdvanceWorkflow } from '../integrations/omega.ts';
import { recordAuditLog } from './auditService.ts';
import { emitNightWatchEvent } from './eventBus.ts';
import { runMaintenanceWorkflow } from './omegaMaintenanceWorkflow.ts';
import { evaluateRiskApprovalPolicy } from './riskPolicy.ts';

export async function investigateTaskWithAgent(params: {
  taskId: string;
  userId: string;
}) {
  const db = getDb();
  const task = await db.queryOne<{
    id: string;
    repository_id: string;
    title: string;
    description: string;
    severity: string;
    risk_level: string;
    status: string;
    full_name: string;
  }>(
    `SELECT t.*, r.full_name
     FROM maintenance_tasks t
     JOIN repositories r ON r.id = t.repository_id
     WHERE t.id = $1 AND r.user_id = $2`,
    [params.taskId, params.userId],
  );

  if (!task) throw new Error('Maintenance task not found');

  const settings = await db.queryOne<{ risk_threshold: string | null }>(
    'SELECT risk_threshold FROM user_settings WHERE user_id = $1',
    [params.userId],
  );

  const execId = crypto.randomUUID();
  const startedAt = new Date().toISOString();
  const logs: Array<{ ts: string; level: string; message: string }> = [
    {
      ts: startedAt,
      level: 'info',
      message: `Starting root-cause investigation for "${task.title}"`,
    },
  ];

  await db.query(
    `UPDATE maintenance_tasks SET status = 'Investigating', assigned_agent = 'Repository Analyst', updated_at = $1 WHERE id = $2`,
    [startedAt, task.id],
  );

  await db.query(
    `INSERT INTO agent_executions (id, task_id, agent_name, agent_role, status, started_at, logs)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      execId,
      task.id,
      'Repository Analyst',
      'Root-Cause & Dependency Analyst',
      'Running',
      startedAt,
      JSON.stringify(logs),
    ],
  );

  emitNightWatchEvent(params.userId, 'agent.log', {
    executionId: execId,
    taskId: task.id,
    agentName: 'Repository Analyst',
    agentRole: 'Root-Cause & Dependency Analyst',
    level: 'info',
    message: logs[0].message,
    ts: startedAt,
  });

  const workflow = await createOrAdvanceWorkflow({
    repositoryId: task.repository_id,
    taskId: task.id,
    currentStep: 'analyze_findings',
    completedStages: ['receive_scan'],
    status: 'Running',
    userId: params.userId,
  });

  const aiRes = await investigateMaintenanceIssue({
    repositoryName: task.full_name,
    title: task.title,
    description: task.description,
    severity: task.severity,
  });

  const completedAt = new Date().toISOString();

  if (!aiRes.configured || !aiRes.result) {
    const errMsg = aiRes.error || 'Gemini AI integration is not configured.';
    logs.push({ ts: completedAt, level: 'error', message: errMsg });

    await db.query(
      `UPDATE agent_executions SET status = 'Failed', completed_at = $1, logs = $2, error_message = $3 WHERE id = $4`,
      [completedAt, JSON.stringify(logs), errMsg, execId],
    );
    await db.query(
      `UPDATE maintenance_tasks SET status = 'Detected', updated_at = $1 WHERE id = $2`,
      [completedAt, task.id],
    );
    await createOrAdvanceWorkflow({
      workflowId: workflow.id,
      repositoryId: task.repository_id,
      taskId: task.id,
      currentStep: 'analyze_findings',
      status: 'Failed',
      errorInfo: errMsg,
      userId: params.userId,
    });

    emitNightWatchEvent(params.userId, 'agent.log', {
      executionId: execId,
      taskId: task.id,
      agentName: 'Repository Analyst',
      level: 'error',
      message: errMsg,
      ts: completedAt,
    });

    throw new Error(errMsg);
  }

  // Policy enforcement: deterministic security/major checks cannot be downgraded by AI model suggestion
  const policy = evaluateRiskApprovalPolicy({
    title: task.title,
    description: task.description,
    severity: task.severity,
    declaredRiskLevel: aiRes.result.recommendedRiskLevel,
    userRiskThreshold: settings?.risk_threshold,
    humanApproved: false,
  });

  const proposal = `${aiRes.result.rootCause}\n\nProposed Fix: ${
    aiRes.result.proposedResolution
  }\n\nValidation Plan:\n- ${aiRes.result.validationPlan.join('\n- ')}`;

  const logMsg = `Investigation completed. Effective risk: ${policy.effectiveRiskLevel} (AI suggested ${aiRes.result.recommendedRiskLevel}). ${policy.reasons.join(' ')}`;
  logs.push({ ts: completedAt, level: 'info', message: logMsg });

  await db.query(
    `UPDATE agent_executions SET status = 'Completed', completed_at = $1, logs = $2 WHERE id = $3`,
    [completedAt, JSON.stringify(logs), execId],
  );
  await db.query(
    `UPDATE maintenance_tasks
     SET status = 'Waiting for approval', risk_level = $1, proposed_resolution = $2, policy_decision = $3, assigned_agent = 'Security Analyst', updated_at = $4
     WHERE id = $5`,
    [policy.effectiveRiskLevel, proposal, JSON.stringify(policy), completedAt, task.id],
  );
  await createOrAdvanceWorkflow({
    workflowId: workflow.id,
    repositoryId: task.repository_id,
    taskId: task.id,
    currentStep: 'check_approval',
    completedStages: ['receive_scan', 'analyze_findings', 'prioritize_tasks'],
    status: 'Waiting',
    userId: params.userId,
  });

  emitNightWatchEvent(params.userId, 'agent.log', {
    executionId: execId,
    taskId: task.id,
    agentName: 'Security Analyst',
    level: 'info',
    message: logMsg,
    ts: completedAt,
  });

  emitNightWatchEvent(params.userId, 'task.updated', {
    taskId: task.id,
    repositoryId: task.repository_id,
    status: 'Waiting for approval',
    riskLevel: policy.effectiveRiskLevel,
  });

  await recordAuditLog({
    userId: params.userId,
    taskId: task.id,
    action: 'TASK_INVESTIGATED',
    actor: 'Repository Analyst',
    details: {
      modelRecommendedRisk: aiRes.result.recommendedRiskLevel,
      effectiveRiskLevel: policy.effectiveRiskLevel,
      requiresHumanApproval: policy.requiresHumanApproval,
      workflowId: workflow.id,
    },
  });

  return {
    taskId: task.id,
    investigation: aiRes.result,
    policy,
    workflowId: workflow.id,
  };
}

export async function executeTaskWithTirion(params: {
  taskId: string;
  userId: string;
  oauthToken?: string | null;
  localSourcePath?: string | null;
  requireSonarGatePass?: boolean;
}) {
  const outcome = await runMaintenanceWorkflow({
    userId: params.userId,
    taskId: params.taskId,
    oauthToken: params.oauthToken,
    localSourcePath: params.localSourcePath,
    requireSonarGatePass: params.requireSonarGatePass,
  });

  if (outcome.status === 'Failed') {
    throw new Error(outcome.error || `Workflow failed at stage ${outcome.currentStep}`);
  }

  return outcome;
}
