import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface WorkspaceMetadata {
  repoDir: string;
  commitSha: string | null;
  packageJsonRaw: string | null;
  lockfileName: string | null;
  lockfileRaw: string | null;
  packageManager: 'npm' | 'yarn' | 'pnpm' | 'unknown';
  hasNodeModules: boolean;
}

export interface WorktreeResult {
  worktreeDir: string;
  branchName: string;
  reusedExisting: boolean;
}

export interface CommitPushResult {
  committed: boolean;
  pushed: boolean;
  alreadyPushed: boolean;
  commitSha: string | null;
  filesChanged: string[];
  message: string;
}

export function getWorkspacesBaseDir(): string {
  const override = process.env['NIGHTWATCH_WORKSPACES_DIR']?.trim();
  return path.resolve(override || path.join(process.cwd(), 'data', 'workspaces'));
}

export function resolveConfinedPath(baseDir: string, ...segments: string[]): string {
  const baseResolved = path.resolve(baseDir);
  for (const seg of segments) {
    if (!seg || seg.includes('..') || seg.includes('\0') || path.isAbsolute(seg)) {
      throw new Error(`Unsafe workspace path segment rejected: "${seg}"`);
    }
  }
  const target = path.resolve(baseResolved, ...segments);
  if (target !== baseResolved && !target.startsWith(baseResolved + path.sep)) {
    throw new Error('Workspace path traversal detected and blocked');
  }
  return target;
}

export function assertProtectedBranchUntouched(branchName: string, defaultBranch: string): void {
  const normalized = branchName.trim().toLowerCase();
  const defNormalized = defaultBranch.trim().toLowerCase();
  if (
    !normalized ||
    normalized === 'main' ||
    normalized === 'master' ||
    normalized === defNormalized
  ) {
    throw new Error(
      `Policy violation: direct modification of protected branch "${branchName}" is strictly forbidden`,
    );
  }
}

export function buildMaintenanceBranchName(taskId: string): string {
  const sanitized = taskId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || 'task';
  return `nightwatch/fix-${sanitized}`;
}

