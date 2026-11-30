import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Play } from 'lucide-react';
import { api } from '../api/client';
import type {
  CandidateSummary,
  JobRecord,
  JobResultsResponse,
  PerPushbackKPI,
  Scenario,
  ScheduleKPIs,
  TaskInterval,
} from '../types/api';
import { PROFILE_LABELS } from '../utils/domain';
import { aircraftStandLabel, formatUserError, plainResourceName } from '../utils/plainText';

interface SchedulePageProps {
  activeScenario: Scenario | null;
  jobs: JobRecord[];
  onSubmitJob: (payload: Record<string, unknown>) => Promise<string | null>;
}

const TASK_DISPLAY_NAME: Record<string, string> = {
  deboarding: 'Passenger exit',
  'unloading baggage': 'Unload baggage',
  'loading baggage': 'Load baggage',
  'cleaning cabin': 'Clean cabin',
  catering: 'Catering service',
  fuelling: 'Refuel aircraft',
  'change water': 'Potable water',
  'toilet services': 'Toilet service',
  boarding: 'Passenger boarding',
  'push-back': 'Push-back',
};

function friendlyTaskName(name: string): string {
  const key = name.trim().toLowerCase();
  return TASK_DISPLAY_NAME[key] ?? name;
}

// Strictly 4 colors max for the timeline
function timelineBarColor(iv: TaskInterval): { color: string; group: string } {
  if (iv.is_pushback || iv.resource_type === 7) {
    return { color: 'var(--tl-pushback)', group: 'Push-back' };
  }
  if (iv.resource_type === 4) {
    return { color: 'var(--tl-fuel)', group: 'Refuelling' };
  }
  if (iv.resource_type === 0) {
    return { color: 'var(--tl-passengers)', group: 'Passengers' };
  }
  return { color: 'var(--tl-servicing)', group: 'Cabin & ramp service' };
}

