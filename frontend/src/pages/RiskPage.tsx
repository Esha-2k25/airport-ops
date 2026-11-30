import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Info, Play } from 'lucide-react';
import { api } from '../api/client';
import type {
  JobRecord,
  JobResultsResponse,
  RiskAggregate,
  RiskPerAircraft,
  Scenario,
} from '../types/api';
import { aircraftLabel, statusTagClass } from '../utils/domain';

interface RiskPageProps {
  activeScenario: Scenario | null;
  jobs: JobRecord[];
  onSubmitJob: (payload: Record<string, unknown>) => Promise<string | null>;
}

export function RiskPage({ activeScenario, jobs, onSubmitJob }: RiskPageProps) {
  const riskJobs = useMemo(() => jobs.filter((j) => j.job_type === 'risk_simulation'), [jobs]);
  const activeRunningJob = riskJobs.find((j) => j.status === 'queued' || j.status === 'running') ?? null;

  const [selectedJobId, setSelectedJobId] = useState('');
  const [result, setResult] = useState<JobResultsResponse | null>(null);
  const [uncertainty, setUncertainty] = useState<'medium' | 'high'>('medium');
  const [nRuns, setNRuns] = useState(500);
  const [seed, setSeed] = useState(42);
  const [sortBy, setSortBy] = useState<'prob_late' | 'add_tard' | 'ta_id'>('prob_late');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Auto-select latest succeeded risk job
  useEffect(() => {
    const succeeded = riskJobs.filter((j) => j.status === 'succeeded');
    if (succeeded.length === 0) {
      if (riskJobs.length === 0) {
        setSelectedJobId('');
        setResult(null);
      } else if (!riskJobs.some((j) => j.id === selectedJobId)) {
        setSelectedJobId(riskJobs[0].id);
      }
      return;
    }
    const current = riskJobs.find((j) => j.id === selectedJobId);
    if (!current || current.status !== 'succeeded') {
      setSelectedJobId(succeeded[0].id);
    }
  }, [riskJobs, selectedJobId]);

  const selectedStatus = riskJobs.find((j) => j.id === selectedJobId)?.status;
  useEffect(() => {
    if (!selectedJobId || selectedStatus === 'queued' || selectedStatus === 'running') return;
    let cancelled = false;
    api
      .getJobResults(selectedJobId, false)
      .then((r) => {
        if (!cancelled) setResult(r);
      })
      .catch(() => {
        if (!cancelled) setResult(null);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedJobId, selectedStatus]);

  if (!activeScenario) {
    return (
      <div className="empty-state">
        <strong>Loading risk workspace...</strong>
      </div>
    );
  }

  const runRisk = async (useDefaults: boolean) => {
    if (submitting || activeRunningJob) return;
    setSubmitting(true);
    setError(null);
    try {
      const level = useDefaults ? 'medium' : uncertainty;
      const count = useDefaults ? 500 : nRuns;
      const s = useDefaults ? 42 : seed;
      const id = await onSubmitJob({
        scenario_id: activeScenario.id,
        job_type: 'risk_simulation',
        profile: 'default',
        capacity_overrides: {},
        target_buffer: 0,
        uncertainty_level: level,
        n_runs: count,
        seed: s,
        batch_key: `${level}_s${s}_${count}_${Date.now()}`,
      });
      if (id) setSelectedJobId(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start delay risk analysis');
    } finally {
      setSubmitting(false);
    }
  };

  const rItem = result?.results?.[0];
  const metrics = rItem?.metrics;
  const agg: RiskAggregate | undefined = metrics?.aggregate;
  const perAircraft: RiskPerAircraft[] = metrics?.per_aircraft ?? [];

  const sortedAircraft = useMemo(() => {
    const copy = [...perAircraft];
    copy.sort((a, b) => {
      if (sortBy === 'prob_late') return (b.prob_late ?? -1) - (a.prob_late ?? -1);
      if (sortBy === 'add_tard')
        return (b.mean_additional_tardiness_vs_nominal ?? -999) - (a.mean_additional_tardiness_vs_nominal ?? -999);
      return a.ta_id - b.ta_id;
    });
    return copy;
  }, [perAircraft, sortBy]);

  const topRisk = sortedAircraft.slice(0, 18);
  const maxMeanTard = Math.max(1, ...topRisk.map((a) => a.mean_tardiness ?? 0));

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Delay Risk Analysis</h1>
          <p className="page-subtitle">
            The system tests 500 possible arrival and servicing durations to identify aircraft at risk of missing their departure targets.
          </p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={submitting || Boolean(activeRunningJob)}
            onClick={() => void runRisk(true)}
          >
            <Play size={15} strokeWidth={1.5} />
            {activeRunningJob
              ? 'Running 500 simulations...'
              : submitting
                ? 'Starting...'
                : 'Analyse Delay Risks'}
          </button>
        </div>
      </div>

      <div className="notice info">
        <Info size={16} strokeWidth={1.5} style={{ flexShrink: 0, marginTop: '2px' }} />
        <span>
          <strong>Simulation-based estimates:</strong> Each trial schedules aircraft using the fast conventional greedy rule (not 500 CP-SAT solves). Results are conditional simulation estimates for planning comparisons, not machine-learning forecasts or calibrated real-world flight probabilities.
        </span>
      </div>

      {error && (
        <div className="notice danger" role="alert">
          <AlertCircle size={16} strokeWidth={1.5} />
          <span>{error}</span>
        </div>
      )}

      {activeRunningJob && (
        <div className="notice info" role="status">
          <Info size={16} strokeWidth={1.5} />
          <span>Running Monte Carlo simulations and validating every generated schedule. Results will appear automatically.</span>
        </div>
      )}

      {/* Advanced Simulation Settings */}
      <details className="disclosure">
        <summary>
          <span>Advanced simulation settings &amp; distribution parameters</span>
          <span className="panel-meta">
            {uncertainty === 'medium' ? 'Moderate variability' : 'High variability'} · {nRuns} runs · Seed {seed}
          </span>
        </summary>
        <div className="disclosure-body" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'flex-end' }}>
            {riskJobs.length > 0 && (
              <div className="field-group">
                <label htmlFor="risk-hist" className="field-label">Displayed run</label>
                <select
                  id="risk-hist"
                  className="select select-sm mono"
                  value={selectedJobId}
                  onChange={(e) => setSelectedJobId(e.target.value)}
                >
                  {riskJobs.map((j) => (
                    <option key={j.id} value={j.id}>
                      {j.id.slice(0, 8)} · {j.status} · {new Date(j.created_at).toLocaleTimeString()}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="field-group">
              <label htmlFor="risk-var" className="field-label">Operating variability</label>
              <select
                id="risk-var"
                className="select select-sm"
                value={uncertainty}
                onChange={(e) => setUncertainty(e.target.value as 'medium' | 'high')}
              >
                <option value="medium">Moderate (-10% to +30% duration)</option>
                <option value="high">High (-20% to +60% duration)</option>
              </select>
            </div>
            <div className="field-group">
              <label htmlFor="risk-count" className="field-label">Simulations</label>
              <input
                id="risk-count"
                type="number"
                min={10}
                max={2000}
                className="input input-sm mono"
                style={{ width: '90px' }}
                value={nRuns}
                onChange={(e) => setNRuns(Math.max(10, Math.min(2000, Number(e.target.value) || 500)))}
              />
            </div>
            <div className="field-group">
              <label htmlFor="risk-seed-in" className="field-label">Random seed</label>
              <input
                id="risk-seed-in"
                type="number"
                className="input input-sm mono"
                style={{ width: '80px' }}
                value={seed}
                onChange={(e) => setSeed(Number(e.target.value) || 42)}
              />
            </div>
            <button
              type="button"
              className="btn btn-sm"
              disabled={submitting || Boolean(activeRunningJob)}
              onClick={() => void runRisk(false)}
            >
              Run with custom settings
            </button>
          </div>
          <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
            Arrival shifts: Gamma(shape=4.8, scale=1.4) - 5 min per turnaround. Durations: Triangular per operation (assumed independent). Travel-time exponential variation and vehicle refilling uncertainty are excluded in this pooled-resource model.
          </div>
        </div>
      </details>

      {!agg ? (
        <div className="empty-state">
          <strong>No delay risk analysis completed yet</strong>
          <span>Click &ldquo;Analyse Delay Risks&rdquo; above to run 500 simulations and identify vulnerable departures.</span>
        </div>
      ) : (
        <>
          <section className="metric-strip" aria-label="Delay risk summary">
            <div className="metric-cell">
              <span className="metric-label">Average delay risk per aircraft</span>
              <span className="metric-value" style={{ color: 'var(--warn)' }}>
                {agg.mean_prob_late !== null ? `${(agg.mean_prob_late * 100).toFixed(1)}%` : '—'}
              </span>
              <span className="metric-detail">
                {agg.num_always_late} always late · {agg.num_always_ontime} always on time
              </span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">Nominal plan delay</span>
              <span className="metric-value">{agg.nominal_total_tardiness} min</span>
              <span className="metric-detail">{agg.nominal_num_late} late under fixed durations</span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">Expected additional uncertainty delay</span>
              <span className="metric-value" style={{ color: 'var(--danger)' }}>
                {agg.total_mean_additional_tardiness_vs_nominal !== null
                  ? `+${agg.total_mean_additional_tardiness_vs_nominal} min`
                  : '—'}
              </span>
              <span className="metric-detail">
                Total simulated mean delay: {agg.total_mean_tardiness} min
              </span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">Simulation validation &amp; runtime</span>
              <span className="metric-value">
                {metrics?.valid_runs ?? '—'} / {metrics?.requested_runs ?? '—'}
              </span>
              <span className="metric-detail">
                <span
                  className={`status-tag ${statusTagClass(Boolean(metrics?.all_runs_valid))}`}
                  style={{ marginRight: '6px' }}
                >
                  {metrics?.failed_runs ?? 0} failed
                </span>
                Runtime: {metrics?.elapsed_s != null ? `${Number(metrics.elapsed_s).toFixed(2)}s` : '—'}
              </span>
            </div>
          </section>

          <div className="split-equal">
            {/* Ranked Risk Bar Chart */}
            <section className="panel">
              <div className="panel-header">
                <div>
                  <h2 className="panel-title">Highest-risk departures (top 18 aircraft)</h2>
                  <span className="panel-meta">Nominal delay vs additional delay caused by uncertainty</span>
                </div>
                <div style={{ display: 'flex', gap: '12px', fontSize: '12px', color: 'var(--text-secondary)' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                    <span style={{ width: '10px', height: '10px', background: '#4B6B8A', borderRadius: '2px' }} />
                    Nominal
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                    <span style={{ width: '10px', height: '10px', background: '#C47D1A', borderRadius: '2px' }} />
                    Added by uncertainty
                  </span>
                </div>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {topRisk.map((a) => {
                  const nomPct = Math.round(((a.nominal_tardiness ?? 0) / maxMeanTard) * 100);
                  const addVal = Math.max(0, a.mean_additional_tardiness_vs_nominal ?? 0);
                  const addPct = Math.round((addVal / maxMeanTard) * 100);
                  return (
                    <div
                      key={a.ta_id}
                      style={{ display: 'grid', gridTemplateColumns: '94px 1fr 124px', alignItems: 'center', gap: '8px' }}
                    >
                      <span style={{ fontSize: '12.5px', fontWeight: 500 }}>{aircraftLabel(a.ta_id)}</span>
                      <div style={{ height: '13px', background: 'var(--bg-subtle)', borderRadius: '3px', display: 'flex', overflow: 'hidden' }}>
                        <div style={{ width: `${nomPct}%`, background: '#4B6B8A' }} />
                        <div style={{ width: `${addPct}%`, background: '#C47D1A' }} />
                      </div>
                      <span className="mono" style={{ fontSize: '11.5px', textAlign: 'right' }}>
                        {a.prob_late !== null ? `${(a.prob_late * 100).toFixed(0)}% risk` : '—'} · {a.mean_tardiness?.toFixed(1) ?? '—'}m
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Full Aircraft Risk Table */}
            <section className="panel">
              <div className="panel-header">
                <h2 className="panel-title">All aircraft risk ranking</h2>
                <select
                  aria-label="Sort aircraft risk table"
                  className="select select-sm"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
                >
                  <option value="prob_late">Sort by delay risk (%)</option>
                  <option value="add_tard">Sort by additional delay</option>
                  <option value="ta_id">Sort by aircraft number</option>
                </select>
              </div>
              <div className="table-wrap" style={{ maxHeight: '460px', overflowY: 'auto' }}>
                <table className="data-table compact">
                  <thead>
                    <tr>
                      <th>Aircraft</th>
                      <th className="right">Delay risk</th>
                      <th className="right">Nominal</th>
                      <th className="right">Expected</th>
                      <th className="right">Uncertainty extra</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedAircraft.map((a) => (
                      <tr key={a.ta_id}>
                        <td style={{ fontWeight: 500 }}>{aircraftLabel(a.ta_id)}</td>
                        <td className="right mono">
                          {a.prob_late !== null ? `${(a.prob_late * 100).toFixed(1)}%` : '—'}
                        </td>
                        <td className="right mono">{a.nominal_tardiness} min</td>
                        <td className="right mono">{a.mean_tardiness?.toFixed(1) ?? '—'} min</td>
                        <td
                          className="right mono"
                          style={{
                            color:
                              (a.mean_additional_tardiness_vs_nominal ?? 0) > 0
                                ? 'var(--warn)'
                                : 'var(--text-muted)',
                          }}
                        >
                          {a.mean_additional_tardiness_vs_nominal !== null
                            ? `${a.mean_additional_tardiness_vs_nominal >= 0 ? '+' : ''}${a.mean_additional_tardiness_vs_nominal.toFixed(1)} min`
                            : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        </>
      )}
    </>
  );
}
