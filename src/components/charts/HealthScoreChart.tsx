import type { HealthScoreReport } from '../../types';

export function HealthScoreBreakdown({ report }: { report: HealthScoreReport }) {
  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-baseline sm:justify-between">
        <div>
          <div className="text-xs font-medium text-slate-400">
            Deterministic Health Score
          </div>
          {report.status === 'computed' && report.overallScore !== null ? (
            <div className="mt-1 flex items-baseline gap-3">
              <span className="text-3xl font-semibold tabular-nums font-mono text-slate-100">
                {report.overallScore}
                <span className="text-base text-slate-500">/100</span>
              </span>
              {report.delta !== null ? (
                <span
                  className={`text-xs font-mono tabular-nums ${
                    report.delta > 0
                      ? 'text-emerald-400'
                      : report.delta < 0
                        ? 'text-rose-400'
                        : 'text-slate-400'
                  }`}
                >
                  {report.delta > 0 ? `+${report.delta}` : report.delta} vs prior scan
                </span>
              ) : null}
            </div>
          ) : (
            <div className="mt-1 text-xl font-semibold text-amber-400">
              Insufficient data
            </div>
          )}
        </div>
      </div>

      <div className="space-y-2.5">
        {report.components.map((comp) => {
          const width = comp.score !== null ? `${comp.score}%` : '0%';
          const barColor =
            comp.status === 'healthy'
              ? 'bg-emerald-500'
              : comp.status === 'warning'
                ? 'bg-amber-500'
                : comp.status === 'critical'
                  ? 'bg-rose-500'
                  : 'bg-slate-700';

          return (
            <div key={comp.key} className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-300">
                  {comp.label}{' '}
                  <span className="text-slate-500 tabular-nums">({comp.weight}%)</span>
                </span>
                <span className="font-mono tabular-nums text-slate-300">
                  {comp.score !== null ? `${comp.score}/100` : 'Unavailable'}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-sm bg-[#1A202C]">
                <div className={`h-full ${barColor}`} style={{ width }} />
              </div>
              <div className="text-xs text-slate-500">{comp.detail}</div>
            </div>
          );
        })}
      </div>

      {report.deltaReasons.length > 0 ? (
        <div className="border-t border-[#222833] pt-3">
          <div className="text-xs font-medium text-slate-400">Score Explanation</div>
          <ul className="mt-1.5 space-y-1 text-xs text-slate-400">
            {report.deltaReasons.map((reason, idx) => (
              <li key={idx}>{reason}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export function VulnerabilityDistributionChart({
  counts,
}: {
  counts: { critical: number; high: number; medium: number; low: number };
}) {
  const total = counts.critical + counts.high + counts.medium + counts.low;
  const items = [
    { key: 'Critical', count: counts.critical, color: 'bg-rose-500', text: 'text-rose-400' },
    { key: 'High', count: counts.high, color: 'bg-amber-500', text: 'text-amber-400' },
    { key: 'Medium', count: counts.medium, color: 'bg-violet-500', text: 'text-violet-400' },
    { key: 'Low', count: counts.low, color: 'bg-emerald-500', text: 'text-emerald-400' },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-baseline justify-between">
        <span className="text-xs font-medium text-slate-400">Open Vulnerability Severity</span>
        <span className="font-mono text-sm tabular-nums text-slate-200">{total} total</span>
      </div>

      <div className="flex h-3 w-full overflow-hidden rounded-sm bg-[#1A202C]">
        {total === 0 ? (
          <div className="h-full w-full bg-[#1A202C]" />
        ) : (
          items.map((item) => {
            const pct = (item.count / total) * 100;
            if (pct === 0) return null;
            return (
              <div
                key={item.key}
                className={`h-full ${item.color}`}
                style={{ width: `${pct}%` }}
                title={`${item.key}: ${item.count}`}
              />
            );
          })
        )}
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {items.map((item) => (
          <div key={item.key} className="border-t border-[#222833] pt-2">
            <div className={`text-xs font-medium ${item.text}`}>{item.key}</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-slate-100">
              {item.count}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