async function runGit(
  args: string[],
  options: { cwd?: string; token?: string | null; timeoutMs?: number } = {},
): Promise<{ stdout: string; stderr: string }> {
  const scrubbedEnv: Record<string, string> = {
    PATH: process.env['PATH'] || '/usr/local/bin:/usr/bin:/bin',
    HOME: process.env['HOME'] || os.tmpdir(),
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
  };

  let askpassPath: string | null = null;
  let askpassDir: string | null = null;
  try {
    if (options.token) {
      askpassDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nw-git-auth-'));
      askpassPath = path.join(askpassDir, 'askpass.sh');
      // Read token via single-use env var consumed by git askpass script; never written into .git/config
      await fs.writeFile(
        askpassPath,
        '#!/bin/sh\ncase "$1" in\n*Username*) printf "x-access-token\\n" ;;\n*) printf "%s\\n" "$NW_GIT_TOKEN" ;;\nesac\n',
        { mode: 0o700 },
      );
      scrubbedEnv['GIT_ASKPASS'] = askpassPath;
      scrubbedEnv['NW_GIT_TOKEN'] = options.token;
    }

    return await execFileAsync('git', args, {
      cwd: options.cwd,
      env: scrubbedEnv,
      timeout: options.timeoutMs ?? 60_000,
      maxBuffer: 4 * 1024 * 1024,
    });
  } finally {
    if (askpassDir) {
      await fs.rm(askpassDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

export async function inspectWorkspaceMetadata(repoDir: string): Promise<WorkspaceMetadata> {
  let commitSha: string | null = null;
  try {
    const res = await runGit(['rev-parse', 'HEAD'], { cwd: repoDir, timeoutMs: 10_000 });
    commitSha = res.stdout.trim() || null;
  } catch {
    commitSha = null;
  }

  let packageJsonRaw: string | null = null;
  try {
    packageJsonRaw = await fs.readFile(path.join(repoDir, 'package.json'), 'utf8');
  } catch {
    packageJsonRaw = null;
  }

  let lockfileName: string | null = null;
  let lockfileRaw: string | null = null;
  let packageManager: WorkspaceMetadata['packageManager'] = packageJsonRaw ? 'npm' : 'unknown';

  const lockCandidates: Array<{ file: string; pm: WorkspaceMetadata['packageManager'] }> = [
    { file: 'package-lock.json', pm: 'npm' },
    { file: 'npm-shrinkwrap.json', pm: 'npm' },
    { file: 'yarn.lock', pm: 'yarn' },
    { file: 'pnpm-lock.yaml', pm: 'pnpm' },
  ];

  for (const candidate of lockCandidates) {
    try {
      const content = await fs.readFile(path.join(repoDir, candidate.file), 'utf8');
      lockfileName = candidate.file;
      lockfileRaw = content;
      packageManager = candidate.pm;
      break;
    } catch {
      // check next
    }
  }

  let hasNodeModules = false;
  try {
    const stat = await fs.stat(path.join(repoDir, 'node_modules'));
    hasNodeModules = stat.isDirectory();
  } catch {
    hasNodeModules = false;
  }

  return {
    repoDir,
    commitSha,
    packageJsonRaw,
    lockfileName,
    lockfileRaw,
    packageManager,
    hasNodeModules,
  };
}

export async function ensureRepositoryClone(params: {
  userId: string;
  repositoryId: string;
  fullName: string;
  defaultBranch: string;
  token?: string | null;
  localSourcePath?: string | null;
}): Promise<WorkspaceMetadata> {
  const baseDir = getWorkspacesBaseDir();
  const repoDir = resolveConfinedPath(
    baseDir,
    params.userId.replace(/[^a-zA-Z0-9_-]/g, '_'),
    params.repositoryId.replace(/[^a-zA-Z0-9_-]/g, '_'),
    'mirror',
  );
  await fs.mkdir(path.dirname(repoDir), { recursive: true });

  const cloneSource = params.localSourcePath
    ? path.resolve(params.localSourcePath)
    : `https://github.com/${params.fullName}.git`;

  let hasGitDir = false;
  try {
    const st = await fs.stat(path.join(repoDir, '.git'));
    hasGitDir = st.isDirectory();
  } catch {
    hasGitDir = false;
  }

  if (!hasGitDir) {
    await fs.rm(repoDir, { recursive: true, force: true }).catch(() => undefined);
    await runGit(
      [
        'clone',
        '--branch',
        params.defaultBranch,
        '--single-branch',
        cloneSource,
        repoDir,
      ],
      { token: params.token, timeoutMs: 90_000 },
    );
  } else {
    await runGit(['remote', 'set-url', 'origin', cloneSource], { cwd: repoDir });
    await runGit(['fetch', 'origin', params.defaultBranch], {
      cwd: repoDir,
      token: params.token,
      timeoutMs: 60_000,
    });
    await runGit(['checkout', params.defaultBranch], { cwd: repoDir });
    await runGit(['reset', '--hard', `origin/${params.defaultBranch}`], { cwd: repoDir });
  }

  return inspectWorkspaceMetadata(repoDir);
}

export async function createIsolatedWorktree(params: {
  userId: string;
  repositoryId: string;
  baseRepoDir: string;
  taskId: string;
  defaultBranch: string;
  branchName?: string;
}): Promise<WorktreeResult> {
  const branchName = params.branchName || buildMaintenanceBranchName(params.taskId);
  assertProtectedBranchUntouched(branchName, params.defaultBranch);

  const baseDir = getWorkspacesBaseDir();
  const worktreeDir = resolveConfinedPath(
    baseDir,
    params.userId.replace(/[^a-zA-Z0-9_-]/g, '_'),
    params.repositoryId.replace(/[^a-zA-Z0-9_-]/g, '_'),
    'worktrees',
    branchName.replace(/[^a-zA-Z0-9_-]/g, '_'),
  );
  await fs.mkdir(path.dirname(worktreeDir), { recursive: true });

  // Check if worktree already exists from a prior interrupted attempt (idempotent resume)
  try {
    const stat = await fs.stat(path.join(worktreeDir, '.git'));
    if (stat.isFile() || stat.isDirectory()) {
      const headRes = await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: worktreeDir });
      if (headRes.stdout.trim() === branchName) {
        return { worktreeDir, branchName, reusedExisting: true };
      }
    }
  } catch {
    // create fresh worktree
  }

  await runGit(['worktree', 'prune'], { cwd: params.baseRepoDir }).catch(() => undefined);
  await fs.rm(worktreeDir, { recursive: true, force: true }).catch(() => undefined);

  // Branch from base defaultBranch without touching defaultBranch working tree
  await runGit(
    ['worktree', 'add', '-B', branchName, worktreeDir, params.defaultBranch],
    { cwd: params.baseRepoDir, timeoutMs: 30_000 },
  );

  return { worktreeDir, branchName, reusedExisting: false };
}

export async function verifyWorktreeConfinement(worktreeDir: string): Promise<string[]> {
  const realRoot = await fs.realpath(worktreeDir);
  const changedRes = await runGit(['status', '--porcelain'], { cwd: realRoot, timeoutMs: 10_000 });
  const lines = changedRes.stdout
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter(Boolean);

  const files: string[] = [];
  for (const line of lines) {
    const rawRel = line.slice(3).trim().replace(/^"(.*)"$/, '$1');
    const relPath = rawRel.includes(' -> ') ? rawRel.split(' -> ').pop()! : rawRel;
    if (relPath.includes('..') || path.isAbsolute(relPath)) {
      throw new Error(`Unsafe file change path rejected: "${relPath}"`);
    }
    const candidate = path.resolve(realRoot, relPath);
    if (candidate !== realRoot && !candidate.startsWith(realRoot + path.sep)) {
      throw new Error(`Worktree escape detected at "${relPath}"`);
    }
    try {
      const lstat = await fs.lstat(candidate);
      if (lstat.isSymbolicLink()) {
        const realTarget = await fs.realpath(candidate);
        if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
          throw new Error(`Symlink outside worktree rejected: "${relPath}"`);
        }
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw err;
      }
    }
    files.push(relPath);
  }
  return files;
}

export async function checkRemoteBranchExistsInGit(params: {
  repoDir: string;
  branchName: string;
  token?: string | null;
}): Promise<boolean> {
  try {
    const res = await runGit(
      ['ls-remote', '--heads', 'origin', params.branchName],
      { cwd: params.repoDir, token: params.token, timeoutMs: 15_000 },
    );
    return res.stdout.trim().length > 0;
  } catch {
    return false;
  }
}

export async function commitAndPushBranch(params: {
  worktreeDir: string;
  branchName: string;
  defaultBranch: string;
  commitMessage: string;
  token?: string | null;
}): Promise<CommitPushResult> {
  assertProtectedBranchUntouched(params.branchName, params.defaultBranch);

  const currentBranchRes = await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], {
    cwd: params.worktreeDir,
  });
  const activeBranch = currentBranchRes.stdout.trim();
  assertProtectedBranchUntouched(activeBranch, params.defaultBranch);
  if (activeBranch !== params.branchName) {
    throw new Error(
      `Expected active branch "${params.branchName}", found "${activeBranch}"`,
    );
  }

  const changedFiles = await verifyWorktreeConfinement(params.worktreeDir);
  const remoteAlreadyHasBranch = await checkRemoteBranchExistsInGit({
    repoDir: params.worktreeDir,
    branchName: params.branchName,
    token: params.token,
  });

  if (changedFiles.length === 0) {
    const diffBaseRes = await runGit(
      ['diff', '--name-only', `${params.defaultBranch}...HEAD`],
      { cwd: params.worktreeDir },
    ).catch(() => ({ stdout: '' }));
    const committedFiles = diffBaseRes.stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (committedFiles.length > 0) {
      const headSha = (
        await runGit(['rev-parse', 'HEAD'], { cwd: params.worktreeDir })
      ).stdout.trim();
      if (!remoteAlreadyHasBranch) {
        await runGit(['push', '-u', 'origin', `HEAD:refs/heads/${params.branchName}`], {
          cwd: params.worktreeDir,
          token: params.token,
          timeoutMs: 45_000,
        });
      }
      return {
        committed: true,
        pushed: true,
        alreadyPushed: remoteAlreadyHasBranch,
        commitSha: headSha,
        filesChanged: committedFiles,
        message: remoteAlreadyHasBranch
          ? 'Branch already committed and pushed (idempotent recovery skip).'
          : 'Pushed existing maintenance branch commit.',
      };
    }

    return {
      committed: false,
      pushed: false,
      alreadyPushed: false,
      commitSha: null,
      filesChanged: [],
      message: 'No repository modifications detected in isolated worktree.',
    };
  }

  await runGit(['config', 'user.name', 'NightWatch AI Agent'], { cwd: params.worktreeDir });
  await runGit(['config', 'user.email', 'nightwatch-agent@users.noreply.github.com'], {
    cwd: params.worktreeDir,
  });
  await runGit(['add', '-A'], { cwd: params.worktreeDir });
  await runGit(['commit', '-m', params.commitMessage], { cwd: params.worktreeDir });

  const commitSha = (
    await runGit(['rev-parse', 'HEAD'], { cwd: params.worktreeDir })
  ).stdout.trim();

  await runGit(['push', '-u', 'origin', `HEAD:refs/heads/${params.branchName}`], {
    cwd: params.worktreeDir,
    token: params.token,
    timeoutMs: 45_000,
  });

  return {
    committed: true,
    pushed: true,
    alreadyPushed: false,
    commitSha,
    filesChanged: changedFiles,
    message: `Committed ${changedFiles.length} file(s) and pushed branch ${params.branchName}.`,
  };
}

export function buildOperationKey(repositoryId: string, taskId: string, suffix = 'pr'): string {
  const hash = crypto
    .createHash('sha256')
    .update(`${repositoryId}:${taskId}:${suffix}`)
    .digest('hex')
    .slice(0, 16);
  return `nw_${suffix}_${hash}`;
}
