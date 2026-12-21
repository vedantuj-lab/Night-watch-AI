import { Check, Play, Plus, RefreshCw, Sparkles, XCircle } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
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
import type { MaintenanceTask, Repository, TaskStatus } from '../types';

const TASK_STATUSES: Array<'all' | TaskStatus> = [
  'all',
  'Detected',
  'Investigating',
  'Waiting for approval',
  'In progress',
  'Verification',
  'Completed',
  'Failed',
  'Cancelled',
];

export function MaintenanceTasksPage() {
  const [tasks, setTasks] = useState<MaintenanceTask[]>([]);
  const [repos, setRepos] = useState<Repository[]>([]);
  const [statusFilter, setStatusFilter] = useState<'all' | TaskStatus>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [repoId, setRepoId] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [severity, setSeverity] = useState<'critical' | 'high' | 'medium' | 'low'>('medium');
  const [creating, setCreating] = useState(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const qs = statusFilter === 'all' ? '' : `?status=${encodeURIComponent(statusFilter)}`;
      const [tasksRes, reposRes] = await Promise.all([
        apiRequest<{ tasks: MaintenanceTask[] }>(`/api/maintenance${qs}`),
        apiRequest<{ repositories: Repository[] }>('/api/repositories'),
      ]);
      setTasks(tasksRes.tasks);
      setRepos(reposRes.repositories);
      if (reposRes.repositories.length > 0 && !repoId) {
        setRepoId(reposRes.repositories[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load maintenance tasks');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [statusFilter, repoId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let timer: number | null = null;
    const unsub = subscribeToNightWatchEvents((evt) => {
      if (evt.event === 'task.updated' || evt.event === 'workflow.stage' || evt.event === 'pr.created') {
        if (timer !== null) return;
        timer = window.setTimeout(() => {
          timer = null;
          void load(true);
        }, 450);
      }
    });
    return () => {
      unsub();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [load]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!repoId) return;
    setCreating(true);
    setActionError(null);
    try {
      await apiRequest('/api/maintenance', {
        method: 'POST',
        body: JSON.stringify({ repositoryId: repoId, title, description, severity }),
      });
      setTitle('');
      setDescription('');
      setShowCreateForm(false);
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to create task');
    } finally {
      setCreating(false);
    }
  };

  const handleInvestigate = async (taskId: string) => {
    setBusyTaskId(taskId);
    setActionError(null);
    try {
      await apiRequest(`/api/maintenance/${taskId}/investigate`, { method: 'POST' });
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Investigation failed');
      await load();
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleApprove = async (taskId: string) => {
    setBusyTaskId(taskId);
    setActionError(null);
    try {
      await apiRequest(`/api/maintenance/${taskId}/approve`, { method: 'POST' });
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Approval failed');
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleExecuteTirion = async (taskId: string) => {
    setBusyTaskId(taskId);
    setActionError(null);
    try {
      await apiRequest(`/api/maintenance/${taskId}/execute`, { method: 'POST' });
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Tirion execution failed');
      await load();
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleCancel = async (taskId: string) => {
    setBusyTaskId(taskId);
    setActionError(null);
    try {
      await apiRequest(`/api/maintenance/${taskId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'Cancelled' }),
      });
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to cancel task');
    } finally {
      setBusyTaskId(null);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Maintenance Tasks"
        description="Track detected repository issues from investigation through human approval, Tirion execution, and verification."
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
            {repos.length > 0 ? (
              <button
                type="button"
                onClick={() => setShowCreateForm((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-emerald-500 whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                New Task
              </button>
            ) : null}
          </div>
        }
      />

      {actionError ? <ErrorBanner message={actionError} /> : null}

      {showCreateForm ? (
        <form
          onSubmit={handleCreate}
          className="rounded-lg border border-[#222833] bg-[#111419] p-5 space-y-4"
        >
          <h2 className="text-sm font-semibold text-slate-100">Create Maintenance Task</h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="task-repo" className="block text-xs text-slate-400">
                Repository
              </label>
              <select
                id="task-repo"
                value={repoId}
                onChange={(e) => setRepoId(e.target.value)}
                className="mt-1.5 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-sm text-slate-100"
              >
                {repos.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.fullName}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="task-title" className="block text-xs text-slate-400">
                Title
              </label>
              <input
                id="task-title"
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Upgrade vulnerable dependency"
                className="mt-1.5 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-sm text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="task-severity" className="block text-xs text-slate-400">
                Severity
              </label>
              <select
                id="task-severity"
                value={severity}
                onChange={(e) =>
                  setSeverity(e.target.value as 'critical' | 'high' | 'medium' | 'low')
                }
                className="mt-1.5 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-sm text-slate-100"
              >
                <option value="critical">Critical</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            </div>
          </div>
          <div>
            <label htmlFor="task-desc" className="block text-xs text-slate-400">
              Issue Description
            </label>
            <textarea
              id="task-desc"
              required
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Describe the maintenance issue, failing test, or CVE advisory..."
              className="mt-1.5 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-sm text-slate-100"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              className="rounded-md border border-[#222833] px-3.5 py-2 text-xs text-slate-300 hover:bg-[#161A21]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              className="rounded-md bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-60"
            >
              {creating ? 'Creating...' : 'Create Task'}
            </button>
          </div>
        </form>
      ) : null}

      {/* Status Filter */}
      <div className="flex flex-wrap gap-1 rounded-md border border-[#222833] bg-[#111419] p-1">
        {TASK_STATUSES.map((st) => (
          <button
            key={st}
            type="button"
            onClick={() => setStatusFilter(st)}
            className={`rounded px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              statusFilter === st
                ? 'bg-[#1C222D] text-emerald-400'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {st === 'all' ? 'All Tasks' : st}
          </button>
        ))}
      </div>

      {loading ? <LoadingSkeleton rows={4} /> : null}
      {!loading && error ? <ErrorBanner message={error} onRetry={() => void load()} /> : null}

      {!loading && !error && tasks.length === 0 ? (
        <EmptyState
          title="No maintenance tasks found"
          description="Tasks are automatically created when repository scans discover critical/high advisories or outdated dependencies, or you can create one manually."
        />
      ) : null}

      {!loading && !error && tasks.length > 0 ? (
        <div className="space-y-3">
          {tasks.map((task) => {
            const busy = busyTaskId === task.id;
            return (
              <div
                key={task.id}
                className="rounded-lg border border-[#222833] bg-[#111419] p-5 space-y-3"
              >
                <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                      <span className="font-mono text-slate-500">{task.id.slice(0, 8)}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-slate-300">{task.repositoryName}</span>
                      <span aria-hidden="true">·</span>
                      <span>Risk: {task.riskLevel}</span>
                      <span aria-hidden="true">·</span>
                      <span>Agent: {task.assignedAgent || 'Unassigned'}</span>
                    </div>
                    <h3 className="text-base font-semibold text-slate-100">{task.title}</h3>
                    <p className="text-sm text-slate-400">{task.description}</p>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 shrink-0">
                    <StatusText status={task.severity} />
                    <StatusText status={task.status} />
                  </div>
                </div>

                {task.proposedResolution ? (
                  <div className="border-t border-[#222833] pt-3">
                    <div className="text-xs font-medium text-slate-400">Proposed Resolution</div>
                    <p className="mt-1 whitespace-pre-line text-xs leading-relaxed text-slate-300">
                      {task.proposedResolution}
                    </p>
                  </div>
                ) : null}

                {task.policyDecision && task.policyDecision.reasons?.length > 0 ? (
                  <div className="border-t border-[#222833] pt-3 text-xs text-slate-400">
                    <span className="font-medium text-slate-300">Risk Policy: </span>
                    {task.policyDecision.reasons.join(' ')}
                  </div>
                ) : null}

                {task.filesChanged && task.filesChanged.length > 0 ? (
                  <div className="border-t border-[#222833] pt-3 font-mono text-xs text-emerald-300">
                    Files changed: {task.filesChanged.join(', ')}
                  </div>
                ) : null}

                <div className="flex flex-col gap-3 border-t border-[#222833] pt-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums text-slate-500">
                    <span>Created: {formatDateTime(task.createdAt)}</span>
                    <span aria-hidden="true">·</span>
                    <span>Updated: {formatDateTime(task.updatedAt)}</span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {(task.status === 'Detected' || task.status === 'Failed') && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleInvestigate(task.id)}
                        className="inline-flex items-center gap-1.5 rounded border border-[#222833] bg-[#090B0E] px-3 py-1.5 text-xs font-medium text-violet-400 hover:bg-[#161A21] disabled:opacity-50"
                      >
                        <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                        {busy ? 'Working...' : 'Investigate'}
                      </button>
                    )}

                    {task.status === 'Waiting for approval' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleApprove(task.id)}
                        className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                      >
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        Approve Fix
                      </button>
                    )}

                    {(task.status === 'In progress' || task.status === 'Waiting for approval') && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleExecuteTirion(task.id)}
                        className="inline-flex items-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-950/30 px-3 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-950/60 disabled:opacity-50"
                      >
                        <Play className="h-3.5 w-3.5" aria-hidden="true" />
                        Delegate to Tirion
                      </button>
                    )}

                    {task.status !== 'Completed' && task.status !== 'Cancelled' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleCancel(task.id)}
                        className="inline-flex items-center gap-1.5 rounded border border-[#222833] bg-[#090B0E] px-2.5 py-1.5 text-xs text-slate-400 hover:text-rose-400 disabled:opacity-50"
                      >
                        <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                        Cancel
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
