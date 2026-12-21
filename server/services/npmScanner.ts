import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export interface CommandExecutionLog {
  ts: string;
  command: string;
  level: 'info' | 'warn' | 'error';
  exitCode: number | null;
  durationMs: number;
  message: string;
}

export interface NpmOutdatedEntry {
  name: string;
  currentVersion: string;
  wantedVersion: string;
  latestVersion: string;
  isOutdated: boolean;
}

export interface NpmAuditVulnerability {
  packageName: string;
  advisoryId: string;
  title: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  installedVersion: string;
  recommendedVersion: string | null;
}

export interface CommandCheckOutcome {
  status: 'passed' | 'failed' | 'missing_script' | 'timed_out' | 'error';
  exitCode: number | null;
  durationMs: number;
  output: string;
}

export interface NpmWorkspaceScanResult {
  packageManager: 'npm' | 'yarn' | 'pnpm' | 'unknown';
  supported: boolean;
  hasPackageJson: boolean;
  hasLockfile: boolean;
  lockfileName: string | null;
  outdated: NpmOutdatedEntry[];
  outdatedError: string | null;
  auditFindings: NpmAuditVulnerability[];
  auditError: string | null;
  tests: CommandCheckOutcome | null;
  build: CommandCheckOutcome | null;
  executionLogs: CommandExecutionLog[];
}

function buildScrubbedNpmEnv(): Record<string, string> {
  return {
    PATH: process.env['PATH'] || '/usr/local/bin:/usr/bin:/bin',
    HOME: process.env['HOME'] || os.tmpdir(),
    NO_UPDATE_NOTIFIER: '1',
    NPM_CONFIG_UPDATE_NOTIFIER: 'false',
    NPM_CONFIG_FUND: 'false',
    NPM_CONFIG_AUDIT: 'false',
    CI: 'true',
  };
}

async function execNpmCommand(
  args: string[],
  cwd: string,
  timeoutMs = 60_000,
): Promise<{
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  spawnError?: string;
}> {
  const started = Date.now();
  const isWin = process.platform === 'win32';
  const file = isWin ? 'cmd.exe' : 'npm';
  const fileArgs = isWin ? ['/c', 'npm', ...args] : args;

  return new Promise((resolve) => {
    execFile(
      file,
      fileArgs,
      {
        cwd,
        env: buildScrubbedNpmEnv(),
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        const durationMs = Date.now() - started;
        if (!err) {
          resolve({
            stdout: stdout || '',
            stderr: stderr || '',
            exitCode: 0,
            timedOut: false,
            durationMs,
          });
          return;
        }
        const errObj = err as NodeJS.ErrnoException & {
          code?: number | string;
          killed?: boolean;
          signal?: string | null;
        };
        const timedOut = Boolean(errObj.killed || errObj.signal === 'SIGTERM');
        const exitCode = typeof errObj.code === 'number' ? errObj.code : null;
        const spawnError =
          typeof errObj.code === 'string' && !timedOut ? errObj.message : undefined;
        resolve({
          stdout: stdout || '',
          stderr: stderr || '',
          exitCode,
          timedOut,
          durationMs,
          spawnError,
        });
      },
    );
  });
}

function mapSeverity(raw: string | undefined): 'critical' | 'high' | 'medium' | 'low' {
  const norm = (raw || '').toLowerCase();
  if (norm === 'critical') return 'critical';
  if (norm === 'high') return 'high';
  if (norm === 'moderate' || norm === 'medium') return 'medium';
  return 'low';
}

