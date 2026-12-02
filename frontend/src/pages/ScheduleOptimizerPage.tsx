import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Check, Gauge, Play, RotateCw, Sliders, X } from 'lucide-react';
import { api } from '../api/client';
import { SingleAircraftTimeline } from '../components/SingleAircraftTimeline';
import type {
  JobRecord,
  JobResultsResponse,
  PerPushbackKPI,
  Scenario,
  SectionId,
  SimulationSession,
  TaskInterval,
} from '../types/api';
import { aircraftStandLabel, formatTimeOfDay } from '../utils/plainText';
import { formatDuration, formatSignedDuration } from '../utils/timeFormat';

interface ScheduleOptimizerPageProps {
  activeScenario: Scenario | null;
  jobs: JobRecord[];
  session: SimulationSession | null;
  initialTaId?: number | null;
  onRefreshFeed: () => Promise<void>;
  onRefreshSession: () => Promise<void>;
  onNavigate: (sec: SectionId, params?: Record<string, string>) => void;
}

type DeltaFilter = 'all' | 'improved' | 'worsened' | 'unchanged';

export function ScheduleOptimizerPage({
  activeScenario,
  jobs,
  session,
  initialTaId,
  onRefreshFeed,
  onRefreshSession,
  onNavigate,
}: ScheduleOptimizerPageProps) {
  const schedJobs = useMemo(() => jobs.filter((j) => j.job_type === 'schedule'), [jobs]);
  const [selectedJobId, setSelectedJobId] = useState('');
  const [result, setResult] = useState<JobResultsResponse | null>(null);
  const [profile, setProfile] = useState('default');
  const [mode, setMode] = useState<'detailed' | 'quick' | 'greedy'>('detailed');
  const [extraTargetMin, setExtraTargetMin] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [applyStatus, setApplyStatus] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [deltaFilter, setDeltaFilter] = useState<DeltaFilter>('all');
  const [compareTaId, setCompareTaId] = useState<number>(initialTaId ?? 1);
  const [showBeforeGantt, setShowBeforeGantt] = useState(false);

  useEffect(() => {
    if (initialTaId) setCompareTaId(initialTaId);
  }, [initialTaId]);

  useEffect(() => {
    if (!activeScenario) return;
    setProfile(activeScenario.config_json.profile || 'default');
    setExtraTargetMin(activeScenario.config_json.target_buffer || 0);
  }, [activeScenario?.id]);

  // Auto-select latest succeeded schedule job
  useEffect(() => {
    const ok = schedJobs.find((j) => j.status === 'succeeded');
    if (ok && (!selectedJobId || !schedJobs.some((j) => j.id === selectedJobId))) {
      setSelectedJobId(ok.id);
    }
  }, [schedJobs, selectedJobId]);

  useEffect(() => {
    if (!applyStatus) return;
    const t = window.setTimeout(() => setApplyStatus(null), 4500);
    return () => window.clearTimeout(t);
  }, [applyStatus]);

  const activeJobObj = schedJobs.find((j) => j.id === selectedJobId);
  const isRunning = schedJobs.some((j) => j.status === 'queued' || j.status === 'running');

  useEffect(() => {
    if (!selectedJobId || activeJobObj?.status === 'queued' || activeJobObj?.status === 'running') return;
    let cancelled = false;
    api
      .getJobResults(selectedJobId, true)
      .then((res) => {
        if (!cancelled) setResult(res);
      })
      .catch(() => {
        if (!cancelled) setResult(null);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedJobId, activeJobObj?.status]);

  const runOptimization = async (
    prof: string,
    searchMode: 'detailed' | 'quick' | 'greedy',
    buffer: number,
    forceRerun = false
  ) => {
    if (!activeScenario) return;
    setSubmitting(true);
    setErrorMsg(null);
    setApplyStatus(null);
    try {
      const res = await api.submitJob({
        scenario_id: activeScenario.id,
        job_type: 'schedule',
        profile: prof,
        capacity_overrides: prof === activeScenario.config_json.profile ? activeScenario.config_json.capacity_overrides : {},
        target_buffer: buffer,
        time_limit_sec: searchMode === 'quick' ? 4 : 15,
        run_cpsat: searchMode !== 'greedy',
        use_cache: !forceRerun,
        force_rerun: forceRerun,
      });
      setSelectedJobId(res.job_id);
      await onRefreshFeed();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to start optimization');
    } finally {
      setSubmitting(false);
    }
  };

  const applyToOperationsCentre = async () => {
    if (!session || !selectedJobId || !rItem) return;
    setApplyStatus(null);
    try {
      const updated = await api.controlSession(session.id, {
        action: 'apply_plan',
        expected_revision: session.revision,
        job_id: selectedJobId,
        applied_method: rItem.selected_algorithm ?? 'selected',
        applied_label: `${profile === 'tight' ? 'Limited' : 'Normal'} · ${rItem.selected_algorithm === 'cpsat' ? 'Intelligent schedule' : 'Standard schedule'}`,
      });
      await onRefreshSession();
      setApplyStatus(`Applied cleanly to Operations Centre (Session rev ${updated.revision}).`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to apply plan');
    }
  };

  const rItem = result?.results?.[0];
  const kpis = rItem?.metrics?.kpis;
  const candidates = rItem?.metrics?.candidates;
  const greedyCand = candidates?.greedy;
  const cpsatCand = candidates?.cpsat;

  const greedyDelay = greedyCand?.total_tardiness ?? kpis?.total_orig_tardiness ?? null;
  const selectedDelay = kpis?.total_orig_tardiness ?? null;
  const savedMin = greedyDelay !== null && selectedDelay !== null ? greedyDelay - selectedDelay : null;
  const savedPct =
    greedyDelay && greedyDelay > 0 && savedMin !== null ? ((savedMin / greedyDelay) * 100).toFixed(2) : null;

  const totalTa = (kpis?.per_pushback?.length as number) ?? activeScenario?.metadata_json.summary.turnarounds ?? 65;
  const selectedLate = (kpis?.num_late as number) ?? 0;
  const onTargetCount = Math.max(0, totalTa - selectedLate);

  // Per-aircraft delta reconciliation from greedy candidate vs selected schedule
  const deltaRows = useMemo(() => {
    const selList: PerPushbackKPI[] = kpis?.per_pushback ?? [];
    const greedyMap = new Map<number, PerPushbackKPI>();
    ((greedyCand?.kpis?.per_pushback ?? []) as PerPushbackKPI[]).forEach((p) => greedyMap.set(p.ta_id, p));

    return selList.map((sel) => {
      const g = greedyMap.get(sel.ta_id);
      const greedyLate = g ? g.orig_tardiness : null;
      const delta = greedyLate !== null ? greedyLate - sel.orig_tardiness : null; // positive = improved
      return {
        ta_id: sel.ta_id,
        stand_id: sel.stand_id,
        target: sel.T,
        greedyStart: g?.P ?? null,
        greedyLate,
        selectedStart: sel.P,
        selectedLate: sel.orig_tardiness,
        savedMin: delta,
      };
    });
  }, [kpis, greedyCand]);

  const filteredDeltaRows = useMemo(() => {
    const filtered = deltaRows.filter((r) => {
      if (deltaFilter === 'improved') return (r.savedMin ?? 0) > 0;
      if (deltaFilter === 'worsened') return (r.savedMin ?? 0) < 0;
      if (deltaFilter === 'unchanged') return r.savedMin === 0;
      return true;
    });
    return filtered.sort((a, b) => Math.abs(b.savedMin ?? 0) - Math.abs(a.savedMin ?? 0) || a.ta_id - b.ta_id);
  }, [deltaRows, deltaFilter]);

  const improvedCount = deltaRows.filter((r) => (r.savedMin ?? 0) > 0).length;
  const worsenedCount = deltaRows.filter((r) => (r.savedMin ?? 0) < 0).length;
  const reconciledSum = deltaRows.reduce((s, r) => s + (r.savedMin ?? 0), 0);

  const selectedIntervals: TaskInterval[] = useMemo(
    () => (rItem?.intervals ?? []).filter((iv) => iv.turnaround_id === compareTaId),
    [rItem, compareTaId]
  );
  const greedyIntervals: TaskInterval[] = useMemo(
    () => ((greedyCand?.intervals as TaskInterval[] | undefined) ?? []).filter((iv) => iv.turnaround_id === compareTaId),
    [greedyCand, compareTaId]
  );

  const presetMatches = (prof: string) =>
    schedJobs.find((j) => j.status === 'succeeded' && (j.profile ?? 'default') === prof && (j.target_buffer ?? 0) === 0);

  const chartMax = Math.max(1, greedyDelay ?? 0, selectedDelay ?? 0);

  if (!activeScenario) return <div className="card">Loading optimizer…</div>;

  return (
    <>
      <header className="page-header">
        <div>
          <h1 className="page-title">Schedule Optimizer</h1>
          <p className="page-desc">
            Reorder ground activities to reduce missed departure targets without violating service requirements or equipment capacity.
          </p>
        </div>
        {session?.applied_job_id === selectedJobId && selectedJobId && (
          <span className="badge badge-ok" style={{ fontSize: '13px', padding: '5px 12px' }}>
            <Check size={14} /> Currently applied in Operations Centre
          </span>
        )}
      </header>

      {errorMsg && <div className="error-box" role="alert">{errorMsg}</div>}
      {applyStatus && (
        <div className="status-banner" role="status">
          <span>{applyStatus}</span>
          <button type="button" className="icon-circle-btn" style={{ width: 28, height: 28 }} aria-label="Dismiss" onClick={() => setApplyStatus(null)}>
            <X size={14} />
          </button>
        </div>
      )}

      {/* Two evaluated presets */}
      <section className="grid-2" aria-label="Equipment fleet conditions">
        <div className="card-crisp" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '14px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <span className="cat-icon-box cat-ok" aria-hidden="true">
              <Sliders size={19} />
            </span>
            <div>
              <h2 style={{ margin: '0 0 3px 0', fontSize: '17px' }}>Standard Equipment Fleet</h2>
              <p style={{ margin: 0, fontSize: '13px', color: 'var(--text-secondary)' }}>
                Full crew and vehicle fleet across all 5 ground handling teams.
              </p>
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={submitting}
              onClick={() => {
                setProfile('default');
                setMode('detailed');
                setExtraTargetMin(0);
                const hit = presetMatches('default');
                if (hit) setSelectedJobId(hit.id);
                else void runOptimization('default', 'detailed', 0, false);
              }}
            >
              {presetMatches('default') ? 'View plan' : 'Run optimizer'}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setProfile('default');
                setExtraTargetMin(0);
              }}
            >
              Select
            </button>
          </div>
        </div>

        <div className="card-crisp" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '14px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <span className="cat-icon-box cat-fuel" aria-hidden="true">
              <Gauge size={19} />
            </span>
            <div>
              <h2 style={{ margin: '0 0 3px 0', fontSize: '17px' }}>Constrained Equipment Test</h2>
              <p style={{ margin: 0, fontSize: '13px', color: 'var(--text-secondary)' }}>
                Reduced vehicles per crew showing heavier contention on shared ramps.
              </p>
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={submitting}
              onClick={() => {
                setProfile('tight');
                setMode('detailed');
                setExtraTargetMin(0);
                const hit = presetMatches('tight');
                if (hit) setSelectedJobId(hit.id);
                else void runOptimization('tight', 'detailed', 0, false);
              }}
            >
              {presetMatches('tight') ? 'View plan' : 'Run optimizer'}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setProfile('tight');
                setExtraTargetMin(0);
              }}
            >
              Select
            </button>
          </div>
        </div>
      </section>

      {/* Custom Optimization Controls */}
      <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '16px', alignItems: 'flex-end' }}>
          <div className="field-group">
            <label htmlFor="opt-profile" className="field-label">Equipment profile</label>
            <select id="opt-profile" className="select" value={profile} onChange={(e) => setProfile(e.target.value)}>
              <option value="default">Normal equipment availability</option>
              <option value="tight">Limited equipment</option>
            </select>
          </div>

          <div className="field-group">
            <label htmlFor="opt-mode" className="field-label">Search mode</label>
            <select id="opt-mode" className="select" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
              <option value="detailed">Detailed CP-SAT optimization (15s budget)</option>
              <option value="quick">Quick optimization preview (4s budget)</option>
              <option value="greedy">Standard greedy baseline only</option>
            </select>
          </div>

          <div className="field-group">
            <label htmlFor="opt-buf" className="field-label" title="Adds buffer minutes to push-back deadlines without shortening service times">
              Allow extra departure time (min)
            </label>
            <input
              id="opt-buf"
              type="number"
              min={0}
              max={60}
              className="input"
              style={{ width: '120px' }}
              value={extraTargetMin}
              onChange={(e) => setExtraTargetMin(Math.max(0, Math.min(60, Number(e.target.value) || 0)))}
            />
          </div>

          <button
            type="button"
            className="btn btn-primary"
            disabled={submitting || isRunning}
            onClick={() => void runOptimization(profile, mode, extraTargetMin, false)}
          >
            <Play size={16} />
            {isRunning ? 'Optimizing…' : 'Run optimization'}
          </button>

          <button
            type="button"
            className="btn btn-sm"
            disabled={submitting || isRunning}
            onClick={() => void runOptimization(profile, mode, extraTargetMin, true)}
            title="Bypass cached identical result and recompute freshly"
          >
            <RotateCw size={14} />
            Run again
          </button>

          {rItem && session && (
            <button type="button" className="btn btn-sage" onClick={() => void applyToOperationsCentre()}>
              Apply to Operations Centre
            </button>
          )}
        </div>

        {isRunning && (
          <div className="status-banner" role="status">
            Running CP-SAT optimizer across all 65 aircraft… You can browse other views while it completes.
          </div>
        )}
      </section>

      {/* Main Comparison Result */}
      {rItem && kpis && (
        <>
          <section className="grid-2">
            {/* Summary KPIs + Before/After Bar Chart */}
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: '18px' }}>Standard vs Intelligent Schedule</h2>
                  <span style={{ fontSize: '12.5px', color: 'var(--text-secondary)' }}>
                    {rItem.selected_algorithm === 'cpsat'
                      ? rItem.solver_status === 'OPTIMAL'
                        ? 'Validated · Optimality proved'
                        : 'Validated · Best schedule found within search budget'
                      : 'Validated · Standard schedule selected (fallback or tie)'}
                    {' · '}Updated {formatTimeOfDay(activeJobObj?.finished_at)}
                  </span>
                </div>
                <span className="badge badge-ok">{rItem.validation_passed ? 'All checks passed' : 'Check issues'}</span>
              </div>

              <div className="grid-3">
                <div className="card-raised">
                  <div className="kpi-num" style={{ fontSize: '22px' }}>{formatDuration(greedyDelay)}</div>
                  <div className="kpi-label">Standard combined delay ({greedyCand?.num_late ?? '—'} late)</div>
                </div>
                <div className="card-raised">
                  <div className="kpi-num" style={{ fontSize: '22px', color: 'var(--olive-primary)' }}>
                    {formatDuration(selectedDelay)}
                  </div>
                  <div className="kpi-label">Selected combined delay ({selectedLate} late)</div>
                </div>
                <div className="card-raised">
                  <div className="kpi-num" style={{ fontSize: '22px', color: 'var(--green-ok)' }}>
                    {savedMin !== null ? formatDuration(savedMin) : '—'}
                  </div>
                  <div className="kpi-label">
                    Delay reduced {savedPct !== null ? `(${savedPct}%)` : ''}
                  </div>
                </div>
              </div>

              {/* Clean SVG grouped bar comparison */}
              <svg viewBox="0 0 460 124" role="img" aria-label="Standard vs Intelligent combined delay chart" style={{ width: '100%', height: 'auto' }}>
                <text x="8" y="34" fontSize="13" fill="var(--text-secondary)" fontWeight="600">Standard order</text>
                <rect x="130" y="18" width={Math.max(4, ((greedyDelay ?? 0) / chartMax) * 230)} height="22" rx="4" fill="#B6AFA0" />
                <text x={138 + ((greedyDelay ?? 0) / chartMax) * 230} y="34" fontSize="13" fontWeight="700" fill="var(--text-primary)">
                  {formatDuration(greedyDelay)}
                </text>

                <text x="8" y="76" fontSize="13" fill="var(--text-primary)" fontWeight="600">
                  {rItem.selected_algorithm === 'cpsat' ? 'Intelligent (CP-SAT)' : 'Selected plan'}
                </text>
                <rect x="130" y="60" width={Math.max(4, ((selectedDelay ?? 0) / chartMax) * 230)} height="22" rx="4" fill="var(--olive-primary)" />
                <text x={138 + ((selectedDelay ?? 0) / chartMax) * 230} y="76" fontSize="13" fontWeight="700" fill="var(--olive-primary)">
                  {formatDuration(selectedDelay)}
                </text>

                <line x1="130" y1="98" x2="365" y2="98" stroke="var(--border-subtle)" />
                <text x="130" y="114" fontSize="11" fill="var(--text-muted)">0 min</text>
                <text x="320" y="114" fontSize="11" fill="var(--text-muted)">{formatDuration(chartMax)}</text>
              </svg>

              <p style={{ margin: 0, fontSize: '13px', color: 'var(--text-secondary)' }}>
                <strong>Why delays remain:</strong>{' '}
                {activeScenario.metadata_json.critical_path.unreachable_targets} aircraft already require more servicing time than their arrival-to-target gap (
                {formatDuration(kpis.total_lb_tardiness)} unavoidable floor).{' '}
                <strong>{onTargetCount}/{totalTa}</strong> ({((onTargetCount / Math.max(1, totalTa)) * 100).toFixed(2)}%) meet departure targets.
              </p>

              <details className="disclosure">
                <summary>
                  <span>Solver &amp; search details</span>
                  <span className="mono">{rItem.runtime_s.toFixed(2)}s</span>
                </summary>
                <div style={{ fontSize: '12.5px', color: 'var(--text-secondary)', paddingTop: '8px', display: 'flex', flexWrap: 'wrap', gap: '14px' }}>
                  <span>CP-SAT status: <strong>{cpsatCand?.solver_status ?? 'Not run'}</strong></span>
                  <span>Search bound: <strong>{kpis.solver_bound !== null && kpis.solver_bound !== undefined ? formatDuration(kpis.solver_bound) : '—'}</strong></span>
                  <span>Gap: <strong>{kpis.gap_minutes !== null && kpis.gap_minutes !== undefined ? `${kpis.gap_minutes}m (${kpis.gap_pct}%)` : '—'}</strong></span>
                  <span>Improved/Worsened aircraft: <strong>+{improvedCount} / -{worsenedCount}</strong></span>
                </div>
              </details>
            </div>

            {/* Per-aircraft change list */}
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: '18px' }}>Aircraft Delay Changes</h2>
                  <span style={{ fontSize: '12.5px', color: 'var(--text-secondary)' }}>
                    {deltaRows.some((r) => r.savedMin !== null)
                      ? `Sum across ${totalTa} aircraft = ${formatSignedDuration(-reconciledSum).replace('-', 'saved ')}`
                      : 'Re-run optimization to populate per-aircraft standard vs CP-SAT deltas.'}
                  </span>
                </div>
                <select
                  aria-label="Filter aircraft changes"
                  className="select select-sm"
                  value={deltaFilter}
                  onChange={(e) => setDeltaFilter(e.target.value as DeltaFilter)}
                >
                  <option value="all">All ({deltaRows.length})</option>
                  <option value="improved">Improved ({improvedCount})</option>
                  <option value="worsened">Worsened ({worsenedCount})</option>
                  <option value="unchanged">Unchanged</option>
                </select>
              </div>

              <div className="table-wrap sticky-head" style={{ maxHeight: '320px', overflowY: 'auto', border: '1px solid var(--border-subtle)', borderRadius: '8px' }}>
                <table className="ops-table">
                  <thead>
                    <tr>
                      <th>Aircraft</th>
                      <th className="right">Standard</th>
                      <th className="right">Optimized</th>
                      <th className="right">Change</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredDeltaRows.map((row) => (
                      <tr
                        key={row.ta_id}
                        style={{
                          cursor: 'pointer',
                          background: compareTaId === row.ta_id ? 'var(--sage-pale)' : 'transparent',
                        }}
                        onClick={() => setCompareTaId(row.ta_id)}
                      >
                        <td style={{ fontWeight: 600 }}>{aircraftStandLabel(row.ta_id, row.stand_id)}</td>
                        <td className="right mono">{row.greedyLate !== null ? formatDuration(row.greedyLate, true) : '—'}</td>
                        <td className="right mono">{formatDuration(row.selectedLate, true)}</td>
                        <td className="right mono">
                          {row.savedMin === null ? (
                            '—'
                          ) : row.savedMin > 0 ? (
                            <span className="badge badge-ok">-{formatDuration(row.savedMin, true)}</span>
                          ) : row.savedMin < 0 ? (
                            <span className="badge badge-warn">+{formatDuration(Math.abs(row.savedMin), true)}</span>
                          ) : (
                            '0 min'
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </section>

          {/* Before / After Single Aircraft Gantt */}
          <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
              <div>
                <h2 style={{ margin: 0, fontSize: '18px' }}>
                  Task Timeline for {aircraftStandLabel(compareTaId, selectedIntervals[0]?.stand_id)}
                </h2>
                <span style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>
                  Click any aircraft row above to inspect how its steps were reordered.
                </span>
              </div>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                {greedyIntervals.length > 0 && (
                  <button type="button" className="btn btn-sm" onClick={() => setShowBeforeGantt((v) => !v)}>
                    {showBeforeGantt ? 'Showing Standard baseline' : 'Compare Standard baseline'}
                  </button>
                )}
                <button
                  type="button"
                  className="chip-btn"
                  onClick={() => onNavigate('aircraft', { ta: String(compareTaId) })}
                >
                  Open full Aircraft detail <ArrowRight size={14} />
                </button>
              </div>
            </div>

            <SingleAircraftTimeline
              tasks={showBeforeGantt && greedyIntervals.length > 0 ? greedyIntervals : selectedIntervals}
              originMin={selectedIntervals[0]?.release ?? 0}
              relativeMode
              targetMin={selectedIntervals[0]?.target ?? null}
            />
          </section>
        </>
      )}
    </>
  );
}
