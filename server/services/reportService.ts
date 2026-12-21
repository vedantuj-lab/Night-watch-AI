import crypto from 'node:crypto';
import { getDb } from '../db/index.ts';
import { recordAuditLog } from './auditService.ts';
import { createUserNotification } from './notificationService.ts';

export interface MorningReportPayload {
  reportDate: string;
  generatedAt: string;
  repositoriesScanned: number;
  issuesDetected: number;
  vulnerabilitiesDiscovered: number;
  dependenciesUpdated: number;
  repairsCompleted: number;
  testsPassed: number;
  testsFailed: number;
  sonarqubeResults: Array<{
    repository: string;
    status: string;
    message: string;
  }>;
  pullRequestsCreated: number;
  failedJobs: number;
  recoveredJobs: number;
  tasksRequiringAttention: Array<{
    id: string;
    repository: string;
    title: string;
    severity: string;
    status: string;
  }>;
}

export async function generateMorningReport(userId: string): Promise<{
  id: string;
  reportDate: string;
  reportData: MorningReportPayload;
  createdAt: string;
}> {
  const db = getDb();
  const now = new Date();
  const reportDate = now.toISOString().slice(0, 10);

  const reposRes = await db.query<{
    id: string;
    full_name: string;
    last_scan_at: string | null;
  }>('SELECT id, full_name, last_scan_at FROM repositories WHERE user_id = $1', [userId]);

  const scansRes = await db.query<{
    repository_id: string;
    scan_status: string;
    results: string;
  }>(
    `SELECT rs.repository_id, rs.scan_status, rs.results
     FROM repository_scans rs
     JOIN repositories r ON r.id = rs.repository_id
     WHERE r.user_id = $1
     ORDER BY rs.started_at DESC`,
    [userId],
  );

  const vulnsRow = await db.queryOne<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt
     FROM security_findings sf
     JOIN repositories r ON r.id = sf.repository_id
     WHERE r.user_id = $1 AND sf.status = 'open'`,
    [userId],
  );

  const tasksRes = await db.query<{
    id: string;
    title: string;
    severity: string;
    status: string;
    full_name: string;
  }>(
    `SELECT t.id, t.title, t.severity, t.status, r.full_name
     FROM maintenance_tasks t
     JOIN repositories r ON r.id = t.repository_id
     WHERE r.user_id = $1`,
    [userId],
  );

  const prsRes = await db.query<{
    tests_status: string;
    status: string;
  }>(
    `SELECT p.tests_status, p.status
     FROM pull_requests p
     JOIN repositories r ON r.id = p.repository_id
     WHERE r.user_id = $1`,
    [userId],
  );

  const execsRes = await db.query<{ status: string }>(
    `SELECT ae.status
     FROM agent_executions ae
     JOIN maintenance_tasks t ON t.id = ae.task_id
     JOIN repositories r ON r.id = t.repository_id
     WHERE r.user_id = $1`,
    [userId],
  );

  const workflowsRes = await db.query<{ status: string; retry_count: number }>(
    `SELECT w.status, w.retry_count
     FROM workflows w
     JOIN repositories r ON r.id = w.repository_id
     WHERE r.user_id = $1`,
    [userId],
  );

  const recoveryRes = await db.queryOne<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt
     FROM recovery_events re
     JOIN workflows w ON w.id = re.workflow_id
     JOIN repositories r ON r.id = w.repository_id
     WHERE r.user_id = $1 AND re.status = 'Recovered'`,
    [userId],
  );

  const sonarAnalysesRes = await db.query<{
    repository_id: string;
    analysis_status: string;
    quality_gate_status: string | null;
    message: string | null;
  }>(
    `SELECT sa.repository_id, sa.analysis_status, sa.quality_gate_status, sa.message
     FROM sonarqube_analyses sa
     JOIN repositories r ON r.id = sa.repository_id
     WHERE r.user_id = $1
     ORDER BY sa.submitted_at DESC`,
    [userId],
  );

  const latestSonarByRepo = new Map<string, { repository: string; status: string; message: string }>();
  for (const r of reposRes.rows) {
    const analysis = sonarAnalysesRes.rows.find((s) => s.repository_id === r.id);
    if (analysis) {
      latestSonarByRepo.set(r.id, {
        repository: r.full_name,
        status: analysis.quality_gate_status || analysis.analysis_status,
        message: analysis.message || analysis.analysis_status,
      });
      continue;
    }
    const scan = scansRes.rows.find((s) => s.repository_id === r.id && s.scan_status === 'completed');
    if (scan) {
      try {
        const parsed = JSON.parse(scan.results) as {
          sonarqube?: { status?: string; message?: string };
        };
        latestSonarByRepo.set(r.id, {
          repository: r.full_name,
          status: parsed.sonarqube?.status || 'not_configured',
          message: parsed.sonarqube?.message || 'Not evaluated',
        });
      } catch {
        // ignore malformed scan json
      }
    }
  }

  const tasks = tasksRes.rows;
  const repairsCompleted = tasks.filter((t) => t.status === 'Completed').length;
  const dependenciesUpdated = tasks.filter(
    (t) => t.status === 'Completed' && t.title.toLowerCase().includes('update'),
  ).length;
  const tasksRequiringAttention = tasks
    .filter((t) => t.status === 'Waiting for approval' || t.status === 'Failed' || t.severity === 'critical')
    .map((t) => ({
      id: t.id,
      repository: t.full_name,
      title: t.title,
      severity: t.severity,
      status: t.status,
    }));

  const recoveredFromEvents = Number(recoveryRes?.cnt ?? 0);
  const recoveredFromWorkflows = workflowsRes.rows.filter(
    (w) => w.retry_count > 0 && w.status === 'Completed',
  ).length;

  const payload: MorningReportPayload = {
    reportDate,
    generatedAt: now.toISOString(),
    repositoriesScanned: reposRes.rows.filter((r) => Boolean(r.last_scan_at)).length,
    issuesDetected: tasks.length,
    vulnerabilitiesDiscovered: Number(vulnsRow?.cnt ?? 0),
    dependenciesUpdated,
    repairsCompleted,
    testsPassed: prsRes.rows.filter((p) => p.tests_status === 'passed').length,
    testsFailed: prsRes.rows.filter((p) => p.tests_status === 'failed').length,
    sonarqubeResults: Array.from(latestSonarByRepo.values()),
    pullRequestsCreated: prsRes.rows.length,
    failedJobs: execsRes.rows.filter((e) => e.status === 'Failed').length,
    recoveredJobs: Math.max(recoveredFromEvents, recoveredFromWorkflows),
    tasksRequiringAttention,
  };

  const id = crypto.randomUUID();
  const createdAt = now.toISOString();
  await db.query(
    'INSERT INTO morning_reports (id, user_id, report_date, report_data, created_at) VALUES ($1, $2, $3, $4, $5)',
    [id, userId, reportDate, JSON.stringify(payload), createdAt],
  );

  await recordAuditLog({
    userId,
    action: 'MORNING_REPORT_GENERATED',
    actor: 'Reporting Engine',
    details: { reportId: id, reportDate, repositoriesScanned: payload.repositoriesScanned },
  });

  await createUserNotification({
    userId,
    category: 'morning_report',
    severity: 'info',
    title: `NightWatch Morning Report ready (${reportDate})`,
    message: `Scanned ${payload.repositoriesScanned} repo(s), completed ${payload.repairsCompleted} repair(s), opened ${payload.pullRequestsCreated} PR(s).`,
  });

  return { id, reportDate, reportData: payload, createdAt };
}

