import crypto from 'node:crypto';
import { getAppUrl } from '../config.ts';

const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_OAUTH_SESSIONS = 5000;

interface PendingStateEntry {
  nonceHash: string;
  userId: string;
  expiresAt: number;
}

interface OAuthTokenEntry {
  accessToken: string;
  userId: string;
  githubLogin?: string;
  expiresAt: number;
}

const globalStore = globalThis as typeof globalThis & {
  __nwGithubPendingStates?: Map<string, PendingStateEntry>;
  __nwGithubOAuthSessions?: Map<string, OAuthTokenEntry>;
};

const pendingStates = (globalStore.__nwGithubPendingStates ??= new Map());
const oauthSessions = (globalStore.__nwGithubOAuthSessions ??= new Map());

export const OAUTH_STATE_COOKIE_NAME = 'oauth_state_nonce';
export const OAUTH_SESSION_COOKIE_NAME = 'oauth_session';

export function getExpectedOrigin(): string {
  return new URL(getAppUrl()).origin;
}

export function isAllowedRequestOrigin(originHeader: string | undefined): boolean {
  return Boolean(originHeader && originHeader === getExpectedOrigin());
}

export function getGitHubRedirectUri(): string {
  return `${getAppUrl()}/auth/callback`;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function createGitHubOAuthState(userId: string): { state: string; nonce: string } {
  const now = Date.now();
  for (const [k, v] of pendingStates.entries()) {
    if (v.expiresAt <= now) pendingStates.delete(k);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldest = pendingStates.keys().next().value;
    if (!oldest) break;
    pendingStates.delete(oldest);
  }

  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    userId,
    expiresAt: now + STATE_TTL_MS,
  });
  return { state, nonce };
}

export function consumeGitHubOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): { valid: boolean; userId?: string } {
  if (!incomingState || !cookieNonce) return { valid: false };
  const entry = pendingStates.get(incomingState);
  if (!entry) return { valid: false };
  pendingStates.delete(incomingState);
  if (entry.expiresAt <= Date.now()) return { valid: false };

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  const valid =
    expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf);
  return valid ? { valid: true, userId: entry.userId } : { valid: false };
}

export function saveGitHubOAuthSession(
  sessionId: string,
  userId: string,
  accessToken: string,
  githubLogin?: string,
): void {
  const now = Date.now();
  for (const [k, v] of oauthSessions.entries()) {
    if (v.expiresAt <= now) oauthSessions.delete(k);
  }
  while (oauthSessions.size >= MAX_OAUTH_SESSIONS) {
    const oldest = oauthSessions.keys().next().value;
    if (!oldest) break;
    oauthSessions.delete(oldest);
  }
  oauthSessions.set(sessionId, {
    accessToken,
    userId,
    githubLogin,
    expiresAt: now + SESSION_TTL_MS,
  });
}

export function getGitHubOAuthSession(sessionId: string | undefined): OAuthTokenEntry | null {
  if (!sessionId) return null;
  const entry = oauthSessions.get(sessionId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    oauthSessions.delete(sessionId);
    return null;
  }
  return entry;
}

export function deleteGitHubOAuthSession(sessionId: string | undefined): void {
  if (sessionId) oauthSessions.delete(sessionId);
}

export function renderOAuthCallbackHtml(success: boolean, errorMessage?: string): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS' }
    : { type: 'OAUTH_AUTH_ERROR', error: errorMessage || 'GitHub authentication failed' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'GitHub authorization complete. This window will close automatically.'
    : 'GitHub authorization failed. You can close this window and try again.';

  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>NightWatch AI — GitHub Authorization</title></head>
  <body style="background:#090b0e;color:#f1f5f9;font-family:system-ui,sans-serif;padding:24px;">
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}

export interface GitHubRepoSummary {
  id: number;
  name: string;
  fullName: string;
  defaultBranch: string;
  language: string | null;
  private: boolean;
  htmlUrl: string;
  updatedAt: string;
}

export function getGitHubApiBase(): string {
  const isTest =
    process.env['NODE_ENV'] === 'test' ||
    Boolean(process.env['VITEST']) ||
    process.env['ALLOW_LOCAL_GITHUB_TEST'] === '1';
  const rawCustom = isTest ? process.env['GITHUB_API_BASE_URL']?.trim() : '';
  if (rawCustom) {
    try {
      const parsed = new URL(rawCustom);
      if (
        process.env['ALLOW_LOCAL_GITHUB_TEST'] !== '1' ||
        parsed.hostname === '127.0.0.1' ||
        parsed.hostname === 'localhost'
      ) {
        return rawCustom.replace(/\/+$/, '');
      }
    } catch {
      // fall through to default
    }
  }
  return 'https://api.github.com';
}

