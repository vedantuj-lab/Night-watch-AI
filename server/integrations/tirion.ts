import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  assertProtectedBranchUntouched,
  verifyWorktreeConfinement,
} from '../services/gitWorkspace.ts';

const execFileAsync = promisify(execFile);

export interface TirionStatus {
  configured: boolean;
  executablePath: string | null;
  cliInvocation: string;
  setupInstructions: string;
  message: string;
}

export interface TirionExecutionResult {
  configured: boolean;
  executed: boolean;
  status: 'unavailable' | 'completed' | 'failed';
  output: string;
  stderr: string;
  branchName: string;
  worktreeDir?: string;
  filesChanged: string[];
  exitCode: number | null;
  durationMs: number;
  error?: string;
}

function resolveTirionExecutable(): string | null {
  const configuredPath = process.env['TIRION_EXECUTABLE_PATH']?.trim();
  if (configuredPath) {
    try {
      const mode = process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK;
      fs.accessSync(configuredPath, mode);
      return configuredPath;
    } catch {
      return null;
    }
  }

  try {
    const whichCmd = process.platform === 'win32' ? 'where' : 'which';
    const found = execFileSync(whichCmd, ['tirion'], {
      encoding: 'utf8',
      timeout: 3000,
    }).trim().split(/\r?\n/)[0];
    if (found) {
      const mode = process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK;
      fs.accessSync(found, mode);
      return found;
    }
  } catch {
    // tirion binary not on PATH
  }
  return null;
}

export function getTirionStatus(): TirionStatus {
  const resolved = resolveTirionExecutable();
  const rawConfigured = process.env['TIRION_EXECUTABLE_PATH']?.trim();
  const setupInstructions =
    'Install the Tirion coding agent CLI (`tirioncode/tirion`) in the worker container image (e.g., `npm install -g @tirioncode/tirion` or mount binary) and set `TIRION_EXECUTABLE_PATH` if outside PATH.';

  if (!resolved) {
    return {
      configured: false,
      executablePath: null,
      cliInvocation: 'tirion --prompt "<instruction>" --prompt-permission-mode fail-on-ask --access workspace',
      setupInstructions,
      message: rawConfigured
        ? `TIRION_EXECUTABLE_PATH is set (${rawConfigured}) but the binary is missing or not executable in this container.`
        : `Tirion CLI binary is unavailable in this environment. ${setupInstructions}`,
    };
  }

  return {
    configured: true,
    executablePath: resolved,
    cliInvocation: `${resolved} --prompt "<instruction>" --prompt-permission-mode fail-on-ask --access workspace`,
    setupInstructions,
    message: `Tirion CLI verified at ${resolved}.`,
  };
}

function buildRestrictedTirionEnv(worktreeDir: string): Record<string, string> {
  // Least-privilege environment: strip NightWatch DB URLs, session secrets, GitHub/SonarQube tokens
  const allowedEnv: Record<string, string> = {
    PATH: process.env['PATH'] || '/usr/local/bin:/usr/bin:/bin',
    HOME: process.env['HOME'] || os.tmpdir(),
    TERM: 'dumb',
    LC_ALL: 'C',
    PWD: worktreeDir,
    NIGHTWATCH_SANDBOX_ROOT: worktreeDir,
  };

  // Pass only model provider credentials if explicitly configured for Tirion
  for (const key of [
    'TIRION_API_KEY',
    'TIRION_MODEL',
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'GEMINI_API_KEY',
  ]) {
    const val = process.env[key]?.trim();
    if (val && val !== 'MY_GEMINI_API_KEY') {
      allowedEnv[key] = val;
    }
  }
  return allowedEnv;
}

