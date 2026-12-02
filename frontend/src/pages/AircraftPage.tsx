import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Clock, Search } from 'lucide-react';
import { api } from '../api/client';
import { SingleAircraftTimeline } from '../components/SingleAircraftTimeline';
import type {
  JobRecord,
  PerPushbackKPI,
  Scenario,
  SectionId,
  SimulationSession,
  SimulatorTabId,
  TaskInterval,
  TaskRow,
  TurnaroundRow,
} from '../types/api';
import { aircraftStandLabel, formatTeamLabel, friendlyTaskName, resourceTypeName } from '../utils/plainText';
import { formatDuration } from '../utils/timeFormat';

interface AircraftPageProps {
  activeScenario: Scenario | null;
  jobs: JobRecord[];
  session: SimulationSession | null;
  initialTaId?: number | null;
  onNavigate: (sec: SectionId, params?: Record<string, string>) => void;
  onOpenSimulator: (tab: SimulatorTabId, taId?: number) => void;
}

type StatusFilter = 'all' | 'on_target' | 'delayed' | 'upcoming' | 'servicing' | 'ready' | 'departed';
type SortKey = 'ta_id' | 'delay_desc' | 'arrival_asc';

/** Compute dependency-only earliest schedule (ignoring equipment limits) when no constrained schedule is applied. */
function computeDependencyEarliestIntervals(tasks: TaskRow[]): TaskInterval[] {
  const byId = new Map<number, TaskRow>();
  const preds = new Map<number, number[]>();
  const indeg = new Map<number, number>();
  tasks.forEach((t) => {
    byId.set(t.op_id, t);
    preds.set(t.op_id, []);
    indeg.set(t.op_id, 0);
  });
  tasks.forEach((t) => {
    t.successors.forEach((sid) => {
      if (byId.has(sid)) {
        preds.get(sid)!.push(t.op_id);
        indeg.set(sid, (indeg.get(sid) ?? 0) + 1);
      }
    });
  });

  const queue: number[] = [];
  indeg.forEach((d, id) => {
    if (d === 0) queue.push(id);
  });
  const finish = new Map<number, number>();
  const out: TaskInterval[] = [];

  while (queue.length > 0) {
    const id = queue.shift()!;
    const t = byId.get(id)!;
    const predEnd = (preds.get(id) ?? []).reduce((mx, p) => Math.max(mx, finish.get(p) ?? t.sibt), t.sibt);
    const s = Math.max(t.sibt, predEnd);
    const e = s + t.duration;
    finish.set(id, e);
    out.push({
      task_id: t.op_id,
      turnaround_id: t.turnaround_id,
      stand_id: t.stand_id,
      name: t.operation_name,
      sp: t.sp,
      resource_type: t.resource_type,
      required_units: t.required_units,
      release: t.sibt,
      target: t.sobt,
      duration: t.duration,
      start: s,
      finish: e,
      is_pushback: t.is_pushback,
    });
    t.successors.forEach((sid) => {
      if (indeg.has(sid)) {
        const nd = (indeg.get(sid) ?? 1) - 1;
        indeg.set(sid, nd);
        if (nd === 0) queue.push(sid);
      }
    });
  }
  return out;
}

