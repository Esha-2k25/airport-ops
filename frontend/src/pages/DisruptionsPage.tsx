import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Info, Play, ShieldAlert } from 'lucide-react';
import { api } from '../api/client';
import type {
  JobRecord,
  JobResultsResponse,
  Scenario,
  ScheduleKPIs,
  TaskRow,
  TurnaroundRow,
} from '../types/api';
import { aircraftLabel, PROFILE_LABELS, statusTagClass } from '../utils/domain';

interface DisruptionsPageProps {
  activeScenario: Scenario | null;
  jobs: JobRecord[];
  onSubmitJob: (payload: Record<string, unknown>) => Promise<string | null>;
}

export function DisruptionsPage({ activeScenario, jobs, onSubmitJob }: DisruptionsPageProps) {
  const recoveryJobs = useMemo(() => jobs.filter((j) => j.job_type === 'recovery'), [jobs]);
  const baselineJobs = useMemo(
    () => jobs.filter((j) => j.job_type === 'schedule' && j.status === 'succeeded'),
    [jobs]
  );

  const [turnarounds, setTurnarounds] = useState<TurnaroundRow[]>([]);
  const [tasks, setTasks] = useState<TaskRow[]>([]);

  // Guided workflow state
  const [dType, setDType] = useState<'fuel_shortage' | 'longer_task' | 'delayed_arrival'>('fuel_shortage');
  const [provider, setProvider] = useState(2);
  const [remainingFuelCap, setRemainingFuelCap] = useState(1);

  const [selectedTaId, setSelectedTaId] = useState<number>(1);
  const [selectedTaskId, setSelectedTaskId] = useState<number>(5);
  const [extraDuration, setExtraDuration] = useState(10);
  const [delayMinutes, setDelayMinutes] = useState(20);

  // Advanced what-if buffer (default 0)
  const [targetBuffer, setTargetBuffer] = useState(0);
  const [timeLimitSec, setTimeLimitSec] = useState(15);

  const [selectedRecJobId, setSelectedRecJobId] = useState('');
  const [selectedBaseJobId, setSelectedBaseJobId] = useState('');
  const [recResult, setRecResult] = useState<JobResultsResponse | null>(null);
  const [recJobSnap, setRecJobSnap] = useState<JobRecord | null>(null);
  const [baseResult, setBaseResult] = useState<JobResultsResponse | null>(null);
  const [baseJobSnap, setBaseJobSnap] = useState<JobRecord | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeRunningJob = recoveryJobs.find((j) => j.status === 'queued' || j.status === 'running') ?? null;

  useEffect(() => {
    if (!activeScenario) return;
    let cancelled = false;
    Promise.all([api.getTurnarounds(activeScenario.id), api.getTasks(activeScenario.id)])
      .then(([taR, tR]) => {
        if (cancelled) return;
        setTurnarounds(taR.turnarounds);
        setTasks(tR.tasks);
        if (taR.turnarounds.length > 0) {
          const firstTa = taR.turnarounds[0].turnaround_id;
          setSelectedTaId(firstTa);
          const taTasks = tR.tasks.filter((t) => t.turnaround_id === firstTa);
          if (taTasks.length > 0) {
            const fuel = taTasks.find((t) => t.operation_name.toLowerCase().includes('fuel'));
            setSelectedTaskId(fuel ? fuel.op_id : taTasks[0].op_id);
          }
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeScenario?.id]);

  // Keep latest recovery & baseline jobs selected automatically
  useEffect(() => {
    const succeededRec = recoveryJobs.filter((j) => j.status === 'succeeded');
    if (recoveryJobs.length === 0) {
      setSelectedRecJobId('');
      setRecResult(null);
    } else if (!recoveryJobs.some((j) => j.id === selectedRecJobId)) {
      setSelectedRecJobId((succeededRec[0] ?? recoveryJobs[0]).id);
    } else if (succeededRec.length > 0) {
      const cur = recoveryJobs.find((j) => j.id === selectedRecJobId);
      if (cur && cur.status !== 'succeeded' && cur.status !== 'failed') {
        // stay on current while it finishes
      }
    }
  }, [recoveryJobs, selectedRecJobId]);

  useEffect(() => {
    if (baselineJobs.length === 0) {
      setSelectedBaseJobId('');
      setBaseResult(null);
    } else if (!baselineJobs.some((j) => j.id === selectedBaseJobId)) {
      setSelectedBaseJobId(baselineJobs[0].id);
    }
  }, [baselineJobs, selectedBaseJobId]);

  const tasksForSelectedTa = useMemo(
    () => tasks.filter((t) => t.turnaround_id === selectedTaId).sort((a, b) => a.op_id - b.op_id),
    [tasks, selectedTaId]
  );

  useEffect(() => {
    if (tasksForSelectedTa.length > 0 && !tasksForSelectedTa.some((t) => t.op_id === selectedTaskId)) {
      const fuel = tasksForSelectedTa.find((t) => t.operation_name.toLowerCase().includes('fuel'));
      setSelectedTaskId(fuel ? fuel.op_id : tasksForSelectedTa[0].op_id);
    }
  }, [tasksForSelectedTa, selectedTaskId]);

  const selectedRecStatus = recoveryJobs.find((j) => j.id === selectedRecJobId)?.status;
  useEffect(() => {
    if (!selectedRecJobId || selectedRecStatus === 'queued' || selectedRecStatus === 'running') return;
    let cancelled = false;
    Promise.all([api.getJobResults(selectedRecJobId, false), api.getJob(selectedRecJobId)])
      .then(([r, j]) => {
        if (!cancelled) {
          setRecResult(r);
          setRecJobSnap(j);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRecResult(null);
          setRecJobSnap(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedRecJobId, selectedRecStatus]);

  useEffect(() => {
    if (!selectedBaseJobId) {
      setBaseResult(null);
      setBaseJobSnap(null);
      return;
    }
    let cancelled = false;
    Promise.all([api.getJobResults(selectedBaseJobId, false), api.getJob(selectedBaseJobId)])
      .then(([r, j]) => {
        if (!cancelled) {
          setBaseResult(r);
          setBaseJobSnap(j);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBaseResult(null);
          setBaseJobSnap(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedBaseJobId]);

  if (!activeScenario) {
    return (
      <div className="empty-state">
        <strong>Loading disruption workspace...</strong>
      </div>
    );
  }

  const handleCalculateRecovery = async () => {
    if (submitting || activeRunningJob) return;
    setSubmitting(true);
    setError(null);
    try {
      let name = '';
      let parameters: Record<string, number> = {};
      if (dType === 'fuel_shortage') {
        name = `Provider ${provider} fuel shortage (${remainingFuelCap} available)`;
        parameters = { provider, new_capacity: remainingFuelCap };
      } else if (dType === 'longer_task') {
        const chosenTask = tasks.find((t) => t.op_id === selectedTaskId);
        name = `${aircraftLabel(selectedTaId)} ${chosenTask?.operation_name ?? 'task'} +${extraDuration} min`;
        parameters = { task_id: selectedTaskId, extra_duration: extraDuration };
      } else {
        name = `${aircraftLabel(selectedTaId)} arrival delayed +${delayMinutes} min`;
        parameters = { turnaround_id: selectedTaId, delay_minutes: delayMinutes };
      }

      const created = await api.createDisruption(activeScenario.id, {
        name,
        disruption_type: dType,
        parameters,
      });

      const jobId = await onSubmitJob({
        scenario_id: activeScenario.id,
        job_type: 'recovery',
        profile: 'default',
        capacity_overrides: {},
        disruption_id: created.disruption_id,
        target_buffer: targetBuffer,
        time_limit_sec: timeLimitSec,
      });
      if (jobId) setSelectedRecJobId(jobId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit disruption recovery');
    } finally {
      setSubmitting(false);
    }
  };

  const selectedRecJob = recoveryJobs.find((j) => j.id === selectedRecJobId) ?? null;
  const recItem = recResult?.results?.[0];
  const recKpis: ScheduleKPIs | undefined = recItem?.metrics?.kpis;
  const baseKpis: ScheduleKPIs | undefined = baseResult?.results?.[0]?.metrics?.kpis;

  const baseProfile = baseJobSnap?.input_snapshot?.profile ?? 'default';
  const recProfile = recJobSnap?.input_snapshot?.profile ?? 'default';
  const baseBuf = baseJobSnap?.input_snapshot?.target_buffer ?? 0;
  const recBuf = recJobSnap?.input_snapshot?.target_buffer ?? 0;
  const comparableBaseline = Boolean(baseKpis && baseProfile === recProfile && baseBuf === recBuf);

  const greedyRecDelay = recItem?.metrics?.candidates?.greedy?.total_tardiness as number | undefined;
  const optimizedRecDelay = recKpis?.total_orig_tardiness;

  const baseMap = new Map(baseKpis?.per_pushback?.map((p) => [p.ta_id, p]) ?? []);
  const recRows = recKpis?.per_pushback ?? [];

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Handle Disruptions</h1>
          <p className="page-subtitle">
            Report an operational disruption in plain steps and calculate a revised servicing plan before ground activities start.
          </p>
        </div>
      </div>

      <div className="notice warn">
        <ShieldAlert size={16} strokeWidth={1.5} style={{ flexShrink: 0, marginTop: '2px' }} />
        <span>
          <strong>Pre-start replanning only:</strong> live mid-operation recovery with frozen tasks is pending for a later release. Outputs are advisory planning recommendations and do not authorize changes to official flight schedules or aircraft movements.
        </span>
      </div>

      {error && (
        <div className="notice danger" role="alert">
          <AlertCircle size={16} strokeWidth={1.5} />
          <span>{error}</span>
        </div>
      )}

      {selectedRecJob?.status === 'failed' && (
        <div className="notice danger" role="alert">
          <AlertCircle size={16} strokeWidth={1.5} />
          <span>
            <strong>Disruption cannot be scheduled:</strong> {selectedRecJob.error_message ?? 'Insufficient remaining equipment capacity to service all required tasks.'}
          </span>
        </div>
      )}

      {/* Guided 2-Step Disruption Form */}
      <section className="panel">
        <div className="panel-header">
          <h2 className="panel-title">Step 1: What happened?</h2>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px', marginBottom: '16px' }}>
          {[
            { id: 'fuel_shortage', title: 'Equipment breakdown or shortage', desc: 'A service provider has fewer fuel vehicles available' },
            { id: 'longer_task', title: 'Servicing activity takes longer', desc: 'A specific task on an aircraft needs extra minutes' },
            { id: 'delayed_arrival', title: 'Aircraft arrives late', desc: 'An incoming flight arrives later than planned' },
          ].map((opt) => {
            const active = dType === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setDType(opt.id as typeof dType)}
                style={{
                  padding: '12px 14px',
                  borderRadius: 'var(--radius-sm)',
                  border: active ? '2px solid var(--bg-nav)' : '1px solid var(--border-hairline)',
                  background: active ? 'var(--accent-soft)' : 'var(--bg-surface)',
                  textAlign: 'left',
                  cursor: 'pointer',
                }}
              >
                <div style={{ fontWeight: 600, fontSize: '13.5px', color: 'var(--text-primary)' }}>{opt.title}</div>
                <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '2px' }}>{opt.desc}</div>
              </button>
            );
          })}
        </div>

        <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: '14px' }}>
          <h3 style={{ margin: '0 0 10px 0', fontSize: '14px', fontWeight: 600 }}>Step 2: Enter disruption details</h3>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'flex-end' }}>
            {dType === 'fuel_shortage' && (
              <>
                <div className="field-group">
                  <label htmlFor="dis-sp-sel" className="field-label">Affected ground service provider</label>
                  <select
                    id="dis-sp-sel"
                    className="select select-sm"
                    value={provider}
                    onChange={(e) => setProvider(Number(e.target.value))}
                  >
                    {[1, 2, 3, 4, 5].map((sp) => (
                      <option key={sp} value={sp}>Provider {sp} (normal: 2 fuel vehicles)</option>
                    ))}
                  </select>
                </div>
                <div className="field-group">
                  <label htmlFor="dis-fuel-rem" className="field-label">Available fuel vehicles</label>
                  <select
                    id="dis-fuel-rem"
                    className="select select-sm"
                    value={remainingFuelCap}
                    onChange={(e) => setRemainingFuelCap(Number(e.target.value))}
                  >
                    <option value={1}>1 vehicle remaining (1 unavailable)</option>
                    <option value={0}>0 vehicles remaining (complete outage)</option>
                  </select>
                </div>
              </>
            )}

            {dType === 'longer_task' && (
              <>
                <div className="field-group">
                  <label htmlFor="dis-ac-sel" className="field-label">Affected aircraft</label>
                  <select
                    id="dis-ac-sel"
                    className="select select-sm"
                    value={selectedTaId}
                    onChange={(e) => setSelectedTaId(Number(e.target.value))}
                  >
                    {turnarounds.map((t) => (
                      <option key={t.turnaround_id} value={t.turnaround_id}>
                        {aircraftLabel(t.turnaround_id)} (Stand {t.stand_id})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field-group">
                  <label htmlFor="dis-svc-sel" className="field-label">Servicing activity</label>
                  <select
                    id="dis-svc-sel"
                    className="select select-sm"
                    value={selectedTaskId}
                    onChange={(e) => setSelectedTaskId(Number(e.target.value))}
                  >
                    {tasksForSelectedTa.map((t) => (
                      <option key={t.op_id} value={t.op_id}>
                        {t.operation_name} ({t.duration} min, Provider {t.sp})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field-group">
                  <label htmlFor="dis-extra" className="field-label">Extra minutes needed</label>
                  <input
                    id="dis-extra"
                    type="number"
                    min={1}
                    max={120}
                    className="input input-sm mono"
                    style={{ width: '110px' }}
                    value={extraDuration}
                    onChange={(e) => setExtraDuration(Math.max(1, Number(e.target.value) || 10))}
                  />
                </div>
              </>
            )}

            {dType === 'delayed_arrival' && (
              <>
                <div className="field-group">
                  <label htmlFor="dis-arr-ac" className="field-label">Delayed aircraft</label>
                  <select
                    id="dis-arr-ac"
                    className="select select-sm"
                    value={selectedTaId}
                    onChange={(e) => setSelectedTaId(Number(e.target.value))}
                  >
                    {turnarounds.map((t) => (
                      <option key={t.turnaround_id} value={t.turnaround_id}>
                        {aircraftLabel(t.turnaround_id)} (Stand {t.stand_id}, planned {t.sibt}m)
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field-group">
                  <label htmlFor="dis-arr-min" className="field-label">Arrival delay (minutes)</label>
                  <input
                    id="dis-arr-min"
                    type="number"
                    min={1}
                    max={180}
                    className="input input-sm mono"
                    style={{ width: '120px' }}
                    value={delayMinutes}
                    onChange={(e) => setDelayMinutes(Math.max(1, Number(e.target.value) || 20))}
                  />
                </div>
              </>
            )}

            <button
              type="button"
              className="btn btn-primary"
              disabled={submitting || Boolean(activeRunningJob)}
              onClick={() => void handleCalculateRecovery()}
            >
              <Play size={15} strokeWidth={1.5} />
              {activeRunningJob
                ? 'Calculating revised schedule...'
                : submitting
                  ? 'Submitting...'
                  : 'Calculate Revised Schedule'}
            </button>
          </div>
        </div>
      </section>

      {/* Advanced What-if Settings */}
      <details className="disclosure">
        <summary>
          <span>Advanced what-if settings (optional target buffer &amp; solver limit)</span>
          <span className="panel-meta">Target buffer: {targetBuffer} min · Solver limit: {timeLimitSec}s</span>
        </summary>
        <div className="disclosure-body" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div className="notice">
            <Info size={15} strokeWidth={1.5} style={{ flexShrink: 0, marginTop: '2px' }} />
            <span>
              Adding a departure target buffer only tests how many flights would fit inside a relaxed target window. Extending a target never speeds up actual ground servicing.
            </span>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px' }}>
            <div className="field-group">
              <label htmlFor="rec-buf" className="field-label">Proposed target buffer (min)</label>
              <input
                id="rec-buf"
                type="number"
                min={0}
                max={120}
                className="input input-sm mono"
                style={{ width: '110px' }}
                value={targetBuffer}
                onChange={(e) => setTargetBuffer(Math.max(0, Number(e.target.value) || 0))}
              />
            </div>
            <div className="field-group">
              <label htmlFor="rec-tl" className="field-label">Optimization time limit (s)</label>
              <input
                id="rec-tl"
                type="number"
                min={1}
                max={60}
                className="input input-sm mono"
                style={{ width: '110px' }}
                value={timeLimitSec}
                onChange={(e) => setTimeLimitSec(Math.max(1, Math.min(60, Number(e.target.value) || 15)))}
              />
            </div>
          </div>
        </div>
      </details>

      {/* Before and After Results */}
      {recoveryJobs.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'center' }}>
          <label htmlFor="rec-run-sel" className="field-label">Displayed disruption run</label>
          <select
            id="rec-run-sel"
            className="select select-sm mono"
            value={selectedRecJobId}
            onChange={(e) => setSelectedRecJobId(e.target.value)}
          >
            {recoveryJobs.map((j) => (
              <option key={j.id} value={j.id}>
                {j.id.slice(0, 8)} · {j.status} · {new Date(j.created_at).toLocaleTimeString()}
              </option>
            ))}
          </select>

          {baselineJobs.length > 0 && (
            <>
              <label htmlFor="base-run-sel" className="field-label">Unaffected baseline run</label>
              <select
                id="base-run-sel"
                className="select select-sm mono"
                value={selectedBaseJobId}
                onChange={(e) => setSelectedBaseJobId(e.target.value)}
              >
                {baselineJobs.map((j) => (
                  <option key={j.id} value={j.id}>
                    {j.id.slice(0, 8)} · {new Date(j.created_at).toLocaleTimeString()}
                  </option>
                ))}
              </select>
            </>
          )}
        </div>
      )}

      {!recKpis && selectedRecJob?.status !== 'failed' && !activeRunningJob && (
        <div className="empty-state">
          <strong>No disruption recovery calculated yet</strong>
          <span>Choose a disruption above and click &ldquo;Calculate Revised Schedule&rdquo; to see before-and-after impact.</span>
        </div>
      )}

      {recItem && recKpis && (
        <>
          {!comparableBaseline && baseKpis && (
            <div className="notice warn">
              <Info size={16} strokeWidth={1.5} />
              <span>
                Note: The selected unaffected baseline used <strong>{PROFILE_LABELS[baseProfile] ?? baseProfile}</strong> (buffer {baseBuf}m), while this disruption used <strong>{PROFILE_LABELS[recProfile] ?? recProfile}</strong> (buffer {recBuf}m). Compare runs with matching baseline conditions for exact deltas.
              </span>
            </div>
          )}

          <section className="metric-strip" aria-label="Before and after disruption comparison">
            <div className="metric-cell">
              <span className="metric-label">Original unaffected plan</span>
              <span className="metric-value">{baseKpis ? `${baseKpis.total_orig_tardiness} min` : 'Not run'}</span>
              <span className="metric-detail">
                {baseKpis ? `${baseKpis.num_late} aircraft late before disruption` : 'Generate a baseline schedule to compare'}
              </span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">Disrupted conventional plan</span>
              <span className="metric-value" style={{ color: 'var(--warn)' }}>
                {greedyRecDelay !== undefined ? `${greedyRecDelay} min` : '—'}
              </span>
              <span className="metric-detail">
                {recItem.metrics.candidates?.greedy?.num_late ?? '—'} aircraft late without optimization
              </span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">Revised optimized plan</span>
              <span className="metric-value" style={{ color: 'var(--ok)' }}>
                {optimizedRecDelay} min
              </span>
              <span className="metric-detail">
                {recKpis.num_late} late · {greedyRecDelay !== undefined && optimizedRecDelay !== undefined
                  ? `Saved ${Math.max(0, greedyRecDelay - optimizedRecDelay)} min under disrupted conditions`
                  : ''}
              </span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">Validation &amp; buffered what-if</span>
              <span className="metric-value">
                <span className={`status-tag ${statusTagClass(recItem.validation_passed)}`}>
                  {recItem.validation_passed ? 'Validated' : 'Invalid'}
                </span>
              </span>
              <span className="metric-detail">
                {recKpis.target_buffer > 0
                  ? `With +${recKpis.target_buffer}m buffer: ${recKpis.total_adjusted_tardiness} min (${recKpis.num_adjusted_late} late)`
                  : 'Original departure targets preserved (0m buffer)'}
              </span>
            </div>
          </section>

          <section className="panel">
            <div className="panel-header">
              <div>
                <h2 className="panel-title">Aircraft-by-aircraft recovery impact</h2>
                <span className="panel-meta">{recItem.metrics.description}</span>
              </div>
            </div>
            <div className="table-wrap" style={{ maxHeight: '380px', overflowY: 'auto' }}>
              <table className="data-table compact">
                <thead>
                  <tr>
                    <th>Aircraft</th>
                    <th className="right">Original target</th>
                    {recKpis.target_buffer > 0 && <th className="right">Buffered target</th>}
                    <th className="right">Unaffected plan</th>
                    <th className="right">Revised plan</th>
                    <th className="right">Change</th>
                    <th className="right">Delay (original target)</th>
                  </tr>
                </thead>
                <tbody>
                  {recRows.map((row) => {
                    const b = baseMap.get(row.ta_id);
                    const shift = b ? row.P - b.P : null;
                    return (
                      <tr key={row.ta_id}>
                        <td style={{ fontWeight: 500 }}>{aircraftLabel(row.ta_id)}</td>
                        <td className="right mono">{row.T} min</td>
                        {recKpis.target_buffer > 0 && <td className="right mono">{row.adjusted_target} min</td>}
                        <td className="right mono">{b ? `${b.P} min` : '—'}</td>
                        <td className="right mono">{row.P} min</td>
                        <td
                          className="right mono"
                          style={{
                            color:
                              shift !== null && shift > 0
                                ? 'var(--warn)'
                                : shift !== null && shift < 0
                                  ? 'var(--ok)'
                                  : 'var(--text-muted)',
                          }}
                        >
                          {shift === null ? '—' : `${shift > 0 ? '+' : ''}${shift} min`}
                        </td>
                        <td className="right mono">{row.orig_tardiness} min</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </>
  );
}