export async function runNpmWorkspaceScan(params: {
  cwd: string;
  runTestsAndBuild?: boolean;
  timeoutMs?: number;
  onLog?: (log: CommandExecutionLog) => void;
}): Promise<NpmWorkspaceScanResult> {
  const logs: CommandExecutionLog[] = [];
  const pushLog = (entry: Omit<CommandExecutionLog, 'ts'>) => {
    const full: CommandExecutionLog = { ts: new Date().toISOString(), ...entry };
    logs.push(full);
    params.onLog?.(full);
  };

  let pkgRaw: string | null = null;
  try {
    pkgRaw = await fs.readFile(path.join(params.cwd, 'package.json'), 'utf8');
  } catch {
    pkgRaw = null;
  }

  if (!pkgRaw) {
    pushLog({
      command: 'inspect package.json',
      level: 'warn',
      exitCode: null,
      durationMs: 0,
      message: 'No package.json found in repository root; skipping Node.js/npm scanner.',
    });
    return {
      packageManager: 'unknown',
      supported: false,
      hasPackageJson: false,
      hasLockfile: false,
      lockfileName: null,
      outdated: [],
      outdatedError: 'Missing package.json',
      auditFindings: [],
      auditError: 'Missing package.json',
      tests: null,
      build: null,
      executionLogs: logs,
    };
  }

  let pkgParsed: { scripts?: Record<string, string> } = {};
  try {
    pkgParsed = JSON.parse(pkgRaw) as { scripts?: Record<string, string> };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Malformed package.json';
    pushLog({
      command: 'parse package.json',
      level: 'error',
      exitCode: null,
      durationMs: 0,
      message: `Invalid package.json JSON: ${msg}`,
    });
    return {
      packageManager: 'npm',
      supported: false,
      hasPackageJson: true,
      hasLockfile: false,
      lockfileName: null,
      outdated: [],
      outdatedError: `Invalid package.json: ${msg}`,
      auditFindings: [],
      auditError: `Invalid package.json: ${msg}`,
      tests: null,
      build: null,
      executionLogs: logs,
    };
  }

  // Detect lockfile & package manager
  let lockfileName: string | null = null;
  let packageManager: NpmWorkspaceScanResult['packageManager'] = 'npm';
  for (const [file, pm] of [
    ['package-lock.json', 'npm'],
    ['npm-shrinkwrap.json', 'npm'],
    ['yarn.lock', 'yarn'],
    ['pnpm-lock.yaml', 'pnpm'],
  ] as const) {
    try {
      await fs.access(path.join(params.cwd, file));
      lockfileName = file;
      packageManager = pm;
      break;
    } catch {
      // continue
    }
  }

  if (packageManager === 'yarn' || packageManager === 'pnpm') {
    pushLog({
      command: 'detect package manager',
      level: 'warn',
      exitCode: null,
      durationMs: 0,
      message: `Unsupported package manager detected (${packageManager} via ${lockfileName}); initial scanner supports Node.js/npm.`,
    });
    return {
      packageManager,
      supported: false,
      hasPackageJson: true,
      hasLockfile: true,
      lockfileName,
      outdated: [],
      outdatedError: `Unsupported package manager: ${packageManager}`,
      auditFindings: [],
      auditError: `Unsupported package manager: ${packageManager}`,
      tests: null,
      build: null,
      executionLogs: logs,
    };
  }

  const hasLockfile = lockfileName !== null;
  if (!hasLockfile) {
    pushLog({
      command: 'check lockfile',
      level: 'warn',
      exitCode: null,
      durationMs: 0,
      message: 'Missing package-lock.json or npm-shrinkwrap.json. npm audit requires a lockfile.',
    });
  }

  const timeoutMs = params.timeoutMs ?? 60_000;

  // 1. npm outdated --json (exit code 1 simply means outdated deps exist)
  const outdated: NpmOutdatedEntry[] = [];
  let outdatedError: string | null = null;
  const outdatedRes = await execNpmCommand(['outdated', '--json'], params.cwd, timeoutMs);
  if (outdatedRes.timedOut) {
    outdatedError = `npm outdated timed out after ${timeoutMs}ms`;
    pushLog({
      command: 'npm outdated --json',
      level: 'error',
      exitCode: outdatedRes.exitCode,
      durationMs: outdatedRes.durationMs,
      message: outdatedError,
    });
  } else if (outdatedRes.spawnError) {
    outdatedError = outdatedRes.spawnError;
    pushLog({
      command: 'npm outdated --json',
      level: 'error',
      exitCode: outdatedRes.exitCode,
      durationMs: outdatedRes.durationMs,
      message: `npm outdated failed to start: ${outdatedError}`,
    });
  } else {
    const rawOut = outdatedRes.stdout.trim();
    if (!rawOut) {
      if (outdatedRes.exitCode && outdatedRes.exitCode > 1) {
        outdatedError = outdatedRes.stderr.trim() || `npm outdated exited with ${outdatedRes.exitCode}`;
        pushLog({
          command: 'npm outdated --json',
          level: 'warn',
          exitCode: outdatedRes.exitCode,
          durationMs: outdatedRes.durationMs,
          message: outdatedError,
        });
      } else {
        pushLog({
          command: 'npm outdated --json',
          level: 'info',
          exitCode: outdatedRes.exitCode,
          durationMs: outdatedRes.durationMs,
          message: 'All dependencies appear up to date or uninstalled.',
        });
      }
    } else {
      try {
        const parsed = JSON.parse(rawOut) as Record<
          string,
          { current?: string; wanted?: string; latest?: string; summary?: string }
        >;
        const errorSummary = (parsed as unknown as { error?: { summary?: string } }).error?.summary;
        if (errorSummary) {
          outdatedError = errorSummary;
          pushLog({
            command: 'npm outdated --json',
            level: 'warn',
            exitCode: outdatedRes.exitCode,
            durationMs: outdatedRes.durationMs,
            message: `npm outdated error: ${outdatedError}`,
          });
        } else {
          for (const [pkgName, info] of Object.entries(parsed)) {
            if (!info || typeof info !== 'object') continue;
            const current = info.current || 'uninstalled';
            const latest = info.latest || info.wanted || current;
            outdated.push({
              name: pkgName,
              currentVersion: current,
              wantedVersion: info.wanted || latest,
              latestVersion: latest,
              isOutdated: current !== latest,
            });
          }
          pushLog({
            command: 'npm outdated --json',
            level: 'info',
            exitCode: outdatedRes.exitCode,
            durationMs: outdatedRes.durationMs,
            message: `Identified ${outdated.length} outdated dependency entry(ies).`,
          });
        }
      } catch {
        outdatedError = 'Invalid JSON returned by npm outdated --json';
        pushLog({
          command: 'npm outdated --json',
          level: 'error',
          exitCode: outdatedRes.exitCode,
          durationMs: outdatedRes.durationMs,
          message: outdatedError,
        });
      }
    }
  }

  // 2. npm audit --json
  const auditFindings: NpmAuditVulnerability[] = [];
  let auditError: string | null = null;
  if (!hasLockfile) {
    auditError = 'Skipped npm audit because package-lock.json / npm-shrinkwrap.json is missing.';
    pushLog({
      command: 'npm audit --json',
      level: 'warn',
      exitCode: null,
      durationMs: 0,
      message: auditError,
    });
  } else {
    const auditRes = await execNpmCommand(['audit', '--json'], params.cwd, timeoutMs);
    if (auditRes.timedOut) {
      auditError = `npm audit timed out after ${timeoutMs}ms`;
      pushLog({
        command: 'npm audit --json',
        level: 'error',
        exitCode: auditRes.exitCode,
        durationMs: auditRes.durationMs,
        message: auditError,
      });
    } else if (auditRes.spawnError) {
      auditError = auditRes.spawnError;
      pushLog({
        command: 'npm audit --json',
        level: 'error',
        exitCode: auditRes.exitCode,
        durationMs: auditRes.durationMs,
        message: `npm audit failed to start: ${auditError}`,
      });
    } else {
      const rawAudit = auditRes.stdout.trim();
      if (!rawAudit) {
        auditError = auditRes.stderr.trim() || `npm audit produced empty output (exit ${auditRes.exitCode})`;
        pushLog({
          command: 'npm audit --json',
          level: 'warn',
          exitCode: auditRes.exitCode,
          durationMs: auditRes.durationMs,
          message: auditError,
        });
      } else {
        try {
          const parsed = JSON.parse(rawAudit) as {
            error?: { code?: string; summary?: string };
            vulnerabilities?: Record<
              string,
              {
                name?: string;
                severity?: string;
                range?: string;
                fixAvailable?: boolean | { name?: string; version?: string };
                via?: Array<string | { source?: number; url?: string; title?: string; severity?: string }>;
              }
            >;
          };
          if (parsed.error) {
            auditError = parsed.error.summary || parsed.error.code || 'npm audit network/registry error';
            pushLog({
              command: 'npm audit --json',
              level: 'warn',
              exitCode: auditRes.exitCode,
              durationMs: auditRes.durationMs,
              message: `npm audit error: ${auditError}`,
            });
          } else {
            for (const [pkgName, info] of Object.entries(parsed.vulnerabilities ?? {})) {
              const viaObj = (info.via ?? []).find(
                (v): v is { source?: number; url?: string; title?: string; severity?: string } =>
                  typeof v === 'object' && v !== null,
              );
              const advId = viaObj?.url
                ? viaObj.url.split('/').pop() || `GHSA-${pkgName}`
                : viaObj?.source
                  ? `GHSA-${viaObj.source}`
                  : `NPM-AUDIT-${pkgName}`;
              const recVer =
                typeof info.fixAvailable === 'object' && info.fixAvailable?.version
                  ? info.fixAvailable.version
                  : null;
              auditFindings.push({
                packageName: info.name || pkgName,
                advisoryId: advId,
                title: viaObj?.title || `Vulnerability in ${pkgName}`,
                severity: mapSeverity(viaObj?.severity || info.severity),
                installedVersion: info.range || 'detected',
                recommendedVersion: recVer,
              });
            }
            pushLog({
              command: 'npm audit --json',
              level: auditFindings.length > 0 ? 'warn' : 'info',
              exitCode: auditRes.exitCode,
              durationMs: auditRes.durationMs,
              message: `npm audit reported ${auditFindings.length} vulnerable package(s).`,
            });
          }
        } catch {
          auditError = 'Invalid JSON returned by npm audit --json';
          pushLog({
            command: 'npm audit --json',
            level: 'error',
            exitCode: auditRes.exitCode,
            durationMs: auditRes.durationMs,
            message: auditError,
          });
        }
      }
    }
  }

  let tests: CommandCheckOutcome | null = null;
  let build: CommandCheckOutcome | null = null;

  if (params.runTestsAndBuild) {
    const scripts = pkgParsed.scripts ?? {};
    const verification = await runVerificationCommands({
      cwd: params.cwd,
      scripts,
      timeoutMs,
      onLog: pushLog,
    });
    tests = verification.tests;
    build = verification.build;
  }

  return {
    packageManager: 'npm',
    supported: true,
    hasPackageJson: true,
    hasLockfile,
    lockfileName,
    outdated,
    outdatedError,
    auditFindings,
    auditError,
    tests,
    build,
    executionLogs: logs,
  };
}