export function formatMorningReportMarkdown(report: {
  reportDate: string;
  reportData: MorningReportPayload;
}): string {
  const d = report.reportData;
  const attentionLines =
    d.tasksRequiringAttention.length === 0
      ? '- None'
      : d.tasksRequiringAttention
          .map((t) => `- [${t.severity.toUpperCase()}] ${t.repository}: ${t.title} (${t.status})`)
          .join('\n');

  const sonarLines =
    d.sonarqubeResults.length === 0
      ? '- No repository scans evaluated'
      : d.sonarqubeResults.map((s) => `- ${s.repository}: ${s.status} (${s.message})`).join('\n');

  return `# NightWatch AI Morning Report (${report.reportDate})

Generated: ${d.generatedAt}

## Summary Metrics
- Repositories Scanned: ${d.repositoriesScanned}
- Issues Detected: ${d.issuesDetected}
- Open Vulnerabilities: ${d.vulnerabilitiesDiscovered}
- Dependencies Updated: ${d.dependenciesUpdated}
- Repairs Completed: ${d.repairsCompleted}
- Pull Requests Created: ${d.pullRequestsCreated}
- Tests Passed / Failed: ${d.testsPassed} / ${d.testsFailed}
- Failed Jobs / Recovered Jobs: ${d.failedJobs} / ${d.recoveredJobs}

## SonarQube Quality Results
${sonarLines}

## Tasks Requiring Human Attention
${attentionLines}
`;
}