export function SchedulePage({ activeScenario, jobs, onSubmitJob }: SchedulePageProps) {
  const scheduleJobs = useMemo(
    () => jobs.filter((j) => j.job_type === 'schedule'),
    [jobs]
  );

  const [selectedJobId, setSelectedJobId] = useState<string>('');
  const [jobResult, setJobResult] = useState<JobResultsResponse | null>(null);
  const [loadingResults, setLoadingResults] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Technical settings (collapsed inside "Technical details")
  const [profile, setProfile] = useState<string>('default');
  const [runCpsat, setRunCpsat] = useState(true);
  const [timeLimitSec, setTimeLimitSec] = useState(15);
  const [targetBuffer, setTargetBuffer] = useState(0);

  // Single aircraft focus by default
  const [selectedTaId, setSelectedTaId] = useState<number | null>(null);
  const [selectedTask, setSelectedTask] = useState<TaskInterval | null>(null);

  const activeRunningJob =
    scheduleJobs.find((j) => j.status === 'queued' || j.status === 'running') ?? null;

  useEffect(() => {
    const succeeded = scheduleJobs.filter((j) => j.status === 'succeeded');
    if (succeeded.length === 0) {
      if (scheduleJobs.length === 0) {
        setSelectedJobId('');
        setJobResult(null);
      } else if (!scheduleJobs.some((j) => j.id === selectedJobId)) {
        setSelectedJobId(scheduleJobs[0].id);
      }
      return;
    }
    const current = scheduleJobs.find((j) => j.id === selectedJobId);
    if (!current || current.status !== 'succeeded') {
      setSelectedJobId(succeeded[0].id);
    }
  }, [scheduleJobs, selectedJobId]);

  useEffect(() => {
    setSelectedTask(null);
    setSelectedTaId(null);
    if (activeScenario) {
      setProfile('default');
      setTargetBuffer(0);
    }
  }, [activeScenario?.id]);

  const selectedJobStatus = scheduleJobs.find((j) => j.id === selectedJobId)?.status;
  useEffect(() => {
    if (!selectedJobId) {
      setJobResult(null);
      return;
    }
    if (selectedJobStatus === 'queued' || selectedJobStatus === 'running') {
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
  }, [selectedJobId, selectedJobStatus]);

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

  const aircraftList = useMemo(() => {
    const map = new Map<number, { taId: number; standId: number }>();
    intervals.forEach((iv) => {
      if (!map.has(iv.turnaround_id)) {
        map.set(iv.turnaround_id, { taId: iv.turnaround_id, standId: iv.stand_id });
      }
    });
    return Array.from(map.values()).sort((a, b) => a.taId - b.taId);
  }, [intervals]);

  // Default strictly to the first aircraft (Aircraft 01 · Stand 5)
  useEffect(() => {
    if (aircraftList.length > 0 && (selectedTaId === null || !aircraftList.some((a) => a.taId === selectedTaId))) {
      setSelectedTaId(aircraftList[0].taId);
      setSelectedTask(null);
    }
  }, [aircraftList, selectedTaId]);

  const activeTaId = selectedTaId ?? aircraftList[0]?.taId ?? null;
  const activeAircraftTasks = useMemo(() => {
    if (activeTaId === null) return [];
    return intervals
      .filter((iv) => iv.turnaround_id === activeTaId)
      .slice()
      .sort((a, b) => a.start - b.start || a.task_id - b.task_id);
  }, [intervals, activeTaId]);

  const activePb = activeTaId !== null ? pbByTa.get(activeTaId) : undefined;

  const trackWindow = useMemo(() => {
    if (activeAircraftTasks.length === 0) return { min: 0, max: 60, span: 60 };
    const minStart = activeAircraftTasks.reduce((acc, t) => Math.min(acc, t.release, t.start), Infinity);
    const maxFinish = activeAircraftTasks.reduce(
      (acc, t) => Math.max(acc, t.finish, t.target),
      activePb?.T ?? 0
    );
    const minAligned = Math.max(0, Math.floor(minStart / 15) * 15);
    const maxAligned = Math.max(minAligned + 45, Math.ceil((maxFinish + 10) / 15) * 15);
    return { min: minAligned, max: maxAligned, span: maxAligned - minAligned };
  }, [activeAircraftTasks, activePb]);

  const ticks = useMemo(() => {
    const step = trackWindow.span > 120 ? 30 : 15;
    const list: number[] = [];
    for (let m = trackWindow.min; m <= trackWindow.max; m += step) {
      list.push(m);
    }
    return list;
  }, [trackWindow]);

  if (!activeScenario) {
    return (
      <div className="empty-state">
        <strong>Loading servicing plan...</strong>
      </div>
    );
  }

  const runSchedule = async (useDefaults: boolean) => {
    if (submitting || activeRunningJob) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const id = await onSubmitJob({
        scenario_id: activeScenario.id,
        job_type: 'schedule',
        profile: useDefaults ? 'default' : profile,
        capacity_overrides: {},
        target_buffer: useDefaults ? 0 : targetBuffer,
        time_limit_sec: useDefaults ? 15 : timeLimitSec,
        run_cpsat: useDefaults ? true : runCpsat,
      });
      if (id) setSelectedJobId(id);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Unable to start schedule calculation');
    } finally {
      setSubmitting(false);
    }
  };

  const selectedJobObj = scheduleJobs.find((j) => j.id === selectedJobId) ?? null;
  const greedyCand = candidates?.greedy;
  const cpsatCand = candidates?.cpsat;
  const greedyDelay = greedyCand?.total_tardiness ?? null;
  const bestDelay = kpis?.total_orig_tardiness ?? null;
  const minutesSaved =
    greedyDelay !== null && bestDelay !== null ? Math.max(0, greedyDelay - bestDelay) : null;
  const pctSaved =
    greedyDelay && greedyDelay > 0 && minutesSaved !== null
      ? ((minutesSaved / greedyDelay) * 100).toFixed(1)
      : '0.0';

  const currentIdx = aircraftList.findIndex((a) => a.taId === activeTaId);
  const goPrevAircraft = () => {
    if (currentIdx > 0) {
      setSelectedTaId(aircraftList[currentIdx - 1].taId);
      setSelectedTask(null);
    }
  };
  const goNextAircraft = () => {
    if (currentIdx >= 0 && currentIdx < aircraftList.length - 1) {
      setSelectedTaId(aircraftList[currentIdx + 1].taId);
      setSelectedTask(null);
    }
  };

  const activeError =
    submitError || (selectedJobObj?.status === 'failed' ? selectedJobObj.error_message || 'Plan failed' : null);
  const formattedError = activeError ? formatUserError(activeError) : null;

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Plan</h1>
          <p className="page-subtitle">
            Compare the standard servicing order with the improved plan, then check one aircraft at a time below.
          </p>
        </div>

        <div className="page-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={submitting || Boolean(activeRunningJob)}
            onClick={() => void runSchedule(true)}
          >
            <Play size={16} strokeWidth={1.75} />
            {activeRunningJob
              ? 'Building plan...'
              : submitting
                ? 'Starting...'
                : 'Rebuild plan'}
          </button>
        </div>
      </div>

      {formattedError && (
        <div className="error-card" role="alert">
          <strong>What happened: {formattedError.whatHappened}</strong>
          <span>Why: {formattedError.why}</span>
          <span>What to do: {formattedError.whatToDo}</span>
        </div>
      )}

      {activeRunningJob && (
        <div className="progress-strip" role="status">
          Finding the order of servicing tasks with the fewest late minutes (about 15 seconds)...
        </div>
      )}

      {/* Before / After Comparison First (Max 3 Headline Numbers) */}
      {resultItem && kpis && (
        <section className="metric-strip" aria-label="Before and after comparison">
          <div className="metric-cell">
            <span className="metric-label">Before (standard order)</span>
            <span className="metric-value">
              {greedyDelay !== null ? `${greedyDelay} min` : '—'}
            </span>
            <span className="metric-detail">
              {greedyCand?.num_late ?? '—'} aircraft leave late
            </span>
          </div>

          <div className="metric-cell">
            <span className="metric-label">After (improved plan)</span>
            <span className="metric-value" style={{ color: 'var(--accent)' }}>
              {bestDelay} min
            </span>
            <span className="metric-detail">
              {kpis.num_late} of {kpis.per_pushback.length} aircraft leave late
            </span>
          </div>

          <div className="metric-cell">
            <span className="metric-label">Late minutes saved</span>
            <span className="metric-value">
              {minutesSaved !== null ? `${minutesSaved} min` : '—'}
            </span>
            <span className="metric-detail">
              {minutesSaved === 0
                ? 'Standard order already matched best result'
                : `${pctSaved}% reduction in total late minutes`}
            </span>
          </div>
        </section>
      )}

      {/* Single-Aircraft Timeline Below (Labels Outside Bars, 4 Colours Max) */}
      {loadingResults ? (
        <div className="panel">Loading servicing timeline...</div>
      ) : intervals.length === 0 ? (
        <div className="empty-state">
          <strong>No servicing plan built yet</strong>
          <span>Click &ldquo;Rebuild plan&rdquo; above to generate the timeline.</span>
        </div>
      ) : (
        <section className="panel" aria-label="Aircraft servicing timeline">
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '16px',
              marginBottom: '20px',
            }}
          >
            <div>
              <h2 className="panel-title">
                {activeTaId !== null
                  ? aircraftStandLabel(activeTaId, activePb?.stand_id ?? aircraftList[currentIdx]?.standId)
                  : 'Servicing timeline'}
              </h2>
              <span className="panel-meta">
                {activePb
                  ? activePb.orig_tardiness > 0
                    ? `Target departure ${activePb.T} min · Scheduled departure ${activePb.P} min (${activePb.orig_tardiness} min late)`
                    : `Target departure ${activePb.T} min · Scheduled departure ${activePb.P} min (On time)`
                  : 'Select an aircraft to view its servicing steps'}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-sm"
                aria-label="Previous aircraft"
                disabled={currentIdx <= 0}
                onClick={goPrevAircraft}
              >
                <ChevronLeft size={16} strokeWidth={1.75} />
              </button>

              <select
                aria-label="Choose aircraft"
                className="select select-sm"
                value={activeTaId ?? ''}
                onChange={(e) => {
                  setSelectedTaId(Number(e.target.value));
                  setSelectedTask(null);
                }}
              >
                {aircraftList.map((a) => {
                  const pb = pbByTa.get(a.taId);
                  const statusNote =
                    pb && pb.orig_tardiness > 0 ? ` — ${pb.orig_tardiness} min late` : ' — On time';
                  return (
                    <option key={a.taId} value={a.taId}>
                      {aircraftStandLabel(a.taId, a.standId)}
                      {pb ? statusNote : ''}
                    </option>
                  );
                })}
              </select>

              <button
                type="button"
                className="btn btn-sm"
                aria-label="Next aircraft"
                disabled={currentIdx < 0 || currentIdx >= aircraftList.length - 1}
                onClick={goNextAircraft}
              >
                <ChevronRight size={16} strokeWidth={1.75} />
              </button>
            </div>
          </div>

          {/* Strictly 4-color legend */}
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '20px',
              marginBottom: '16px',
              fontSize: '14px',
              color: 'var(--text-secondary)',
            }}
          >
            {[
              { color: 'var(--tl-passengers)', label: 'Passengers' },
              { color: 'var(--tl-servicing)', label: 'Cabin & ramp service' },
              { color: 'var(--tl-fuel)', label: 'Refuelling' },
              { color: 'var(--tl-pushback)', label: 'Push-back' },
            ].map((item) => (
              <span key={item.label} style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                <span
                  style={{
                    width: '12px',
                    height: '12px',
                    borderRadius: '3px',
                    background: item.color,
                    display: 'inline-block',
                  }}
                />
                {item.label}
              </span>
            ))}
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
              <span
                style={{
                  width: '2px',
                  height: '14px',
                  background: 'var(--accent)',
                  display: 'inline-block',
                }}
              />
              Target departure
            </span>
          </div>

          {/* Time Header */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '210px 110px minmax(0, 1fr)',
              alignItems: 'center',
              padding: '10px 0',
              borderTop: '1px solid var(--border-hairline)',
              borderBottom: '1px solid var(--border-hairline)',
              fontSize: '14px',
              fontWeight: 600,
              color: 'var(--text-secondary)',
            }}
          >
            <div>Servicing step</div>
            <div style={{ textAlign: 'right', paddingRight: '16px' }}>Time</div>
            <div style={{ position: 'relative', height: '22px' }}>
              {ticks.map((m) => {
                const leftPct = ((m - trackWindow.min) / trackWindow.span) * 100;
                return (
                  <span
                    key={m}
                    className="time-col"
                    style={{
                      position: 'absolute',
                      left: `${leftPct}%`,
                      transform: leftPct > 92 ? 'translateX(-100%)' : leftPct > 4 ? 'translateX(-50%)' : 'none',
                      fontSize: '13px',
                      color: 'var(--text-muted)',
                    }}
                  >
                    {m}m
                  </span>
                );
              })}
            </div>
          </div>

          {/* One Row Per Task — Labels 100% Outside Bars */}
          <div>
            {activeAircraftTasks.map((iv) => {
              const { color, group } = timelineBarColor(iv);
              const leftPct = Math.max(0, ((iv.start - trackWindow.min) / trackWindow.span) * 100);
              const widthPct = Math.max(1.2, ((iv.finish - iv.start) / trackWindow.span) * 100);
              const targetPct = ((iv.target - trackWindow.min) / trackWindow.span) * 100;
              const isSelected = selectedTask?.task_id === iv.task_id;

              return (
                <div
                  key={iv.task_id}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '210px 110px minmax(0, 1fr)',
                    alignItems: 'center',
                    padding: '10px 0',
                    borderBottom: '1px solid var(--border-subtle)',
                    background: isSelected ? 'var(--accent-soft)' : 'transparent',
                  }}
                >
                  <div style={{ paddingRight: '12px' }}>
                    <div style={{ fontWeight: iv.is_pushback ? 600 : 500, fontSize: '16px' }}>
                      {friendlyTaskName(iv.name)}
                    </div>
                  </div>

                  <div
                    className="time-col"
                    style={{
                      textAlign: 'right',
                      paddingRight: '16px',
                      fontSize: '14px',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    {iv.start}–{iv.finish} min
                  </div>

                  <div style={{ position: 'relative', height: '24px' }}>
                    {targetPct >= 0 && targetPct <= 100 && (
                      <div
                        aria-hidden="true"
                        style={{
                          position: 'absolute',
                          left: `${targetPct}%`,
                          top: '-10px',
                          bottom: '-10px',
                          width: '2px',
                          background: 'var(--border-strong)',
                          pointerEvents: 'none',
                        }}
                      />
                    )}
                    <button
                      type="button"
                      onClick={() => setSelectedTask(iv)}
                      aria-label={`${friendlyTaskName(iv.name)}: ${iv.start} to ${iv.finish} minutes`}
                      style={{
                        position: 'absolute',
                        left: `${leftPct}%`,
                        width: `${widthPct}%`,
                        top: '2px',
                        height: '20px',
                        borderRadius: '4px',
                        border: isSelected ? '2px solid var(--accent)' : 'none',
                        background: color,
                        cursor: 'pointer',
                        padding: 0,
                      }}
                      title={`${friendlyTaskName(iv.name)} (${group}, ${iv.start}–${iv.finish} min)`}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {selectedTask && (
            <div
              style={{
                marginTop: '18px',
                padding: '16px 18px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--bg-subtle)',
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '16px',
              }}
            >
              <div>
                <strong>{friendlyTaskName(selectedTask.name)}</strong>
                <div style={{ color: 'var(--text-secondary)', fontSize: '15px' }}>
                  {selectedTask.required_units > 0
                    ? `${selectedTask.required_units} × ${plainResourceName(selectedTask.sp, selectedTask.resource_type)}`
                    : `Provider ${selectedTask.sp} cabin crew`}
                  {' · '}
                  <span className="time-col">
                    {selectedTask.start}–{selectedTask.finish} min ({selectedTask.duration} min duration)
                  </span>
                </div>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => setSelectedTask(null)}>
                Close
              </button>
            </div>
          )}
        </section>
      )}

      {/* All Technical Jargon Strictly Inside Collapsed "Technical details" */}
      <details className="disclosure">
        <summary>
          <span>Technical details</span>
          <span className="panel-meta">Solver controls &amp; mathematical run metrics</span>
        </summary>
        <div className="disclosure-body" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '14px', alignItems: 'flex-end' }}>
            {scheduleJobs.length > 0 && (
              <div className="field-group">
                <label htmlFor="tech-job-sel" className="field-label">Saved run (UUID)</label>
                <select
                  id="tech-job-sel"
                  className="select select-sm"
                  value={selectedJobId}
                  onChange={(e) => setSelectedJobId(e.target.value)}
                >
                  {scheduleJobs.map((j) => (
                    <option key={j.id} value={j.id}>
                      {j.id} · {j.status}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="field-group">
              <label htmlFor="tech-prof" className="field-label">Capacity profile</label>
              <select
                id="tech-prof"
                className="select select-sm"
                value={profile}
                onChange={(e) => setProfile(e.target.value)}
              >
                {Object.entries(PROFILE_LABELS).map(([k, lbl]) => (
                  <option key={k} value={k}>{lbl}</option>
                ))}
              </select>
            </div>

            <div className="field-group">
              <label htmlFor="tech-mode" className="field-label">Solver mode</label>
              <select
                id="tech-mode"
                className="select select-sm"
                value={runCpsat ? 'cpsat' : 'greedy'}
                onChange={(e) => setRunCpsat(e.target.value === 'cpsat')}
              >
                <option value="cpsat">Greedy baseline + CP-SAT</option>
                <option value="greedy">Greedy only</option>
              </select>
            </div>

            <div className="field-group">
              <label htmlFor="tech-limit" className="field-label">CP-SAT time limit (s)</label>
              <input
                id="tech-limit"
                type="number"
                min={5}
                max={60}
                className="input input-sm"
                style={{ width: '96px' }}
                value={timeLimitSec}
                onChange={(e) => setTimeLimitSec(Math.min(60, Math.max(5, Number(e.target.value) || 15)))}
              />
            </div>

            <div className="field-group">
              <label htmlFor="tech-buf" className="field-label">Target buffer (min)</label>
              <input
                id="tech-buf"
                type="number"
                min={0}
                max={30}
                className="input input-sm"
                style={{ width: '96px' }}
                value={targetBuffer}
                onChange={(e) => setTargetBuffer(Math.min(30, Math.max(0, Number(e.target.value) || 0)))}
              />
            </div>

            <button
              type="button"
              className="btn btn-sm"
              disabled={submitting || Boolean(activeRunningJob)}
              onClick={() => void runSchedule(false)}
            >
              Run with custom solver parameters
            </button>
          </div>

          {resultItem && kpis && (
            <div style={{ fontSize: '14px', color: 'var(--text-secondary)', lineHeight: 1.7 }}>
              <div>
                Algorithm: <strong>{resultItem.selected_algorithm}</strong> · CP-SAT status:{' '}
                <strong>{resultItem.solver_status}</strong> · Validation:{' '}
                <strong>{resultItem.validation_passed ? 'Passed' : 'Failed'}</strong> · Runtime:{' '}
                <span className="time-col">{resultItem.runtime_s.toFixed(2)}s</span>
              </div>
              <div>
                Greedy tardiness: <strong>{greedyCand?.total_tardiness ?? '—'} min</strong> · CP-SAT
                tardiness: <strong>{cpsatCand?.total_tardiness ?? '—'} min</strong> · Objective:{' '}
                <strong>{resultItem.metrics.objective ?? '—'}</strong> · Best bound:{' '}
                <strong>{resultItem.metrics.best_bound ?? '—'}</strong> · Critical path lower bound:{' '}
                <strong>{kpis.total_lb_tardiness} min</strong>
              </div>
            </div>
          )}
        </div>
      </details>
    </>
  );
}
