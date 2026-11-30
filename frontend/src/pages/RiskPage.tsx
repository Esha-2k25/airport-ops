import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Play } from 'lucide-react';
import { api } from '../api/client';
import { useJobPoller } from '../hooks/useJobPoller';
import type {
  JobRecord,
  JobResultsResponse,
  RiskAggregate,
  RiskPerAircraft,
  Scenario,
} from '../types/api';
import { statusTagClass } from '../utils/domain';

interface RiskPageProps {
  activeScenario: Scenario | null;
  onJobUpdated: () => void;
}

export function RiskPage({ activeScenario, onJobUpdated }: RiskPageProps) {
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [selectedJobId, setSelectedJobId] = useState('');
  const [result, setResult] = useState<JobResultsResponse | null>(null);

  const [uncertainty, setUncertainty] = useState<'medium' | 'high'>('medium');
  const [nRuns, setNRuns] = useState(500);
  const [seed, setSeed] = useState(42);
  const [sortBy, setSortBy] = useState<'prob_late' | 'add_tard' | 'ta_id'>('prob_late');

  const loadJobs = async (scenarioId: string, preferredId?: string) => {
    const resp = await api.listJobs(scenarioId, 'risk_simulation');
    setJobs(resp.jobs);
    if (preferredId) {
      setSelectedJobId(preferredId);
    } else if (resp.jobs.length > 0 && !resp.jobs.some((j) => j.id === selectedJobId)) {
      const ok = resp.jobs.find((j) => j.status === 'succeeded') ?? resp.jobs[0];
      setSelectedJobId(ok.id);
    } else if (resp.jobs.length === 0) {
      setSelectedJobId('');
      setResult(null);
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
    if (activeScenario) {
      void loadJobs(activeScenario.id);
    }
  }, [activeScenario?.id]);

  useEffect(() => {
    if (!selectedJobId) {
      setResult(null);
      return;
    }
    let cancelled = false;
    api.getJobResults(selectedJobId, false).then((r) => {
      if (!cancelled) setResult(r);
    }).catch(() => {
      if (!cancelled) setResult(null);
    });
    return () => {
      cancelled = true;
    };
  }, [selectedJobId]);

  if (!activeScenario) {
    return (
      <div className="empty-state">
        <strong>No scenario loaded</strong>
        <span>Import a scenario on Operations overview first.</span>
      </div>
    );
  }

  const handleSubmit = async () => {
    if (poller.busy) return;
    await poller.submit({
      scenario_id: activeScenario.id,
      job_type: 'risk_simulation',
      uncertainty_level: uncertainty,
      n_runs: nRuns,
      seed,
      batch_key: `${uncertainty}_s${seed}_${nRuns}`,
    });
    onJobUpdated();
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
          <h1 className="page-title">Delay risk simulation</h1>
          <p className="page-subtitle">
            Seeded Monte Carlo greedy simulation using README Gamma arrival shifts and Triangular task duration perturbations.
          </p>
        </div>
        <div className="page-actions">
          <div className="field-group">
            <label htmlFor="risk-level" className="field-label">Uncertainty</label>
            <select
              id="risk-level"
              className="select select-sm"
              value={uncertainty}
              onChange={(e) => setUncertainty(e.target.value as 'medium' | 'high')}
            >
              <option value="medium">medium (0.1, 0.3)</option>
              <option value="high">high (0.2, 0.6)</option>
            </select>
          </div>
          <div className="field-group">
            <label htmlFor="risk-runs" className="field-label">Simulations</label>
            <input
              id="risk-runs"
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
            <label htmlFor="risk-seed" className="field-label">Seed</label>
            <input
              id="risk-seed"
              type="number"
              className="input input-sm mono"
              style={{ width: '80px' }}
              value={seed}
              onChange={(e) => setSeed(Number(e.target.value) || 42)}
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
            {poller.busy ? 'Simulating...' : 'Run simulation'}
          </button>
        </div>
      </div>

      <div className="notice">
        <AlertCircle size={16} strokeWidth={1.5} />
        <span>
          Conditional simulation-based estimates under greedy scheduling (not machine-learning predictions or calibrated real-world probabilities). Travel-time exponential uncertainty and refilling uncertainty are excluded in this pooled-resource model.
        </span>
      </div>

      {poller.error && (
        <div className="notice danger" role="alert">
          <AlertCircle size={16} strokeWidth={1.5} />
          <span>{poller.error}</span>
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <label htmlFor="risk-job-select" className="field-label">Simulation run</label>
          <select
            id="risk-job-select"
            className="select select-sm mono"
            value={selectedJobId}
            onChange={(e) => setSelectedJobId(e.target.value)}
            style={{ minWidth: '280px' }}
          >
            {jobs.length === 0 ? (
              <option value="">No risk simulations run yet</option>
            ) : (
              jobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.id.slice(0, 8)} · {j.status} · {new Date(j.created_at).toLocaleTimeString()}
                </option>
              ))
            )}
          </select>
        </div>

        {metrics && (
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <span className={`status-tag ${statusTagClass(metrics.all_runs_valid)}`}>
              Valid: {metrics.valid_runs}/{metrics.requested_runs} · Failed: {metrics.failed_runs}
            </span>
            <span className="mono" style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
              Runtime: {Number(metrics.elapsed_s).toFixed(2)}s · Seed: {metrics.seed}
            </span>
          </div>
        )}
      </div>

      {!agg ? (
        <div className="empty-state">
          <strong>No risk simulation results yet</strong>
          <span>Run a 500-sample simulation above to inspect per-aircraft tardiness probability and uncertainty deltas.</span>
        </div>
      ) : (
        <>
          <section className="metric-strip" aria-label="Risk summary metrics">
            <div className="metric-cell">
              <span className="metric-label">Mean P(miss original target)</span>
              <span className="metric-value" style={{ color: 'var(--warn)' }}>
                {agg.mean_prob_late !== null ? `${(agg.mean_prob_late * 100).toFixed(1)}%` : '—'}
              </span>
              <span className="metric-detail">
                Always late: {agg.num_always_late} · Always on-time: {agg.num_always_ontime}
              </span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">Nominal baseline tardiness</span>
              <span className="metric-value">{agg.nominal_total_tardiness} min</span>
              <span className="metric-detail">{agg.nominal_num_late} late in deterministic greedy baseline</span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">Simulated total mean tardiness</span>
              <span className="metric-value">{agg.total_mean_tardiness ?? '—'} min</span>
              <span className="metric-detail">Nominal + uncertainty impact</span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">Additional tardiness from uncertainty</span>
              <span className="metric-value" style={{ color: 'var(--danger)' }}>
                {agg.total_mean_additional_tardiness_vs_nominal !== null
                  ? `+${agg.total_mean_additional_tardiness_vs_nominal} min`
                  : '—'}
              </span>
              <span className="metric-detail">
                Mean push-back shift: {agg.mean_pushback_shift_vs_nominal} min
              </span>
            </div>
          </section>

          <div className="split-equal">
            {/* Decomposition chart: Nominal vs Additional Uncertainty Tardiness */}
            <section className="panel">
              <div className="panel-header">
                <div>
                  <h2 className="panel-title">Top 18 aircraft by lateness risk</h2>
                  <span className="panel-meta">Nominal tardiness vs additional uncertainty-driven delay</span>
                </div>
                <div style={{ display: 'flex', gap: '12px', fontSize: '11.5px', color: 'var(--text-secondary)' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                    <span style={{ width: '10px', height: '10px', background: '#6B8CAE', borderRadius: '2px' }} />
                    Nominal
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                    <span style={{ width: '10px', height: '10px', background: 'var(--warn)', borderRadius: '2px' }} />
                    Uncertainty delta
                  </span>
                </div>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '7px' }}>
                {topRisk.map((a) => {
                  const nomPct = Math.round(((a.nominal_tardiness ?? 0) / maxMeanTard) * 100);
                  const addVal = Math.max(0, a.mean_additional_tardiness_vs_nominal ?? 0);
                  const addPct = Math.round((addVal / maxMeanTard) * 100);
                  return (
                    <div
                      key={a.ta_id}
                      style={{ display: 'grid', gridTemplateColumns: '64px 1fr 112px', alignItems: 'center', gap: '8px' }}
                    >
                      <span className="mono" style={{ fontSize: '12px' }}>
                        TA-{String(a.ta_id).padStart(2, '0')}
                      </span>
                      <div
                        style={{
                          height: '13px',
                          background: 'var(--bg-rail)',
                          borderRadius: '3px',
                          display: 'flex',
                          overflow: 'hidden',
                        }}
                      >
                        <div style={{ width: `${nomPct}%`, background: '#6B8CAE' }} />
                        <div style={{ width: `${addPct}%`, background: 'var(--warn)' }} />
                      </div>
                      <span className="mono" style={{ fontSize: '11.5px', textAlign: 'right' }}>
                        {a.prob_late !== null ? `${(a.prob_late * 100).toFixed(0)}%` : '—'} ·{' '}
                        {a.mean_tardiness?.toFixed(1) ?? '—'}m
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Full Per-Aircraft Table */}
            <section className="panel">
              <div className="panel-header">
                <h2 className="panel-title">Per-aircraft simulation metrics</h2>
                <select
                  aria-label="Sort aircraft risk table"
                  className="select select-sm"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
                >
                  <option value="prob_late">Sort by P(late)</option>
                  <option value="add_tard">Sort by additional tardiness</option>
                  <option value="ta_id">Sort by turnaround ID</option>
                </select>
              </div>
              <div className="table-wrap" style={{ maxHeight: '440px', overflowY: 'auto' }}>
                <table className="data-table compact">
                  <thead>
                    <tr>
                      <th>TA</th>
                      <th className="right">P(late)</th>
                      <th className="right">Nom</th>
                      <th className="right">Mean</th>
                      <th className="right">Add.</th>
                      <th className="right">PB shift</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedAircraft.map((a) => (
                      <tr key={a.ta_id}>
                        <td className="mono">TA-{String(a.ta_id).padStart(2, '0')}</td>
                        <td className="right mono">
                          {a.prob_late !== null ? `${(a.prob_late * 100).toFixed(1)}%` : '—'}
                        </td>
                        <td className="right mono">{a.nominal_tardiness}m</td>
                        <td className="right mono">{a.mean_tardiness?.toFixed(1) ?? '—'}m</td>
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
                            ? `${a.mean_additional_tardiness_vs_nominal >= 0 ? '+' : ''}${a.mean_additional_tardiness_vs_nominal.toFixed(1)}m`
                            : '—'}
                        </td>
                        <td className="right mono">
                          {a.mean_pushback_shift_vs_nominal !== null
                            ? `${a.mean_pushback_shift_vs_nominal >= 0 ? '+' : ''}${a.mean_pushback_shift_vs_nominal.toFixed(1)}m`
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