export function AircraftPage({
  activeScenario,
  jobs,
  session,
  initialTaId,
  onNavigate,
  onOpenSimulator,
}: AircraftPageProps) {
  const [turnarounds, setTurnarounds] = useState<TurnaroundRow[]>([]);
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [candidatesData, setCandidatesData] = useState<
    Record<string, { intervals?: TaskInterval[]; kpis?: { per_pushback?: PerPushbackKPI[] } }>
  >({});
  const [fallbackIntervals, setFallbackIntervals] = useState<TaskInterval[]>([]);
  const [fallbackPb, setFallbackPb] = useState<PerPushbackKPI[]>([]);
  const [defaultAlgo, setDefaultAlgo] = useState<string>('cpsat');
  const [viewMode, setViewMode] = useState<'cpsat' | 'greedy'>('cpsat');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [sortBy, setSortBy] = useState<SortKey>('ta_id');
  const [selectedTaId, setSelectedTaId] = useState<number | null>(initialTaId ?? null);
  const [relativeMode, setRelativeMode] = useState(true);
  const [loading, setLoading] = useState(false);

  const activeSchedJobId = useMemo(() => {
    if (session?.applied_job_id) return session.applied_job_id;
    return jobs.find((j) => j.job_type === 'schedule' && j.status === 'succeeded')?.id ?? '';
  }, [session?.applied_job_id, jobs]);

  useEffect(() => {
    if (initialTaId != null) setSelectedTaId(initialTaId);
  }, [initialTaId]);

  useEffect(() => {
    if (!activeScenario) {
      setTurnarounds([]);
      setTasks([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    Promise.all([api.getTurnarounds(activeScenario.id), api.getTasks(activeScenario.id)])
      .then(([taResp, taskResp]) => {
        if (cancelled) return;
        setTurnarounds(taResp.turnarounds);
        setTasks(taskResp.tasks);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeScenario?.id]);

  useEffect(() => {
    if (!activeSchedJobId) {
      setCandidatesData({});
      setFallbackIntervals([]);
      setFallbackPb([]);
      return;
    }
    let cancelled = false;
    api
      .getJobResults(activeSchedJobId, true)
      .then((res) => {
        if (cancelled) return;
        const r0 = res.results?.[0];
        const cands = (r0?.metrics?.candidates || {}) as Record<
          string,
          { intervals?: TaskInterval[]; kpis?: { per_pushback?: PerPushbackKPI[] } } | null
        >;
        const cleanCands: Record<string, { intervals?: TaskInterval[]; kpis?: { per_pushback?: PerPushbackKPI[] } }> = {};
        if (cands.greedy?.intervals?.length) cleanCands.greedy = cands.greedy;
        if (cands.cpsat?.intervals?.length) cleanCands.cpsat = cands.cpsat;
        setCandidatesData(cleanCands);
        setFallbackIntervals(r0?.intervals ?? []);
        setFallbackPb((r0?.metrics?.kpis?.per_pushback ?? []) as PerPushbackKPI[]);
        const algo = r0?.selected_algorithm === 'greedy' ? 'greedy' : 'cpsat';
        setDefaultAlgo(algo);
        setViewMode(cleanCands[algo] ? algo : cleanCands.cpsat ? 'cpsat' : 'greedy');
      })
      .catch(() => {
        if (!cancelled) {
          setCandidatesData({});
          setFallbackIntervals([]);
          setFallbackPb([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeSchedJobId]);

  const activeCand = candidatesData[viewMode] || candidatesData[defaultAlgo];
  const allIntervals = activeCand?.intervals ?? fallbackIntervals;
  const planAlgo = activeCand ? viewMode : defaultAlgo;

  const intervalsByTa = useMemo(() => {
    const map = new Map<number, TaskInterval[]>();
    allIntervals.forEach((iv) => {
      const list = map.get(iv.turnaround_id) ?? [];
      list.push(iv);
      map.set(iv.turnaround_id, list);
    });
    return map;
  }, [allIntervals]);

  const pbByTa = useMemo(() => {
    const pbMap = new Map<number, PerPushbackKPI>();
    const list = activeCand?.kpis?.per_pushback ?? fallbackPb;
    list.forEach((p) => pbMap.set(p.ta_id, p));
    return pbMap;
  }, [activeCand, fallbackPb]);

  // Default to a delayed aircraft with genuine shared-equipment contention when initialTaId wasn't provided
  useEffect(() => {
    if (initialTaId != null || turnarounds.length === 0) return;
    if (activeSchedJobId && fallbackPb.length === 0 && !candidatesData.greedy && !candidatesData.cpsat) {
      return;
    }
    setSelectedTaId((prev) => {
      if (prev && turnarounds.some((t) => t.turnaround_id === prev)) return prev;
      const gList = candidatesData.greedy?.kpis?.per_pushback ?? [];
      const cList = candidatesData.cpsat?.kpis?.per_pushback ?? [];
      const cMap = new Map(cList.map((x) => [x.ta_id, x]));
      const bestSaved = gList
        .filter((g) => g.extra_sched_time > 0 && (g.orig_tardiness - (cMap.get(g.ta_id)?.orig_tardiness ?? g.orig_tardiness)) > 0)
        .sort((a, b) => (b.orig_tardiness - (cMap.get(b.ta_id)?.orig_tardiness ?? 0)) - (a.orig_tardiness - (cMap.get(a.ta_id)?.orig_tardiness ?? 0)));
      if (bestSaved[0]) return bestSaved[0].ta_id;
      const anyContended = fallbackPb.find((p) => p.extra_sched_time > 0 && p.orig_tardiness > 0);
      if (anyContended) return anyContended.ta_id;
      const anyDelayed = turnarounds.find((t) => (pbByTa.get(t.turnaround_id)?.orig_tardiness ?? t.lb_tardiness) > 0);
      return (anyDelayed ?? turnarounds[0])?.turnaround_id ?? null;
    });
  }, [initialTaId, activeSchedJobId, turnarounds, candidatesData, fallbackPb, pbByTa]);

  const tasksByTa = useMemo(() => {
    const map = new Map<number, TaskRow[]>();
    tasks.forEach((t) => {
      const l = map.get(t.turnaround_id) ?? [];
      l.push(t);
      map.set(t.turnaround_id, l);
    });
    return map;
  }, [tasks]);

  const simT = session?.sim_time_now ?? 0;

  const aircraftSimStatus = (ta: TurnaroundRow): 'upcoming' | 'servicing' | 'ready' | 'departed' => {
    const ivs = intervalsByTa.get(ta.turnaround_id);
    if (!ivs || ivs.length === 0) return simT < ta.sibt ? 'upcoming' : 'servicing';
    const pb = ivs.find((x) => x.is_pushback);
    if (pb && simT >= pb.finish) return 'departed';
    if (simT < ta.sibt) return 'upcoming';
    if (pb && simT >= pb.start) return 'servicing';
    const allNonPbDone = ivs.filter((x) => !x.is_pushback).every((x) => x.finish <= simT);
    if (allNonPbDone) return 'ready';
    return 'servicing';
  };

  const filteredList = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = turnarounds.filter((t) => {
      const lbl = aircraftStandLabel(t.turnaround_id, t.stand_id).toLowerCase();
      if (q && !lbl.includes(q) && String(t.turnaround_id) !== q && String(t.stand_id) !== q) {
        return false;
      }
      const pb = pbByTa.get(t.turnaround_id);
      const lateMin = pb ? pb.orig_tardiness : t.lb_tardiness;
      if (filter === 'on_target' && lateMin > 0) return false;
      if (filter === 'delayed' && lateMin <= 0) return false;
      if (filter === 'upcoming' || filter === 'servicing' || filter === 'ready' || filter === 'departed') {
        if (aircraftSimStatus(t) !== filter) return false;
      }
      return true;
    });
    list.sort((a, b) => {
      if (sortBy === 'delay_desc') {
        const da = pbByTa.get(a.turnaround_id)?.orig_tardiness ?? a.lb_tardiness;
        const db = pbByTa.get(b.turnaround_id)?.orig_tardiness ?? b.lb_tardiness;
        return db - da || a.turnaround_id - b.turnaround_id;
      }
      if (sortBy === 'arrival_asc') return a.sibt - b.sibt || a.turnaround_id - b.turnaround_id;
      return a.turnaround_id - b.turnaround_id;
    });
    return list;
  }, [turnarounds, search, filter, sortBy, pbByTa, intervalsByTa, simT]);

  const selectedTa = turnarounds.find((t) => t.turnaround_id === selectedTaId) ?? null;
  const selectedTasks = useMemo(() => (selectedTa ? tasksByTa.get(selectedTa.turnaround_id) ?? [] : []), [selectedTa, tasksByTa]);
  const hasRealSchedule = Boolean(selectedTa && (intervalsByTa.get(selectedTa.turnaround_id)?.length ?? 0) > 0);

  const selectedIntervals: TaskInterval[] = useMemo(() => {
    if (!selectedTa) return [];
    const real = intervalsByTa.get(selectedTa.turnaround_id);
    if (real && real.length > 0) return real;
    return computeDependencyEarliestIntervals(selectedTasks);
  }, [selectedTa, intervalsByTa, selectedTasks]);

  const selectedPb = selectedTa ? pbByTa.get(selectedTa.turnaround_id) : undefined;

  const { predecessorsByTask, taskByIdName, competingByTask, waitByTask } = useMemo(() => {
    const preds = new Map<number, number[]>();
    const names = new Map<number, string>();
    selectedTasks.forEach((t) => {
      preds.set(t.op_id, []);
      names.set(t.op_id, friendlyTaskName(t.operation_name));
    });
    selectedTasks.forEach((t) => {
      t.successors.forEach((s) => {
        if (preds.has(s)) preds.get(s)!.push(t.op_id);
      });
    });

    const ivMap = new Map<number, TaskInterval>();
    selectedIntervals.forEach((iv) => ivMap.set(iv.task_id, iv));

    const waits = new Map<number, number>();
    const competing = new Map<number, number[]>();
    selectedIntervals.forEach((iv) => {
      const pList = preds.get(iv.task_id) ?? [];
      const ready = pList.reduce((mx, pid) => Math.max(mx, ivMap.get(pid)?.finish ?? iv.release), iv.release);
      const wait = Math.max(0, iv.start - ready);
      waits.set(iv.task_id, wait);

      if (hasRealSchedule && wait > 0 && iv.resource_type > 0) {
        const rivals = new Set<number>();
        allIntervals.forEach((other) => {
          if (
            other.turnaround_id !== iv.turnaround_id &&
            other.sp === iv.sp &&
            other.resource_type === iv.resource_type &&
            other.start < iv.start &&
            other.finish > ready
          ) {
            rivals.add(other.turnaround_id);
          }
        });
        competing.set(iv.task_id, Array.from(rivals).sort((a, b) => a - b));
      }
    });

    return { predecessorsByTask: preds, taskByIdName: names, competingByTask: competing, waitByTask: waits };
  }, [selectedTasks, selectedIntervals, hasRealSchedule, allIntervals]);

  // Real causal summary
  const T = selectedTa?.sobt ?? 0;
  const E = selectedTa?.cp_pushback_start ?? 0;
  const P = selectedPb?.P ?? selectedIntervals.find((x) => x.is_pushback)?.start ?? E;
  const pushbackDur = selectedIntervals.find((x) => x.is_pushback)?.duration ?? 4;
  const P_finish = P + pushbackDur;
  const totalLate = Math.max(0, P - T);
  const unavoidableLate = Math.max(0, E - T);
  const schedWait = Math.max(0, P - E);

  if (!activeScenario) return <div className="card">Loading aircraft data…</div>;

  return (
    <>
      <header className="page-header">
        <div>
          <h1 className="page-title">Aircraft Turnaround Detail</h1>
          <p className="page-desc">
            Inspect arrival timing, ground service dependencies, equipment teams, and why a flight meets or misses its departure target.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setRelativeMode((v) => !v)}
            title="Switch between minutes since this aircraft arrived and global scenario clock minutes"
          >
            <Clock size={14} />
            Scale: {relativeMode ? 'Since arrival' : 'Scenario clock'}
          </button>
        </div>
      </header>

      <div className="split-layout">
        {/* Left List */}
        <section style={{ display: 'flex', flexDirection: 'column', gap: '10px' }} aria-label="Aircraft selector">
          <div style={{ position: 'relative' }}>
            <Search
              size={15}
              style={{ position: 'absolute', left: '10px', top: '11px', color: 'var(--text-muted)' }}
              aria-hidden="true"
            />
            <input
              id="ac-search"
              type="text"
              className="input"
              style={{ width: '100%', paddingLeft: '32px' }}
              placeholder="Find Aircraft 08 or Stand 5…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
            <select
              aria-label="Filter aircraft"
              className="select select-sm"
              value={filter}
              onChange={(e) => setFilter(e.target.value as StatusFilter)}
            >
              <option value="all">All ({turnarounds.length})</option>
              <option value="on_target">On target</option>
              <option value="delayed">Delayed</option>
              <option value="upcoming">Upcoming</option>
              <option value="servicing">Servicing</option>
              <option value="ready">Ready</option>
              <option value="departed">Departed</option>
            </select>

            <select
              aria-label="Sort aircraft"
              className="select select-sm"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortKey)}
            >
              <option value="ta_id">By Aircraft ID</option>
              <option value="delay_desc">Largest delay first</option>
              <option value="arrival_asc">Earliest arrival</option>
            </select>
          </div>

          <div className="list-scroll">
            {loading ? (
              <div style={{ padding: '14px', color: 'var(--text-secondary)' }}>Loading aircraft…</div>
            ) : filteredList.length === 0 ? (
              <div style={{ padding: '14px', color: 'var(--text-secondary)' }}>No aircraft match this filter.</div>
            ) : (
              filteredList.map((t) => {
                const pb = pbByTa.get(t.turnaround_id);
                const lateMin = pb ? pb.orig_tardiness : t.lb_tardiness;
                const active = selectedTaId === t.turnaround_id;
                return (
                  <button
                    key={t.turnaround_id}
                    type="button"
                    className={`list-row-btn ${active ? 'active' : ''}`}
                    onClick={() => setSelectedTaId(t.turnaround_id)}
                  >
                    <span>{aircraftStandLabel(t.turnaround_id, t.stand_id)}</span>
                    <span className={`badge ${lateMin > 0 ? 'badge-warn' : 'badge-ok'}`}>
                      {lateMin > 0 ? `+${formatDuration(lateMin, true)}` : 'On target'}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </section>

        {/* Right Detail Panel */}
        <section style={{ display: 'flex', flexDirection: 'column', gap: '16px', minWidth: 0 }}>
          {selectedTa && (
            <>
              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                  <div>
                    <h2 style={{ margin: 0, fontSize: '22px' }}>
                      {aircraftStandLabel(selectedTa.turnaround_id, selectedTa.stand_id)}
                    </h2>
                    <div style={{ fontSize: '13px', color: 'var(--text-secondary)', marginTop: '2px' }}>
                      {hasRealSchedule
                        ? `Plan: ${planAlgo === 'cpsat' ? 'CP-SAT Optimized Schedule' : 'Standard First-Come Dispatch'}`
                        : 'Minimum parallel timings (run Schedule Optimizer for shared equipment waits)'}
                    </div>
                  </div>
                  <div className="row wrap gap-2">
                    {candidatesData.greedy && candidatesData.cpsat && (
                      <div className="row gap-1" role="group" aria-label="Compare dispatch plan">
                        <button
                          type="button"
                          className={`btn btn-sm ${viewMode === 'greedy' ? 'btn-primary' : ''}`}
                          onClick={() => setViewMode('greedy')}
                        >
                          Standard Order
                        </button>
                        <button
                          type="button"
                          className={`btn btn-sm ${viewMode === 'cpsat' ? 'btn-primary' : ''}`}
                          onClick={() => setViewMode('cpsat')}
                        >
                          CP-SAT Optimized
                        </button>
                      </div>
                    )}
                    <span className={`badge ${totalLate > 0 ? 'badge-warn' : 'badge-ok'}`} style={{ fontSize: '13px', padding: '5px 12px' }}>
                      {totalLate > 0 ? `${formatDuration(totalLate)} past target` : `Meets target (+${formatDuration(Math.max(0, T - P))} slack)`}
                    </span>
                  </div>
                </div>

                {!hasRealSchedule && (
                  <div className="status-banner">
                    <span>
                      No constrained schedule applied yet — showing minimum dependency-only timings (assuming unlimited equipment).
                    </span>
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => onNavigate('optimizer')}>
                      Optimize schedule <ArrowRight size={14} />
                    </button>
                  </div>
                )}

                <div className="grid-4">
                  <div className="card-raised">
                    <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>Arrival time</div>
                    <div className="mono" style={{ fontSize: '18px', fontWeight: 700 }}>{selectedTa.sibt}m</div>
                  </div>
                  <div className="card-raised">
                    <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>Target departure</div>
                    <div className="mono" style={{ fontSize: '18px', fontWeight: 700 }}>{T}m</div>
                  </div>
                  <div className="card-raised">
                    <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>Planned push-back</div>
                    <div className="mono" style={{ fontSize: '18px', fontWeight: 700 }}>{P}m</div>
                  </div>
                  <div className="card-raised">
                    <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>Stand cleared</div>
                    <div className="mono" style={{ fontSize: '18px', fontWeight: 700 }}>{P_finish}m</div>
                  </div>
                </div>

                {/* Causal Delay Breakdown */}
                <div className="card-raised" style={{ fontSize: '13.5px', lineHeight: 1.55 }}>
                  <strong>Summary:</strong>{' '}
                  {E > T ? (
                    <>
                      Minimum turnaround tasks take until <strong className="mono">{E}m</strong> ({formatDuration(unavoidableLate)} past the{' '}
                      <strong className="mono">{T}m</strong> target).{' '}
                      {schedWait > 0
                        ? `Waiting for shared ground crews adds ${formatDuration(schedWait)} (push-back at ${P}m).`
                        : 'No extra wait from shared equipment.'}
                    </>
                  ) : totalLate > 0 ? (
                    <>
                      Turnaround tasks could finish by <strong className="mono">{E}m</strong> (ahead of the <strong className="mono">{T}m</strong> target),
                      but <strong className="mono">{formatDuration(schedWait)}</strong> spent waiting on busy equipment delays push-back to <strong className="mono">{P}m</strong>.
                    </>
                  ) : (
                    <>
                      Required work completes by <strong className="mono">{E}m</strong> and push-back departs cleanly at{' '}
                      <strong className="mono">{P}m</strong> with <strong className="mono">{formatDuration(T - P)}</strong> to spare.
                    </>
                  )}
                </div>

                {/* Aligned Interactive Timeline */}
                <SingleAircraftTimeline
                  tasks={selectedIntervals}
                  originMin={selectedTa.sibt}
                  relativeMode={relativeMode}
                  targetMin={T}
                  plannedPushbackStart={P}
                  simTimeMin={session ? session.sim_time_now : null}
                  predecessorsByTask={predecessorsByTask}
                  taskByIdName={taskByIdName}
                  competingByTask={competingByTask}
                />

                {/* Connected Links */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', paddingTop: '6px' }}>
                  <button
                    type="button"
                    className="chip-btn"
                    onClick={() => onNavigate('optimizer', { ta: String(selectedTa.turnaround_id) })}
                  >
                    Compare before/after in Optimizer <ArrowRight size={14} />
                  </button>
                  <button
                    type="button"
                    className="chip-btn"
                    onClick={() => onOpenSimulator('disruptions', selectedTa.turnaround_id)}
                  >
                    Test arrival disruption for Aircraft {selectedTa.turnaround_id} <ArrowRight size={14} />
                  </button>
                  <button
                    type="button"
                    className="chip-btn"
                    onClick={() => onNavigate('risk', { ta: String(selectedTa.turnaround_id) })}
                  >
                    Check Delay Risk <ArrowRight size={14} />
                  </button>
                </div>
              </div>

              {/* Requirements & Dependencies Table */}
              <div className="card">
                <h3 style={{ margin: '0 0 10px 0', fontSize: '16px' }}>
                  Servicing requirements &amp; equipment waiting ({selectedTasks.length} steps)
                </h3>
                <p style={{ margin: '0 0 12px 0', fontSize: '13px', color: 'var(--text-secondary)' }}>
                  Parallel steps overlap (for example cabin cleaning, catering, and refuelling after passenger exit), so total duration is shorter than summing steps.
                </p>
                <div className="table-wrap">
                  <table className="ops-table">
                    <thead>
                      <tr>
                        <th>Activity</th>
                        <th>Equipment team</th>
                        <th className="right">Req. duration</th>
                        <th className="right">Wait after ready</th>
                        <th className="right">Scheduled window</th>
                        <th>Prerequisites</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedIntervals.map((iv) => {
                        const wait = waitByTask.get(iv.task_id) ?? 0;
                        const preds = predecessorsByTask.get(iv.task_id) ?? [];
                        const rivals = competingByTask.get(iv.task_id) ?? [];
                        return (
                          <tr key={iv.task_id}>
                            <td style={{ fontWeight: iv.is_pushback ? 700 : 500 }}>{friendlyTaskName(iv.name)}</td>
                            <td>
                              {formatTeamLabel(iv.sp, iv.resource_type)}
                              {iv.required_units > 1 ? ` ×${iv.required_units}` : ''}
                            </td>
                            <td className="right mono">{iv.duration} min</td>
                            <td className="right mono">
                              {wait > 0 ? (
                                <span style={{ color: 'var(--amber-warn)', fontWeight: 600 }}>
                                  +{wait} min
                                  {rivals.length > 0
                                    ? ` (${resourceTypeName(iv.resource_type)} with A${rivals.slice(0, 2).map((r) => String(r).padStart(2, '0')).join(', A')})`
                                    : ''}
                                </span>
                              ) : (
                                '0 min'
                              )}
                            </td>
                            <td className="right mono">{iv.start}–{iv.finish}m</td>
                            <td style={{ fontSize: '12.5px', color: 'var(--text-secondary)' }}>
                              {preds.length === 0 ? 'Arrival' : preds.map((p) => taskByIdName.get(p) ?? `#${p}`).join(', ')}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </section>
      </div>
    </>
  );
}