export async function runTirionTask(params: {
  taskId: string;
  repositoryFullName: string;
  branchName: string;
  defaultBranch: string;
  worktreeDir?: string;
  instruction: string;
  timeoutMs?: number;
}): Promise<TirionExecutionResult> {
  const status = getTirionStatus();
  if (!status.configured || !status.executablePath) {
    return {
      configured: false,
      executed: false,
      status: 'unavailable',
      output: status.message,
      stderr: '',
      branchName: params.branchName,
      worktreeDir: params.worktreeDir,
      filesChanged: [],
      exitCode: null,
      durationMs: 0,
      error: status.message,
    };
  }

  // Enforce protected branch restriction and required isolated worktree boundary
  assertProtectedBranchUntouched(params.branchName, params.defaultBranch);
  if (!params.worktreeDir) {
    const msg = 'Tirion sandbox violation: an isolated git worktree directory is required.';
    return {
      configured: true,
      executed: false,
      status: 'failed',
      output: '',
      stderr: msg,
      branchName: params.branchName,
      filesChanged: [],
      exitCode: null,
      durationMs: 0,
      error: msg,
    };
  }

  const realWorktree = path.resolve(params.worktreeDir);
  const currentBranchOut = await execFileAsync(
    'git',
    ['rev-parse', '--abbrev-ref', 'HEAD'],
    { cwd: realWorktree, timeout: 5000 },
  ).catch(() => null);
  const currentBranch = currentBranchOut?.stdout.trim();
  if (!currentBranch || currentBranch !== params.branchName) {
    const msg = `Tirion sandbox refused: worktree branch is "${currentBranch ?? 'unknown'}", expected isolated branch "${params.branchName}".`;
    return {
      configured: true,
      executed: false,
      status: 'failed',
      output: '',
      stderr: msg,
      branchName: params.branchName,
      worktreeDir: realWorktree,
      filesChanged: [],
      exitCode: null,
      durationMs: 0,
      error: msg,
    };
  }

  const boundedPrompt = [
    `Maintenance Task ID: ${params.taskId}`,
    `Repository: ${params.repositoryFullName}`,
    `Active Isolated Branch: ${params.branchName} (NEVER modify ${params.defaultBranch} or merge branches).`,
    `Workspace Confinement: Only inspect and modify files inside the current working directory (${realWorktree}).`,
    `Forbidden Actions: Do not access parent directories, do not read environment secrets, do not run git push/merge/checkout ${params.defaultBranch}, do not run destructive system commands.`,
    '',
    'Approved Task Objective:',
    params.instruction,
  ].join('\n');

  const startedAt = Date.now();
  try {
    const isWin = process.platform === 'win32';
    const isJs = status.executablePath.endsWith('.js') || status.executablePath.endsWith('.cjs');
    const isCmd = isWin && (status.executablePath.endsWith('.cmd') || status.executablePath.endsWith('.bat'));
    const file = isJs
      ? process.execPath
      : isCmd
        ? 'cmd.exe'
        : status.executablePath;
    const tirionArgs = ['--prompt', boundedPrompt, '--prompt-permission-mode', 'fail-on-ask', '--access', 'workspace'];
    const fileArgs = isJs
      ? [status.executablePath, ...tirionArgs]
      : isCmd
        ? ['/c', status.executablePath, ...tirionArgs]
        : tirionArgs;

    const { stdout, stderr } = await execFileAsync(
      file,
      fileArgs,
      {
        cwd: realWorktree,
        env: buildRestrictedTirionEnv(realWorktree),
        timeout: params.timeoutMs ?? 180_000,
        maxBuffer: 4 * 1024 * 1024,
      },
    );

    const filesChanged = await verifyWorktreeConfinement(realWorktree);
    return {
      configured: true,
      executed: true,
      status: 'completed',
      output: (stdout || 'Tirion completed execution without stdout output.').trim(),
      stderr: (stderr || '').trim(),
      branchName: params.branchName,
      worktreeDir: realWorktree,
      filesChanged,
      exitCode: 0,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    const errObj = err as NodeJS.ErrnoException & {
      stdout?: string;
      stderr?: string;
      code?: number | string;
    };
    const msg = err instanceof Error ? err.message : 'Tirion execution failed';
    let filesChanged: string[] = [];
    try {
      filesChanged = await verifyWorktreeConfinement(realWorktree);
    } catch {
      filesChanged = [];
    }
    return {
      configured: true,
      executed: true,
      status: 'failed',
      output: (errObj.stdout || '').trim(),
      stderr: (errObj.stderr || msg).trim(),
      branchName: params.branchName,
      worktreeDir: realWorktree,
      filesChanged,
      exitCode: typeof errObj.code === 'number' ? errObj.code : 1,
      durationMs,
      error: msg,
    };
  }
}
