import fs from 'node:fs/promises';
import path from 'node:path';
import { URL } from 'node:url';
import { scan as runSonarScanner } from '@sonar/scan';

export type SonarAnalysisLifecycleStatus =
  | 'Analysis submitted'
  | 'Analysis running'
  | 'Analysis completed'
  | 'Quality gate passed'
  | 'Quality gate failed'
  | 'Analysis unavailable';

export interface SonarIssueSummary {
  key: string;
  severity: string;
  type: string;
  message: string;
  component: string;
  line: number | null;
}

export interface SonarQubeResult {
  configured: boolean;
  status: 'OK' | 'WARN' | 'ERROR' | 'not_configured' | 'error';
  analysisStatus: SonarAnalysisLifecycleStatus;
  projectKey: string | null;
  ceTaskId: string | null;
  bugs: number | null;
  vulnerabilities: number | null;
  codeSmells: number | null;
  coverage: number | null;
  duplicatedLinesDensity: number | null;
  issues: SonarIssueSummary[];
  message: string;
}

function isBlockedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '0.0.0.0' ||
    lower === '::1' ||
    lower === '::' ||
    lower === '169.254.169.254' ||
    lower === 'metadata.google.internal' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  if (/^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(lower)) {
    return true;
  }
  if (/^(fc[0-9a-f]{2}:|fd[0-9a-f]{2}:|fe80:|::ffff:)/i.test(lower)) {
    return true;
  }
  return false;
}

export function validateSonarQubeUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('SonarQube URL must use https or http');
  }
  const hostLower = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (hostLower === '169.254.169.254' || hostLower === 'metadata.google.internal' || hostLower.startsWith('169.254.')) {
    throw new Error('SonarQube URL cannot target cloud metadata or link-local endpoints');
  }
  const allowLoopbackInTest =
    process.env['ALLOW_LOCAL_SONARQUBE_TEST'] === '1' &&
    (process.env['NODE_ENV'] === 'test' || Boolean(process.env['VITEST'])) &&
    (hostLower === '127.0.0.1' || hostLower === 'localhost');
  if (!allowLoopbackInTest && isBlockedHost(parsed.hostname)) {
    throw new Error('SonarQube URL cannot target loopback or private network addresses');
  }
  return parsed;
}

function buildAuthHeader(token: string): string {
  return `Basic ${Buffer.from(`${token}:`).toString('base64')}`;
}

