import { Download, FilePlus2, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  EmptyState,
  ErrorBanner,
  LoadingSkeleton,
  MetricTile,
  PageHeader,
  StatusText,
  formatDateTime,
} from '../components/ui/Primitives';
import { apiRequest, getAuthToken } from '../lib/api';
import { subscribeToNightWatchEvents } from '../lib/sse';
import type { MorningReport } from '../types';

export function MorningReportsPage() {
  const [reports, setReports] = useState<MorningReport[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ reports: MorningReport[] }>('/api/reports');
      setReports(res.reports);
      if (res.reports.length > 0 && !selectedId) {
        setSelectedId(res.reports[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load morning reports');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [selectedId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let timer: number | null = null;
    const unsub = subscribeToNightWatchEvents((evt) => {
      if (evt.event === 'workflow.stage' && evt.data['stage'] === 'mark_completed') {
        if (timer !== null) return;
        timer = window.setTimeout(() => {
          timer = null;
          void load(true);
        }, 500);
      }
    });
    return () => {
      unsub();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [load]);

  const handleGenerate = async () => {
    setGenerating(true);
    setError(null);
    try {
      const res = await apiRequest<{ report: MorningReport }>('/api/reports/generate', {
        method: 'POST',
      });
      setSelectedId(res.report.id);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate morning report');
    } finally {
      setGenerating(false);
    }
  };

  const handleExport = async (report: MorningReport, format: 'json' | 'markdown') => {
    try {
      const token = getAuthToken();
      const resp = await fetch(`/api/reports/${report.id}/export?format=${format}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        credentials: 'include',
      });
      if (!resp.ok) throw new Error('Export failed');
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `nightwatch-report-${report.reportDate}.${format === 'markdown' ? 'md' : 'json'}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export report');
    }
  };

  const selected = reports.find((r) => r.id === selectedId) ?? reports[0] ?? null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Morning Reports"
        description="Daily and overnight maintenance briefings compiled directly from real execution, scan, and pull request records."
        actions={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void load()}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#222833] bg-[#111419] px-3 py-2 text-xs font-medium text-slate-200 hover:bg-[#161A21]"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Refresh
            </button>
            <button
              type="button"
              disabled={generating}
              onClick={() => void handleGenerate()}
              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-60 whitespace-nowrap"
            >
              <FilePlus2 className="h-3.5 w-3.5" aria-hidden="true" />
              {generating ? 'Generating...' : 'Generate Report'}
            </button>
          </div>
        }
      />

      {loading ? <LoadingSkeleton rows={4} /> : null}
      {!loading && error ? <ErrorBanner message={error} onRetry={() => void load()} /> : null}

      {!loading && !error && reports.length === 0 ? (
        <EmptyState
          title="No morning reports generated yet"
          description="Generate a report to summarize repository scans, discovered vulnerabilities, agent repairs, SonarQube results, and tasks requiring human review."
          actionLabel="Generate First Report"
          onAction={() => void handleGenerate()}
        />
      ) : null}

      {!loading && !error && selected ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Report History List */}
          <div className="rounded-lg border border-[#222833] bg-[#111419] divide-y divide-[#222833] lg:col-span-4">
            <div className="px-4 py-3 text-xs font-semibold text-slate-300">Report History</div>
            {reports.map((rep) => (
              <button
                key={rep.id}
                type="button"
                onClick={() => setSelectedId(rep.id)}
                className={`flex w-full items-center justify-between px-4 py-3 text-left text-xs transition-colors hover:bg-[#161A21] ${
                  selected.id === rep.id ? 'bg-[#161A21] text-emerald-400' : 'text-slate-300'
                }`}
              >
                <span className="font-mono font-medium">{rep.reportDate}</span>
                <span className="font-mono tabular-nums text-slate-500">
                  {formatDateTime(rep.createdAt)}
                </span>
              </button>
            ))}
          </div>

          {/* Selected Report Detail */}
          <div className="space-y-6 lg:col-span-8">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#222833] bg-[#111419] p-5">
              <div>
                <div className="font-mono text-xs text-slate-400">
                  Report Date: {selected.reportDate} · Generated {formatDateTime(selected.createdAt)}
                </div>
                <h2 className="mt-1 text-lg font-semibold text-slate-100">
                  Maintenance Execution Briefing
                </h2>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleExport(selected, 'markdown')}
                  className="inline-flex items-center gap-1.5 rounded border border-[#222833] bg-[#090B0E] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-[#161A21]"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  Export Markdown
                </button>
                <button
                  type="button"
                  onClick={() => void handleExport(selected, 'json')}
                  className="inline-flex items-center gap-1.5 rounded border border-[#222833] bg-[#090B0E] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-[#161A21]"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  Export JSON
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              <MetricTile label="Repos Scanned" value={selected.reportData.repositoriesScanned} />
              <MetricTile label="Issues Detected" value={selected.reportData.issuesDetected} />
              <MetricTile
                label="Vulnerabilities"
                value={selected.reportData.vulnerabilitiesDiscovered}
                tone={selected.reportData.vulnerabilitiesDiscovered > 0 ? 'crimson' : 'emerald'}
              />
              <MetricTile
                label="Deps Updated"
                value={selected.reportData.dependenciesUpdated}
              />
              <MetricTile
                label="Repairs Completed"
                value={selected.reportData.repairsCompleted}
                tone="emerald"
              />
              <MetricTile
                label="Tests Passed / Failed"
                value={`${selected.reportData.testsPassed} / ${selected.reportData.testsFailed}`}
              />
              <MetricTile
                label="PRs Created"
                value={selected.reportData.pullRequestsCreated}
                tone="violet"
              />
              <MetricTile
                label="Failed / Recovered"
                value={`${selected.reportData.failedJobs} / ${selected.reportData.recoveredJobs}`}
                tone={selected.reportData.failedJobs > 0 ? 'amber' : 'neutral'}
              />
            </div>

            <div className="rounded-lg border border-[#222833] bg-[#111419] p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-100">SonarQube Quality Results</h3>
              {selected.reportData.sonarqubeResults.length === 0 ? (
                <p className="text-xs text-slate-400">No repository scans evaluated yet.</p>
              ) : (
                <div className="divide-y divide-[#222833] text-xs">
                  {selected.reportData.sonarqubeResults.map((sq, idx) => (
                    <div key={idx} className="flex items-center justify-between gap-4 py-2.5">
                      <div>
                        <div className="font-mono text-slate-200">{sq.repository}</div>
                        <div className="text-slate-500">{sq.message}</div>
                      </div>
                      <StatusText status={sq.status} />
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-lg border border-[#222833] bg-[#111419] p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-100">
                Tasks Requiring Human Attention
              </h3>
              {selected.reportData.tasksRequiringAttention.length === 0 ? (
                <p className="text-xs text-slate-400">
                  No tasks currently awaiting human intervention.
                </p>
              ) : (
                <div className="divide-y divide-[#222833] text-xs">
                  {selected.reportData.tasksRequiringAttention.map((t) => (
                    <div key={t.id} className="flex items-center justify-between gap-4 py-2.5">
                      <div>
                        <div className="font-medium text-slate-200">{t.title}</div>
                        <div className="font-mono text-slate-500">{t.repository}</div>
                      </div>
                      <div className="flex items-center gap-3">
                        <StatusText status={t.severity} />
                        <StatusText status={t.status} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
