import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, Play } from 'lucide-react';
import { api } from '../api/client';
import type {
  BottleneckPoolResult,
  JobRecord,
  JobResultsResponse,
  Scenario,
} from '../types/api';
import {
  DEFAULT_POOL_CAPACITY,
  EQUIPMENT_TYPES,
  PROFILE_LABELS,
  PROVIDER_IDS,
  RESOURCE_TYPE_LABELS,
  SHORT_RESOURCE_LABELS,
  statusTagClass,
} from '../utils/domain';

interface EquipmentPageProps {
  activeScenario: Scenario | null;
  jobs: JobRecord[];
  onSubmitJob: (payload: Record<string, unknown>) => Promise<string | null>;
}

function buildPresetMatrix(preset: 'default' | 'tight' | 'loose' | 'shortage'): Record<string, number> {
  const mat: Record<string, number> = {};
  PROVIDER_IDS.forEach((sp) => {
    EQUIPMENT_TYPES.forEach((rt) => {
      const base = DEFAULT_POOL_CAPACITY[rt];
      let val = base;
      if (preset === 'tight') val = Math.max(1, base - 1);
      if (preset === 'loose') val = base + 1;
      if (preset === 'shortage' && sp === 2 && rt === 4) val = 1;
      mat[`${sp}:${rt}`] = val;
    });
  });
  return mat;
}

