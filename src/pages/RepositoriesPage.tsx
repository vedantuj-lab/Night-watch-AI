import { ExternalLink, Play, Plus, RefreshCw, Save, ShieldCheck, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { HealthScoreBreakdown } from '../components/charts/HealthScoreChart';
import {
  EmptyState,
  ErrorBanner,
  LoadingSkeleton,
  PageHeader,
  StatusText,
  formatDateTime,
} from '../components/ui/Primitives';
import { apiRequest } from '../lib/api';
import { isTrustedOAuthOrigin } from '../lib/oauthOrigin';
import { subscribeToNightWatchEvents } from '../lib/sse';
import type { Repository } from '../types';

interface GitHubAvailableRepo {
  id: number;
  name: string;
  fullName: string;
  defaultBranch: string;
  language: string | null;
  private: boolean;
}

export function RepositoriesPage() {
  const [repos, setRepos] = useState<Repository[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [scanningId, setScanningId] = useState<string | null>(null);
  const [selectedRepoId, setSelectedRepoId] = useState<string | null>(null);

  const [fullNameInput, setFullNameInput] = useState('');
  const [sonarKeyInput, setSonarKeyInput] = useState('');
  const [scanFreqInput, setScanFreqInput] = useState<'hourly' | 'daily' | 'weekly' | 'manual'>('daily');
  const [connecting, setConnecting] = useState(false);

  const [oauthStatus, setOauthStatus] = useState<{
    oauthConfigured: boolean;
    oauthConnected: boolean;
    githubLogin: string | null;
    tokenConfigured: boolean;
  } | null>(null);
  const [availableRepos, setAvailableRepos] = useState<GitHubAvailableRepo[]>([]);
  const [loadingAvailable, setLoadingAvailable] = useState(false);
  const [oauthConnecting, setOauthConnecting] = useState(false);
  const [editFreq, setEditFreq] = useState<'hourly' | 'daily' | 'weekly' | 'manual'>('daily');
  const [editSonarKey, setEditSonarKey] = useState('');
  const [savingConfig, setSavingConfig] = useState(false);
  const [checkingSonar, setCheckingSonar] = useState(false);
  const [scanHistory, setScanHistory] = useState<
    Array<{ id: string; scanStatus: string; startedAt: string; completedAt: string | null }>
  >([]);

  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const loadData = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      setError(null);
      try {
        const [repoRes, oauthRes] = await Promise.all([
          apiRequest<{ repositories: Repository[] }>('/api/repositories'),
          apiRequest<{
            oauthConfigured: boolean;
            oauthConnected: boolean;
            githubLogin: string | null;
            tokenConfigured: boolean;
          }>('/api/repositories/github/oauth/status'),
        ]);
        setRepos(repoRes.repositories);
        setOauthStatus(oauthRes);
        if (repoRes.repositories.length > 0 && !selectedRepoId) {
          setSelectedRepoId(repoRes.repositories[0].id);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load repositories');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [selectedRepoId],
  );

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    let timer: number | null = null;
    const unsub = subscribeToNightWatchEvents((evt) => {
      if (evt.event === 'scan.progress' || evt.event === 'sonarqube.status') {
        if (timer !== null) return;
        timer = window.setTimeout(() => {
          timer = null;
          void loadData(true);
        }, 500);
      }
    });
    return () => {
      unsub();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [loadData]);

  const stopPolling = () => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!isTrustedOAuthOrigin(event.origin)) return;
      if (!popupRef.current || event.source !== popupRef.current) return;
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPolling();
        popupRef.current = null;
        setOauthConnecting(false);
        void loadData();
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopPolling();
        popupRef.current = null;
        setOauthConnecting(false);
        setActionError(event.data.error || 'GitHub authorization failed');
      }
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      stopPolling();
    };
  }, [loadData]);

  const handleGitHubOAuth = async () => {
    setActionError(null);
    setOauthConnecting(true);
    try {
      const { url } = await apiRequest<{ url: string }>('/api/repositories/github/oauth/url');
      const popup = window.open(url, 'github_oauth', 'width=640,height=720');
      if (!popup) {
        setOauthConnecting(false);
        setActionError('Popup was blocked by the browser. Allow popups to authorize GitHub.');
        return;
      }
      popupRef.current = popup;
      stopPolling();
      pollTimerRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopPolling();
        popupRef.current = null;
        setOauthConnecting(false);
        void loadData();
      }, 500);
    } catch (err) {
      setOauthConnecting(false);
      setActionError(err instanceof Error ? err.message : 'GitHub OAuth error');
    }
  };

  const handleFetchAuthorizedRepos = async () => {
    setLoadingAvailable(true);
    setActionError(null);
    try {
      const res = await apiRequest<{ repositories: GitHubAvailableRepo[] }>(
        '/api/repositories/github/repos',
      );
      setAvailableRepos(res.repositories);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to fetch GitHub repositories');
    } finally {
      setLoadingAvailable(false);
    }
  };

  const handleConnect = async (e: FormEvent) => {
    e.preventDefault();
    if (!fullNameInput.trim()) return;
    setConnecting(true);
    setActionError(null);
    try {
      const res = await apiRequest<{ repository: { id: string } }>('/api/repositories', {
        method: 'POST',
        body: JSON.stringify({
          fullName: fullNameInput.trim(),
          scanFrequency: scanFreqInput,
          scheduledScansEnabled: scanFreqInput !== 'manual',
          sonarqubeProjectKey: sonarKeyInput.trim() || null,
        }),
      });
      setFullNameInput('');
      setSonarKeyInput('');
      setSelectedRepoId(res.repository.id);
      await loadData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to connect repository');
    } finally {
      setConnecting(false);
    }
  };

  const handleScan = async (repoId: string) => {
    setScanningId(repoId);
    setActionError(null);
    try {
      await apiRequest(`/api/repositories/${repoId}/scan`, { method: 'POST' });
      await loadData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Repository scan failed');
    } finally {
      setScanningId(null);
    }
  };

  const handleToggleSchedule = async (repo: Repository) => {
    setActionError(null);
    try {
      await apiRequest(`/api/repositories/${repo.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ scheduledScansEnabled: !repo.scheduledScansEnabled }),
      });
      await loadData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to update schedule');
    }
  };

  const handleDisconnect = async (repoId: string) => {
    setActionError(null);
    try {
      await apiRequest(`/api/repositories/${repoId}`, { method: 'DELETE' });
      if (selectedRepoId === repoId) setSelectedRepoId(null);
      await loadData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to disconnect repository');
    }
  };

  const selectedRepo = repos.find((r) => r.id === selectedRepoId) ?? repos[0] ?? null;

  useEffect(() => {
    if (!selectedRepo) {
      setScanHistory([]);
      return;
    }
    setEditFreq(selectedRepo.scanFrequency);
    setEditSonarKey(selectedRepo.sonarqubeProjectKey || '');
    apiRequest<{
      scans: Array<{ id: string; scanStatus: string; startedAt: string; completedAt: string | null }>;
    }>(`/api/repositories/${selectedRepo.id}/scans`)
      .then((res) => setScanHistory(res.scans))
      .catch(() => setScanHistory([]));
  }, [selectedRepo]);

  const handleSaveRepoConfig = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedRepo) return;
    setSavingConfig(true);
    setActionError(null);
    try {
      await apiRequest(`/api/repositories/${selectedRepo.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          scanFrequency: editFreq,
          scheduledScansEnabled: editFreq !== 'manual',
          sonarqubeProjectKey: editSonarKey.trim() || null,
        }),
      });
      await loadData(true);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to update repository configuration');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleCheckSonarQube = async (repoId: string) => {
    setCheckingSonar(true);
    setActionError(null);
    try {
      await apiRequest(`/api/sonarqube/evaluate/${repoId}`);
      await loadData(true);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'SonarQube evaluation failed');
    } finally {
      setCheckingSonar(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Repository Management"
        description="Connect GitHub repositories, configure scanning preferences, and inspect deterministic health component scores."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {oauthStatus?.oauthConfigured && !oauthStatus.oauthConnected ? (
              <button
                type="button"
                onClick={handleGitHubOAuth}
                disabled={oauthConnecting}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#222833] bg-[#111419] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-[#161A21] whitespace-nowrap"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                {oauthConnecting ? 'Authorizing GitHub...' : 'Connect GitHub OAuth'}
              </button>
            ) : null}
            {(oauthStatus?.oauthConnected || oauthStatus?.tokenConfigured) ? (
              <button
                type="button"
                onClick={handleFetchAuthorizedRepos}
                disabled={loadingAvailable}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#222833] bg-[#111419] px-3.5 py-2 text-xs font-medium text-emerald-400 hover:bg-[#161A21] whitespace-nowrap"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                {loadingAvailable ? 'Loading GitHub...' : 'Browse Authorized Repos'}
              </button>
            ) : null}
          </div>
        }
      />

      {actionError ? <ErrorBanner message={actionError} /> : null}

      {/* Connect Form */}
      <form
        onSubmit={handleConnect}
        className="rounded-lg border border-[#222833] bg-[#111419] p-5 space-y-4"
      >
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="text-sm font-semibold text-slate-100">Connect GitHub Repository</h2>
          <div className="text-xs text-slate-400">
            {oauthStatus?.oauthConnected
              ? `GitHub OAuth connected (${oauthStatus.githubLogin ?? 'authorized'})`
              : oauthStatus?.tokenConfigured
                ? 'Server or personal GitHub token configured'
                : 'Public repositories work directly; add a token in Settings for private repos'}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
          <div className="md:col-span-5">
            <label htmlFor="repo-fullname" className="block text-xs text-slate-400">
              Repository (owner/name or GitHub URL)
            </label>
            <input
              id="repo-fullname"
              type="text"
              required
              value={fullNameInput}
              onChange={(e) => setFullNameInput(e.target.value)}
              placeholder="facebook/react"
              className="mt-1.5 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
            />
          </div>
          <div className="md:col-span-3">
            <label htmlFor="repo-freq" className="block text-xs text-slate-400">
              Scan Schedule
            </label>
            <select
              id="repo-freq"
              value={scanFreqInput}
              onChange={(e) =>
                setScanFreqInput(e.target.value as 'hourly' | 'daily' | 'weekly' | 'manual')
              }
              className="mt-1.5 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
            >
              <option value="hourly">Hourly</option>
              <option value="daily">Daily (Overnight)</option>
              <option value="weekly">Weekly</option>
              <option value="manual">Manual only</option>
            </select>
          </div>
          <div className="md:col-span-2">
            <label htmlFor="repo-sonar" className="block text-xs text-slate-400">
              SonarQube Key
            </label>
            <input
              id="repo-sonar"
              type="text"
              value={sonarKeyInput}
              onChange={(e) => setSonarKeyInput(e.target.value)}
              placeholder="Optional"
              className="mt-1.5 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
            />
          </div>
          <div className="flex items-end md:col-span-2">
            <button
              type="submit"
              disabled={connecting}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-60 transition-colors whitespace-nowrap"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              {connecting ? 'Connecting...' : 'Connect'}
            </button>
          </div>
        </div>

        {availableRepos.length > 0 ? (
          <div className="border-t border-[#222833] pt-3">
            <div className="text-xs font-medium text-slate-400">
              Select from authorized GitHub repositories:
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              {availableRepos.slice(0, 12).map((ar) => (
                <button
                  key={ar.id}
                  type="button"
                  onClick={() => setFullNameInput(ar.fullName)}
                  className="rounded border border-[#222833] bg-[#090B0E] px-2.5 py-1 text-xs font-mono text-slate-300 hover:border-emerald-500/50 hover:text-emerald-300"
                >
                  {ar.fullName}
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </form>

      {loading ? <LoadingSkeleton rows={4} /> : null}
      {!loading && error ? <ErrorBanner message={error} onRetry={() => void loadData()} /> : null}

      {!loading && !error && repos.length === 0 ? (
        <EmptyState
          title="No repositories connected"
          description="Enter any GitHub owner/repository above (e.g. expressjs/express) or connect GitHub OAuth to import your authorized repositories."
        />
      ) : null}

      {!loading && !error && repos.length > 0 ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Repository Table */}
          <div className="overflow-x-auto rounded-lg border border-[#222833] bg-[#111419] lg:col-span-8">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#222833] bg-[#0D1015] text-slate-400">
                <tr>
                  <th className="px-4 py-3 font-medium">Repository</th>
                  <th className="px-4 py-3 font-medium">Deps / Security</th>
                  <th className="px-4 py-3 font-medium">Build</th>
                  <th className="px-4 py-3 font-medium text-right">Health</th>
                  <th className="px-4 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#222833]">
                {repos.map((repo) => (
                  <tr
                    key={repo.id}
                    onClick={() => setSelectedRepoId(repo.id)}
                    className={`cursor-pointer transition-colors hover:bg-[#161A21] ${
                      selectedRepo?.id === repo.id ? 'bg-[#161A21]' : ''
                    }`}
                  >
                    <td className="px-4 py-3.5">
                      <div className="font-mono font-medium text-slate-100">{repo.fullName}</div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-slate-500">
                        <span className="font-mono">{repo.defaultBranch}</span>
                        <span aria-hidden="true">·</span>
                        <span>{repo.language || 'Unknown'}</span>
                        <span aria-hidden="true">·</span>
                        <span>Last scan: {formatDateTime(repo.lastScanAt)}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="text-slate-300">{repo.dependencyStatus}</div>
                      <div className="mt-1">
                        <StatusText status={repo.securityStatus} />
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <StatusText status={repo.buildStatus} />
                      <div className="mt-1 text-slate-500">
                        Schedule: {repo.scheduledScansEnabled ? repo.scanFrequency : 'Disabled'}
                      </div>
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono tabular-nums font-semibold text-slate-100">
                      {repo.healthScore !== null ? `${repo.healthScore}/100` : 'Insufficient data'}
                    </td>
                    <td className="px-4 py-3.5 text-right" onClick={(e) => e.stopPropagation()}>
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleScan(repo.id)}
                          disabled={scanningId === repo.id}
                          title="Run scan now"
                          className="inline-flex items-center gap-1 rounded border border-[#222833] bg-[#090B0E] px-2.5 py-1 text-xs font-medium text-emerald-400 hover:bg-[#1A202C] disabled:opacity-50 whitespace-nowrap"
                        >
                          <Play className="h-3 w-3" aria-hidden="true" />
                          {scanningId === repo.id ? 'Scanning...' : 'Scan'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleToggleSchedule(repo)}
                          className="rounded border border-[#222833] bg-[#090B0E] px-2 py-1 text-xs text-slate-300 hover:bg-[#1A202C] whitespace-nowrap"
                        >
                          {repo.scheduledScansEnabled ? 'Pause' : 'Enable'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDisconnect(repo.id)}
                          aria-label={`Disconnect ${repo.fullName}`}
                          className="rounded border border-[#222833] bg-[#090B0E] p-1.5 text-slate-400 hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Selected Repository Health Breakdown, SonarQube & Scanner Logs */}
          <div className="rounded-lg border border-[#222833] bg-[#111419] p-5 lg:col-span-4 space-y-5">
            {selectedRepo ? (
              <>
                <div className="space-y-4">
                  <div className="border-b border-[#222833] pb-3">
                    <div className="text-xs text-slate-400">Selected Repository</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold text-slate-100">
                      {selectedRepo.fullName}
                    </div>
                    {selectedRepo.packageManager || selectedRepo.commitSha ? (
                      <div className="mt-1 font-mono text-[11px] text-slate-500">
                        PM: {selectedRepo.packageManager || 'unknown'} · HEAD:{' '}
                        {selectedRepo.commitSha ? selectedRepo.commitSha.slice(0, 8) : 'n/a'}
                      </div>
                    ) : null}
                  </div>
                  <HealthScoreBreakdown report={selectedRepo.healthReport} />
                </div>

                <div className="border-t border-[#222833] pt-4 text-xs space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-200">SonarQube Quality Gate</span>
                    <StatusText status={selectedRepo.sonarStatus} />
                  </div>
                  <div className="font-mono text-slate-400">
                    Lifecycle: {selectedRepo.sonarAnalysisStatus || 'Analysis unavailable'}
                  </div>
                  <button
                    type="button"
                    disabled={checkingSonar}
                    onClick={() => void handleCheckSonarQube(selectedRepo.id)}
                    className="inline-flex items-center gap-1.5 rounded border border-[#222833] bg-[#090B0E] px-2.5 py-1.5 text-xs text-emerald-400 hover:bg-[#161A21] disabled:opacity-50"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    {checkingSonar ? 'Checking Gate...' : 'Check SonarQube Gate'}
                  </button>
                </div>

                {/* Inline Configuration Form */}
                <form
                  onSubmit={handleSaveRepoConfig}
                  className="border-t border-[#222833] pt-4 space-y-3 text-xs"
                >
                  <div className="font-semibold text-slate-200">Repository Scan & Quality Settings</div>
                  <div>
                    <label htmlFor="edit-repo-freq" className="block text-slate-400">
                      Scan Frequency
                    </label>
                    <select
                      id="edit-repo-freq"
                      value={editFreq}
                      onChange={(e) =>
                        setEditFreq(e.target.value as 'hourly' | 'daily' | 'weekly' | 'manual')
                      }
                      className="mt-1 w-full rounded border border-[#222833] bg-[#090B0E] px-2.5 py-1.5 text-xs text-slate-100"
                    >
                      <option value="hourly">Hourly</option>
                      <option value="daily">Daily (Overnight)</option>
                      <option value="weekly">Weekly</option>
                      <option value="manual">Manual only</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="edit-repo-sonar" className="block text-slate-400">
                      SonarQube Project Key
                    </label>
                    <input
                      id="edit-repo-sonar"
                      type="text"
                      value={editSonarKey}
                      onChange={(e) => setEditSonarKey(e.target.value)}
                      placeholder="org_repository"
                      className="mt-1 w-full rounded border border-[#222833] bg-[#090B0E] px-2.5 py-1.5 text-xs text-slate-100"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={savingConfig}
                    className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-60"
                  >
                    <Save className="h-3.5 w-3.5" aria-hidden="true" />
                    {savingConfig ? 'Saving...' : 'Save Settings'}
                  </button>
                </form>

                {selectedRepo.outdatedPackages && selectedRepo.outdatedPackages.length > 0 ? (
                  <div className="border-t border-[#222833] pt-4 space-y-2">
                    <div className="text-xs font-semibold text-slate-200">
                      Outdated Dependencies ({selectedRepo.outdatedPackages.length})
                    </div>
                    <div className="max-h-[160px] overflow-y-auto divide-y divide-[#222833] rounded border border-[#222833] bg-[#090B0E] text-[11px] font-mono">
                      {selectedRepo.outdatedPackages.map((dep) => (
                        <div key={dep.name} className="flex items-center justify-between px-2.5 py-1.5 gap-2">
                          <span className="truncate text-slate-200">{dep.name}</span>
                          <span className="shrink-0 text-slate-400">
                            {dep.current} → <span className="text-emerald-400">{dep.latest}</span>
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {scanHistory.length > 0 ? (
                  <div className="border-t border-[#222833] pt-4 space-y-2">
                    <div className="text-xs font-semibold text-slate-200">Recent Scan History</div>
                    <div className="space-y-1.5 text-[11px] font-mono">
                      {scanHistory.slice(0, 5).map((s) => (
                        <div key={s.id} className="flex items-center justify-between text-slate-400">
                          <StatusText status={s.scanStatus} />
                          <span>{formatDateTime(s.startedAt)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {selectedRepo.executionLogs && selectedRepo.executionLogs.length > 0 ? (
                  <div className="border-t border-[#222833] pt-4 space-y-2">
                    <div className="text-xs font-semibold text-slate-200">
                      Latest Scanner Command Logs
                    </div>
                    <div className="max-h-[220px] overflow-y-auto rounded border border-[#222833] bg-[#090B0E] p-2.5 font-mono text-[11px] space-y-1.5">
                      {selectedRepo.executionLogs.map((log, i) => (
                        <div key={i} className="leading-snug">
                          <span
                            className={
                              log.level === 'error'
                                ? 'text-rose-400'
                                : log.level === 'warn'
                                  ? 'text-amber-400'
                                  : 'text-emerald-400'
                            }
                          >
                            [{log.command}]
                          </span>{' '}
                          <span className="text-slate-300">{log.message}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
