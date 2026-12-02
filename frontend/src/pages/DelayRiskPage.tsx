import { useEffect, useMemo, useState } from 'react';
import { Activity, ArrowRight, CloudLightning, Play, Sun } from 'lucide-react';
import { api } from '../api/client';
import type {
  JobRecord,
  JobResultsResponse,
  RiskAggregate,
  RiskPerAircraft,
  Scenario,
  SectionId,
} from '../types/api';
import { aircraftLabel, formatTimeOfDay } from '../utils/plainText';
import { formatDuration, formatSignedDuration } from '../utils/timeFormat';

interface DelayRiskPageProps {
  activeScenario: Scenario | null;
  jobs: JobRecord[];
  onRefreshFeed: () => Promise<void>;
  onNavigate: (sec: SectionId, params?: Record<string, string>) => void;
}

export function DelayRiskPage({
  activeScenario,
  jobs,
  onRefreshFeed,
  onNavigate,
}: DelayRiskPageProps) {
  const riskJobs = useMemo(() => jobs.filter((j) => j.job_type === 'risk_simulation'), [jobs]);
  const [selectedJobId, setSelectedJobId] = useState('');
  const [result, setResult] = useState<JobResultsResponse | null>(null);

  const [uncertainty, setUncertainty] = useState<'medium' | 'high'>('medium');
  const [nRuns, setNRuns] = useState<number>(500);
  const [seedInput, setSeedInput] = useState<string>('42');
  const [submitting, setSubmitting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [groupTab, setGroupTab] = useState<'vulnerable' | 'already_late' | 'all'>('vulnerable');

  useEffect(() => {
    const ok = riskJobs.find((j) => j.status === 'succeeded');
    if (ok && (!selectedJobId || !riskJobs.some((j) => j.id === selectedJobId))) {
      setSelectedJobId(ok.id);
    }
  }, [riskJobs, selectedJobId]);

  const activeJobObj = riskJobs.find((j) => j.id === selectedJobId);
  const isRunning = riskJobs.some((j) => j.status === 'queued' || j.status === 'running');

  useEffect(() => {
    if (!selectedJobId || activeJobObj?.status === 'queued' || activeJobObj?.status === 'running') {
      return;
    }
    let cancelled = false;
    api
      .getJobResults(selectedJobId, false)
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

  const parsedSeed = useMemo(() => {
    const n = Number(seedInput.trim());
    return seedInput.trim() !== '' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 42;
  }, [seedInput]);

  const submitRisk = async (
    level: 'medium' | 'high',
    runs: number,
    seedVal: number,
    forceRerun = false
  ) => {
    if (!activeScenario) return;
    setSubmitting(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const clampedRuns = Math.max(50, Math.min(5000, Math.round(runs)));
      const resp = await api.submitJob({
        scenario_id: activeScenario.id,
        job_type: 'risk_simulation',
        profile: activeScenario.config_json.profile || 'default',
        uncertainty_level: level,
        n_runs: clampedRuns,
        seed: seedVal,
        target_buffer: 0,
        use_cache: !forceRerun,
      });
      setSelectedJobId(resp.job_id);
      if (resp.cached) {
        setStatusMsg('Loaded saved schedule reliability forecast.');
      }
      await onRefreshFeed();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to start delay risk forecast');
    } finally {
      setSubmitting(false);
    }
  };

  const rItem = result?.results?.[0];
  const agg = rItem?.metrics?.aggregate as RiskAggregate | undefined;
  const perAircraft = (rItem?.metrics?.per_aircraft || []) as RiskPerAircraft[];

  const splitGroups = useMemo(() => {
    const alreadyLate = perAircraft
      .filter((a) => a.nominal_tardiness > 0)
      .sort((a, b) => (b.mean_tardiness ?? 0) - (a.mean_tardiness ?? 0));
    const vulnerableOnTime = perAircraft
      .filter((a) => a.nominal_tardiness <= 0)
      .sort((a, b) => (b.prob_late ?? 0) - (a.prob_late ?? 0));
    const vulnerable50 = vulnerableOnTime.filter((a) => (a.prob_late ?? 0) >= 0.5);
    return { alreadyLate, vulnerableOnTime, vulnerable50 };
  }, [perAircraft]);

  const displayedAircraft = useMemo(() => {
    if (groupTab === 'already_late') return splitGroups.alreadyLate;
    if (groupTab === 'vulnerable') {
      return splitGroups.vulnerableOnTime.filter((a) => (a.prob_late ?? 0) > 0);
    }
    return [...perAircraft].sort((a, b) => (b.prob_late ?? 0) - (a.prob_late ?? 0));
  }, [groupTab, splitGroups, perAircraft]);

  const histBins = agg?.tardiness_histogram || [];
  const maxBinCount = Math.max(1, ...histBins.map((b) => b.count));

  if (!activeScenario) {
    return (
      <div className="stack-lg">
        <div className="page-header">
          <div>
            <h1 className="page-title">Delay Risk</h1>
            <p className="page-desc">Analyze how everyday timing variability impacts departures.</p>
          </div>
        </div>
      </div>
    );
  }

  const alreadyLateCount = agg?.already_late_count ?? splitGroups.alreadyLate.length;
  const atRiskOnTimeCount = agg?.at_risk_count ?? splitGroups.vulnerable50.length;

  return (
    <div className="stack-lg">
      {/* Header */}
      <div className="page-header">
        <div>
          <h1 className="page-title">Delay Risk</h1>
          <p className="page-desc">
            See which on-time flights are sensitive to minor arrival or ground-crew delays.
          </p>
        </div>
      </div>

      {/* Two Clear Operating Condition Cards */}
      <div className="grid-2">
        <div className="card-crisp row justify-between gap-3">
          <div className="row gap-3">
            <span className="cat-icon-box cat-ok" aria-hidden="true">
              <Sun size={20} />
            </span>
            <div>
              <h2 className="card-title">Routine Day Variance</h2>
              <div className="card-sub">Typical 5–10 minute jitter on arrivals and servicing duration.</div>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={submitting || isRunning}
            onClick={() => {
              setUncertainty('medium');
              setNRuns(500);
              setSeedInput('42');
              void submitRisk('medium', 500, 42, false);
            }}
          >
            Test routine day
          </button>
        </div>

        <div className="card-crisp row justify-between gap-3">
          <div className="row gap-3">
            <span className="cat-icon-box cat-fuel" aria-hidden="true">
              <CloudLightning size={20} />
            </span>
            <div>
              <h2 className="card-title">Peak Congestion Stress</h2>
              <div className="card-sub">Heavy turnaround variability during busy banks or adverse weather.</div>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={submitting || isRunning}
            onClick={() => {
              setUncertainty('high');
              setNRuns(500);
              setSeedInput('42');
              void submitRisk('high', 500, 42, false);
            }}
          >
            Test peak stress
          </button>
        </div>
      </div>

      {/* Collapsible Advanced Options */}
      <details className="disclosure">
        <summary>
          <span>Custom simulation controls</span>
          <span className="muted" style={{ fontSize: 12 }}>Expand</span>
        </summary>
        <div className="row wrap gap-3" style={{ alignItems: 'flex-end', paddingTop: 12 }}>
          <div className="field-group">
            <label className="field-label" htmlFor="risk-level">Condition level</label>
            <select
              id="risk-level"
              className="select"
              value={uncertainty}
              onChange={(e) => setUncertainty(e.target.value as 'medium' | 'high')}
            >
              <option value="medium">Routine Day Variance</option>
              <option value="high">Peak Congestion / Storm Variance</option>
            </select>
          </div>
          <div className="field-group">
            <label className="field-label" htmlFor="risk-runs">Simulation trials</label>
            <div className="row gap-1">
              <input
                id="risk-runs"
                type="number"
                className="input"
                min={50}
                max={5000}
                step={50}
                style={{ width: 105 }}
                value={nRuns}
                onChange={(e) => setNRuns(Number(e.target.value))}
              />
              {[100, 500, 1000].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={`btn btn-sm ${nRuns === preset ? 'btn-sage' : ''}`}
                  onClick={() => setNRuns(preset)}
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>
          <div className="field-group">
            <label className="field-label" htmlFor="risk-seed">Variation key</label>
            <input
              id="risk-seed"
              type="number"
              className="input"
              min={0}
              style={{ width: 95 }}
              value={seedInput}
              onChange={(e) => setSeedInput(e.target.value)}
            />
          </div>
          <button
            type="button"
            className="btn btn-primary"
            disabled={submitting || isRunning}
            onClick={() => void submitRisk(uncertainty, nRuns, parsedSeed, true)}
          >
            <Play size={15} />
            {submitting || isRunning ? 'Running…' : 'Run custom test'}
          </button>
        </div>
      </details>

      {statusMsg && <div className="status-banner">{statusMsg}</div>}
      {errorMsg && (
        <div className="error-box">
          <strong>Forecast error:</strong> {errorMsg}
        </div>
      )}

      {!agg ? (
        <div className="card">
          <div className="row justify-between wrap gap-3">
            <div>
              <strong>Run a delay risk check to see which flights are most vulnerable.</strong>
              <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>
                Select Routine Day Variance or Peak Congestion Stress above.
              </div>
            </div>
            <button
              type="button"
              className="btn btn-primary"
              disabled={submitting}
              onClick={() => void submitRisk('medium', 500, 42, false)}
            >
              <Play size={15} />
              Run delay risk check
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Summary KPI Strip */}
          <div className="grid-4">
            <div className="kpi-card">
              <div className="kpi-num">{formatDuration(agg.total_mean_tardiness)}</div>
              <div className="kpi-label">
                Expected fleet delay (vs {formatDuration(agg.nominal_total_tardiness)} planned)
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-num">
                {agg.total_delay_p10 !== undefined && agg.total_delay_p90 !== undefined
                  ? `${formatDuration(agg.total_delay_p10)} – ${formatDuration(agg.total_delay_p90)}`
                  : formatDuration(agg.total_mean_tardiness)}
              </div>
              <div className="kpi-label">Typical delay spread (low to busy day)</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-num">{alreadyLateCount}</div>
              <div className="kpi-label">Already delayed in schedule</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-num" style={{ color: atRiskOnTimeCount > 0 ? 'var(--amber-warn)' : 'var(--green-ok)' }}>
                {atRiskOnTimeCount}
              </div>
              <div className="kpi-label">On-time flights sensitive to delays</div>
            </div>
          </div>

          {/* Distribution Histogram + Plain Takeaways */}
          <div className="grid-2">
            <div className="card stack">
              <div className="row justify-between wrap gap-2">
                <div>
                  <h2 className="card-title">Fleet Delay Distribution</h2>
                  <div className="card-sub">
                    Spread of total delay outcomes across {agg.valid_runs} simulated shifts.
                  </div>
                </div>
                <span className="badge badge-ok">{agg.valid_runs} verified shifts</span>
              </div>

              {histBins.length > 0 ? (
                <div style={{ width: '100%' }}>
                  <svg viewBox="0 0 520 210" width="100%" role="img" aria-label="Delay distribution histogram">
                    <line x1={38} y1={170} x2={504} y2={170} stroke="#CBD5E1" strokeWidth={1.5} />
                    {histBins.map((bin, idx) => {
                      const barSlot = (504 - 46) / histBins.length;
                      const barW = Math.max(20, barSlot - 10);
                      const x = 46 + idx * barSlot;
                      const h = Math.max(4, Math.round((bin.count / maxBinCount) * 130));
                      const y = 170 - h;
                      return (
                        <g key={idx}>
                          <rect x={x} y={y} width={barW} height={h} rx={4} fill="#1D4ED8" />
                          <text x={x + barW / 2} y={y - 5} textAnchor="middle" fontSize={11} fontWeight={600} fill="#0F172A">
                            {bin.count}
                          </text>
                          <text x={x + barW / 2} y={187} textAnchor="middle" fontSize={10} fill="#475569">
                            {Math.round(bin.bin_min)}m
                          </text>
                        </g>
                      );
                    })}
                    <text x={38} y={24} fontSize={10} fill="#475569">Shifts</text>
                    <text x={275} y={204} textAnchor="middle" fontSize={10} fill="#475569">
                      Total delayed minutes across all flights
                    </text>
                  </svg>
                </div>
              ) : (
                <div className="muted" style={{ fontSize: 13 }}>Run a check above to view the distribution.</div>
              )}
            </div>

            <div className="card stack">
              <div className="row gap-2">
                <Activity size={17} color="#1D4ED8" />
                <div>
                  <h2 className="card-title">Key Reliability Takeaways</h2>
                  <div className="card-sub">
                    Separates flights already running late from on-time flights with tight margins.
                  </div>
                </div>
              </div>

              <div className="stack-sm">
                <div className="card-raised">
                  <div className="row justify-between">
                    <strong>1. Already delayed in current plan</strong>
                    <span className="badge badge-warn">{alreadyLateCount} flights</span>
                  </div>
                  <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>
                    These flights start with tight turnaround windows and remain delayed when servicing slows down.
                  </div>
                </div>

                <div className="card-raised">
                  <div className="row justify-between">
                    <strong>2. On-time flights that could slip</strong>
                    <span className="badge badge-crit">{atRiskOnTimeCount} flights at ≥50% risk</span>
                  </div>
                  <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>
                    Scheduled on time today, but small crew or arrival delays can push departure past target.
                  </div>
                </div>

                <div className="row justify-between wrap gap-2" style={{ fontSize: 13, marginTop: 4 }}>
                  <span className="muted">
                    Average departure shift: <strong>{formatSignedDuration(agg.mean_pushback_shift_vs_nominal)}</strong>
                  </span>
                  <span className="muted">Updated {formatTimeOfDay(rItem?.created_at)}</span>
                </div>
              </div>
            </div>
          </div>

          {/* Per-Aircraft Watch List */}
          <div className="card stack">
            <div className="row justify-between wrap gap-3">
              <div>
                <h2 className="card-title">Flights to Watch</h2>
                <div className="card-sub">Inspect tight flights before minor delays cascade to push-back.</div>
              </div>
              <div className="tabs" style={{ borderBottom: 0 }}>
                <button
                  type="button"
                  className={`tab-btn ${groupTab === 'vulnerable' ? 'active' : ''}`}
                  onClick={() => setGroupTab('vulnerable')}
                >
                  At risk of slipping ({splitGroups.vulnerableOnTime.filter((a) => (a.prob_late ?? 0) > 0).length})
                </button>
                <button
                  type="button"
                  className={`tab-btn ${groupTab === 'already_late' ? 'active' : ''}`}
                  onClick={() => setGroupTab('already_late')}
                >
                  Delayed in plan ({splitGroups.alreadyLate.length})
                </button>
                <button
                  type="button"
                  className={`tab-btn ${groupTab === 'all' ? 'active' : ''}`}
                  onClick={() => setGroupTab('all')}
                >
                  All ({perAircraft.length})
                </button>
              </div>
            </div>

            <div className="table-wrap" style={{ maxHeight: 420 }}>
              <table className="ops-table sticky-head">
                <thead>
                  <tr>
                    <th>Flight</th>
                    <th className="right">Baseline status</th>
                    <th className="right">Delay likelihood</th>
                    <th className="right">Average delay</th>
                    <th className="right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {displayedAircraft.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="muted">No flights match this filter.</td>
                    </tr>
                  ) : (
                    displayedAircraft.map((a) => {
                      const pct = Math.round((a.prob_late ?? 0) * 100);
                      return (
                        <tr key={a.ta_id}>
                          <td style={{ fontWeight: 600 }}>{aircraftLabel(a.ta_id)}</td>
                          <td className="right mono">
                            {a.nominal_tardiness > 0 ? (
                              <span className="badge badge-warn">{formatDuration(a.nominal_tardiness)} late</span>
                            ) : (
                              <span className="badge badge-ok">On time</span>
                            )}
                          </td>
                          <td className="right mono">
                            <span
                              className={
                                pct >= 70
                                  ? 'badge badge-crit'
                                  : pct >= 35
                                    ? 'badge badge-warn'
                                    : 'badge badge-ok'
                              }
                            >
                              {pct}%
                            </span>
                          </td>
                          <td className="right mono">{formatDuration(a.mean_tardiness)}</td>
                          <td className="right">
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => onNavigate('aircraft', { ta: String(a.ta_id) })}
                            >
                              Inspect <ArrowRight size={13} />
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