export async function pollComputeEngineTask(params: {
  origin: string;
  token: string;
  ceTaskId: string;
  maxAttempts?: number;
  intervalMs?: number;
  onStatusChange?: (status: SonarAnalysisLifecycleStatus) => void;
}): Promise<{ completed: boolean; status: 'SUCCESS' | 'FAILED' | 'CANCELED' | 'PENDING' | 'IN_PROGRESS'; analysisId?: string; errorMessage?: string }> {
  const maxAttempts = params.maxAttempts ?? 15;
  const intervalMs = params.intervalMs ?? 2000;

  for (let i = 0; i < maxAttempts; i++) {
    const resp = await fetch(
      `${params.origin}/api/ce/task?id=${encodeURIComponent(params.ceTaskId)}`,
      {
        headers: { Authorization: buildAuthHeader(params.token) },
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!resp.ok) {
      return {
        completed: false,
        status: 'FAILED',
        errorMessage: `Compute Engine API returned HTTP ${resp.status}`,
      };
    }
    const json = (await resp.json()) as {
      task?: { status?: string; analysisId?: string; errorMessage?: string };
    };
    const st = json.task?.status ?? 'PENDING';
    if (st === 'IN_PROGRESS' || st === 'PENDING') {
      params.onStatusChange?.('Analysis running');
      if (i < maxAttempts - 1) {
        await new Promise((r) => setTimeout(r, intervalMs));
      }
      continue;
    }
    if (st === 'SUCCESS') {
      params.onStatusChange?.('Analysis completed');
      return { completed: true, status: 'SUCCESS', analysisId: json.task?.analysisId };
    }
    return {
      completed: true,
      status: st === 'CANCELED' ? 'CANCELED' : 'FAILED',
      errorMessage: json.task?.errorMessage || `Compute Engine task ended with ${st}`,
    };
  }

  return {
    completed: false,
    status: 'IN_PROGRESS',
    errorMessage: 'Timed out waiting for SonarQube Compute Engine task completion.',
  };
}

export async function fetchSonarQubeIssues(params: {
  origin: string;
  token: string;
  projectKey: string;
  branch?: string | null;
}): Promise<SonarIssueSummary[]> {
  try {
    const branchParam = params.branch ? `&branch=${encodeURIComponent(params.branch)}` : '';
    const resp = await fetch(
      `${params.origin}/api/issues/search?componentKeys=${encodeURIComponent(params.projectKey)}&resolved=false&ps=25${branchParam}`,
      {
        headers: { Authorization: buildAuthHeader(params.token) },
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!resp.ok) return [];
    const data = (await resp.json()) as {
      issues?: Array<{
        key?: string;
        severity?: string;
        type?: string;
        message?: string;
        component?: string;
        line?: number;
      }>;
    };
    return (data.issues ?? []).map((i) => ({
      key: i.key || 'SONAR-ISSUE',
      severity: i.severity || 'MAJOR',
      type: i.type || 'CODE_SMELL',
      message: i.message || 'SonarQube issue',
      component: i.component || params.projectKey,
      line: i.line ?? null,
    }));
  } catch {
    return [];
  }
}

export async function fetchSonarQubeProjectStatus(params: {
  baseUrl?: string | null;
  token?: string | null;
  projectKey?: string | null;
  branch?: string | null;
  analysisId?: string | null;
}): Promise<SonarQubeResult> {
  const urlStr = (params.baseUrl || process.env['SONARQUBE_URL'] || '').trim();
  const token = (params.token || process.env['SONARQUBE_TOKEN'] || '').trim();
  const projectKey = (params.projectKey || '').trim();

  if (!urlStr || !token) {
    return {
      configured: false,
      status: 'not_configured',
      analysisStatus: 'Analysis unavailable',
      projectKey: projectKey || null,
      ceTaskId: null,
      bugs: null,
      vulnerabilities: null,
      codeSmells: null,
      coverage: null,
      duplicatedLinesDensity: null,
      issues: [],
      message:
        'SonarQube Cloud is not configured. Provide SONARQUBE_URL and SONARQUBE_TOKEN in environment secrets or Settings.',
    };
  }

  if (!projectKey) {
    return {
      configured: true,
      status: 'not_configured',
      analysisStatus: 'Analysis unavailable',
      projectKey: null,
      ceTaskId: null,
      bugs: null,
      vulnerabilities: null,
      codeSmells: null,
      coverage: null,
      duplicatedLinesDensity: null,
      issues: [],
      message: 'Set a SonarQube project key on this repository to evaluate its quality gate.',
    };
  }

  try {
    const validatedUrl = validateSonarQubeUrl(urlStr);
    const origin = validatedUrl.origin;
    const authHeader = buildAuthHeader(token);

    const gateUrl = params.analysisId
      ? `${origin}/api/qualitygates/project_status?analysisId=${encodeURIComponent(params.analysisId)}`
      : params.branch
        ? `${origin}/api/qualitygates/project_status?projectKey=${encodeURIComponent(projectKey)}&branch=${encodeURIComponent(params.branch)}`
        : `${origin}/api/qualitygates/project_status?projectKey=${encodeURIComponent(projectKey)}`;

    const [gateResp, measuresResp, issues] = await Promise.all([
      fetch(gateUrl, {
        headers: { Authorization: authHeader },
        signal: AbortSignal.timeout(10_000),
      }),
      fetch(
        `${origin}/api/measures/component?component=${encodeURIComponent(projectKey)}&metricKeys=bugs,vulnerabilities,code_smells,coverage,duplicated_lines_density`,
        {
          headers: { Authorization: authHeader },
          signal: AbortSignal.timeout(10_000),
        },
      ),
      fetchSonarQubeIssues({ origin, token, projectKey, branch: params.branch }),
    ]);

    if (!gateResp.ok) {
      return {
        configured: true,
        status: 'error',
        analysisStatus: 'Analysis unavailable',
        projectKey,
        ceTaskId: null,
        bugs: null,
        vulnerabilities: null,
        codeSmells: null,
        coverage: null,
        duplicatedLinesDensity: null,
        issues: [],
        message: `SonarQube API returned HTTP ${gateResp.status}`,
      };
    }

    const gateJson = (await gateResp.json()) as {
      projectStatus?: { status?: string };
    };
    const rawStatus = gateJson.projectStatus?.status;
    const gateStatus: 'OK' | 'WARN' | 'ERROR' =
      rawStatus === 'OK' || rawStatus === 'WARN' || rawStatus === 'ERROR' ? rawStatus : 'WARN';

    let bugs: number | null = null;
    let vulnerabilities: number | null = null;
    let codeSmells: number | null = null;
    let coverage: number | null = null;
    let duplicatedLinesDensity: number | null = null;

    if (measuresResp.ok) {
      const mJson = (await measuresResp.json()) as {
        component?: { measures?: Array<{ metric: string; value?: string }> };
      };
      for (const m of mJson.component?.measures ?? []) {
        const val = m.value !== undefined ? Number(m.value) : null;
        if (m.metric === 'bugs') bugs = val;
        if (m.metric === 'vulnerabilities') vulnerabilities = val;
        if (m.metric === 'code_smells') codeSmells = val;
        if (m.metric === 'coverage') coverage = val;
        if (m.metric === 'duplicated_lines_density') duplicatedLinesDensity = val;
      }
    }

    const analysisStatus: SonarAnalysisLifecycleStatus =
      gateStatus === 'ERROR' ? 'Quality gate failed' : 'Quality gate passed';

    return {
      configured: true,
      status: gateStatus,
      analysisStatus,
      projectKey,
      ceTaskId: null,
      bugs,
      vulnerabilities,
      codeSmells,
      coverage,
      duplicatedLinesDensity,
      issues,
      message: `${analysisStatus} (SonarQube status: ${gateStatus})`,
    };
  } catch (err) {
    return {
      configured: true,
      status: 'error',
      analysisStatus: 'Analysis unavailable',
      projectKey,
      ceTaskId: null,
      bugs: null,
      vulnerabilities: null,
      codeSmells: null,
      coverage: null,
      duplicatedLinesDensity: null,
      issues: [],
      message: err instanceof Error ? err.message : 'SonarQube request failed',
    };
  }
}

export async function runSonarQubeAnalysis(params: {
  workspaceDir: string;
  baseUrl?: string | null;
  token?: string | null;
  projectKey?: string | null;
  organization?: string | null;
  branchName?: string | null;
  onStatusChange?: (status: SonarAnalysisLifecycleStatus, ceTaskId?: string | null) => void;
}): Promise<SonarQubeResult> {
  const urlStr = (params.baseUrl || process.env['SONARQUBE_URL'] || '').trim();
  const token = (params.token || process.env['SONARQUBE_TOKEN'] || '').trim();
  const projectKey = (params.projectKey || '').trim();

  if (!urlStr || !token || !projectKey) {
    params.onStatusChange?.('Analysis unavailable', null);
    return fetchSonarQubeProjectStatus({
      baseUrl: urlStr,
      token,
      projectKey,
      branch: params.branchName,
    });
  }

  let validatedOrigin: string;
  try {
    validatedOrigin = validateSonarQubeUrl(urlStr).origin;
  } catch (err) {
    params.onStatusChange?.('Analysis unavailable', null);
    return {
      configured: true,
      status: 'error',
      analysisStatus: 'Analysis unavailable',
      projectKey,
      ceTaskId: null,
      bugs: null,
      vulnerabilities: null,
      codeSmells: null,
      coverage: null,
      duplicatedLinesDensity: null,
      issues: [],
      message: err instanceof Error ? err.message : 'Invalid SonarQube URL',
    };
  }

  const org = (params.organization || process.env['SONARQUBE_ORGANIZATION'] || '').trim();
  const scannerWorkDir = path.join(params.workspaceDir, '.scannerwork');

  try {
    params.onStatusChange?.('Analysis submitted', null);

    // Invoke official @sonar/scan programmatic API
    const options: Record<string, string> = {
      'sonar.projectKey': projectKey,
      'sonar.projectBaseDir': params.workspaceDir,
      'sonar.sources': '.',
      'sonar.exclusions': 'node_modules/**,dist/**,.git/**,.scannerwork/**',
      'sonar.working.directory': scannerWorkDir,
    };
    if (org) options['sonar.organization'] = org;
    if (params.branchName) options['sonar.branch.name'] = params.branchName;

    await runSonarScanner({
      serverUrl: validatedOrigin,
      token,
      options,
    });

    // Extract Compute Engine task id from .scannerwork/report-task.txt
    let ceTaskId: string | null = null;
    try {
      const reportTxt = await fs.readFile(path.join(scannerWorkDir, 'report-task.txt'), 'utf8');
      const match = /^ceTaskId=(.+)$/m.exec(reportTxt);
      if (match) ceTaskId = match[1].trim();
    } catch {
      ceTaskId = null;
    }

    if (ceTaskId) {
      params.onStatusChange?.('Analysis running', ceTaskId);
      const ceResult = await pollComputeEngineTask({
        origin: validatedOrigin,
        token,
        ceTaskId,
        onStatusChange: (st) => params.onStatusChange?.(st, ceTaskId),
      });

      if (!ceResult.completed || ceResult.status !== 'SUCCESS') {
        params.onStatusChange?.('Analysis unavailable', ceTaskId);
        return {
          configured: true,
          status: 'error',
          analysisStatus: 'Analysis unavailable',
          projectKey,
          ceTaskId,
          bugs: null,
          vulnerabilities: null,
          codeSmells: null,
          coverage: null,
          duplicatedLinesDensity: null,
          issues: [],
          message: ceResult.errorMessage || `SonarQube Compute Engine task ${ceResult.status}`,
        };
      }

      const finalStatus = await fetchSonarQubeProjectStatus({
        baseUrl: validatedOrigin,
        token,
        projectKey,
        branch: params.branchName,
        analysisId: ceResult.analysisId,
      });
      const enriched = { ...finalStatus, ceTaskId };
      params.onStatusChange?.(enriched.analysisStatus, ceTaskId);
      return enriched;
    }

    // Fallback when scanner completes without local report-task.txt
    const fallbackStatus = await fetchSonarQubeProjectStatus({
      baseUrl: validatedOrigin,
      token,
      projectKey,
      branch: params.branchName,
    });
    params.onStatusChange?.(fallbackStatus.analysisStatus, null);
    return fallbackStatus;
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'SonarQube scanner execution failed';
    params.onStatusChange?.('Analysis unavailable', null);
    return {
      configured: true,
      status: 'error',
      analysisStatus: 'Analysis unavailable',
      projectKey,
      ceTaskId: null,
      bugs: null,
      vulnerabilities: null,
      codeSmells: null,
      coverage: null,
      duplicatedLinesDensity: null,
      issues: [],
      message: msg,
    };
  }
}
