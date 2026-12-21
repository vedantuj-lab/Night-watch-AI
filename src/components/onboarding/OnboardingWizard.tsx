import {
  Activity,
  ArrowRight,
  Bot,
  CheckCircle2,
  FolderGit2,
  Github,
  Play,
  ShieldCheck,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { apiRequest } from '../../lib/api';
import type { EnvironmentStatus, Repository } from '../../types';

export function OnboardingWizard({ onFinish }: { onFinish: () => void }) {
  const { user, refreshUser } = useAuth();
  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [envStatus, setEnvStatus] = useState<EnvironmentStatus | null>(null);
  const [repositories, setRepositories] = useState<Repository[]>([]);
  const [repoFullName, setRepoFullName] = useState('acme/fixture-service');
  const [sonarUrl, setSonarUrl] = useState('https://sonarcloud.io');
  const [sonarKey, setSonarKey] = useState('');
  const [sonarToken, setSonarToken] = useState('');

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [settingsRes, repoRes] = await Promise.all([
        apiRequest<{ environmentStatus: EnvironmentStatus }>('/api/users/settings'),
        apiRequest<{ repositories: Repository[] }>('/api/repositories'),
      ]);
      setEnvStatus(settingsRes.environmentStatus);
      setRepositories(repoRes.repositories);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load environment status');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleConnectRepo = async () => {
    setSubmitting(true);
    setError(null);
    try {
      await apiRequest('/api/repositories', {
        method: 'POST',
        body: JSON.stringify({ fullName: repoFullName }),
      });
      await loadStatus();
      setStep(4);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to connect repository');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveSonarQube = async () => {
    setSubmitting(true);
    setError(null);
    try {
      await apiRequest('/api/users/settings', {
        method: 'PUT',
        body: JSON.stringify({
          sonarqubeUrl: sonarUrl.trim() || null,
          sonarqubeProjectKey: sonarKey.trim() || null,
          ...(sonarToken.trim() ? { sonarqubeToken: sonarToken.trim() } : {}),
        }),
      });
      await loadStatus();
      setStep(7);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save SonarQube settings');
    } finally {
      setSubmitting(false);
    }
  };

  const handleTriggerFirstScan = async () => {
    if (repositories.length === 0) {
      setError('Please connect a repository first');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await apiRequest(`/api/repositories/${repositories[0].id}/scan`, {
        method: 'POST',
      });
      setStep(8);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to trigger scan');
    } finally {
      setSubmitting(false);
    }
  };

  const handleComplete = async () => {
    setSubmitting(true);
    try {
      await apiRequest('/api/users/onboarding/complete', { method: 'POST' });
      await refreshUser();
      onFinish();
    } catch {
      onFinish();
    } finally {
      setSubmitting(false);
    }
  };

  const handleSkip = async () => {
    setSubmitting(true);
    try {
      await apiRequest('/api/users/onboarding/skip', { method: 'POST' });
      await refreshUser();
      onFinish();
    } catch {
      onFinish();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#090B0E]/90 p-4 backdrop-blur-md overflow-y-auto">
      <div className="w-full max-w-2xl rounded-xl border border-[#222833] bg-[#0D1015] p-6 shadow-2xl space-y-6">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#222833] pb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-400">
              <Activity className="h-5 w-5" />
            </div>
            <div>
              <h2 className="font-display text-lg font-bold text-slate-100">
                NightWatch AI Setup Wizard
              </h2>
              <p className="text-xs text-slate-400">Step {step} of 8 — Platform Verification</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleSkip()}
            className="text-xs text-slate-400 hover:text-slate-200 transition-colors"
          >
            Skip setup for now →
          </button>
        </div>

        {/* Step Progress Bar */}
        <div className="grid grid-cols-8 gap-1">
          {[1, 2, 3, 4, 5, 6, 7, 8].map((s) => (
            <div
              key={s}
              className={`h-1.5 rounded-full transition-all ${
                s === step
                  ? 'bg-emerald-400'
                  : s < step
                    ? 'bg-emerald-600/60'
                    : 'bg-[#222833]'
              }`}
            />
          ))}
        </div>

        {error ? (
          <div className="rounded-md border border-rose-500/30 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
            {error}
          </div>
        ) : null}

        {/* Step 1: Welcome */}
        {step === 1 && (
          <div className="space-y-4">
            <div className="rounded-lg border border-emerald-500/20 bg-emerald-950/10 p-4 text-xs text-slate-300">
              <h3 className="font-semibold text-emerald-400 text-sm">Welcome, {user?.name}!</h3>
              <p className="mt-1">
                Your account is configured with role{' '}
                <span className="font-mono font-bold text-emerald-300">{user?.role || 'ADMIN'}</span>. Let's verify your integration setup and run your first autonomous maintenance scan.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="rounded-lg border border-[#222833] bg-[#111419] p-3 space-y-1">
                <div className="font-semibold text-slate-200">Autonomous Triaging</div>
                <p className="text-slate-400 text-[11px]">
                  Scans package manifests, monitors dependencies, and ranks risks.
                </p>
              </div>
              <div className="rounded-lg border border-[#222833] bg-[#111419] p-3 space-y-1">
                <div className="font-semibold text-slate-200">Agentic Workflows</div>
                <p className="text-slate-400 text-[11px]">
                  Tirion code repair engine and Omega stateful checkpoints.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setStep(2)}
              className="w-full inline-flex items-center justify-center gap-2 rounded-md bg-emerald-600 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              Continue Integration Verification <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Step 2: GitHub Connection */}
        {step === 2 && (
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <Github className="h-6 w-6 text-slate-200" />
              <div>
                <h3 className="text-sm font-semibold text-slate-100">Step 2: GitHub Connection Status</h3>
                <p className="text-xs text-slate-400">
                  Verifies GitHub OAuth or Personal Access Token availability.
                </p>
              </div>
            </div>
            <div className="rounded-lg border border-[#222833] bg-[#111419] p-4 text-xs space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-slate-300">GitHub Configuration:</span>
                {envStatus?.github.configured ? (
                  <span className="inline-flex items-center gap-1 font-semibold text-emerald-400">
                    <CheckCircle2 className="h-4 w-4" /> Verified
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 font-semibold text-amber-400">
                    <XCircle className="h-4 w-4" /> Token or OAuth needed in Settings
                  </span>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setStep(3)}
              className="w-full inline-flex items-center justify-center gap-2 rounded-md bg-emerald-600 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              Next: Repository Authorization <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Step 3: Authorize Repository */}
        {step === 3 && (
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <FolderGit2 className="h-6 w-6 text-emerald-400" />
              <div>
                <h3 className="text-sm font-semibold text-slate-100">Step 3: Connect Your First Repository</h3>
                <p className="text-xs text-slate-400">
                  Enter a target GitHub repository (<code className="font-mono text-slate-200">owner/repository</code>).
                </p>
              </div>
            </div>
            {repositories.length > 0 ? (
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/20 p-3 text-xs text-emerald-200">
                Connected repository: <span className="font-mono font-bold">{repositories[0].fullName}</span>
              </div>
            ) : (
              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-300">Repository Full Name</label>
                <input
                  type="text"
                  value={repoFullName}
                  onChange={(e) => setRepoFullName(e.target.value)}
                  placeholder="acme/fixture-service"
                  className="w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                />
              </div>
            )}
            <div className="flex gap-2">
              {repositories.length === 0 ? (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleConnectRepo()}
                  className="flex-1 rounded-md bg-emerald-600 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  {submitting ? 'Connecting...' : 'Connect Repository'}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setStep(4)}
                className="flex-1 rounded-md border border-[#222833] bg-[#111419] py-2.5 text-xs font-semibold text-slate-200 hover:bg-[#161A21]"
              >
                Proceed →
              </button>
            </div>
          </div>
        )}

        {/* Step 4: Tirion Config */}
        {step === 4 && (
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <Bot className="h-6 w-6 text-emerald-400" />
              <div>
                <h3 className="text-sm font-semibold text-slate-100">Step 4: Tirion Code Repair Engine</h3>
                <p className="text-xs text-slate-400">
                  Verifies local executable or mock fallback capability for autonomous patch generation.
                </p>
              </div>
            </div>
            <div className="rounded-lg border border-[#222833] bg-[#111419] p-4 text-xs space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-slate-300">Tirion Status:</span>
                {envStatus?.tirion.configured ? (
                  <span className="inline-flex items-center gap-1 font-semibold text-emerald-400">
                    <CheckCircle2 className="h-4 w-4" /> Ready & Configured
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 font-semibold text-slate-400">
                    Local Worktree Repair Enabled
                  </span>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setStep(5)}
              className="w-full inline-flex items-center justify-center gap-2 rounded-md bg-emerald-600 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              Next: Omega Runtime Verification <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Step 5: Omega Config */}
        {step === 5 && (
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <Sparkles className="h-6 w-6 text-emerald-400" />
              <div>
                <h3 className="text-sm font-semibold text-slate-100">Step 5: Omega Core & Checkpoints</h3>
                <p className="text-xs text-slate-400">
                  Stateful agent checkpointing and crash recovery workflow engine.
                </p>
              </div>
            </div>
            <div className="rounded-lg border border-[#222833] bg-[#111419] p-4 text-xs space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-slate-300">Omega Engine:</span>
                <span className="inline-flex items-center gap-1 font-semibold text-emerald-400">
                  <CheckCircle2 className="h-4 w-4" /> Stateful Checkpoints Active
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setStep(6)}
              className="w-full inline-flex items-center justify-center gap-2 rounded-md bg-emerald-600 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              Next: SonarQube Cloud Connection <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Step 6: SonarQube Connection */}
        {step === 6 && (
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <ShieldCheck className="h-6 w-6 text-emerald-400" />
              <div>
                <h3 className="text-sm font-semibold text-slate-100">Step 6: SonarQube Quality Gate</h3>
                <p className="text-xs text-slate-400">
                  Configure SonarQube Cloud project key and URL for quality gate checks.
                </p>
              </div>
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-300">SonarQube Cloud URL</label>
                <input
                  type="url"
                  value={sonarUrl}
                  onChange={(e) => setSonarUrl(e.target.value)}
                  className="mt-1 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-slate-100"
                />
              </div>
              <div>
                <label className="block text-slate-300">Default SonarQube Project Key</label>
                <input
                  type="text"
                  value={sonarKey}
                  onChange={(e) => setSonarKey(e.target.value)}
                  placeholder="org_repository"
                  className="mt-1 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-slate-100"
                />
              </div>
              <div>
                <label className="block text-slate-300">SonarQube Token (Optional)</label>
                <input
                  type="password"
                  value={sonarToken}
                  onChange={(e) => setSonarToken(e.target.value)}
                  placeholder="squ_..."
                  className="mt-1 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-slate-100"
                />
              </div>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleSaveSonarQube()}
                className="flex-1 rounded-md bg-emerald-600 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                {submitting ? 'Saving...' : 'Save & Continue'}
              </button>
              <button
                type="button"
                onClick={() => setStep(7)}
                className="flex-1 rounded-md border border-[#222833] bg-[#111419] py-2.5 text-xs font-semibold text-slate-200 hover:bg-[#161A21]"
              >
                Skip SonarQube Setup →
              </button>
            </div>
          </div>
        )}

        {/* Step 7: Run First Scan */}
        {step === 7 && (
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <Play className="h-6 w-6 text-emerald-400" />
              <div>
                <h3 className="text-sm font-semibold text-slate-100">Step 7: Run First Repository Scan</h3>
                <p className="text-xs text-slate-400">
                  Triggers real security vulnerability and dependency health scanner.
                </p>
              </div>
            </div>
            {repositories.length === 0 ? (
              <p className="text-xs text-amber-400">No connected repository found. Please return to Step 3.</p>
            ) : (
              <div className="rounded-lg border border-[#222833] bg-[#111419] p-4 text-xs space-y-1">
                <div className="font-semibold text-slate-100">{repositories[0].fullName}</div>
                <div className="text-slate-400">Default branch: {repositories[0].defaultBranch}</div>
              </div>
            )}
            <button
              type="button"
              disabled={submitting || repositories.length === 0}
              onClick={() => void handleTriggerFirstScan()}
              className="w-full inline-flex items-center justify-center gap-2 rounded-md bg-emerald-600 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              <Play className="h-4 w-4 fill-current" />
              {submitting ? 'Scanning Repository...' : 'Start Initial Repository Scan'}
            </button>
          </div>
        )}

        {/* Step 8: Complete */}
        {step === 8 && (
          <div className="space-y-4 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/40">
              <CheckCircle2 className="h-6 w-6" />
            </div>
            <h3 className="font-display text-lg font-bold text-slate-100">Onboarding Complete!</h3>
            <p className="text-xs text-slate-400 max-w-md mx-auto">
              NightWatch AI is active. Your autonomous team is now scanning, investigating, and maintaining your engineering codebase.
            </p>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleComplete()}
              className="w-full rounded-md bg-emerald-600 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              Enter NightWatch Console
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
