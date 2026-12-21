import { RefreshCw, RotateCcw } from 'lucide-react';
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
import type { AgentExecution, AgentSummary, RecoveryEventItem, WorkflowItem } from '../types';

export function AgentActivityPage() {
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [executions, setExecutions] = useState<AgentExecution[]>([]);
  const [workflows, setWorkflows] = useState<WorkflowItem[]>([]);
  const [recoveryEvents, setRecoveryEvents] = useState<RecoveryEventItem[]>([]);
  const [omegaStages, setOmegaStages] = useState<string[]>([]);
  const [omegaNote, setOmegaNote] = useState<string>('');
  const [tirionNote, setTirionNote] = useState<string>('');
  const [tirionCli, setTirionCli] = useState<string>('');
  const [selectedExecId, setSelectedExecId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [recoveringId, setRecoveringId] = useState<string | null>(null);
  const [streamConnected, setStreamConnected] = useState(false);

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      setError(null);
      try {
        const [agentRes, wfRes] = await Promise.all([
          apiRequest<{
            agents: AgentSummary[];
            executions: AgentExecution[];
            integrations: {
              tirion: { message: string; cliInvocation?: string };
              omega: { message: string; stages?: string[] };
            };
          }>('/api/agents'),
          apiRequest<{
            workflows: WorkflowItem[];
            recoveryEvents?: RecoveryEventItem[];
          }>('/api/workflows'),
        ]);
        setAgents(agentRes.agents);
        setExecutions(agentRes.executions);
        setWorkflows(wfRes.workflows);
        setRecoveryEvents(wfRes.recoveryEvents ?? []);
        setTirionNote(agentRes.integrations.tirion.message);
        setTirionCli(agentRes.integrations.tirion.cliInvocation || 'tirion --prompt "<instruction>"');
        setOmegaNote(agentRes.integrations.omega.message);
        setOmegaStages(agentRes.integrations.omega.stages ?? []);
        if (agentRes.executions.length > 0 && !selectedExecId) {
          setSelectedExecId(agentRes.executions[0].id);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load agent activity');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [selectedExecId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let refreshTimeout: number | null = null;
    const scheduleRefresh = () => {
      if (refreshTimeout !== null) return;
      refreshTimeout = window.setTimeout(() => {
        refreshTimeout = null;
        void load(true);
      }, 450);
    };

    const unsubscribe = subscribeToNightWatchEvents(
      (evt) => {
        if (
          evt.event === 'agent.log' ||
          evt.event === 'workflow.stage' ||
          evt.event === 'recovery.event' ||
          evt.event === 'task.updated'
        ) {
          scheduleRefresh();
        }
      },
      setStreamConnected,
    );

    return () => {
      unsubscribe();
      if (refreshTimeout !== null) window.clearTimeout(refreshTimeout);
    };
  }, [load]);

  const handleRecoverWorkflow = async (wfId: string) => {
    setRecoveringId(wfId);
    setError(null);
    try {
      await apiRequest(`/api/workflows/${wfId}/recover`, { method: 'POST' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to recover workflow');
    } finally {
      setRecoveringId(null);
    }
  };

  const selectedExecution =
    executions.find((e) => e.id === selectedExecId) ?? executions[0] ?? null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Agent Activity & Omega Workflows"
        description="Inspect specialized multi-agent runtime states, 11-stage Omega durable checkpoints, crash recoveries, and live execution logs."
        actions={
          <div className="flex items-center gap-3">
            <span className="font-mono text-xs text-slate-400">
              Stream: {streamConnected ? 'Live' : 'Reconnecting'}
            </span>
            <button
              type="button"
              onClick={() => void load()}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#222833] bg-[#111419] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-[#161A21]"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Refresh
            </button>
          </div>
        }
      />

      {loading ? <LoadingSkeleton rows={4} /> : null}
      {!loading && error ? <ErrorBanner message={error} onRetry={() => void load()} /> : null}

      {!loading && !error ? (
        <div className="space-y-6">
          {/* Runtime Configuration Banner (Honest reporting) */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-lg border border-[#222833] bg-[#111419] p-4 text-xs text-slate-300">
              <div className="font-semibold text-slate-100">Tirion Runtime Status</div>
              <p className="mt-1 text-slate-400">{tirionNote}</p>
              <div className="mt-2 font-mono text-[11px] text-slate-500">
                CLI Boundary: {tirionCli}
              </div>
            </div>
            <div className="rounded-lg border border-[#222833] bg-[#111419] p-4 text-xs text-slate-300">
              <div className="font-semibold text-slate-100">Omega Orchestration Status</div>
              <p className="mt-1 text-slate-400">{omegaNote}</p>
              {omegaStages.length > 0 ? (
                <div className="mt-2 font-mono text-[11px] text-slate-500 truncate">
                  Pipeline ({omegaStages.length} stages): {omegaStages.join(' → ')}
                </div>
              ) : null}
            </div>
          </div>

          {/* 5-Agent Specialized Roster */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {agents.map((agent) => (
              <div
                key={agent.name}
                className="rounded-lg border border-[#222833] bg-[#111419] p-4 space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-slate-100">{agent.name}</div>
                    <div className="text-xs text-slate-500">{agent.role}</div>
                  </div>
                  <StatusText status={agent.configured ? agent.status : 'not_configured'} />
                </div>
                <div className="border-t border-[#222833] pt-2 text-xs text-slate-400">
                  <div className="truncate">
                    Task: {agent.currentTask || 'None active'}
                  </div>
                  <div className="mt-0.5 font-mono tabular-nums text-slate-500">
                    Last: {formatDateTime(agent.lastActivity)}
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* Execution History & Log Inspector */}
          {executions.length === 0 ? (
            <EmptyState
              title="No agent executions recorded yet"
              description="Trigger a repository scan or investigate a maintenance task to view live execution logs and durations."
            />
          ) : (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <div className="overflow-x-auto rounded-lg border border-[#222833] bg-[#111419] lg:col-span-6">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#222833] bg-[#0D1015] text-slate-400">
                    <tr>
                      <th className="px-4 py-3 font-medium">Agent & Task</th>
                      <th className="px-4 py-3 font-medium">Status</th>
                      <th className="px-4 py-3 font-medium text-right">Duration</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#222833]">
                    {executions.map((ex) => (
                      <tr
                        key={ex.id}
                        onClick={() => setSelectedExecId(ex.id)}
                        className={`cursor-pointer hover:bg-[#161A21] ${
                          selectedExecution?.id === ex.id ? 'bg-[#161A21]' : ''
                        }`}
                      >
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-100">{ex.agentName}</div>
                          <div className="mt-0.5 truncate max-w-[260px] text-slate-400">
                            {ex.taskTitle}
                          </div>
                          <div className="mt-0.5 font-mono text-slate-500">
                            {formatDateTime(ex.startedAt)}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <StatusText status={ex.status} />
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-300">
                          {ex.durationMs !== null ? `${ex.durationMs}ms` : 'Running'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="rounded-lg border border-[#222833] bg-[#111419] p-5 lg:col-span-6">
                {selectedExecution ? (
                  <div className="space-y-4">
                    <div className="flex items-start justify-between border-b border-[#222833] pb-3">
                      <div>
                        <div className="text-sm font-semibold text-slate-100">
                          {selectedExecution.agentName} — Execution Log
                        </div>
                        <div className="mt-0.5 font-mono text-xs text-slate-400">
                          {selectedExecution.repositoryName} · {selectedExecution.taskTitle}
                        </div>
                      </div>
                      <StatusText status={selectedExecution.status} />
                    </div>

                    <div className="max-h-[360px] overflow-y-auto space-y-2 rounded-md border border-[#222833] bg-[#090B0E] p-3 font-mono text-xs">
                      {selectedExecution.logs.map((entry, idx) => (
                        <div key={idx} className="flex gap-2.5 leading-relaxed">
                          <span className="shrink-0 text-slate-500 tabular-nums">
                            {new Date(entry.ts).toLocaleTimeString()}
                          </span>
                          <span
                            className={
                              entry.level === 'error'
                                ? 'text-rose-400'
                                : entry.level === 'warn'
                                  ? 'text-amber-400'
                                  : 'text-emerald-400'
                            }
                          >
                            [{entry.level}]
                          </span>
                          <span className="text-slate-300">{entry.message}</span>
                        </div>
                      ))}
                      {selectedExecution.errorMessage ? (
                        <div className="border-t border-[#222833] pt-2 text-rose-300">
                          Error: {selectedExecution.errorMessage}
                        </div>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          )}

          {/* Omega Checkpointed Workflows */}
          {workflows.length > 0 ? (
            <div className="rounded-lg border border-[#222833] bg-[#111419]">
              <div className="border-b border-[#222833] px-5 py-3.5 text-sm font-semibold text-slate-100">
                Omega Durable Workflow Checkpoints
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#222833] bg-[#0D1015] text-slate-400">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Repository</th>
                      <th className="px-4 py-2.5 font-medium">Current Stage</th>
                      <th className="px-4 py-2.5 font-medium">Progress</th>
                      <th className="px-4 py-2.5 font-medium">Checkpoint</th>
                      <th className="px-4 py-2.5 font-medium">Retries</th>
                      <th className="px-4 py-2.5 font-medium">Status</th>
                      <th className="px-4 py-2.5 font-medium text-right">Recovery</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#222833]">
                    {workflows.map((wf) => (
                      <tr key={wf.id}>
                        <td className="px-4 py-3">
                          <div className="font-mono text-slate-200">{wf.repositoryName}</div>
                          {wf.resumedFromStage ? (
                            <div className="mt-0.5 font-mono text-[11px] text-amber-400">
                              Resumed from: {wf.resumedFromStage}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-300">
                          <div>{wf.currentStep}</div>
                          {wf.errorInfo ? (
                            <div className="mt-0.5 max-w-[260px] truncate text-rose-400">
                              {wf.errorInfo}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 font-mono tabular-nums text-slate-400">
                          {wf.completedStages ? `${wf.completedStages.length}/11 stages` : '—'}
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-400">{wf.checkpointReference}</td>
                        <td className="px-4 py-3 font-mono tabular-nums text-slate-300">{wf.retryCount}</td>
                        <td className="px-4 py-3">
                          <StatusText status={wf.status} />
                        </td>
                        <td className="px-4 py-3 text-right">
                          {wf.status === 'Failed' || wf.status === 'Waiting' || wf.status === 'Running' ? (
                            <button
                              type="button"
                              disabled={recoveringId === wf.id}
                              onClick={() => void handleRecoverWorkflow(wf.id)}
                              className="inline-flex items-center gap-1 rounded border border-[#222833] bg-[#090B0E] px-2.5 py-1 text-xs text-amber-400 hover:bg-[#161A21] disabled:opacity-50"
                            >
                              <RotateCcw className="h-3 w-3" aria-hidden="true" />
                              {recoveringId === wf.id ? 'Resuming...' : 'Recover'}
                            </button>
                          ) : (
                            <span className="text-slate-600">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {/* Crash Recovery Events Log */}
          {recoveryEvents.length > 0 ? (
            <div className="rounded-lg border border-[#222833] bg-[#111419]">
              <div className="border-b border-[#222833] px-5 py-3.5 text-sm font-semibold text-slate-100">
                Crash Recovery Events
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#222833] bg-[#0D1015] text-slate-400">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Timestamp</th>
                      <th className="px-4 py-2.5 font-medium">Repository</th>
                      <th className="px-4 py-2.5 font-medium">Resumed Stage</th>
                      <th className="px-4 py-2.5 font-medium">Repeated Ops</th>
                      <th className="px-4 py-2.5 font-medium">Reason</th>
                      <th className="px-4 py-2.5 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#222833]">
                    {recoveryEvents.map((ev) => (
                      <tr key={ev.id}>
                        <td className="px-4 py-3 font-mono tabular-nums text-slate-400">
                          {formatDateTime(ev.createdAt)}
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-200">{ev.repositoryName}</td>
                        <td className="px-4 py-3 font-mono text-amber-300">{ev.resumedStage}</td>
                        <td className="px-4 py-3 font-mono text-slate-400">
                          {ev.repeatedOperations.join(', ') || 'None'}
                        </td>
                        <td className="px-4 py-3 text-slate-300 max-w-[320px]">{ev.reason}</td>
                        <td className="px-4 py-3">
                          <StatusText status={ev.status} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
