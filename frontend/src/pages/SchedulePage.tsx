import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, Play, ZoomIn, ZoomOut } from 'lucide-react';
import { api } from '../api/client';
import { useJobPoller } from '../hooks/useJobPoller';
import type {
  CandidateSummary,
  JobRecord,
  JobResultsResponse,
  PerPushbackKPI,
  Scenario,
  ScheduleKPIs,
  TaskInterval,
} from '../types/api';
import {
  formatRelTime,
  RESOURCE_COLORS,
  RESOURCE_TYPE_LABELS,
  statusTagClass,
} from '../utils/domain';

interface SchedulePageProps {
  activeScenario: Scenario | null;
  onJobUpdated: () => void;
}

export function SchedulePage({ activeScenario, onJobUpdated }: SchedulePageProps) {
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string>('');
  const [compareJobId, setCompareJobId] = useState<string>('');
  const [jobResult, setJobResult] = useState<JobResultsResponse | null>(null);
  const [compareResult, setCompareResult] = useState<JobResultsResponse | null>(null);
  const [loadingResults, setLoadingResults] = useState(false);

  // Submission controls
  const [profile, setProfile] = useState<string>(activeScenario?.config_json.profile ?? 'default');
  const [runCpsat, setRunCpsat] = useState(true);
  const [timeLimitSec, setTimeLimitSec] = useState(15);
  const [targetBuffer, setTargetBuffer] = useState(0);

  // Gantt filters & zoom
  const [taFilter, setTaFilter] = useState('');
  const [opTypeFilter, setOpTypeFilter] = useState<string>('all');
  const [spFilter, setSpFilter] = useState<string>('all');
  const [lateOnly, setLateOnly] = useState(false);
  const [pxPerMin, setPxPerMin] = useState(6);
  const [pageIdx, setPageIdx] = useState(0);
  const [selectedTask, setSelectedTask] = useState<TaskInterval | null>(null);
  const pageSize = 12;

  const loadJobs = async (scenarioId: string, preferredId?: string) => {
    const resp = await api.listJobs(scenarioId, 'schedule');
    const succeeded = resp.jobs.filter((j) => j.status === 'succeeded');
    setJobs(resp.jobs);
    if (preferredId) {
      setSelectedJobId(preferredId);
    } else if (succeeded.length > 0 && !resp.jobs.some((j) => j.id === selectedJobId)) {
      setSelectedJobId(succeeded[0].id);
      if (succeeded.length > 1) {
        setCompareJobId(succeeded[1].id);
      }
    } else if (resp.jobs.length === 0) {
      setSelectedJobId('');
      setJobResult(null);
    }
  };

  const poller = useJobPoller({
    onComplete: async (finished) => {
      onJobUpdated();
      if (activeScenario) {
        await loadJobs(activeScenario.id, finished.id);
      }
    },
  });

  useEffect(() => {
    setSelectedTask(null);
    setPageIdx(0);
    if (activeScenario) {
      setProfile(activeScenario.config_json.profile);
      setTargetBuffer(activeScenario.config_json.target_buffer ?? 0);
      void loadJobs(activeScenario.id);
    } else {
      setJobs([]);
      setSelectedJobId('');
      setJobResult(null);
    }
  }, [activeScenario?.id]);

  useEffect(() => {
    if (!selectedJobId) {
      setJobResult(null);
      return;
    }
    let cancelled = false;
    setLoadingResults(true);
    api
      .getJobResults(selectedJobId, true)
      .then((res) => {
        if (!cancelled) setJobResult(res);
      })
      .catch(() => {
        if (!cancelled) setJobResult(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingResults(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedJobId]);

  useEffect(() => {
    if (!compareJobId) {
      setCompareResult(null);
      return;
    }
    let cancelled = false;
    api
      .getJobResults(compareJobId, false)
      .then((res) => {
        if (!cancelled) setCompareResult(res);
      })
      .catch(() => {
        if (!cancelled) setCompareResult(null);
      });
    return () => {
      cancelled = true;
    };
  }, [compareJobId]);

  const handleSubmit = async () => {
    if (!activeScenario || poller.busy) return;
    await poller.submit({
      scenario_id: activeScenario.id,
      job_type: 'schedule',
      profile,
      target_buffer: targetBuffer,
      time_limit_sec: timeLimitSec,
      run_cpsat: runCpsat,
    });
    onJobUpdated();
  };

  const resultItem = jobResult?.results?.[0];
  const kpis: ScheduleKPIs | undefined = resultItem?.metrics?.kpis;
  const candidates: { greedy?: CandidateSummary; cpsat?: CandidateSummary | null } | undefined =
    resultItem?.metrics?.candidates;
  const intervals: TaskInterval[] = resultItem?.intervals ?? [];

  const pbByTa = useMemo(() => {
    const map = new Map<number, PerPushbackKPI>();
    kpis?.per_pushback?.forEach((p) => map.set(p.ta_id, p));
    return map;
  }, [kpis]);

  const groupedRows = useMemo(() => {
    const byTa = new Map<number, TaskInterval[]>();
    intervals.forEach((iv) => {
      if (opTypeFilter !== 'all' && iv.resource_type !== Number(opTypeFilter)) return;
      if (spFilter !== 'all' && iv.sp !== Number(spFilter)) return;
      const list = byTa.get(iv.turnaround_id) ?? [];
      list.push(iv);
      byTa.set(iv.turnaround_id, list);
    });

    const rows: Array<{
      taId: number;
      standId: number;
      tasks: Array<TaskInterval & { lane: number }>;
      laneCount: number;
      pb: PerPushbackKPI | undefined;
    }> = [];
    Array.from(byTa.keys())
      .sort((a, b) => a - b)
      .forEach((taId) => {
        const pb = pbByTa.get(taId);
        if (taFilter.trim()) {
          const q = taFilter.trim().toLowerCase();
          const matchTa = `ta-${taId}`.includes(q) || String(taId) === q;
          const matchStand = pb ? `st-${pb.stand_id}`.includes(q) || String(pb.stand_id) === q : false;
          if (!matchTa && !matchStand) return;
        }
        if (lateOnly && (!pb || pb.orig_tardiness === 0)) return;
        const list = (byTa.get(taId) ?? []).slice().sort((a, b) => a.start - b.start || a.task_id - b.task_id);
        // Pack overlapping concurrent operations onto distinct non-overlapping sub-lanes
        const laneEnds: number[] = [];
        const lanedTasks: Array<TaskInterval & { lane: number }> = list.map((iv) => {
          let assigned = laneEnds.findIndex((endMin) => endMin <= iv.start);
          if (assigned === -1) {
            assigned = laneEnds.length;
            laneEnds.push(iv.finish);
          } else {
            laneEnds[assigned] = iv.finish;
          }
          return { ...iv, lane: assigned };
        });
        rows.push({
          taId,
          standId: list[0]?.stand_id ?? pb?.stand_id ?? 0,
          tasks: lanedTasks,
          laneCount: Math.max(1, laneEnds.length),
          pb,
        });
      });
    return rows;
  }, [intervals, opTypeFilter, spFilter, taFilter, lateOnly, pbByTa]);

  const totalPages = Math.max(1, Math.ceil(groupedRows.length / pageSize));
  const safePageIdx = Math.min(pageIdx, totalPages - 1);
  const visibleRows = groupedRows.slice(safePageIdx * pageSize, (safePageIdx + 1) * pageSize);

  const maxTimelineMin = useMemo(() => {
    if (intervals.length === 0) return 180;
    const maxFinish = intervals.reduce((acc, iv) => Math.max(acc, iv.finish, iv.target), 0);
    return Math.max(120, Math.ceil((maxFinish + 15) / 30) * 30);
  }, [intervals]);

  const tickMarks = useMemo(() => {
    const step = pxPerMin < 5 ? 30 : 15;
    const marks: number[] = [];
    for (let m = 0; m <= maxTimelineMin; m += step) marks.push(m);
    return marks;
  }, [maxTimelineMin, pxPerMin]);

  const compareKpis: ScheduleKPIs | undefined = compareResult?.results?.[0]?.metrics?.kpis;

  if (!activeScenario) {
    return (
      <div className="empty-state">
        <strong>No scenario loaded</strong>
        <span>Import a dataset on Operations overview before running schedule optimization.</span>
      </div>
    );
  }

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Schedule optimization</h1>
          <p className="page-subtitle">
            Nonpreemptive ground-operation scheduling with cumulative provider resource pools. Compare greedy priority baseline against OR-Tools CP-SAT and inspect critical-path lower bounds.
          </p>
        </div>

        <div className="page-actions">
          <div className="field-group">
            <label htmlFor="sched-profile" className="field-label">Capacity profile</label>
            <select
              id="sched-profile"
              className="select select-sm"
              value={profile}
              onChange={(e) => setProfile(e.target.value)}
            >
              <option value="default">default</option>
              <option value="tight">tight</option>
              <option value="loose">loose</option>
              <option value="shortage">shortage</option>
            </select>
          </div>

          <div className="field-group">
            <label htmlFor="sched-algo" className="field-label">Solver mode</label>
            <select
              id="sched-algo"
              className="select select-sm"
              value={runCpsat ? 'cpsat' : 'greedy'}
              onChange={(e) => setRunCpsat(e.target.value === 'cpsat')}
            >
              <option value="cpsat">Greedy + CP-SAT</option>
              <option value="greedy">Greedy baseline only</option>
            </select>
          </div>

          {runCpsat && (
            <div className="field-group">
              <label htmlFor="sched-limit" className="field-label">CP-SAT limit (s)</label>
              <input
                id="sched-limit"
                type="number"
                min={1}
                max={60}
                className="input input-sm mono"
                style={{ width: '82px' }}
                value={timeLimitSec}
                onChange={(e) => setTimeLimitSec(Math.max(1, Math.min(60, Number(e.target.value) || 15)))}
              />
            </div>
          )}

          <div className="field-group">
            <label htmlFor="sched-buffer" className="field-label">Target buffer (min)</label>
            <input
              id="sched-buffer"
              type="number"
              min={0}
              max={120}
              className="input input-sm mono"
              style={{ width: '84px' }}
              value={targetBuffer}
              onChange={(e) => setTargetBuffer(Math.max(0, Number(e.target.value) || 0))}
            />
          </div>

          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => void handleSubmit()}
            disabled={poller.busy}
            style={{ marginTop: '18px' }}
          >
            <Play size={14} strokeWidth={1.5} />
            {poller.busy ? 'Optimizing...' : 'Run schedule'}
          </button>
        </div>
      </div>

      {/* Live async poller status */}
      {poller.job && (poller.polling || poller.job.status !== 'succeeded') && (
        <div className={`notice ${poller.job.status === 'failed' ? 'danger' : ''}`} role="status">
          <AlertCircle size={16} strokeWidth={1.5} />
          <span>
            Job <span className="mono">{poller.job.id.slice(0, 8)}</span> status:{' '}
            <strong className="mono">{poller.job.status}</strong>
            {poller.job.worker_id ? ` on ${poller.job.worker_id}` : ''}
            {poller.error ? ` — ${poller.error}` : ''}
          </span>
        </div>
      )}

      {poller.error && !poller.job && (
        <div className="notice danger" role="alert">
          <AlertCircle size={16} strokeWidth={1.5} />
          <span>{poller.error}</span>
        </div>
      )}

      {/* Historical job selector */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '12px' }}>
          <label htmlFor="job-result-select" className="field-label">Displayed schedule run</label>
          <select
            id="job-result-select"
            className="select select-sm mono"
            value={selectedJobId}
            onChange={(e) => {
              setSelectedJobId(e.target.value);
              setSelectedTask(null);
            }}
            style={{ minWidth: '280px' }}
          >
            {jobs.length === 0 ? (
              <option value="">No schedule jobs submitted</option>
            ) : (
              jobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.id.slice(0, 8)} · {j.status} · {new Date(j.created_at).toLocaleTimeString()}
                </option>
              ))
            )}
          </select>

          <label htmlFor="job-compare-select" className="field-label">Compare against</label>
          <select
            id="job-compare-select"
            className="select select-sm mono"
            value={compareJobId}
            onChange={(e) => setCompareJobId(e.target.value)}
            style={{ minWidth: '220px' }}
          >
            <option value="">None</option>
            {jobs
              .filter((j) => j.status === 'succeeded' && j.id !== selectedJobId)
              .map((j) => (
                <option key={j.id} value={j.id}>
                  {j.id.slice(0, 8)} · {new Date(j.created_at).toLocaleTimeString()}
                </option>
              ))}
          </select>
        </div>

        {resultItem && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span className={`status-tag ${statusTagClass(resultItem.solver_status)}`}>
              {resultItem.selected_algorithm?.toUpperCase()} · {resultItem.solver_status}
            </span>
            <span className={`status-tag ${statusTagClass(resultItem.validation_passed)}`}>
              <CheckCircle2 size={12} strokeWidth={1.5} />
              {resultItem.validation_passed ? 'Checker passed' : 'Validation failed'}
            </span>
            <span className="mono" style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
              {resultItem.runtime_s.toFixed(2)}s
            </span>
          </div>
        )}
      </div>

      {/* KPI Strip + Baseline vs CP-SAT */}
      {resultItem && kpis && (
        <>
          <section className="metric-strip" aria-label="Schedule metrics">
            <div className="metric-cell">
              <span className="metric-label">Original-target tardiness</span>
              <span className="metric-value" style={{ color: 'var(--accent)' }}>
                {kpis.total_orig_tardiness} min
              </span>
              <span className="metric-detail">
                {kpis.num_late} / {kpis.per_pushback.length} late push-backs
                {kpis.target_buffer > 0 ? ` · buffered (+${kpis.target_buffer}m): ${kpis.total_adjusted_tardiness} min` : ''}
              </span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">Theoretical lower bound (E)</span>
              <span className="metric-value">{kpis.total_lb_tardiness} min</span>
              <span className="metric-detail">{kpis.num_lb_late} targets unreachable without contention</span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">Excess tardiness above bound</span>
              <span className="metric-value" style={{ color: 'var(--warn)' }}>
                {kpis.total_excess_tardiness} min
              </span>
              <span className="metric-detail">Extra scheduling time: {kpis.total_extra_sched_time} min</span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">Solver objective / bound</span>
              <span className="metric-value">
                {resultItem.metrics.objective ?? '—'} / {resultItem.metrics.bound ?? '—'}
              </span>
              <span className="metric-detail">
                {resultItem.metrics.fallback_used
                  ? 'Greedy fallback preserved'
                  : `Selected ${resultItem.selected_algorithm}`}
              </span>
            </div>
            {compareKpis && (
              <div className="metric-cell">
                <span className="metric-label">Delta vs comparison run</span>
                <span
                  className="metric-value"
                  style={{
                    color:
                      kpis.total_orig_tardiness - compareKpis.total_orig_tardiness <= 0
                        ? 'var(--ok)'
                        : 'var(--warn)',
                  }}
                >
                  {kpis.total_orig_tardiness - compareKpis.total_orig_tardiness > 0 ? '+' : ''}
                  {kpis.total_orig_tardiness - compareKpis.total_orig_tardiness} min
                </span>
                <span className="metric-detail">Comparison run: {compareKpis.total_orig_tardiness} min</span>
              </div>
            )}
          </section>

          {/* Greedy vs CP-SAT candidate breakdown */}
          {candidates && (
            <section className="panel">
              <div className="panel-header">
                <h2 className="panel-title">Baseline vs optimized candidate comparison</h2>
                <span className="panel-meta">Both candidates independently validated by schedule checker before selection</span>
              </div>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Candidate</th>
                      <th>Solver status</th>
                      <th>Validation</th>
                      <th className="right">Tardiness</th>
                      <th className="right">Late aircraft</th>
                      <th className="right">Objective / bound</th>
                      <th className="right">Runtime</th>
                      <th className="right">Selected</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[candidates.greedy, candidates.cpsat]
                      .filter((c): c is CandidateSummary => Boolean(c))
                      .map((cand) => (
                        <tr key={cand.algorithm}>
                          <td className="mono">{cand.algorithm}</td>
                          <td>
                            <span className={`status-tag ${statusTagClass(cand.solver_status)}`}>
                              {cand.solver_status}
                            </span>
                          </td>
                          <td>
                            <span className={`status-tag ${statusTagClass(cand.validation.passed)}`}>
                              {cand.validation.passed ? 'PASS' : 'FAIL'}
                            </span>
                          </td>
                          <td className="right mono">{cand.total_tardiness ?? '—'} min</td>
                          <td className="right mono">{cand.num_late ?? '—'}</td>
                          <td className="right mono">
                            {cand.objective ?? '—'} / {cand.bound ?? '—'}
                          </td>
                          <td className="right mono">{cand.runtime_s.toFixed(3)}s</td>
                          <td className="right">
                            {resultItem.selected_algorithm === cand.algorithm ? (
                              <span className="status-tag ok">Selected</span>
                            ) : (
                              <span className="panel-meta">—</span>
                            )}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}

      {/* Interactive Gantt Timeline */}
      {loadingResults ? (
        <div className="panel">Loading schedule intervals...</div>
      ) : intervals.length === 0 ? (
        <div className="empty-state">
          <strong>No schedule timeline to display</strong>
          <span>Submit a schedule job above to render the interactive ground-operation Gantt timeline.</span>
        </div>
      ) : (
        <section className="panel" style={{ padding: 0, overflow: 'hidden' }} aria-label="Ground operation Gantt timeline">
          {/* Sticky glass filter & zoom bar */}
          <div
            className="glass-floating"
            style={{
              borderRadius: 0,
              borderLeft: 0,
              borderRight: 0,
              borderTop: 0,
              padding: '12px 16px',
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '12px',
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
              <input
                type="search"
                aria-label="Filter turnaround or stand"
                className="input input-sm mono"
                placeholder="Filter TA or stand"
                value={taFilter}
                onChange={(e) => {
                  setTaFilter(e.target.value);
                  setPageIdx(0);
                }}
                style={{ width: '148px' }}
              />
              <select
                aria-label="Filter operation type"
                className="select select-sm"
                value={opTypeFilter}
                onChange={(e) => {
                  setOpTypeFilter(e.target.value);
                  setPageIdx(0);
                }}
              >
                <option value="all">All operation types</option>
                {Object.entries(RESOURCE_TYPE_LABELS).map(([k, lbl]) => (
                  <option key={k} value={k}>
                    Type {k}: {lbl}
                  </option>
                ))}
              </select>
              <select
                aria-label="Filter service provider"
                className="select select-sm"
                value={spFilter}
                onChange={(e) => {
                  setSpFilter(e.target.value);
                  setPageIdx(0);
                }}
              >
                <option value="all">All providers</option>
                {[1, 2, 3, 4, 5].map((sp) => (
                  <option key={sp} value={String(sp)}>
                    SP {sp}
                  </option>
                ))}
              </select>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={lateOnly}
                  onChange={(e) => {
                    setLateOnly(e.target.checked);
                    setPageIdx(0);
                  }}
                />
                Late push-backs only
              </label>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label="Zoom out timeline"
                  onClick={() => setPxPerMin((z) => Math.max(3, z - 1))}
                >
                  <ZoomOut size={14} strokeWidth={1.5} />
                </button>
                <span className="mono" style={{ fontSize: '12px', minWidth: '52px', textAlign: 'center' }}>
                  {pxPerMin}px/m
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label="Zoom in timeline"
                  onClick={() => setPxPerMin((z) => Math.min(14, z + 1))}
                >
                  <ZoomIn size={14} strokeWidth={1.5} />
                </button>
              </div>

              <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={safePageIdx === 0}
                  onClick={() => setPageIdx((p) => Math.max(0, p - 1))}
                >
                  Prev
                </button>
                <span className="mono" style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
                  {safePageIdx + 1}/{totalPages} ({groupedRows.length} TA)
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={safePageIdx >= totalPages - 1}
                  onClick={() => setPageIdx((p) => Math.min(totalPages - 1, p + 1))}
                >
                  Next
                </button>
              </div>
            </div>
          </div>

          {/* Operation category legend */}
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '12px',
              padding: '8px 16px',
              borderBottom: '1px solid var(--border-subtle)',
              background: 'var(--bg-rail)',
              fontSize: '11.5px',
              color: 'var(--text-secondary)',
            }}
          >
            {Object.entries(RESOURCE_TYPE_LABELS).map(([k, lbl]) => (
              <span key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <span
                  style={{
                    width: '10px',
                    height: '10px',
                    borderRadius: '2px',
                    background: RESOURCE_COLORS[Number(k)],
                    display: 'inline-block',
                  }}
                />
                {lbl}
              </span>
            ))}
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', marginLeft: 'auto' }}>
              <span style={{ width: '2px', height: '12px', background: 'var(--warn)', display: 'inline-block' }} />
              Original SOBT target
            </span>
          </div>

          {/* Timeline grid */}
          <div style={{ overflowX: 'auto', position: 'relative' }}>
            <div style={{ minWidth: `${210 + maxTimelineMin * pxPerMin}px` }}>
              {/* Axis header */}
              <div
                style={{
                  display: 'flex',
                  borderBottom: '1px solid var(--border-hairline)',
                  background: 'var(--bg-rail)',
                  height: '32px',
                  alignItems: 'center',
                }}
              >
                <div
                  style={{
                    width: '210px',
                    flexShrink: 0,
                    padding: '0 12px',
                    fontSize: '11.5px',
                    color: 'var(--text-muted)',
                    borderRight: '1px solid var(--border-hairline)',
                    position: 'sticky',
                    left: 0,
                    background: 'var(--bg-rail)',
                    zIndex: 4,
                    height: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                  }}
                >
                  <span>Turnaround / Stand</span>
                  <span>Status</span>
                </div>
                <div style={{ position: 'relative', flex: 1, height: '100%' }}>
                  {tickMarks.map((m) => (
                    <div
                      key={m}
                      className="mono"
                      style={{
                        position: 'absolute',
                        left: `${m * pxPerMin}px`,
                        top: 0,
                        bottom: 0,
                        borderLeft: '1px solid var(--border-subtle)',
                        paddingLeft: '4px',
                        fontSize: '11px',
                        color: 'var(--text-muted)',
                        display: 'flex',
                        alignItems: 'center',
                      }}
                    >
                      {formatRelTime(m)}
                    </div>
                  ))}
                </div>
              </div>

              {/* Turnaround rows */}
              {visibleRows.length === 0 ? (
                <div style={{ padding: '24px', textAlign: 'center', color: 'var(--text-secondary)' }}>
                  No turnarounds match current filters.
                </div>
              ) : (
                visibleRows.map(({ taId, standId, tasks, laneCount, pb }) => {
                  const lateMin = pb?.orig_tardiness ?? 0;
                  const rowHeight = Math.max(44, laneCount * 24 + 12);
                  return (
                    <div
                      key={taId}
                      style={{
                        display: 'flex',
                        borderBottom: '1px solid var(--border-subtle)',
                        minHeight: `${rowHeight}px`,
                        alignItems: 'stretch',
                      }}
                    >
                      <div
                        style={{
                          width: '210px',
                          flexShrink: 0,
                          padding: '6px 12px',
                          borderRight: '1px solid var(--border-hairline)',
                          position: 'sticky',
                          left: 0,
                          background: 'var(--bg-surface)',
                          zIndex: 3,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '8px',
                        }}
                      >
                        <div>
                          <div className="mono" style={{ fontSize: '12.5px', fontWeight: 500 }}>
                            TA-{String(taId).padStart(2, '0')} · ST-{standId}
                          </div>
                          {pb && (
                            <div className="mono" style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                              E={pb.E}m P={pb.P}m T={pb.T}m
                            </div>
                          )}
                        </div>
                        {pb && (
                          <span className={`status-tag ${lateMin > 0 ? 'warn' : 'ok'}`}>
                            {lateMin > 0 ? `+${lateMin}m` : 'On time'}
                          </span>
                        )}
                      </div>

                      <div style={{ position: 'relative', flex: 1, minHeight: `${rowHeight}px` }}>
                        {/* Target vertical marker */}
                        {pb && (
                          <div
                            title={`Target SOBT: T+${pb.T}m`}
                            style={{
                              position: 'absolute',
                              left: `${pb.T * pxPerMin}px`,
                              top: 0,
                              bottom: 0,
                              width: '1.5px',
                              background: 'var(--warn)',
                              opacity: 0.7,
                              zIndex: 1,
                              pointerEvents: 'none',
                            }}
                          />
                        )}

                        {tasks.map((iv) => {
                          const w = Math.max(4, (iv.finish - iv.start) * pxPerMin);
                          const isSelected = selectedTask?.task_id === iv.task_id;
                          return (
                            <button
                              key={iv.task_id}
                              type="button"
                              onClick={() => setSelectedTask(iv)}
                              title={`${iv.name} (SP${iv.sp}, ${iv.start}-${iv.finish}m)`}
                              style={{
                                position: 'absolute',
                                left: `${iv.start * pxPerMin}px`,
                                width: `${w}px`,
                                top: `${6 + iv.lane * 24}px`,
                                height: '20px',
                                borderRadius: '3px',
                                border: isSelected ? '1.5px solid var(--text-primary)' : '1px solid rgba(10, 14, 19, 0.45)',
                                background: RESOURCE_COLORS[iv.resource_type] ?? 'var(--op-0)',
                                color: '#0A1014',
                                fontSize: '10.5px',
                                fontWeight: 600,
                                fontFamily: 'var(--font-sans)',
                                padding: '0 4px',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                                cursor: 'pointer',
                                zIndex: iv.is_pushback ? 2 : 1,
                                textAlign: 'left',
                              }}
                            >
                              {w >= 34 ? iv.name : ''}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Selected task inspection drawer */}
          {selectedTask && (
            <div
              className="glass-floating"
              style={{
                borderRadius: 0,
                borderLeft: 0,
                borderRight: 0,
                borderBottom: 0,
                padding: '12px 16px',
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '16px',
              }}
            >
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '16px' }}>
                <div>
                  <span className="panel-meta">Selected operation</span>
                  <div style={{ fontWeight: 600 }}>
                    {selectedTask.name}{' '}
                    <span className="mono" style={{ color: 'var(--text-secondary)', fontSize: '12px' }}>
                      #{selectedTask.task_id} · TA-{selectedTask.turnaround_id} · ST-{selectedTask.stand_id}
                    </span>
                  </div>
                </div>
                <div className="mono" style={{ fontSize: '12.5px' }}>
                  Provider: <strong>SP{selectedTask.sp}</strong> · Resource:{' '}
                  <strong>{RESOURCE_TYPE_LABELS[selectedTask.resource_type]}</strong> ({selectedTask.required_units} unit)
                </div>
                <div className="mono" style={{ fontSize: '12.5px' }}>
                  Window: <strong>{selectedTask.start}–{selectedTask.finish} min</strong> (dur {selectedTask.duration}m, release {selectedTask.release}m, target {selectedTask.target}m)
                </div>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => setSelectedTask(null)}>
                Close detail
              </button>
            </div>
          )}
        </section>
      )}
    </>
  );
}
