import { AlertCircle, CheckCircle2, Clock, RefreshCw, ShieldAlert, XCircle } from 'lucide-react';
import type { ReactNode } from 'react';

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4 border-b border-[#222833] pb-5 sm:flex-row sm:items-end sm:justify-between">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-100">{title}</h1>
        <p className="max-w-2xl text-sm text-slate-400">{description}</p>
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-3 shrink-0">{actions}</div> : null}
    </div>
  );
}

export function MetricTile({
  label,
  value,
  detail,
  tone = 'neutral',
}: {
  label: string;
  value: string | number;
  detail?: string;
  tone?: 'neutral' | 'emerald' | 'amber' | 'crimson' | 'violet';
}) {
  const accentMap = {
    neutral: 'text-slate-100',
    emerald: 'text-emerald-400',
    amber: 'text-amber-400',
    crimson: 'text-rose-400',
    violet: 'text-violet-400',
  };

  return (
    <div className="rounded-lg border border-[#222833] bg-[#111419] p-5">
      <div className="text-xs font-medium text-slate-400">{label}</div>
      <div className={`mt-2 text-2xl font-semibold tabular-nums font-mono ${accentMap[tone]}`}>
        {value}
      </div>
      {detail ? <div className="mt-1.5 text-xs text-slate-500">{detail}</div> : null}
    </div>
  );
}

export function StatusText({
  status,
}: {
  status: string;
}) {
  const normalized = status.toLowerCase();

  if (
    normalized === 'completed' ||
    normalized === 'passing' ||
    normalized === 'passed' ||
    normalized === 'ok' ||
    normalized === 'clean' ||
    normalized === 'resolved' ||
    normalized === 'up_to_date' ||
    normalized === 'healthy'
  ) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400 whitespace-nowrap">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{status}</span>
      </span>
    );
  }

  if (
    normalized === 'critical' ||
    normalized === 'failed' ||
    normalized === 'failing' ||
    normalized === 'error'
  ) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-400 whitespace-nowrap">
        <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{status}</span>
      </span>
    );
  }

  if (
    normalized === 'high' ||
    normalized === 'warn' ||
    normalized === 'warning' ||
    normalized === 'waiting for approval' ||
    normalized === 'waiting' ||
    normalized === 'recovering' ||
    normalized === 'not_configured'
  ) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-400 whitespace-nowrap">
        <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{status === 'not_configured' ? 'Not configured' : status}</span>
      </span>
    );
  }

  if (normalized === 'running' || normalized === 'in progress' || normalized === 'investigating' || normalized === 'verification') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-violet-400 whitespace-nowrap">
        <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{status}</span>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300 whitespace-nowrap">
      <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden="true" />
      <span>{status}</span>
    </span>
  );
}

export function LoadingSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading content">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[1, 2, 3, 4].map((idx) => (
          <div
            key={idx}
            className="h-24 rounded-lg border border-[#222833] bg-[#111419]"
          />
        ))}
      </div>
      <div className="rounded-lg border border-[#222833] bg-[#111419] p-4 space-y-3">
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="h-10 rounded bg-[#161A21]" />
        ))}
      </div>
    </div>
  );
}

export function ErrorBanner({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex flex-col gap-3 rounded-lg border border-rose-500/30 bg-rose-950/20 p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex items-start gap-2.5 text-sm text-rose-200">
        <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
        <span>{message}</span>
      </div>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-1.5 rounded-md border border-rose-500/40 bg-rose-950/40 px-3 py-1.5 text-xs font-medium text-rose-100 hover:bg-rose-900/50 transition-colors whitespace-nowrap shrink-0"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Retry
        </button>
      ) : null}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  actionLabel,
  onAction,
}: {
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div className="rounded-lg border border-[#222833] bg-[#111419] p-8 text-center">
      <h3 className="text-base font-semibold text-slate-100">{title}</h3>
      <p className="mx-auto mt-2 max-w-lg text-sm text-slate-400">{description}</p>
      {actionLabel && onAction ? (
        <button
          type="button"
          onClick={onAction}
          className="mt-5 inline-flex items-center justify-center rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500 transition-colors whitespace-nowrap"
        >
          {actionLabel}
        </button>
      ) : null}
    </div>
  );
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