function buildGitHubHeaders(token?: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'NightWatch-AI-Platform',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
}

export function validateOwnerRepo(fullName: string): { owner: string; repo: string } {
  const trimmed = fullName.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '');
  const parts = trimmed.split('/').filter(Boolean);
  if (parts.length !== 2) {
    throw new Error('Repository must be in "owner/repository" format');
  }
  const [owner, repo] = parts;
  const safeSegment = /^[A-Za-z0-9._-]+$/;
  if (
    !safeSegment.test(owner) ||
    !safeSegment.test(repo) ||
    owner === '.' ||
    owner === '..' ||
    repo === '.' ||
    repo === '..' ||
    owner.includes('..') ||
    repo.includes('..')
  ) {
    throw new Error('Repository owner or name contains invalid characters');
  }
  return { owner, repo };
}

export async function fetchGitHubUserRepos(token: string): Promise<GitHubRepoSummary[]> {
  const resp = await fetch(`${getGitHubApiBase()}/user/repos?sort=updated&per_page=50`, {
    headers: buildGitHubHeaders(token),
    signal: AbortSignal.timeout(12_000),
  });
  if (!resp.ok) {
    const msg = await resp.text().catch(() => resp.statusText);
    throw new Error(`GitHub API error (${resp.status}): ${msg.slice(0, 200)}`);
  }
  const data = (await resp.json()) as Array<{
    id: number;
    name: string;
    full_name: string;
    default_branch: string;
    language: string | null;
    private: boolean;
    html_url: string;
    updated_at: string;
  }>;
  return data.map((r) => ({
    id: r.id,
    name: r.name,
    fullName: r.full_name,
    defaultBranch: r.default_branch,
    language: r.language,
    private: r.private,
    htmlUrl: r.html_url,
    updatedAt: r.updated_at,
  }));
}

