import { useEffect, useState } from 'react';
import { AlertCircle, Play, ShieldAlert } from 'lucide-react';
import { api } from '../api/client';
import { useJobPoller } from '../hooks/useJobPoller';
import type {
  Disruption,
  JobRecord,
  JobResultsResponse,
  Scenario,
  ScheduleKPIs,
} from '../types/api';
import { statusTagClass } from '../utils/domain';

interface DisruptionsPageProps {
  activeScenario: Scenario | null;
  onJobUpdated: () => void;
}

export function DisruptionsPage({ activeScenario, onJobUpdated }: DisruptionsPageProps) {
  const [disruptions, setDisruptions] = useState<Disruption[]>([]);
  const [recoveryJobs, setRecoveryJobs] = useState<JobRecord[]>([]);
  const [baselineJobs, setBaselineJobs] = useState<JobRecord[]>([]);

  const [selectedRecJobId, setSelectedRecJobId] = useState('');
  const [selectedBaseJobId, setSelectedBaseJobId] = useState('');
  const [recResult, setRecResult] = useState<JobResultsResponse | null>(null);
  const [baseResult, setBaseResult] = useState<JobResultsResponse | null>(null);

  // Disruption builder form
  const [dType, setDType] = useState<'fuel_shortage' | 'longer_task' | 'delayed_arrival'>('fuel_shortage');
  const [dName, setDName] = useState('SP2 fuel equipment outage');
  const [provider, setProvider] = useState(2);
  const [newFuelCap, setNewFuelCap] = useState(1);
  const [taskId, setTaskId] = useState(5);
  const [extraDuration, setExtraDuration] = useState(10);
  const [turnaroundId, setTurnaroundId] = useState(65);
  const [delayMinutes, setDelayMinutes] = useState(20);
  const [targetBuffer, setTargetBuffer] = useState(0);
  const [timeLimitSec, setTimeLimitSec] = useState(15);
  const [error, setError] = useState<string | null>(null);

  const loadAll = async (scenarioId: string, preferredRecId?: string) => {
    const [dResp, jResp] = await Promise.all([
      api.listDisruptions(scenarioId),
      api.listJobs(scenarioId),
    ]);
    setDisruptions(dResp.disruptions);
    const recs = jResp.jobs.filter((j) => j.job_type === 'recovery');
    const bases = jResp.jobs.filter((j) => j.job_type === 'schedule' && j.status === 'succeeded');
    setRecoveryJobs(recs);
    setBaselineJobs(bases);
    if (preferredRecId) {
      setSelectedRecJobId(preferredRecId);
    } else if (recs.length > 0 && !recs.some((j) => j.id === selectedRecJobId)) {
      const okRec = recs.find((j) => j.status === 'succeeded') ?? recs[0];
      setSelectedRecJobId(okRec.id);
    } else if (recs.length === 0) {
      setSelectedRecJobId('');
      setRecResult(null);
    }
    if (bases.length > 0 && !bases.some((j) => j.id === selectedBaseJobId)) {
      setSelectedBaseJobId(bases[0].id);
    }
  };

  const poller = useJobPoller({
    onComplete: async (finished) => {
      onJobUpdated();
      if (activeScenario) {
        await loadAll(activeScenario.id, finished.id);
      }
    },
  });

  useEffect(() => {
    if (activeScenario) {
      void loadAll(activeScenario.id);
    }
  }, [activeScenario?.id]);

  useEffect(() => {
    if (!selectedRecJobId) {
      setRecResult(null);
      return;
    }
    let cancelled = false;
    api.getJobResults(selectedRecJobId, false).then((r) => {
      if (!cancelled) setRecResult(r);
    }).catch(() => {
      if (!cancelled) setRecResult(null);
    });
    return () => {
      cancelled = true;
    };
  }, [selectedRecJobId]);

  useEffect(() => {
    if (!selectedBaseJobId) {
      setBaseResult(null);
      return;
    }
    let cancelled = false;
    api.getJobResults(selectedBaseJobId, false).then((r) => {
      if (!cancelled) setBaseResult(r);
    }).catch(() => {
      if (!cancelled) setBaseResult(null);
    });
    return () => {
      cancelled = true;
    };
  }, [selectedBaseJobId]);

  if (!activeScenario) {
    return (
      <div className="empty-state">
        <strong>No scenario loaded</strong>
        <span>Import a scenario on Operations overview first.</span>
      </div>
    );
  }

  const buildParams = (): Record<string, number> => {
    if (dType === 'fuel_shortage') return { provider, new_capacity: newFuelCap };
    if (dType === 'longer_task') return { task_id: taskId, extra_duration: extraDuration };
    return { turnaround_id: turnaroundId, delay_minutes: delayMinutes };
  };

  const handleRunRecovery = async (existingDisruptionId?: string) => {
    if (poller.busy) return;
    setError(null);
    try {
      let disId = existingDisruptionId;
      if (!disId) {
        const created = await api.createDisruption(activeScenario.id, {
          name: dName.trim() || `${dType} test`,
          disruption_type: dType,
          parameters: buildParams(),
        });
        disId = created.disruption_id;
      }
      await poller.submit({
        scenario_id: activeScenario.id,
        job_type: 'recovery',
        disruption_id: disId,
        target_buffer: targetBuffer,
        time_limit_sec: timeLimitSec,
      });
      onJobUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit recovery job');
    }
  };

  const recItem = recResult?.results?.[0];
  const recKpis: ScheduleKPIs | undefined = recItem?.metrics?.kpis;
  const baseKpis: ScheduleKPIs | undefined = baseResult?.results?.[0]?.metrics?.kpis;

  const baseMap = new Map(baseKpis?.per_pushback?.map((p) => [p.ta_id, p]) ?? []);
  const recRows = recKpis?.per_pushback ?? [];

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Disruption & what-if analysis</h1>
          <p className="page-subtitle">
            Test pre-start replanning under equipment shortages, extended task durations, delayed arrivals, and optional target-time buffers.
          </p>
        </div>
      </div>

      <div className="notice warn">
        <ShieldAlert size={16} strokeWidth={1.5} />
        <span>
          <strong>Pre-start replanning only:</strong> mid-operation frozen-task recovery remains pending. Planning recommendations only — this tool does not authorize changes to official SOBT/TOBT flight schedules or aircraft movements. Extending a target buffer never shortens ground task execution.
        </span>
      </div>

      {(error || poller.error) && (
        <div className="notice danger" role="alert">
          <AlertCircle size={16} strokeWidth={1.5} />
          <span>{error ?? poller.error}</span>
        </div>
      )}

      {/* Scenario Builder */}
      <section className="panel">
        <div className="panel-header">
          <h2 className="panel-title">Create disruption & run pre-start recovery</h2>
          <span className="panel-meta">Compares greedy vs CP-SAT under identical disrupted inputs</span>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'flex-end' }}>
          <div className="field-group">
            <label htmlFor="dis-type" className="field-label">Disruption type</label>
            <select
              id="dis-type"
              className="select select-sm"
              value={dType}
              onChange={(e) => {
                const t = e.target.value as typeof dType;
                setDType(t);
                if (t === 'fuel_shortage') setDName('SP2 fuel equipment outage');
                if (t === 'longer_task') setDName('Extended fuelling task');
                if (t === 'delayed_arrival') setDName('Delayed turnaround arrival');
              }}
            >
              <option value="fuel_shortage">Fuel equipment shortage</option>
              <option value="longer_task">Increased operation duration</option>
              <option value="delayed_arrival">Delayed aircraft arrival</option>
            </select>
          </div>

          <div className="field-group">
            <label htmlFor="dis-name" className="field-label">Scenario label</label>
            <input
              id="dis-name"
              className="input input-sm"
              value={dName}
              onChange={(e) => setDName(e.target.value)}
              style={{ width: '210px' }}
            />
          </div>

          {dType === 'fuel_shortage' && (
            <>
              <div className="field-group">
                <label htmlFor="dis-sp" className="field-label">Provider (SP)</label>
                <input
                  id="dis-sp"
                  type="number"
                  min={1}
                  max={5}
                  className="input input-sm mono"
                  style={{ width: '74px' }}
                  value={provider}
                  onChange={(e) => setProvider(Number(e.target.value) || 2)}
                />
              </div>
              <div className="field-group">
                <label htmlFor="dis-fuel-cap" className="field-label">Fuel capacity</label>
                <input
                  id="dis-fuel-cap"
                  type="number"
                  min={1}
                  max={10}
                  className="input input-sm mono"
                  style={{ width: '84px' }}
                  value={newFuelCap}
                  onChange={(e) => setNewFuelCap(Math.max(1, Number(e.target.value) || 1))}
                />
              </div>
            </>
          )}

          {dType === 'longer_task' && (
            <>
              <div className="field-group">
                <label htmlFor="dis-task-id" className="field-label">Task ID</label>
                <input
                  id="dis-task-id"
                  type="number"
                  min={1}
                  className="input input-sm mono"
                  style={{ width: '84px' }}
                  value={taskId}
                  onChange={(e) => setTaskId(Number(e.target.value) || 5)}
                />
              </div>
              <div className="field-group">
                <label htmlFor="dis-extra-dur" className="field-label">Extra duration (min)</label>
                <input
                  id="dis-extra-dur"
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
                <label htmlFor="dis-ta-id" className="field-label">Turnaround ID</label>
                <input
                  id="dis-ta-id"
                  type="number"
                  min={1}
                  className="input input-sm mono"
                  style={{ width: '94px' }}
                  value={turnaroundId}
                  onChange={(e) => setTurnaroundId(Number(e.target.value) || 65)}
                />
              </div>
              <div className="field-group">
                <label htmlFor="dis-delay" className="field-label">Arrival delay (min)</label>
                <input
                  id="dis-delay"
                  type="number"
                  min={1}
                  max={180}
                  className="input input-sm mono"
                  style={{ width: '110px' }}
                  value={delayMinutes}
                  onChange={(e) => setDelayMinutes(Math.max(1, Number(e.target.value) || 20))}
                />
              </div>
            </>
          )}

          <div className="field-group">
            <label htmlFor="dis-buffer" className="field-label">What-if buffer (min)</label>
            <input
              id="dis-buffer"
              type="number"
              min={0}
              max={120}
              className="input input-sm mono"
              style={{ width: '100px' }}
              value={targetBuffer}
              onChange={(e) => setTargetBuffer(Math.max(0, Number(e.target.value) || 0))}
            />
          </div>

          <div className="field-group">
            <label htmlFor="dis-tl" className="field-label">CP-SAT limit (s)</label>
            <input
              id="dis-tl"
              type="number"
              min={1}
              max={60}
              className="input input-sm mono"
              style={{ width: '86px' }}
              value={timeLimitSec}
              onChange={(e) => setTimeLimitSec(Math.max(1, Number(e.target.value) || 15))}
            />
          </div>

          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => void handleRunRecovery()}
            disabled={poller.busy}
          >
            <Play size={14} strokeWidth={1.5} />
            {poller.busy ? 'Calculating recovery...' : 'Create & run recovery'}
          </button>
        </div>
      </section>

      {/* Saved Disruptions + Result Selection */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'center' }}>
          <label htmlFor="rec-job-select" className="field-label">Recovery job</label>
          <select
            id="rec-job-select"
            className="select select-sm mono"
            value={selectedRecJobId}
            onChange={(e) => setSelectedRecJobId(e.target.value)}
            style={{ minWidth: '250px' }}
          >
            {recoveryJobs.length === 0 ? (
              <option value="">No recovery jobs run yet</option>
            ) : (
              recoveryJobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.id.slice(0, 8)} · {j.status} · {new Date(j.created_at).toLocaleTimeString()}
                </option>
              ))
            )}
          </select>

          <label htmlFor="base-job-select" className="field-label">Baseline schedule</label>
          <select
            id="base-job-select"
            className="select select-sm mono"
            value={selectedBaseJobId}
            onChange={(e) => setSelectedBaseJobId(e.target.value)}
            style={{ minWidth: '230px' }}
          >
            {baselineJobs.length === 0 ? (
              <option value="">No baseline schedule</option>
            ) : (
              baselineJobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.id.slice(0, 8)} · {new Date(j.created_at).toLocaleTimeString()}
                </option>
              ))
            )}
          </select>
        </div>

        {recItem && (
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <span className={`status-tag ${statusTagClass(recItem.solver_status)}`}>
              {recItem.selected_algorithm?.toUpperCase()} · {recItem.solver_status}
            </span>
            <span className={`status-tag ${statusTagClass(recItem.validation_passed)}`}>
              {recItem.validation_passed ? 'Checker PASS' : 'Checker FAIL'}
            </span>
          </div>
        )}
      </div>

      {/* Before and after KPI comparison */}
      {recItem && recKpis && (
        <>
          <section className="metric-strip" aria-label="Recovery comparison metrics">
            <div className="metric-cell">
              <span className="metric-label">Disrupted original-target tardiness</span>
              <span className="metric-value" style={{ color: 'var(--warn)' }}>
                {recKpis.total_orig_tardiness} min
              </span>
              <span className="metric-detail">
                {recKpis.num_late} late · {recItem.metrics.description}
              </span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">Baseline tardiness (before disruption)</span>
              <span className="metric-value">{baseKpis ? `${baseKpis.total_orig_tardiness} min` : '—'}</span>
              <span className="metric-detail">
                {baseKpis
                  ? `Delta: ${recKpis.total_orig_tardiness - baseKpis.total_orig_tardiness >= 0 ? '+' : ''}${recKpis.total_orig_tardiness - baseKpis.total_orig_tardiness} min`
                  : 'Run a baseline schedule to compare'}
              </span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">Proposed buffered tardiness (what-if)</span>
              <span className="metric-value">{recKpis.total_adjusted_tardiness} min</span>
              <span className="metric-detail">
                Buffer +{recKpis.target_buffer}m · {recKpis.num_adjusted_late} late against adjusted SOBT
              </span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">Greedy vs CP-SAT recovery</span>
              <span className="metric-value">
                {recItem.metrics.candidates?.greedy?.total_tardiness ?? '—'} →{' '}
                {recItem.metrics.candidates?.cpsat?.total_tardiness ?? '—'}
              </span>
              <span className="metric-detail">
                CP-SAT saved{' '}
                {(recItem.metrics.candidates?.greedy?.total_tardiness ?? 0) -
                  (recItem.metrics.candidates?.cpsat?.total_tardiness ?? 0)}{' '}
                min vs greedy
              </span>
            </div>
          </section>

          <div className="split-2">
            {/* Per-aircraft before/after table */}
            <section className="panel">
              <div className="panel-header">
                <h2 className="panel-title">Before vs after push-back comparison</h2>
                <span className="panel-meta">Original target T preserved; adjusted target T+{recKpis.target_buffer}m shown separately</span>
              </div>
              <div className="table-wrap" style={{ maxHeight: '380px', overflowY: 'auto' }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Turnaround</th>
                      <th className="right">Orig T</th>
                      <th className="right">Adj T</th>
                      <th className="right">Base P</th>
                      <th className="right">Rec P</th>
                      <th className="right">Shift</th>
                      <th className="right">Orig tard</th>
                      <th className="right">Adj tard</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recRows.map((row) => {
                      const b = baseMap.get(row.ta_id);
                      const shift = b ? row.P - b.P : null;
                      return (
                        <tr key={row.ta_id}>
                          <td className="mono">TA-{String(row.ta_id).padStart(2, '0')}</td>
                          <td className="right mono">{row.T}</td>
                          <td className="right mono">{row.adjusted_target}</td>
                          <td className="right mono">{b ? b.P : '—'}</td>
                          <td className="right mono">{row.P}</td>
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
                            {shift === null ? '—' : `${shift > 0 ? '+' : ''}${shift}m`}
                          </td>
                          <td className="right mono">{row.orig_tardiness}</td>
                          <td className="right mono">{row.adjusted_tardiness}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Saved Disruptions List */}
            <section className="panel">
              <div className="panel-header">
                <h2 className="panel-title">Recorded disruption scenarios</h2>
                <span className="panel-meta">{disruptions.length} saved</span>
              </div>
              {disruptions.length === 0 ? (
                <div className="empty-state" style={{ padding: '20px' }}>
                  <span>No disruptions created yet.</span>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {disruptions.map((d) => (
                    <div
                      key={d.id}
                      style={{
                        padding: '10px 12px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--bg-rail)',
                        border: '1px solid var(--border-subtle)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '10px',
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: 500, fontSize: '13px' }}>{d.name}</div>
                        <div className="mono" style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
                          {d.disruption_type} · {JSON.stringify(d.parameters)}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={poller.busy}
                        onClick={() => void handleRunRecovery(d.id)}
                      >
                        Re-run
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </>
      )}
    </>
  );
}