export async function runVerificationCommands(params: {
  cwd: string;
  scripts?: Record<string, string>;
  timeoutMs?: number;
  onLog?: (log: CommandExecutionLog) => void;
}): Promise<{ tests: CommandCheckOutcome; build: CommandCheckOutcome }> {
  let scripts = params.scripts;
  if (!scripts) {
    try {
      const raw = await fs.readFile(path.join(params.cwd, 'package.json'), 'utf8');
      scripts = (JSON.parse(raw) as { scripts?: Record<string, string> }).scripts ?? {};
    } catch {
      scripts = {};
    }
  }

  const timeoutMs = params.timeoutMs ?? 90_000;
  const emit = (entry: Omit<CommandExecutionLog, 'ts'>) => {
    params.onLog?.({ ts: new Date().toISOString(), ...entry });
  };

  // Run npm test
  let tests: CommandCheckOutcome;
  const testScript = scripts['test']?.trim();
  if (!testScript || testScript.includes('no test specified')) {
    tests = {
      status: 'missing_script',
      exitCode: null,
      durationMs: 0,
      output: 'No valid "test" script defined in package.json.',
    };
    emit({
      command: 'npm test',
      level: 'warn',
      exitCode: null,
      durationMs: 0,
      message: tests.output,
    });
  } else {
    const res = await execNpmCommand(['test'], params.cwd, timeoutMs);
    if (res.timedOut) {
      tests = {
        status: 'timed_out',
        exitCode: res.exitCode,
        durationMs: res.durationMs,
        output: `npm test timed out after ${timeoutMs}ms`,
      };
    } else if (res.spawnError) {
      tests = {
        status: 'error',
        exitCode: null,
        durationMs: res.durationMs,
        output: res.spawnError,
      };
    } else {
      tests = {
        status: res.exitCode === 0 ? 'passed' : 'failed',
        exitCode: res.exitCode,
        durationMs: res.durationMs,
        output: (res.stdout + '\n' + res.stderr).trim().slice(-4000),
      };
    }
    emit({
      command: 'npm test',
      level: tests.status === 'passed' ? 'info' : 'error',
      exitCode: tests.exitCode,
      durationMs: tests.durationMs,
      message: `npm test ${tests.status} (exit=${tests.exitCode})`,
    });
  }

  // Run npm run build
  let build: CommandCheckOutcome;
  const buildScript = scripts['build']?.trim();
  if (!buildScript) {
    build = {
      status: 'missing_script',
      exitCode: null,
      durationMs: 0,
      output: 'No "build" script defined in package.json.',
    };
    emit({
      command: 'npm run build',
      level: 'warn',
      exitCode: null,
      durationMs: 0,
      message: build.output,
    });
  } else {
    const res = await execNpmCommand(['run', 'build'], params.cwd, timeoutMs);
    if (res.timedOut) {
      build = {
        status: 'timed_out',
        exitCode: res.exitCode,
        durationMs: res.durationMs,
        output: `npm run build timed out after ${timeoutMs}ms`,
      };
    } else if (res.spawnError) {
      build = {
        status: 'error',
        exitCode: null,
        durationMs: res.durationMs,
        output: res.spawnError,
      };
    } else {
      build = {
        status: res.exitCode === 0 ? 'passed' : 'failed',
        exitCode: res.exitCode,
        durationMs: res.durationMs,
        output: (res.stdout + '\n' + res.stderr).trim().slice(-4000),
      };
    }
    emit({
      command: 'npm run build',
      level: build.status === 'passed' ? 'info' : 'error',
      exitCode: build.exitCode,
      durationMs: build.durationMs,
      message: `npm run build ${build.status} (exit=${build.exitCode})`,
    });
  }

  return { tests, build };
}