export function EquipmentPage({ activeScenario, jobs, onSubmitJob }: EquipmentPageProps) {
  const bnJobs = useMemo(() => jobs.filter((j) => j.job_type === 'bottleneck'), [jobs]);
  const activeRunningJob = bnJobs.find((j) => j.status === 'queued' || j.status === 'running') ?? null;

  const [selectedBnJobId, setSelectedBnJobId] = useState('');
  const [bnResult, setBnResult] = useState<JobResultsResponse | null>(null);
  const [bnJobSnapshot, setBnJobSnapshot] = useState<JobRecord | null>(null);

  const [profile, setProfile] = useState<'default' | 'tight' | 'loose' | 'shortage'>('default');
  const [matrix, setMatrix] = useState<Record<string, number>>(() => buildPresetMatrix('default'));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const succeeded = bnJobs.filter((j) => j.status === 'succeeded');
    if (succeeded.length === 0) {
      if (bnJobs.length === 0) {
        setSelectedBnJobId('');
        setBnResult(null);
      } else if (!bnJobs.some((j) => j.id === selectedBnJobId)) {
        setSelectedBnJobId(bnJobs[0].id);
      }
      return;
    }
    const current = bnJobs.find((j) => j.id === selectedBnJobId);
    if (!current || current.status !== 'succeeded') {
      setSelectedBnJobId(succeeded[0].id);
    }
  }, [bnJobs, selectedBnJobId]);

  useEffect(() => {
    if (activeScenario) {
      setProfile('default');
      setMatrix(buildPresetMatrix('default'));
    }
  }, [activeScenario?.id]);

  const selectedStatus = bnJobs.find((j) => j.id === selectedBnJobId)?.status;
  useEffect(() => {
    if (!selectedBnJobId || selectedStatus === 'queued' || selectedStatus === 'running') {
      return;
    }
    let cancelled = false;
    Promise.all([api.getJobResults(selectedBnJobId, false), api.getJob(selectedBnJobId)])
      .then(([res, jobInfo]) => {
        if (!cancelled) {
          setBnResult(res);
          setBnJobSnapshot(jobInfo);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBnResult(null);
          setBnJobSnapshot(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedBnJobId, selectedStatus]);

  if (!activeScenario) {
    return (
      <div className="empty-state">
        <strong>Loading equipment data...</strong>
      </div>
    );
  }

  const computeOverrides = (): Record<string, number> => {
    const presetMat = buildPresetMatrix(profile);
    const overrides: Record<string, number> = {};
    Object.entries(matrix).forEach(([k, v]) => {
      if (presetMat[k] !== v) overrides[k] = v;
    });
    return overrides;
  };

  const runBottleneck = async (useDefaults: boolean) => {
    if (submitting || activeRunningJob) return;
    setSubmitting(true);
    setError(null);
    try {
      const id = await onSubmitJob({
        scenario_id: activeScenario.id,
        job_type: 'bottleneck',
        profile: useDefaults ? 'default' : profile,
        capacity_overrides: useDefaults ? {} : computeOverrides(),
        target_buffer: 0,
      });
      if (id) setSelectedBnJobId(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start equipment shortage analysis');
    } finally {
      setSubmitting(false);
    }
  };

  const bnMetrics = bnResult?.results?.[0]?.metrics;
  const pools: BottleneckPoolResult[] = bnMetrics?.all_pools ?? [];
  const improvedPools = pools.filter((p) => p.delta_tardiness !== null && p.delta_tardiness < 0);
  const maxImpact = Math.max(1, ...improvedPools.map((p) => Math.abs(p.delta_tardiness ?? 0)));
  const usedProfileKey = bnJobSnapshot?.input_snapshot?.profile ?? bnMetrics?.profile ?? 'default';
  const usedCapacity = bnJobSnapshot?.input_snapshot?.capacity;

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Equipment Management</h1>
          <p className="page-subtitle">
            Discover which ground-handling vehicles or crews cause departure bottlenecks and view how adding one unit changes combined airport delay.
          </p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={submitting || Boolean(activeRunningJob)}
            onClick={() => void runBottleneck(true)}
          >
            <Play size={15} strokeWidth={1.5} />
            {activeRunningJob
              ? 'Checking all 35 pools...'
              : submitting
                ? 'Starting...'
                : 'Check Equipment Shortages'}
          </button>
        </div>
      </div>

      <div className="notice info">
        <Info size={16} strokeWidth={1.5} style={{ flexShrink: 0, marginTop: '2px' }} />
        <span>
          <strong>Configurable benchmark assumptions:</strong> Vehicle and crew counts shown here are adjustable benchmark test assumptions (normal baseline: 3 baggage loaders, 2 cleaning crews, 2 catering trucks, 2 fuel vehicles, 1 water truck, 1 toilet truck, 2 push-back tractors per provider), not observed airport inventory. Service providers cannot share equipment across companies.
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
          <span>Evaluating +1 equipment unit across all 35 provider/equipment pools. Results will appear automatically.</span>
        </div>
      )}

      {/* Ranked Equipment Recommendations */}
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Top equipment recommendations</h2>
            <span className="panel-meta">
              {bnMetrics
                ? `Baseline combined delay: ${bnMetrics.baseline_tardiness} min · Configuration used: ${PROFILE_LABELS[usedProfileKey] ?? usedProfileKey} · ${bnMetrics.pools_improved} of ${bnMetrics.pools_tested} pools reduce delay`
                : 'Click "Check Equipment Shortages" above to test every provider and vehicle pool'}
            </span>
          </div>
          {bnJobs.length > 1 && (
            <select
              aria-label="Select equipment analysis run"
              className="select select-sm mono"
              value={selectedBnJobId}
              onChange={(e) => setSelectedBnJobId(e.target.value)}
            >
              {bnJobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.id.slice(0, 8)} · {j.status} · {new Date(j.created_at).toLocaleTimeString()}
                </option>
              ))}
            </select>
          )}
        </div>

        {pools.length === 0 ? (
          <div className="empty-state">
            <strong>No equipment shortage analysis run yet</strong>
            <span>Run &ldquo;Check Equipment Shortages&rdquo; to rank which vehicle additions reduce departure delays most.</span>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            {improvedPools.length === 0 ? (
              <div className="notice">
                No single-unit addition reduced combined departure delay under this equipment configuration.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {improvedPools.slice(0, 8).map((p, idx) => {
                  const absDelta = Math.abs(p.delta_tardiness ?? 0);
                  const pct = Math.max(6, Math.round((absDelta / maxImpact) * 100));
                  return (
                    <div
                      key={`${p.sp}-${p.resource_type}`}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'minmax(220px, 280px) 1fr 120px',
                        alignItems: 'center',
                        gap: '12px',
                      }}
                    >
                      <div style={{ fontSize: '13px' }}>
                        <strong>#{idx + 1}</strong> · Provider {p.sp} — {RESOURCE_TYPE_LABELS[p.resource_type]}
                      </div>
                      <div style={{ height: '14px', background: 'var(--bg-subtle)', borderRadius: '4px', overflow: 'hidden' }}>
                        <div style={{ width: `${pct}%`, height: '100%', background: 'var(--ok)' }} />
                      </div>
                      <div className="mono" style={{ textAlign: 'right', fontSize: '12.5px', color: 'var(--ok)', fontWeight: 600 }}>
                        Saves {absDelta} min
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Complete 35-pool table including no-improvement pools */}
            <div>
              <h3 style={{ fontSize: '13.5px', fontWeight: 600, margin: '8px 0 8px 0', color: 'var(--text-secondary)' }}>
                Complete 35-pool analysis (including pools with no delay reduction)
              </h3>
              <div className="table-wrap" style={{ maxHeight: '380px', overflowY: 'auto' }}>
                <table className="data-table compact">
                  <thead>
                    <tr>
                      <th>Service provider</th>
                      <th>Equipment type</th>
                      <th className="right">Tested units</th>
                      <th className="right">Resulting delay</th>
                      <th className="right">Delay change</th>
                      <th className="right">Validation</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pools.map((p) => (
                      <tr key={`${p.sp}-${p.resource_type}`}>
                        <td>Provider {p.sp}</td>
                        <td>{RESOURCE_TYPE_LABELS[p.resource_type]}</td>
                        <td className="right mono">{p.augmented_cap}</td>
                        <td className="right mono">
                          {p.new_total_tardiness !== null ? `${p.new_total_tardiness} min` : '—'}
                        </td>
                        <td
                          className="right mono"
                          style={{
                            color:
                              p.delta_tardiness !== null && p.delta_tardiness < 0
                                ? 'var(--ok)'
                                : 'var(--text-muted)',
                            fontWeight: p.delta_tardiness !== null && p.delta_tardiness < 0 ? 600 : 400,
                          }}
                        >
                          {p.delta_tardiness === 0
                            ? '0 min (no improvement)'
                            : p.delta_tardiness !== null
                              ? `${p.delta_tardiness} min`
                              : '—'}
                        </td>
                        <td className="right">
                          <span className={`status-tag ${statusTagClass(p.checker_passed)}`}>
                            {p.checker_passed ? 'Valid' : 'Failed'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Editable Inventory & Profiles + Effective Run Configuration */}
      <details className="disclosure">
        <summary>
          <span>Configure equipment inventory &amp; inspect active assumptions</span>
          <span className="panel-meta">{PROFILE_LABELS[profile]}</span>
        </summary>
        <div className="disclosure-body" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '10px', alignItems: 'center' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
              {(['default', 'tight', 'loose', 'shortage'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  className={`btn btn-sm ${profile === p ? 'btn-primary' : ''}`}
                  onClick={() => {
                    setProfile(p);
                    setMatrix(buildPresetMatrix(p));
                  }}
                >
                  {PROFILE_LABELS[p]}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="btn btn-sm"
              disabled={submitting || Boolean(activeRunningJob)}
              onClick={() => void runBottleneck(false)}
            >
              Run bottleneck sweep with custom matrix
            </button>
          </div>

          <div className="table-wrap">
            <table className="data-table compact">
              <thead>
                <tr>
                  <th>Service provider</th>
                  {EQUIPMENT_TYPES.map((rt) => (
                    <th key={rt} className="right">
                      {SHORT_RESOURCE_LABELS[rt]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {PROVIDER_IDS.map((sp) => (
                  <tr key={sp}>
                    <td style={{ fontWeight: 500 }}>Provider {sp}</td>
                    {EQUIPMENT_TYPES.map((rt) => {
                      const key = `${sp}:${rt}`;
                      return (
                        <td key={key} className="right">
                          <input
                            type="number"
                            min={0}
                            max={50}
                            aria-label={`Provider ${sp} ${RESOURCE_TYPE_LABELS[rt]} units`}
                            className="input input-sm mono"
                            style={{ width: '58px', textAlign: 'right' }}
                            value={matrix[key] ?? DEFAULT_POOL_CAPACITY[rt]}
                            onChange={(e) => {
                              const next = Math.max(0, Number(e.target.value) || 0);
                              setMatrix((prev) => ({ ...prev, [key]: next }));
                            }}
                          />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {usedCapacity && (
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '8px', fontSize: '13px', fontWeight: 600 }}>
                <CheckCircle2 size={14} strokeWidth={1.5} style={{ color: 'var(--ok)' }} />
                Effective inventory used in displayed analysis ({PROFILE_LABELS[usedProfileKey] ?? usedProfileKey})
              </div>
              <div className="table-wrap">
                <table className="data-table compact">
                  <thead>
                    <tr>
                      <th>Provider</th>
                      {EQUIPMENT_TYPES.map((rt) => (
                        <th key={rt} className="right">{SHORT_RESOURCE_LABELS[rt]}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {PROVIDER_IDS.map((sp) => (
                      <tr key={sp}>
                        <td>Provider {sp}</td>
                        {EQUIPMENT_TYPES.map((rt) => (
                          <td key={rt} className="right mono">{usedCapacity[`${sp}:${rt}`] ?? '—'}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </details>
    </>
  );
}
