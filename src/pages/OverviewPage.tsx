import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { VulnerabilityDistributionChart } from '../components/charts/HealthScoreChart';
import type { DashboardRoute } from '../components/layout/DashboardLayout';
import {
  EmptyState,
  ErrorBanner,
  LoadingSkeleton,
  MetricTile,
  PageHeader,
  StatusText,
  formatDateTime,
} from '../components/ui/Primitives';
import { apiRequest } from '../lib/api';
import { subscribeToNightWatchEvents } from '../lib/sse';
import type { OverviewResponse } from '../types';

export function OverviewPage({ onNavigate }: { onNavigate: (route: DashboardRoute) => void }) {
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<OverviewResponse>('/api/overview');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load overview metrics');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let timer: number | null = null;
    const unsub = subscribeToNightWatchEvents((evt) => {
      if (
        evt.event === 'scan.progress' ||
        evt.event === 'workflow.stage' ||
        evt.event === 'pr.created' ||
        evt.event === 'recovery.event' ||
        evt.event === 'task.updated'
      ) {
        if (timer !== null) return;
        timer = window.setTimeout(() => {
          timer = null;
          void load(true);
        }, 600);
      }
    });
    return () => {
      unsub();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [load]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Overview Dashboard"
        description="Real-time operational metrics compiled from connected repositories, scanners, and agent executions."
        actions={
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-2 rounded-md border border-[#222833] bg-[#111419] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-[#161A21] transition-colors whitespace-nowrap"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </button>
        }
      />

      {loading ? <LoadingSkeleton rows={5} /> : null}
      {!loading && error ? <ErrorBanner message={error} onRetry={() => void load()} /> : null}

      {!loading && !error && data && !data.hasRepositories ? (
        <EmptyState
          title="No repositories connected yet"
          description="Connect a GitHub repository to begin dependency analysis, vulnerability detection, and deterministic health scoring. NightWatch AI never displays simulated metrics."
          actionLabel="Connect Repository"
          onAction={() => onNavigate('repositories')}
        />
      ) : null}

      {!loading && !error && data && data.hasRepositories ? (
        <div className="space-y-6">
          {/* Primary KPI Grid */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <MetricTile
              label="Repository Health Score"
              value={
                data.metrics.repositoryHealthScore !== null
                  ? `${data.metrics.repositoryHealthScore}/100`
                  : 'Insufficient data'
              }
              detail="Deterministic weighted average"
              tone={
                data.metrics.repositoryHealthScore === null
                  ? 'amber'
                  : data.metrics.repositoryHealthScore >= 80
                    ? 'emerald'
                    : data.metrics.repositoryHealthScore >= 55
                      ? 'amber'
                      : 'crimson'
              }
            />
            <MetricTile
              label="Connected Repositories"
              value={data.metrics.connectedRepositories}
              detail="Monitored GitHub targets"
            />
            <MetricTile
              label="Active Agents"
              value={data.metrics.activeAgents}
              detail="Currently running executions"
              tone="violet"
            />
            <MetricTile
              label="Open Vulnerabilities"
              value={data.metrics.openVulnerabilities}
              detail="Unresolved security findings"
              tone={data.metrics.openVulnerabilities > 0 ? 'crimson' : 'emerald'}
            />
            <MetricTile
              label="Total Maintenance Tasks"
              value={data.metrics.totalMaintenanceTasks}
              detail="Detected & queued items"
            />
            <MetricTile
              label="Successful Repairs"
              value={data.metrics.successfulRepairs}
              detail="Completed maintenance tasks"
              tone="emerald"
            />
            <MetricTile
              label="Failed Verification Checks"
              value={data.metrics.failedVerificationChecks}
              detail="Failed tasks or test suites"
              tone={data.metrics.failedVerificationChecks > 0 ? 'crimson' : 'neutral'}
            />
            <MetricTile
              label="Pending Pull Requests"
              value={data.metrics.pendingPullRequests}
              detail="Awaiting human review (no auto-merge)"
              tone="amber"
            />
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Vulnerability Chart */}
            <div className="rounded-lg border border-[#222833] bg-[#111419] p-5 lg:col-span-6">
              <VulnerabilityDistributionChart counts={data.vulnerabilityBreakdown} />
            </div>

            {/* Integration Readiness Summary */}
            <div className="rounded-lg border border-[#222833] bg-[#111419] p-5 lg:col-span-6">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-100">Integration Status</h2>
                <button
                  type="button"
                  onClick={() => onNavigate('settings')}
                  className="text-xs font-medium text-emerald-400 hover:text-emerald-300"
                >
                  Configure
                </button>
              </div>
              <div className="mt-4 divide-y divide-[#222833] text-xs">
                <div className="flex items-center justify-between py-2.5">
                  <span className="text-slate-300">Storage Backend</span>
                  <span className="font-mono text-slate-200">{data.environmentStatus.databaseMode}</span>
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <span className="text-slate-300">GitHub Integration</span>
                  <StatusText
                    status={data.environmentStatus.github.configured ? 'Configured' : 'not_configured'}
                  />
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <span className="text-slate-300">Tirion Coding Agent</span>
                  <StatusText
                    status={data.environmentStatus.tirion.configured ? 'Configured' : 'not_configured'}
                  />
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <span className="text-slate-300">Omega Orchestration</span>
                  <StatusText
                    status={data.environmentStatus.omega.configured ? 'Configured' : 'Local checkpoints'}
                  />
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <span className="text-slate-300">SonarQube Cloud</span>
                  <StatusText
                    status={data.environmentStatus.sonarqube.configured ? 'Configured' : 'not_configured'}
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Latest Execution */}
            <div className="rounded-lg border border-[#222833] bg-[#111419] p-5 lg:col-span-6">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-100">Latest Execution</h2>
                <button
                  type="button"
                  onClick={() => onNavigate('agents')}
                  className="text-xs font-medium text-emerald-400 hover:text-emerald-300"
                >
                  View Activity
                </button>
              </div>
              {data.latestExecution ? (
                <div className="mt-4 space-y-2 text-sm">
                  <div className="flex items-center justify-between gap-4">
                    <span className="font-medium text-slate-200 truncate">
                      {data.latestExecution.taskTitle}
                    </span>
                    <StatusText status={data.latestExecution.status} />
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                    <span>{data.latestExecution.agentName}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">{data.latestExecution.repositoryName}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {formatDateTime(data.latestExecution.startedAt)}
                    </span>
                  </div>
                  {data.latestExecution.errorMessage ? (
                    <div className="mt-2 text-xs text-rose-300">{data.latestExecution.errorMessage}</div>
                  ) : null}
                </div>
              ) : (
                <p className="mt-4 text-xs text-slate-400">
                  No agent executions recorded yet. Investigate a maintenance task to start an agent run.
                </p>
              )}
            </div>

            {/* Latest Morning Report */}
            <div className="rounded-lg border border-[#222833] bg-[#111419] p-5 lg:col-span-6">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-100">Latest Morning Report</h2>
                <button
                  type="button"
                  onClick={() => onNavigate('reports')}
                  className="text-xs font-medium text-emerald-400 hover:text-emerald-300"
                >
                  Open Reports
                </button>
              </div>
              {data.latestMorningReport ? (
                <div className="mt-4 space-y-3">
                  <div className="flex items-center justify-between text-xs text-slate-400">
                    <span className="font-mono">{data.latestMorningReport.reportDate}</span>
                    <span className="font-mono tabular-nums">
                      {formatDateTime(data.latestMorningReport.createdAt)}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-3 border-t border-[#222833] pt-3 text-xs">
                    <div>
                      <div className="text-slate-400">Scanned</div>
                      <div className="mt-1 font-mono text-base font-semibold tabular-nums text-slate-100">
                        {data.latestMorningReport.reportData.repositoriesScanned}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-400">Vulnerabilities</div>
                      <div className="mt-1 font-mono text-base font-semibold tabular-nums text-slate-100">
                        {data.latestMorningReport.reportData.vulnerabilitiesDiscovered}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-400">PRs Opened</div>
                      <div className="mt-1 font-mono text-base font-semibold tabular-nums text-slate-100">
                        {data.latestMorningReport.reportData.pullRequestsCreated}
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <p className="mt-4 text-xs text-slate-400">
                  No morning report generated yet. Visit Morning Reports to compile one from execution logs.
                </p>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