export async function fetchGitHubRepoDetails(
  owner: string,
  repo: string,
  token?: string | null,
): Promise<GitHubRepoSummary> {
  const resp = await fetch(
    `${getGitHubApiBase()}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    {
      headers: buildGitHubHeaders(token),
      signal: AbortSignal.timeout(12_000),
    },
  );
  if (!resp.ok) {
    const msg = await resp.text().catch(() => resp.statusText);
    throw new Error(`GitHub repository lookup failed (${resp.status}): ${msg.slice(0, 200)}`);
  }
  const r = (await resp.json()) as {
    id: number;
    name: string;
    full_name: string;
    default_branch: string;
    language: string | null;
    private: boolean;
    html_url: string;
    updated_at: string;
  };
  return {
    id: r.id,
    name: r.name,
    fullName: r.full_name,
    defaultBranch: r.default_branch,
    language: r.language,
    private: r.private,
    htmlUrl: r.html_url,
    updatedAt: r.updated_at,
  };
}

export async function fetchGitHubFileContent(
  owner: string,
  repo: string,
  filePath: string,
  ref: string,
  token?: string | null,
): Promise<string | null> {
  const url = `${getGitHubApiBase()}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${filePath
    .split('/')
    .map(encodeURIComponent)
    .join('/')}?ref=${encodeURIComponent(ref)}`;
  const resp = await fetch(url, {
    headers: buildGitHubHeaders(token),
    signal: AbortSignal.timeout(12_000),
  });
  if (resp.status === 404) return null;
  if (!resp.ok) return null;
  const data = (await resp.json()) as { content?: string; encoding?: string };
  if (!data.content || data.encoding !== 'base64') return null;
  return Buffer.from(data.content, 'base64').toString('utf8');
}

export async function fetchGitHubBuildStatus(
  owner: string,
  repo: string,
  ref: string,
  token?: string | null,
): Promise<'passing' | 'failing' | 'unknown'> {
  try {
    const resp = await fetch(
      `${getGitHubApiBase()}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(ref)}/check-runs`,
      {
        headers: buildGitHubHeaders(token),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!resp.ok) return 'unknown';
    const data = (await resp.json()) as {
      total_count?: number;
      check_runs?: Array<{ status: string; conclusion: string | null }>;
    };
    const runs = data.check_runs ?? [];
    if (runs.length === 0) return 'unknown';
    const completed = runs.filter((r) => r.status === 'completed');
    if (completed.length === 0) return 'unknown';
    const hasFailure = completed.some(
      (r) =>
        r.conclusion === 'failure' ||
        r.conclusion === 'timed_out' ||
        r.conclusion === 'action_required',
    );
    return hasFailure ? 'failing' : 'passing';
  } catch {
    return 'unknown';
  }
}

export async function fetchGitHubDependabotAlerts(
  owner: string,
  repo: string,
  token?: string | null,
): Promise<
  Array<{
    advisoryId: string;
    packageName: string;
    severity: 'critical' | 'high' | 'medium' | 'low';
    title: string;
    installedVersion: string;
    recommendedVersion: string | null;
  }>
> {
  if (!token) return [];
  try {
    const resp = await fetch(
      `${getGitHubApiBase()}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/dependabot/alerts?state=open&per_page=50`,
      {
        headers: buildGitHubHeaders(token),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!resp.ok) return [];
    const alerts = (await resp.json()) as Array<{
      security_advisory?: {
        ghsa_id?: string;
        cve_id?: string;
        summary?: string;
        severity?: string;
      };
      dependency?: { package?: { name?: string } };
      security_vulnerability?: {
        vulnerable_version_range?: string;
        first_patched_version?: { identifier?: string };
      };
    }>;

    return alerts.map((a) => {
      const sevRaw = (a.security_advisory?.severity || 'medium').toLowerCase();
      const severity =
        sevRaw === 'critical' || sevRaw === 'high' || sevRaw === 'medium' || sevRaw === 'low'
          ? sevRaw
          : 'medium';
      return {
        advisoryId: a.security_advisory?.cve_id || a.security_advisory?.ghsa_id || 'GHSA-ADVISORY',
        packageName: a.dependency?.package?.name || 'unknown',
        severity,
        title: a.security_advisory?.summary || 'Dependabot security alert',
        installedVersion: a.security_vulnerability?.vulnerable_version_range || 'detected',
        recommendedVersion: a.security_vulnerability?.first_patched_version?.identifier ?? null,
      };
    });
  } catch {
    return [];
  }
}

export interface GitHubPullRequestRecord {
  id: number;
  number: number;
  htmlUrl: string;
  state: string;
  headRef: string;
  baseRef: string;
  title: string;
  body?: string;
}

export interface PrePrCheckResult {
  passed: boolean;
  reasons: string[];
  remoteBranchExists: boolean;
  testsPassed: boolean;
  buildPassed: boolean;
  sonarqubePassed: boolean;
  githubChecksStatus: 'passing' | 'failing' | 'unknown';
}

export async function readRepositoryPackageAndLockfiles(params: {
  owner: string;
  repo: string;
  ref: string;
  token?: string | null;
}): Promise<{
  packageJson: string | null;
  lockfileName: string | null;
  lockfileContent: string | null;
  requirementsTxt: string | null;
}> {
  const [packageJson, packageLock, shrinkwrap, yarnLock, pnpmLock, requirementsTxt] =
    await Promise.all([
      fetchGitHubFileContent(params.owner, params.repo, 'package.json', params.ref, params.token),
      fetchGitHubFileContent(params.owner, params.repo, 'package-lock.json', params.ref, params.token),
      fetchGitHubFileContent(params.owner, params.repo, 'npm-shrinkwrap.json', params.ref, params.token),
      fetchGitHubFileContent(params.owner, params.repo, 'yarn.lock', params.ref, params.token),
      fetchGitHubFileContent(params.owner, params.repo, 'pnpm-lock.yaml', params.ref, params.token),
      fetchGitHubFileContent(params.owner, params.repo, 'requirements.txt', params.ref, params.token),
    ]);

  let lockfileName: string | null = null;
  let lockfileContent: string | null = null;
  if (packageLock !== null) {
    lockfileName = 'package-lock.json';
    lockfileContent = packageLock;
  } else if (shrinkwrap !== null) {
    lockfileName = 'npm-shrinkwrap.json';
    lockfileContent = shrinkwrap;
  } else if (yarnLock !== null) {
    lockfileName = 'yarn.lock';
    lockfileContent = yarnLock;
  } else if (pnpmLock !== null) {
    lockfileName = 'pnpm-lock.yaml';
    lockfileContent = pnpmLock;
  }

  return { packageJson, lockfileName, lockfileContent, requirementsTxt };
}

export async function checkBranchExistsRemote(params: {
  owner: string;
  repo: string;
  branch: string;
  token: string;
}): Promise<boolean> {
  const resp = await fetch(
    `${getGitHubApiBase()}/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}/git/ref/heads/${params.branch
      .split('/')
      .map(encodeURIComponent)
      .join('/')}`,
    {
      headers: buildGitHubHeaders(params.token),
      signal: AbortSignal.timeout(10_000),
    },
  );
  return resp.ok;
}

export async function createGitHubBranch(params: {
  owner: string;
  repo: string;
  baseBranch: string;
  newBranch: string;
  token: string;
}): Promise<{ created: boolean; alreadyExists: boolean; sha: string }> {
  const normalized = params.newBranch.trim().toLowerCase();
  if (
    !normalized ||
    normalized === 'main' ||
    normalized === 'master' ||
    normalized === params.baseBranch.trim().toLowerCase()
  ) {
    throw new Error(`Forbidden target branch "${params.newBranch}" — NightWatch never modifies protected branches.`);
  }

  const already = await checkBranchExistsRemote({
    owner: params.owner,
    repo: params.repo,
    branch: params.newBranch,
    token: params.token,
  });
  if (already) {
    const existingRefResp = await fetch(
      `${getGitHubApiBase()}/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}/git/ref/heads/${params.newBranch
        .split('/')
        .map(encodeURIComponent)
        .join('/')}`,
      { headers: buildGitHubHeaders(params.token), signal: AbortSignal.timeout(10_000) },
    );
    const existingRef = (await existingRefResp.json()) as { object?: { sha?: string } };
    return { created: false, alreadyExists: true, sha: existingRef.object?.sha || '' };
  }

  const baseResp = await fetch(
    `${getGitHubApiBase()}/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}/git/ref/heads/${encodeURIComponent(params.baseBranch)}`,
    { headers: buildGitHubHeaders(params.token), signal: AbortSignal.timeout(10_000) },
  );
  if (!baseResp.ok) {
    throw new Error(`Failed to resolve base branch ${params.baseBranch} (${baseResp.status})`);
  }
  const baseData = (await baseResp.json()) as { object?: { sha?: string } };
  const baseSha = baseData.object?.sha;
  if (!baseSha) {
    throw new Error(`Base branch ${params.baseBranch} returned empty commit SHA`);
  }

  const createResp = await fetch(
    `${getGitHubApiBase()}/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}/git/refs`,
    {
      method: 'POST',
      headers: {
        ...buildGitHubHeaders(params.token),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ref: `refs/heads/${params.newBranch}`,
        sha: baseSha,
      }),
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!createResp.ok) {
    const errText = await createResp.text().catch(() => createResp.statusText);
    throw new Error(`Failed to create GitHub branch ${params.newBranch}: ${errText.slice(0, 200)}`);
  }
  return { created: true, alreadyExists: false, sha: baseSha };
}

export async function findExistingPullRequest(params: {
  owner: string;
  repo: string;
  headBranch: string;
  baseBranch: string;
  operationKey?: string;
  token: string;
}): Promise<GitHubPullRequestRecord | null> {
  const url = `${getGitHubApiBase()}/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}/pulls?head=${encodeURIComponent(`${params.owner}:${params.headBranch}`)}&base=${encodeURIComponent(params.baseBranch)}&state=open&per_page=20`;
  const resp = await fetch(url, {
    headers: buildGitHubHeaders(params.token),
    signal: AbortSignal.timeout(12_000),
  });
  if (!resp.ok) return null;

  const list = (await resp.json()) as Array<{
    id: number;
    number: number;
    html_url: string;
    state: string;
    title: string;
    body?: string | null;
    head?: { ref?: string };
    base?: { ref?: string };
  }>;

  const match = list.find((pr) => {
    if (params.operationKey && pr.body?.includes(params.operationKey)) return true;
    return pr.head?.ref === params.headBranch && pr.base?.ref === params.baseBranch;
  });

  if (!match) return null;
  return {
    id: match.id,
    number: match.number,
    htmlUrl: match.html_url,
    state: match.state,
    headRef: match.head?.ref || params.headBranch,
    baseRef: match.base?.ref || params.baseBranch,
    title: match.title,
    body: match.body ?? undefined,
  };
}

export async function verifyPrePullRequestChecks(params: {
  owner: string;
  repo: string;
  headBranch: string;
  baseBranch: string;
  testsPassed: boolean;
  buildPassed: boolean;
  sonarqubeGateStatus: 'OK' | 'WARN' | 'ERROR' | 'not_configured' | 'unavailable';
  requireSonarGatePass?: boolean;
  token: string;
  skipRemoteBranchCheck?: boolean;
}): Promise<PrePrCheckResult> {
  const reasons: string[] = [];
  const headNorm = params.headBranch.trim().toLowerCase();
  const baseNorm = params.baseBranch.trim().toLowerCase();

  if (!headNorm || headNorm === 'main' || headNorm === 'master' || headNorm === baseNorm) {
    reasons.push(`Head branch "${params.headBranch}" cannot match protected or base branch.`);
  }
  if (!params.testsPassed) {
    reasons.push('Automated tests did not pass.');
  }
  if (!params.buildPassed) {
    reasons.push('Repository build verification did not pass.');
  }
  const sonarqubePassed =
    params.sonarqubeGateStatus === 'OK' ||
    params.sonarqubeGateStatus === 'WARN' ||
    (!params.requireSonarGatePass && params.sonarqubeGateStatus === 'not_configured');
  if (params.sonarqubeGateStatus === 'ERROR') {
    reasons.push('SonarQube quality gate failed.');
  } else if (params.requireSonarGatePass && !sonarqubePassed) {
    reasons.push(`SonarQube quality gate required but status is "${params.sonarqubeGateStatus}".`);
  }

  const remoteBranchExists = params.skipRemoteBranchCheck
    ? true
    : await checkBranchExistsRemote({
        owner: params.owner,
        repo: params.repo,
        branch: params.headBranch,
        token: params.token,
      });

  if (!remoteBranchExists) {
    reasons.push(`Maintenance branch "${params.headBranch}" has not been pushed to origin.`);
  }

  const githubChecksStatus = await fetchGitHubBuildStatus(
    params.owner,
    params.repo,
    params.headBranch,
    params.token,
  );
  if (githubChecksStatus === 'failing') {
    reasons.push('GitHub commit check-runs reported a failure on the maintenance branch.');
  }

  return {
    passed: reasons.length === 0,
    reasons,
    remoteBranchExists,
    testsPassed: params.testsPassed,
    buildPassed: params.buildPassed,
    sonarqubePassed,
    githubChecksStatus,
  };
}

export async function createGitHubPullRequest(params: {
  owner: string;
  repo: string;
  title: string;
  head: string;
  base: string;
  body: string;
  operationKey?: string;
  token: string;
}): Promise<GitHubPullRequestRecord & { reusedExisting: boolean }> {
  const headNorm = params.head.trim().toLowerCase();
  const baseNorm = params.base.trim().toLowerCase();
  if (headNorm === 'main' || headNorm === 'master' || headNorm === baseNorm) {
    throw new Error('Policy violation: cannot open Pull Request directly from protected/base branch.');
  }

  // Idempotency & duplicate PR guard: check GitHub for an existing equivalent PR before creating one
  const existing = await findExistingPullRequest({
    owner: params.owner,
    repo: params.repo,
    headBranch: params.head,
    baseBranch: params.base,
    operationKey: params.operationKey,
    token: params.token,
  });
  if (existing) {
    return { ...existing, reusedExisting: true };
  }

  const bodyWithKey = params.operationKey
    ? `${params.body}\n\n<!-- nightwatch-operation-key:${params.operationKey} -->`
    : params.body;

  // Policy invariant: NightWatch AI creates reviewable PRs and NEVER auto-merges.
  const resp = await fetch(
    `${getGitHubApiBase()}/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}/pulls`,
    {
      method: 'POST',
      headers: {
        ...buildGitHubHeaders(params.token),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title: params.title,
        head: params.head,
        base: params.base,
        body: bodyWithKey,
        draft: false,
      }),
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!resp.ok) {
    const errBody = await resp.text().catch(() => resp.statusText);
    throw new Error(`GitHub PR creation failed (${resp.status}): ${errBody.slice(0, 300)}`);
  }
  const data = (await resp.json()) as {
    id: number;
    number: number;
    html_url: string;
    state: string;
    title: string;
    body?: string | null;
    head?: { ref?: string };
    base?: { ref?: string };
  };
  return {
    id: data.id,
    number: data.number,
    htmlUrl: data.html_url,
    state: data.state,
    headRef: data.head?.ref || params.head,
    baseRef: data.base?.ref || params.base,
    title: data.title,
    body: data.body ?? undefined,
    reusedExisting: false,
  };
}
