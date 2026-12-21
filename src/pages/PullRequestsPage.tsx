import { ExternalLink, RefreshCw, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  EmptyState,
  ErrorBanner,
  LoadingSkeleton,
  PageHeader,
  StatusText,
  formatDateTime,
} from '../components/ui/Primitives';
import { apiRequest } from '../lib/api';
import { subscribeToNightWatchEvents } from '../lib/sse';
import type { PullRequestItem } from '../types';

function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function PullRequestsPage() {
  const [prs, setPrs] = useState<PullRequestItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ pullRequests: PullRequestItem[] }>('/api/pull-requests');
      setPrs(res.pullRequests);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load pull requests');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const unsub = subscribeToNightWatchEvents((evt) => {
      if (evt.event === 'pr.created') {
        void load(true);
      }
    });
    return unsub;
  }, [load]);

  const handleSync = async (id: string) => {
    setSyncingId(id);
    try {
      await apiRequest(`/api/pull-requests/${id}/sync`, { method: 'POST' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to sync GitHub PR status');
    } finally {
      setSyncingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Pull Requests"
        description="Reviewable pull requests opened by NightWatch AI. Human approval and merge on GitHub are always required."
        actions={
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#222833] bg-[#111419] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-[#161A21]"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </button>
        }
      />

      <div className="flex items-center gap-2.5 rounded-lg border border-[#222833] bg-[#111419] px-4 py-3 text-xs text-slate-300">
        <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
        <span>
          Merge Protection Policy: NightWatch AI never automatically merges pull requests into your
          default or main branch.
        </span>
      </div>

      {loading ? <LoadingSkeleton rows={4} /> : null}
      {!loading && error ? <ErrorBanner message={error} onRetry={() => void load()} /> : null}

      {!loading && !error && prs.length === 0 ? (
        <EmptyState
          title="No pull requests opened yet"
          description="Approve a maintenance task and execute it via Tirion with GitHub credentials configured to create a reviewable Pull Request."
        />
      ) : null}

      {!loading && !error && prs.length > 0 ? (
        <div className="space-y-4">
          {prs.map((pr) => (
            <div
              key={pr.id}
              className="rounded-lg border border-[#222833] bg-[#111419] p-5 space-y-3"
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 font-mono">
                    <span>{pr.repositoryName}</span>
                    <span aria-hidden="true">·</span>
                    <span>{pr.branchName}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatDateTime(pr.createdAt)}</span>
                  </div>
                  <h3 className="mt-1 text-base font-semibold text-slate-100">{pr.title}</h3>
                  <p className="mt-1 text-sm text-slate-400">{pr.description}</p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={syncingId === pr.id}
                    onClick={() => void handleSync(pr.id)}
                    className="inline-flex items-center gap-1 rounded border border-[#222833] bg-[#090B0E] px-2.5 py-1.5 text-xs text-slate-300 hover:bg-[#161A21]"
                  >
                    <RefreshCw className="h-3 w-3" aria-hidden="true" />
                    {syncingId === pr.id ? 'Syncing...' : 'Sync Status'}
                  </button>
                  {isSafeHttpUrl(pr.url) ? (
                    <a
                      href={pr.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 whitespace-nowrap"
                    >
                      Open on GitHub
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    </a>
                  ) : null}
                </div>
              </div>

              {pr.changesSummary ? (
                <div className="rounded border border-[#222833] bg-[#090B0E] p-3 font-mono text-xs text-slate-300">
                  {pr.changesSummary}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-6 border-t border-[#222833] pt-3 text-xs">
                <div className="flex items-center gap-2">
                  <span className="text-slate-500">Tests:</span>
                  <StatusText status={pr.testsStatus} />
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-slate-500">SonarQube:</span>
                  <StatusText status={pr.sonarqubeStatus} />
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-slate-500">Risk:</span>
                  <StatusText status={pr.riskClassification} />
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-slate-500">Review Status:</span>
                  <StatusText status={pr.status} />
                </div>
                {pr.prePrChecks ? (
                  <div className="font-mono text-slate-400">
                    Pre-PR Gate: {pr.prePrChecks.passed ? 'All checks verified' : pr.prePrChecks.reasons.join('; ')}
                  </div>
                ) : null}
                {pr.operationKey ? (
                  <div className="font-mono text-slate-500">
                    Idempotency Key: {pr.operationKey}
                  </div>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
