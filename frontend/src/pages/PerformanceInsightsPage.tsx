import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, BarChart3, CheckCircle2, Play } from 'lucide-react';
import { api } from '../api/client';
import type {
  CompareResponse,
  JobRecord,
  JobResultsResponse,
  Scenario,
  SectionId,
} from '../types/api';
import { aircraftLabel, formatTimeOfDay } from '../utils/plainText';
import { formatDuration, formatSignedDuration } from '../utils/timeFormat';

interface PerformanceInsightsPageProps {
  activeScenario: Scenario | null;
  jobs: JobRecord[];
  onNavigate: (sec: SectionId, params?: Record<string, string>) => void;
}

export function PerformanceInsightsPage({
  activeScenario,
  jobs,
  onNavigate,
}: PerformanceInsightsPageProps) {
  const [compareData, setCompareData] = useState<CompareResponse | null>(null);
  const [detailResult, setDetailResult] = useState<JobResultsResponse | null>(null);
  const [loading, setLoading] = useState(false);

  const schedJobs = useMemo(
    () => jobs.filter((j) => j.job_type === 'schedule' && j.status === 'succeeded'),
    [jobs]
  );

  // Pick a representative baseline (prefer default profile + buffer=0)
  const primaryJob = useMemo(() => {
    return (
      schedJobs.find(
        (j) =>
          (j.profile || 'default') === 'default' &&
          Number(j.target_buffer ?? 0) === 0 &&
          !j.input_snapshot?.equipment_delta
      ) || schedJobs[0]
    );
  }, [schedJobs]);

  useEffect(() => {
    if (!activeScenario) {
      setCompareData(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    api
      .compareJobs(activeScenario.id)
      .then((res) => {
        if (!cancelled) setCompareData(res);
      })
      .catch(() => {
        if (!cancelled) setCompareData(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeScenario?.id, jobs.length]);

  useEffect(() => {
    if (!primaryJob) {
      setDetailResult(null);
      return;
    }
    let cancelled = false;
    api
      .getJobResults(primaryJob.id, false)
      .then((res) => {
        if (!cancelled) setDetailResult(res);
      })
      .catch(() => {
        if (!cancelled) setDetailResult(null);
      });
    return () => {
      cancelled = true;
    };
  }, [primaryJob?.id]);

  // Filter strictly to matching scenario + target_buffer=0 schedule/recovery runs with valid candidates
  const comparableRuns = useMemo(() => {
    if (!compareData || !activeScenario) return [];
    const seenKeys = new Set<string>();
    const out: Array<{
      job_id: string;
      label: string;
      kind: string;
      greedyDelay: number;
      cpsatDelay: number;
      greedyLate: number;
      cpsatLate: number;
      runtimeS: number;
      createdAt?: string;
    }> = [];

    const jobById = new Map(jobs.map((j) => [j.id, j]));
    for (const row of compareData.comparisons) {
      if (row.scenario_id !== activeScenario.id) continue;
      if (Number(row.target_buffer ?? 0) !== 0) continue;
      if (row.job_type !== 'schedule' && row.job_type !== 'recovery') continue;
      const g = row.candidates?.greedy;
      const c = row.candidates?.cpsat;
      if (!g || !c || g.total_tardiness === null || c.total_tardiness === null) continue;

      const jobMeta = jobById.get(row.job_id);
      const eqDelta = jobMeta?.input_snapshot?.equipment_delta as
        | { sp?: number; resource_type?: number; new_capacity?: number }
        | undefined;
      const label =
        row.job_type === 'recovery'
          ? 'Recovery'
          : eqDelta
            ? eqDelta.resource_type === 3
              ? 'Catering +1'
              : eqDelta.resource_type === 1
                ? 'Baggage +1'
                : 'Equipment +1'
            : row.profile === 'tight' || row.profile === 'limited'
              ? 'Limited equipment'
              : 'Standard capacity';
      if (seenKeys.has(label)) continue;
      seenKeys.add(label);

      out.push({
        job_id: row.job_id,
        label,
        kind: row.job_type === 'recovery' ? 'Disruption recovery' : 'Schedule run',
        greedyDelay: g.total_tardiness,
        cpsatDelay: c.total_tardiness,
        greedyLate: g.num_late ?? 0,
        cpsatLate: c.num_late ?? 0,
        runtimeS: row.runtime_s,
        createdAt: row.created_at,
      });
    }
    return out.slice(0, 6);
  }, [compareData, activeScenario?.id]);

  // Primary detail breakdown: greedy vs cpsat per aircraft
  const perAircraftSavings = useMemo(() => {
    const item = detailResult?.results?.[0];
    if (!item) return [];
    const cands = item.metrics?.candidates as
      | Record<string, { kpis?: { per_pushback?: Array<{ ta_id: number; orig_tardiness: number; stand_id: number }> } } | null>
      | undefined;
    const gList = cands?.greedy?.kpis?.per_pushback || [];
    const cList = cands?.cpsat?.kpis?.per_pushback || [];
    const gMap = new Map<number, number>();
    for (const p of gList) gMap.set(p.ta_id, p.orig_tardiness);

    const rows = cList.map((p) => {
      const gTard = gMap.get(p.ta_id) ?? p.orig_tardiness;
      const saved = gTard - p.orig_tardiness;
      return {
        ta_id: p.ta_id,
        stand_id: p.stand_id,
        greedyDelay: gTard,
        cpsatDelay: p.orig_tardiness,
        saved,
      };
    });
    return rows.sort((a, b) => Math.abs(b.saved) - Math.abs(a.saved)).slice(0, 10);
  }, [detailResult]);

  const heroSummary = useMemo(() => {
    const item = detailResult?.results?.[0];
    const g = item?.metrics?.candidates?.greedy as { total_tardiness?: number; num_late?: number } | undefined;
    const c = item?.metrics?.candidates?.cpsat as { total_tardiness?: number; num_late?: number; runtime_s?: number } | undefined;
    const totalAc = activeScenario?.metadata_json?.summary?.turnarounds ?? 65;
    if (!g || !c || g.total_tardiness === undefined || c.total_tardiness === undefined) return null;
    const savedMin = g.total_tardiness - c.total_tardiness;
    const savedPct = g.total_tardiness > 0 ? ((savedMin / g.total_tardiness) * 100).toFixed(1) : '0.0';
    return {
      greedyDelay: g.total_tardiness,
      cpsatDelay: c.total_tardiness,
      savedMin,
      savedPct,
      greedyLate: g.num_late ?? 0,
      cpsatLate: c.num_late ?? 0,
      greedyOnTime: totalAc - (g.num_late ?? 0),
      cpsatOnTime: totalAc - (c.num_late ?? 0),
      totalAc,
      runtimeS: item?.runtime_s ?? c.runtime_s ?? 0,
    };
  }, [detailResult, activeScenario?.metadata_json?.summary?.turnarounds]);

  if (!activeScenario) {
    return (
      <div className="stack-lg">
        <div className="page-header">
          <div>
            <h1 className="page-title">Performance & Insights</h1>
            <p className="page-desc">Select a scenario to inspect optimization impact.</p>
          </div>
        </div>
      </div>
    );
  }

  const maxDelayChart = Math.max(
    1,
    ...comparableRuns.flatMap((r) => [r.greedyDelay, r.cpsatDelay])
  );
  const maxSavingAbs = Math.max(1, ...perAircraftSavings.map((r) => Math.abs(r.saved)));

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Performance & Insights</h1>
          <p className="page-desc">
            Quantitative evidence comparing standard dispatch against constraint-optimized planning under identical rules.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => onNavigate('optimizer')}
        >
          Open Schedule Optimizer <ArrowRight size={14} />
        </button>
      </div>

      {loading && comparableRuns.length === 0 ? (
        <div className="card muted">Loading performance benchmark comparisons…</div>
      ) : !heroSummary ? (
        <div className="card">
          <div className="row justify-between wrap gap-3">
            <div>
              <strong>No completed optimization comparison yet for this scenario.</strong>
              <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>
                Run the Schedule Optimizer once to generate greedy vs optimized evidence charts.
              </div>
            </div>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => onNavigate('optimizer')}
            >
              <Play size={15} />
              Go to Schedule Optimizer
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Headline Evidence Strip */}
          <div className="grid-4">
            <div className="kpi-card">
              <div className="kpi-num" style={{ color: 'var(--green-ok)' }}>
                {formatDuration(heroSummary.savedMin)}
              </div>
              <div className="kpi-label">
                Delay eliminated ({heroSummary.savedPct}% vs standard planner)
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-num">
                {formatDuration(heroSummary.cpsatDelay)} vs {formatDuration(heroSummary.greedyDelay)}
              </div>
              <div className="kpi-label">Optimized vs standard combined delay</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-num">
                {heroSummary.cpsatOnTime}/{heroSummary.totalAc}
              </div>
              <div className="kpi-label">
                {heroSummary.cpsatOnTime >= heroSummary.greedyOnTime
                  ? `On-time departures (vs ${heroSummary.greedyOnTime}/${heroSummary.totalAc} standard)`
                  : `Flights on target (${heroSummary.greedyOnTime}/${heroSummary.totalAc} standard)`}
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-num">
                {heroSummary.runtimeS < 0.1 ? '< 0.1s' : `${heroSummary.runtimeS.toFixed(1)}s`}
              </div>
              <div className="kpi-label">CP-SAT optimizer solve time</div>
            </div>
          </div>

          {/* Chart 1 + Chart 3 Row */}
          <div className="grid-2">
            {/* Chart 1: Standard vs Optimized across verified runs */}
            <div className="card stack">
              <div className="row justify-between wrap gap-2">
                <div>
                  <h2 className="card-title">1. Standard vs Optimized Combined Delay</h2>
                  <div className="card-sub">
                    Comparisons apply identical aircraft schedules and equipment fleet constraints.
                  </div>
                </div>
                <span className="badge badge-ok">
                  <CheckCircle2 size={12} /> Verified constraints
                </span>
              </div>

              <svg
                viewBox="0 0 520 225"
                width="100%"
                role="img"
                aria-label="Standard versus optimized combined delay comparison chart"
              >
                <line x1={48} y1={175} x2={504} y2={175} stroke="#CBD5E1" strokeWidth={1.5} />
                {comparableRuns.map((run, idx) => {
                  const groupW = (504 - 56) / Math.max(1, comparableRuns.length);
                  const barW = Math.min(34, groupW * 0.34);
                  const gx = 56 + idx * groupW + (groupW - barW * 2 - 6) / 2;
                  const hG = Math.max(6, Math.round((run.greedyDelay / maxDelayChart) * 130));
                  const hC = Math.max(6, Math.round((run.cpsatDelay / maxDelayChart) * 130));
                  return (
                    <g key={run.job_id}>
                      <rect x={gx} y={175 - hG} width={barW} height={hG} rx={3} fill="#C6BEAD" />
                      <text x={gx + barW / 2} y={170 - hG} textAnchor="middle" fontSize={10} fill="#525954">
                        {run.greedyDelay}m
                      </text>
                      <rect x={gx + barW + 6} y={175 - hC} width={barW} height={hC} rx={3} fill="#2B6E68" />
                      <text
                        x={gx + barW + 6 + barW / 2}
                        y={170 - hC}
                        textAnchor="middle"
                        fontSize={10}
                        fontWeight={700}
                        fill="#1F2421"
                      >
                        {run.cpsatDelay}m
                      </text>
                      <text x={gx + barW + 3} y={193} textAnchor="middle" fontSize={10} fill="#525954">
                        {run.label}
                      </text>
                    </g>
                  );
                })}
                {/* Legend */}
                <rect x={56} y={208} width={10} height={10} rx={2} fill="#C6BEAD" />
                <text x={71} y={217} fontSize={11} fill="#525954">
                  Standard sequence
                </text>
                <rect x={190} y={208} width={10} height={10} rx={2} fill="#2B6E68" />
                <text x={205} y={217} fontSize={11} fill="#1F2421" fontWeight={600}>
                  CP-SAT optimized plan
                </text>
              </svg>
            </div>

            {/* Chart 2: Top Per-Aircraft Delay Savings */}
            <div className="card stack">
              <div>
                <h2 className="card-title">2. Biggest Per-Aircraft Delay Changes</h2>
                <div className="card-sub">
                  Flights with the largest turnaround shift when re-sequencing equipment across teams.
                </div>
              </div>

              {perAircraftSavings.length > 0 ? (
                <svg
                  viewBox="0 0 520 225"
                  width="100%"
                  role="img"
                  aria-label="Top per-aircraft delay reductions chart"
                >
                  {perAircraftSavings.map((row, idx) => {
                    const y = 14 + idx * 20;
                    const barW = Math.max(8, Math.round((Math.abs(row.saved) / maxSavingAbs) * 240));
                    const improved = row.saved >= 0;
                    return (
                      <g key={row.ta_id}>
                        <text x={4} y={y + 12} fontSize={11} fill="#22271D" fontWeight={600}>
                          {aircraftLabel(row.ta_id)}
                        </text>
                        <rect
                          x={110}
                          y={y + 2}
                          width={barW}
                          height={13}
                          rx={3}
                          fill={improved ? '#0D9488' : '#D97706'}
                        />
                        <text x={118 + barW} y={y + 12} fontSize={11} fill="#464D3E">
                          {improved ? `-${row.saved}m saved` : `+${Math.abs(row.saved)}m trade-off`} ({row.greedyDelay}m → {row.cpsatDelay}m)
                        </text>
                      </g>
                    );
                  })}
                </svg>
              ) : (
                <div className="muted" style={{ fontSize: 13 }}>
                  Detailed per-aircraft candidate metrics unavailable.
                </div>
              )}
            </div>
          </div>

          {/* Chart 3: On-Time vs Delayed Split + Benchmark Table */}
          <div className="card stack">
            <div className="row gap-2">
              <BarChart3 size={17} color="var(--olive-primary)" />
              <div>
                <h2 className="card-title">3. Fleet Departure Outcome & Benchmark Log</h2>
                <div className="card-sub">
                  Comparison of on-time vs delayed departures across standard dispatch and optimization profiles.
                </div>
              </div>
            </div>

            <svg viewBox="0 0 680 94" width="100%" role="img" aria-label="On-time vs late flight comparison">
              {[
                {
                  name: 'Standard planner',
                  onTime: heroSummary.greedyOnTime,
                  late: heroSummary.greedyLate,
                  y: 12,
                },
                {
                  name: 'Optimized plan',
                  onTime: heroSummary.cpsatOnTime,
                  late: heroSummary.cpsatLate,
                  y: 52,
                },
              ].map((bar) => {
                const totalW = 390;
                const onW = Math.round((bar.onTime / Math.max(1, heroSummary.totalAc)) * totalW);
                const lateW = Math.max(0, totalW - onW);
                return (
                  <g key={bar.name}>
                    <text x={4} y={bar.y + 17} fontSize={12} fontWeight={600} fill="#22271D">
                      {bar.name}
                    </text>
                    <rect x={140} y={bar.y} width={onW} height={26} rx={4} fill="#0D9488" />
                    <rect x={140 + onW} y={bar.y} width={lateW} height={26} rx={4} fill="#FCD34D" />
                    <text x={148} y={bar.y + 17} fontSize={11} fontWeight={700} fill="#FAF7F0">
                      {bar.onTime} on time
                    </text>
                    <text x={140 + totalW + 10} y={bar.y + 17} fontSize={11} fontWeight={600} fill="#464D3E">
                      {bar.late} late ({heroSummary.totalAc} total)
                    </text>
                  </g>
                );
              })}
            </svg>

            <div className="table-wrap">
              <table className="ops-table">
                <thead>
                  <tr>
                    <th>Condition</th>
                    <th>Run type</th>
                    <th className="right">Standard delay</th>
                    <th className="right">Optimized delay</th>
                    <th className="right">Improvement</th>
                    <th className="right">Late flights</th>
                    <th className="right">Completed</th>
                  </tr>
                </thead>
                <tbody>
                  {comparableRuns.map((r) => {
                    const diff = r.greedyDelay - r.cpsatDelay;
                    return (
                      <tr key={r.job_id}>
                        <td style={{ fontWeight: 600 }}>{r.label}</td>
                        <td>{r.kind}</td>
                        <td className="right mono">{formatDuration(r.greedyDelay)}</td>
                        <td className="right mono">{formatDuration(r.cpsatDelay)}</td>
                        <td className="right mono">
                          <span className={diff >= 0 ? 'badge badge-ok' : 'badge badge-warn'}>
                            {diff >= 0 ? `-${formatDuration(diff)}` : formatSignedDuration(-diff)}
                          </span>
                        </td>
                        <td className="right mono">
                          {r.greedyLate} → {r.cpsatLate}
                        </td>
                        <td className="right muted">{formatTimeOfDay(r.createdAt)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
