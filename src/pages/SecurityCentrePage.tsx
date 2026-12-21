import { PlusCircle, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  EmptyState,
  ErrorBanner,
  LoadingSkeleton,
  PageHeader,
  StatusText,
  formatDateTime,
} from '../components/ui/Primitives';
import { apiRequest } from '../lib/api';
import type { SecurityFinding } from '../types';

const SEVERITIES = ['all', 'critical', 'high', 'medium', 'low'] as const;

export function SecurityCentrePage() {
  const [findings, setFindings] = useState<SecurityFinding[]>([]);
  const [severityFilter, setSeverityFilter] = useState<(typeof SEVERITIES)[number]>('all');
  const [repoFilter, setRepoFilter] = useState<string>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [creatingTaskId, setCreatingTaskId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = severityFilter === 'all' ? '' : `?severity=${severityFilter}`;
      const res = await apiRequest<{ findings: SecurityFinding[] }>(`/api/security${qs}`);
      setFindings(res.findings);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load security findings');
    } finally {
      setLoading(false);
    }
  }, [severityFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const repositoryOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const f of findings) {
      map.set(f.repositoryId, f.repositoryName);
    }
    return Array.from(map.entries());
  }, [findings]);

  const visibleFindings = useMemo(() => {
    if (repoFilter === 'all') return findings;
    return findings.filter((f) => f.repositoryId === repoFilter);
  }, [findings, repoFilter]);

  const handleStatusChange = async (
    id: string,
    status: SecurityFinding['status'],
  ) => {
    setUpdatingId(id);
    setNotice(null);
    try {
      await apiRequest(`/api/security/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update finding status');
    } finally {
      setUpdatingId(null);
    }
  };

  const handleCreateTask = async (finding: SecurityFinding) => {
    setCreatingTaskId(finding.id);
    setNotice(null);
    setError(null);
    try {
      await apiRequest('/api/maintenance', {
        method: 'POST',
        body: JSON.stringify({
          repositoryId: finding.repositoryId,
          title: `Remediate ${finding.packageName} (${finding.advisoryId || finding.severity})`,
          description: `${finding.title}. Installed: ${finding.installedVersion}. Recommended fix version: ${
            finding.recommendedVersion || 'Inspect advisory'
          }.`,
          severity: finding.severity,
        }),
      });
      if (finding.status === 'open') {
        await apiRequest(`/api/security/${finding.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'in_remediation' }),
        });
      }
      setNotice(`Maintenance task created for ${finding.packageName} (${finding.repositoryName}).`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create maintenance task');
    } finally {
      setCreatingTaskId(null);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Security Centre"
        description="Known dependency vulnerabilities discovered by OSV.dev and GitHub Dependabot advisories, prioritized by severity."
        actions={
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#222833] bg-[#111419] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-[#161A21] whitespace-nowrap"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </button>
        }
      />

      {/* Interactive Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="group"
          aria-label="Filter by severity"
          className="inline-flex flex-wrap items-center gap-1 rounded-md border border-[#222833] bg-[#111419] p-1"
        >
          {SEVERITIES.map((sev) => (
            <button
              key={sev}
              type="button"
              onClick={() => setSeverityFilter(sev)}
              className={`rounded px-3 py-1.5 text-xs font-medium capitalize transition-colors whitespace-nowrap ${
                severityFilter === sev
                  ? 'bg-[#1C222D] text-emerald-400'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {sev === 'all' ? 'All Severities' : sev}
            </button>
          ))}
        </div>

        {repositoryOptions.length > 0 ? (
          <select
            aria-label="Filter by repository"
            value={repoFilter}
            onChange={(e) => setRepoFilter(e.target.value)}
            className="rounded-md border border-[#222833] bg-[#111419] px-3 py-2 text-xs text-slate-200 focus:border-emerald-500 focus:outline-none"
          >
            <option value="all">All Repositories</option>
            {repositoryOptions.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        ) : null}
      </div>

      {notice ? (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/20 px-4 py-3 text-xs text-emerald-200">
          {notice}
        </div>
      ) : null}

      {loading ? <LoadingSkeleton rows={5} /> : null}
      {!loading && error ? <ErrorBanner message={error} onRetry={() => void load()} /> : null}

      {!loading && !error && visibleFindings.length === 0 ? (
        <EmptyState
          title="No vulnerability findings match this filter"
          description="Run a repository scan in Repositories to query OSV.dev and GitHub advisories for your project manifests."
        />
      ) : null}

      {!loading && !error && visibleFindings.length > 0 ? (
        <div className="overflow-x-auto rounded-lg border border-[#222833] bg-[#111419]">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#222833] bg-[#0D1015] text-slate-400">
              <tr>
                <th className="px-4 py-3 font-medium">Vulnerability / Advisory</th>
                <th className="px-4 py-3 font-medium">Package</th>
                <th className="px-4 py-3 font-medium">Installed / Patch</th>
                <th className="px-4 py-3 font-medium">Severity</th>
                <th className="px-4 py-3 font-medium">Detected</th>
                <th className="px-4 py-3 font-medium text-right">Actions & Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#222833]">
              {visibleFindings.map((f) => (
                <tr key={f.id} className="hover:bg-[#161A21] transition-colors">
                  <td className="px-4 py-3.5 max-w-xs">
                    <div className="font-medium text-slate-100">{f.title}</div>
                    <div className="mt-1 flex items-center gap-2 font-mono text-slate-500">
                      <span>{f.advisoryId || 'No CVE ID'}</span>
                      <span aria-hidden="true">·</span>
                      <span>{f.repositoryName}</span>
                    </div>
                  </td>
                  <td className="px-4 py-3.5 font-mono text-slate-200">{f.packageName}</td>
                  <td className="px-4 py-3.5 font-mono tabular-nums">
                    <span className="text-rose-300">{f.installedVersion}</span>
                    <span className="mx-1.5 text-slate-500">→</span>
                    <span className="text-emerald-400">
                      {f.recommendedVersion || 'Inspect advisory'}
                    </span>
                  </td>
                  <td className="px-4 py-3.5 capitalize">
                    <StatusText status={f.severity} />
                  </td>
                  <td className="px-4 py-3.5 font-mono tabular-nums text-slate-400">
                    {formatDateTime(f.detectedAt)}
                  </td>
                  <td className="px-4 py-3.5 text-right">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        disabled={creatingTaskId === f.id || f.status === 'resolved'}
                        onClick={() => void handleCreateTask(f)}
                        className="inline-flex items-center gap-1 rounded border border-[#222833] bg-[#090B0E] px-2.5 py-1 text-xs text-emerald-400 hover:bg-[#161A21] disabled:opacity-40 whitespace-nowrap"
                      >
                        <PlusCircle className="h-3.5 w-3.5" aria-hidden="true" />
                        {creatingTaskId === f.id ? 'Creating...' : 'Create Task'}
                      </button>
                      <select
                        aria-label={`Remediation status for ${f.packageName}`}
                        value={f.status}
                        disabled={updatingId === f.id}
                        onChange={(e) =>
                          void handleStatusChange(f.id, e.target.value as SecurityFinding['status'])
                        }
                        className="rounded border border-[#222833] bg-[#090B0E] px-2.5 py-1 text-xs text-slate-200 focus:border-emerald-500 focus:outline-none"
                      >
                        <option value="open">Open</option>
                        <option value="triaged">Triaged</option>
                        <option value="in_remediation">In remediation</option>
                        <option value="resolved">Resolved</option>
                        <option value="ignored">Ignored</option>
                      </select>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
