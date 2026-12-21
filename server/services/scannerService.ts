import crypto from 'node:crypto';
import { getDb } from '../db/index.ts';
import {
  fetchGitHubBuildStatus,
  fetchGitHubDependabotAlerts,
  fetchGitHubRepoDetails,
  readRepositoryPackageAndLockfiles,
  validateOwnerRepo,
} from '../integrations/github.ts';
import { createOrAdvanceWorkflow } from '../integrations/omega.ts';
import {
  checkNpmOutdatedDependencies,
  parsePackageJsonDependencies,
  parseRequirementsTxtDependencies,
  queryOsvVulnerabilities,
} from '../integrations/osv.ts';
import {
  type SonarQubeResult,
  fetchSonarQubeProjectStatus,
  runSonarQubeAnalysis,
} from '../integrations/sonarqube.ts';
import { recordAuditLog } from './auditService.ts';
import { decryptSecret } from './authService.ts';
import { emitNightWatchEvent } from './eventBus.ts';
import { createUserNotification } from './notificationService.ts';
import {
  type WorkspaceMetadata,
  buildOperationKey,
  ensureRepositoryClone,
} from './gitWorkspace.ts';
import { calculateRepositoryHealthScore } from './healthScore.ts';
import {
  type CommandExecutionLog,
  type NpmWorkspaceScanResult,
  runNpmWorkspaceScan,
} from './npmScanner.ts';
import { classifyMaintenanceRisk } from './riskPolicy.ts';

export async function resolveUserIntegrations(userId: string) {
  const db = getDb();
  const settings = await db.queryOne<{
    github_token_encrypted: string | null;
    sonarqube_url: string | null;
    sonarqube_token_encrypted: string | null;
    sonarqube_project_key: string | null;
  }>(
    'SELECT github_token_encrypted, sonarqube_url, sonarqube_token_encrypted, sonarqube_project_key FROM user_settings WHERE user_id = $1',
    [userId],
  );

  const githubToken =
    decryptSecret(settings?.github_token_encrypted) ||
    process.env['GITHUB_TOKEN']?.trim() ||
    null;
  const sonarqubeUrl = settings?.sonarqube_url || process.env['SONARQUBE_URL']?.trim() || null;
  const sonarqubeToken =
    decryptSecret(settings?.sonarqube_token_encrypted) ||
    process.env['SONARQUBE_TOKEN']?.trim() ||
    null;

  return {
    githubToken,
    sonarqubeUrl,
    sonarqubeToken,
    defaultSonarProjectKey: settings?.sonarqube_project_key || null,
  };
}

const activeRepositoryScans = new Set<string>();

export async function runRepositoryScan(params: {
  repositoryId: string;
  userId: string;
  oauthToken?: string | null;
  localSourcePath?: string | null;
  skipVerificationCommands?: boolean;
}) {
  if (activeRepositoryScans.has(params.repositoryId)) {
    throw new Error('A scan is already running for this repository.');
  }
  activeRepositoryScans.add(params.repositoryId);
  try {
  const db = getDb();
  const repo = await db.queryOne<{
    id: string;
    user_id: string;
    full_name: string;
    default_branch: string;
    language: string | null;
    sonarqube_project_key: string | null;
    local_workspace_path: string | null;
    health_score: number | null;
    health_breakdown_json: string | null;
  }>('SELECT * FROM repositories WHERE id = $1 AND user_id = $2', [
    params.repositoryId,
    params.userId,
  ]);

  if (!repo) {
    throw new Error('Repository not found');
  }

  const startedAt = new Date().toISOString();
  const scanId = crypto.randomUUID();
  const { owner, repo: repoName } = validateOwnerRepo(repo.full_name);
  const integrations = await resolveUserIntegrations(params.userId);
  const githubToken = params.oauthToken || integrations.githubToken;
  const sourcePath = params.localSourcePath || repo.local_workspace_path;

  const executionLogs: CommandExecutionLog[] = [];
  const pushLog = (entry: CommandExecutionLog) => {
    executionLogs.push(entry);
    emitNightWatchEvent(params.userId, 'scan.progress', {
      scanId,
      repositoryId: repo.id,
      stage: entry.command,
      level: entry.level,
      message: entry.message,
    });
  };

  const workflow = await createOrAdvanceWorkflow({
    repositoryId: repo.id,
    currentStep: 'receive_scan',
    completedStages: [],
    status: 'Running',
    userId: params.userId,
  });

  await db.query(
    'INSERT INTO repository_scans (id, repository_id, scan_status, started_at, results, execution_logs) VALUES ($1, $2, $3, $4, $5, $6)',
    [scanId, repo.id, 'running', startedAt, JSON.stringify({ workflowId: workflow.id }), '[]'],
  );

  emitNightWatchEvent(params.userId, 'scan.progress', {
    scanId,
    repositoryId: repo.id,
    stage: 'receive_scan',
    level: 'info',
    message: `Starting scan for ${repo.full_name}`,
  });

  try {
    let branch = repo.default_branch;
    let language = repo.language;
    let buildStatus: 'passing' | 'failing' | 'unknown' = 'unknown';
    let dependabotAlerts: Awaited<ReturnType<typeof fetchGitHubDependabotAlerts>> = [];

    if (sourcePath) {
      // Optionally enrich from GitHub if remote matches; ignore network failure on local bare fixtures
      try {
        const details = await fetchGitHubRepoDetails(owner, repoName, githubToken);
        branch = details.defaultBranch || branch;
        language = details.language || language;
        dependabotAlerts = await fetchGitHubDependabotAlerts(owner, repoName, githubToken);
        buildStatus = await fetchGitHubBuildStatus(owner, repoName, branch, githubToken);
      } catch {
        // Local git source path active without remote GitHub mirror
      }
    } else {
      const details = await fetchGitHubRepoDetails(owner, repoName, githubToken);
      branch = details.defaultBranch || branch;
      language = details.language || language;
      const [ghBuildStatus, ghAlerts] = await Promise.all([
        fetchGitHubBuildStatus(owner, repoName, branch, githubToken),
        fetchGitHubDependabotAlerts(owner, repoName, githubToken),
      ]);
      buildStatus = ghBuildStatus;
      dependabotAlerts = ghAlerts;
    }

    let workspaceMeta: WorkspaceMetadata | null = null;
    if (sourcePath || githubToken) {
      try {
        workspaceMeta = await ensureRepositoryClone({
          userId: params.userId,
          repositoryId: repo.id,
          fullName: repo.full_name,
          defaultBranch: branch,
          token: githubToken,
          localSourcePath: sourcePath,
        });
        if (sourcePath) {
          await db.query('UPDATE repositories SET local_workspace_path = $1 WHERE id = $2', [
            sourcePath,
            repo.id,
          ]);
        }
        pushLog({
          ts: new Date().toISOString(),
          command: 'git clone/fetch',
          level: 'info',
          exitCode: 0,
          durationMs: 0,
          message: `Synced workspace mirror at commit ${workspaceMeta.commitSha ?? 'unknown'} (${workspaceMeta.packageManager})`,
        });
      } catch (cloneErr) {
        pushLog({
          ts: new Date().toISOString(),
          command: 'git clone/fetch',
          level: 'warn',
          exitCode: 1,
          durationMs: 0,
          message: `Workspace clone skipped (${cloneErr instanceof Error ? cloneErr.message : 'unavailable'}); falling back to GitHub REST API inspection.`,
        });
      }
    }

    let pkgJsonRaw = workspaceMeta?.packageJsonRaw ?? null;
    let reqTxtRaw: string | null = null;
    let lockfileName = workspaceMeta?.lockfileName ?? null;
    let packageManager = workspaceMeta?.packageManager ?? 'unknown';

    if (!pkgJsonRaw && !sourcePath) {
      const files = await readRepositoryPackageAndLockfiles({
        owner,
        repo: repoName,
        ref: branch,
        token: githubToken,
      });
      pkgJsonRaw = files.packageJson;
      reqTxtRaw = files.requirementsTxt;
      lockfileName = files.lockfileName;
      if (lockfileName === 'yarn.lock') packageManager = 'yarn';
      else if (lockfileName === 'pnpm-lock.yaml') packageManager = 'pnpm';
      else if (pkgJsonRaw) packageManager = 'npm';
    }

    let npmScanResult: NpmWorkspaceScanResult | null = null;
    if (workspaceMeta) {
      npmScanResult = await runNpmWorkspaceScan({
        cwd: workspaceMeta.repoDir,
        runTestsAndBuild: !params.skipVerificationCommands,
        onLog: pushLog,
      });
      packageManager = npmScanResult.packageManager;
      lockfileName = npmScanResult.lockfileName ?? lockfileName;
      if (npmScanResult.build?.status === 'passed') {
        buildStatus = 'passing';
      } else if (npmScanResult.build?.status === 'failed' || npmScanResult.build?.status === 'timed_out') {
        buildStatus = 'failing';
      }
    }

    await createOrAdvanceWorkflow({
      workflowId: workflow.id,
      repositoryId: repo.id,
      currentStep: 'analyze_findings',
      completedStages: ['receive_scan'],
      status: 'Running',
      userId: params.userId,
    });

    const parsedDeps = [
      ...(pkgJsonRaw ? parsePackageJsonDependencies(pkgJsonRaw) : []),
      ...(reqTxtRaw ? parseRequirementsTxtDependencies(reqTxtRaw) : []),
    ];

    const [osvRes, registryOutdated] = await Promise.all([
      queryOsvVulnerabilities(parsedDeps),
      npmScanResult && npmScanResult.outdated.length > 0
        ? Promise.resolve([])
        : checkNpmOutdatedDependencies(parsedDeps),
    ]);

    const sonarProjectKey = repo.sonarqube_project_key || integrations.defaultSonarProjectKey;
    let sonarResult: SonarQubeResult;
    if (integrations.sonarqubeUrl && integrations.sonarqubeToken && sonarProjectKey && workspaceMeta) {
      sonarResult = await runSonarQubeAnalysis({
        workspaceDir: workspaceMeta.repoDir,
        baseUrl: integrations.sonarqubeUrl,
        token: integrations.sonarqubeToken,
        projectKey: sonarProjectKey,
        branchName: branch,
        onStatusChange: (status, ceTaskId) => {
          emitNightWatchEvent(params.userId, 'sonarqube.status', {
            repositoryId: repo.id,
            projectKey: sonarProjectKey,
            analysisStatus: status,
            ceTaskId: ceTaskId ?? null,
          });
        },
      });
      if (sonarResult.analysisStatus === 'Analysis unavailable' && sonarResult.status === 'error') {
        const directGate = await fetchSonarQubeProjectStatus({
          baseUrl: integrations.sonarqubeUrl,
          token: integrations.sonarqubeToken,
          projectKey: sonarProjectKey,
          branch,
        });
        if (
          directGate.status === 'OK' ||
          directGate.status === 'WARN' ||
          directGate.status === 'ERROR'
        ) {
          sonarResult = directGate;
        }
      }
    } else {
      sonarResult = await fetchSonarQubeProjectStatus({
        baseUrl: integrations.sonarqubeUrl,
        token: integrations.sonarqubeToken,
        projectKey: sonarProjectKey,
        branch,
      });
    }

    if (sonarResult.configured) {
      const sonarId = crypto.randomUUID();
      const sonarTs = new Date().toISOString();
      await db.query(
        `INSERT INTO sonarqube_analyses
         (id, repository_id, project_key, ce_task_id, analysis_status, quality_gate_status, findings_json, metrics_json, message, submitted_at, completed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          sonarId,
          repo.id,
          sonarProjectKey || 'unconfigured',
          sonarResult.ceTaskId,
          sonarResult.analysisStatus,
          sonarResult.status,
          JSON.stringify(sonarResult.issues),
          JSON.stringify({
            bugs: sonarResult.bugs,
            vulnerabilities: sonarResult.vulnerabilities,
            codeSmells: sonarResult.codeSmells,
            coverage: sonarResult.coverage,
            duplicatedLinesDensity: sonarResult.duplicatedLinesDensity,
          }),
          sonarResult.message,
          sonarTs,
          sonarTs,
        ],
      );
      emitNightWatchEvent(params.userId, 'sonarqube.status', {
        repositoryId: repo.id,
        projectKey: sonarProjectKey || 'unconfigured',
        analysisStatus: sonarResult.analysisStatus,
        qualityGateStatus: sonarResult.status,
        ceTaskId: sonarResult.ceTaskId,
      });
    }

    const npmAuditFindings = npmScanResult?.auditFindings ?? [];
    const combinedFindings = [...dependabotAlerts, ...npmAuditFindings, ...osvRes.findings];
    const seenKeys = new Set<string>();
    const uniqueFindings = combinedFindings.filter((f) => {
      const key = `${f.packageName}:${f.advisoryId}`;
      if (seenKeys.has(key)) return false;
      seenKeys.add(key);
      return true;
    });

    const outdatedFromNpm = (npmScanResult?.outdated ?? []).map((o) => ({
      name: o.name,
      currentVersion: o.currentVersion,
      latestVersion: o.latestVersion,
      isOutdated: o.isOutdated,
    }));
    const outdatedPackages =
      outdatedFromNpm.length > 0
        ? outdatedFromNpm.filter((d) => d.isOutdated)
        : registryOutdated.filter((d) => d.isOutdated);

    const nowIso = new Date().toISOString();

    // Sync open security findings for this repository
    await db.query("DELETE FROM security_findings WHERE repository_id = $1 AND status = 'open'", [
      repo.id,
    ]);

    for (const f of uniqueFindings) {
      await db.query(
        `INSERT INTO security_findings
         (id, repository_id, package_name, severity, advisory_id, title, installed_version, recommended_version, status, detected_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          crypto.randomUUID(),
          repo.id,
          f.packageName,
          f.severity,
          f.advisoryId,
          f.title,
          f.installedVersion,
          f.recommendedVersion,
          'open',
          nowIso,
        ],
      );
    }

    await createOrAdvanceWorkflow({
      workflowId: workflow.id,
      repositoryId: repo.id,
      currentStep: 'prioritize_tasks',
      completedStages: ['receive_scan', 'analyze_findings'],
      status: 'Running',
      userId: params.userId,
    });

    // Create maintenance tasks for newly discovered critical/high vulnerabilities or outdated dependencies
    const existingTasks = await db.query<{ title: string; status: string }>(
      "SELECT title, status FROM maintenance_tasks WHERE repository_id = $1 AND status NOT IN ('Completed', 'Cancelled')",
      [repo.id],
    );
    const openTitles = new Set(existingTasks.rows.map((t) => t.title));

    let createdTaskCount = 0;
    for (const vuln of uniqueFindings.filter((v) => v.severity === 'critical' || v.severity === 'high')) {
      const taskTitle = `Remediate ${vuln.advisoryId} in ${vuln.packageName}`;
      if (!openTitles.has(taskTitle)) {
        openTitles.add(taskTitle);
        createdTaskCount += 1;
        const taskId = crypto.randomUUID();
        const description = `${vuln.title}. Installed version: ${vuln.installedVersion}.${
          vuln.recommendedVersion ? ` Recommended patched version: ${vuln.recommendedVersion}.` : ''
        }`;
        const riskLevel = classifyMaintenanceRisk({
          title: taskTitle,
          description,
          severity: vuln.severity,
        });
        const operationKey = buildOperationKey(repo.id, taskId, 'pr');
        await db.query(
          `INSERT INTO maintenance_tasks
           (id, repository_id, title, description, severity, risk_level, status, assigned_agent, proposed_resolution, operation_key, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            taskId,
            repo.id,
            taskTitle,
            description,
            vuln.severity,
            riskLevel,
            'Detected',
            'Repository Analyst',
            vuln.recommendedVersion
              ? `Upgrade ${vuln.packageName} to ${vuln.recommendedVersion} and run regression suite.`
              : `Inspect ${vuln.packageName} usage against ${vuln.advisoryId} advisory.`,
            operationKey,
            nowIso,
            nowIso,
          ],
        );
        emitNightWatchEvent(params.userId, 'task.updated', {
          taskId,
          repositoryId: repo.id,
          status: 'Detected',
          riskLevel,
          title: taskTitle,
        });
      }
    }

    if (outdatedPackages.length > 0) {
      const summaryTitle = `Update ${outdatedPackages.length} outdated package(s) on ${branch}`;
      if (!openTitles.has(summaryTitle)) {
        createdTaskCount += 1;
        const taskId = crypto.randomUUID();
        const description = outdatedPackages
          .slice(0, 8)
          .map((p) => `${p.name}: ${p.currentVersion} -> ${p.latestVersion}`)
          .join('; ');
        const riskLevel = classifyMaintenanceRisk({
          title: summaryTitle,
          description,
          severity: 'low',
        });
        const operationKey = buildOperationKey(repo.id, taskId, 'pr');
        await db.query(
          `INSERT INTO maintenance_tasks
           (id, repository_id, title, description, severity, risk_level, status, assigned_agent, proposed_resolution, operation_key, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            taskId,
            repo.id,
            summaryTitle,
            description,
            'low',
            riskLevel,
            'Detected',
            'Repository Analyst',
            'Stage incremental dependency upgrades and verify build + test suite before PR creation.',
            operationKey,
            nowIso,
            nowIso,
          ],
        );
        emitNightWatchEvent(params.userId, 'task.updated', {
          taskId,
          repositoryId: repo.id,
          status: 'Detected',
          riskLevel,
          title: summaryTitle,
        });
      }
    }

    const unresolvedTasksRow = await db.queryOne<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM maintenance_tasks WHERE repository_id = $1 AND status NOT IN ('Completed', 'Cancelled')",
      [repo.id],
    );
    const unresolvedCount = Number(unresolvedTasksRow?.cnt ?? 0);

    const vulnCounts = {
      critical: uniqueFindings.filter((f) => f.severity === 'critical').length,
      high: uniqueFindings.filter((f) => f.severity === 'high').length,
      medium: uniqueFindings.filter((f) => f.severity === 'medium').length,
      low: uniqueFindings.filter((f) => f.severity === 'low').length,
    };

    let previousComponents: Record<string, number | null> | null = null;
    if (repo.health_breakdown_json) {
      try {
        const parsedPrev = JSON.parse(repo.health_breakdown_json) as {
          components?: Array<{ key: string; score: number | null }>;
        };
        if (parsedPrev.components) {
          previousComponents = Object.fromEntries(
            parsedPrev.components.map((c) => [c.key, c.score]),
          );
        }
      } catch {
        previousComponents = null;
      }
    }

    const testsPassed =
      npmScanResult?.tests?.status === 'passed'
        ? 1
        : npmScanResult?.tests?.status === 'failed'
          ? 0
          : null;
    const testsFailed = npmScanResult?.tests?.status === 'failed' ? 1 : testsPassed === 1 ? 0 : null;

    const healthReport = calculateRepositoryHealthScore({
      hasCompletedScan: true,
      totalDependencies: parsedDeps.length,
      outdatedDependencies: outdatedPackages.length,
      openVulnerabilities: vulnCounts,
      buildStatus,
      testsPassed,
      testsFailed,
      sonarqubeQualityGate:
        sonarResult.status === 'OK' ||
        sonarResult.status === 'WARN' ||
        sonarResult.status === 'ERROR'
          ? sonarResult.status
          : 'not_configured',
      unresolvedMaintenanceTasks: unresolvedCount,
      previousScore: repo.health_score,
      previousComponents,
    });

    const scanResults = {
      branch,
      language,
      packageManager,
      lockfileName,
      commitSha: workspaceMeta?.commitSha ?? null,
      totalDependencies: parsedDeps.length,
      outdatedCount: outdatedPackages.length,
      outdatedPackages: outdatedPackages.slice(0, 20),
      vulnerabilitiesFound: uniqueFindings.length,
      vulnCounts,
      buildStatus,
      npmChecks: npmScanResult
        ? {
            supported: npmScanResult.supported,
            hasPackageJson: npmScanResult.hasPackageJson,
            hasLockfile: npmScanResult.hasLockfile,
            tests: npmScanResult.tests,
            build: npmScanResult.build,
            outdatedError: npmScanResult.outdatedError,
            auditError: npmScanResult.auditError,
          }
        : null,
      sonarqube: sonarResult,
      osvError: osvRes.error ?? null,
      createdTaskCount,
      healthReport,
    };

    await db.query(
      `UPDATE repository_scans
       SET scan_status = $1, completed_at = $2, results = $3, execution_logs = $4, package_manager = $5, commit_sha = $6
       WHERE id = $7`,
      [
        'completed',
        nowIso,
        JSON.stringify(scanResults),
        JSON.stringify(executionLogs),
        packageManager,
        workspaceMeta?.commitSha ?? null,
        scanId,
      ],
    );

    await db.query(
      `UPDATE repositories
       SET default_branch = $1, language = $2, last_scan_at = $3, health_score = $4, health_breakdown_json = $5, status = $6
       WHERE id = $7`,
      [
        branch,
        language,
        nowIso,
        healthReport.overallScore,
        JSON.stringify(healthReport),
        'scanned',
        repo.id,
      ],
    );

    await createOrAdvanceWorkflow({
      workflowId: workflow.id,
      repositoryId: repo.id,
      currentStep: 'mark_completed',
      completedStages: ['receive_scan', 'analyze_findings', 'prioritize_tasks', 'mark_completed'],
      status: 'Completed',
      userId: params.userId,
    });

    if (vulnCounts.critical > 0) {
      await createUserNotification({
        userId: params.userId,
        category: 'critical_vulnerability',
        severity: 'critical',
        title: `${vulnCounts.critical} critical vulnerability detected in ${repo.full_name}`,
        message: `Repository scan discovered ${vulnCounts.critical} critical and ${vulnCounts.high} high severity advisories.`,
      });
    }

    await recordAuditLog({
      userId: params.userId,
      action: 'REPOSITORY_SCAN_COMPLETED',
      actor: 'Repository Analyst',
      details: {
        repository: repo.full_name,
        packageManager,
        commitSha: workspaceMeta?.commitSha ?? null,
        dependenciesScanned: parsedDeps.length,
        vulnerabilitiesDetected: uniqueFindings.length,
        healthScore: healthReport.overallScore,
      },
    });

    emitNightWatchEvent(params.userId, 'scan.progress', {
      scanId,
      repositoryId: repo.id,
      stage: 'mark_completed',
      level: 'info',
      message: `Scan completed (health score ${healthReport.overallScore})`,
      healthScore: healthReport.overallScore,
    });

    return {
      scanId,
      results: scanResults,
      executionLogs,
      healthReport,
    };
  } catch (err) {
    const failedAt = new Date().toISOString();
    const message = err instanceof Error ? err.message : 'Scan failed';

    await db.query(
      `UPDATE repository_scans SET scan_status = $1, completed_at = $2, results = $3, execution_logs = $4 WHERE id = $5`,
      ['failed', failedAt, JSON.stringify({ error: message }), JSON.stringify(executionLogs), scanId],
    );

    await createOrAdvanceWorkflow({
      workflowId: workflow.id,
      repositoryId: repo.id,
      currentStep: 'receive_scan',
      status: 'Failed',
      errorInfo: message,
      userId: params.userId,
    });

    await recordAuditLog({
      userId: params.userId,
      action: 'REPOSITORY_SCAN_FAILED',
      actor: 'Repository Analyst',
      details: { repository: repo.full_name, error: message },
    });

    throw err;
  }
  } finally {
    activeRepositoryScans.delete(params.repositoryId);
  }
}
