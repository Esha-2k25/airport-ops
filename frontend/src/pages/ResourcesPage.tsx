import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Play, Save } from 'lucide-react';
import { api } from '../api/client';
import { useJobPoller } from '../hooks/useJobPoller';
import type {
  BottleneckPoolResult,
  JobRecord,
  JobResultsResponse,
  Scenario,
} from '../types/api';
import {
  DEFAULT_POOL_CAPACITY,
  EQUIPMENT_TYPES,
  PROVIDER_IDS,
  RESOURCE_TYPE_LABELS,
  statusTagClass,
} from '../utils/domain';

interface ResourcesPageProps {
  activeScenario: Scenario | null;
  onScenarioConfigSaved: () => Promise<void>;
  onJobUpdated: () => void;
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

export function ResourcesPage({
  activeScenario,
  onScenarioConfigSaved,
  onJobUpdated,
}: ResourcesPageProps) {
  const [profile, setProfile] = useState('default');
  const [matrix, setMatrix] = useState<Record<string, number>>(() => buildPresetMatrix('default'));
  const [targetBuffer, setTargetBuffer] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [allJobs, setAllJobs] = useState<JobRecord[]>([]);
  const [inspectJobId, setInspectJobId] = useState('');
  const [inspectedJob, setInspectedJob] = useState<JobRecord | null>(null);

  const [bnJobs, setBnJobs] = useState<JobRecord[]>([]);
  const [selectedBnJobId, setSelectedBnJobId] = useState('');
  const [bnResult, setBnResult] = useState<JobResultsResponse | null>(null);

  const loadJobs = async (scenarioId: string, preferredBnId?: string) => {
    const resp = await api.listJobs(scenarioId);
    setAllJobs(resp.jobs);
    if (resp.jobs.length > 0 && !inspectJobId) {
      setInspectJobId(resp.jobs[0].id);
    }
    const bns = resp.jobs.filter((j) => j.job_type === 'bottleneck');
    setBnJobs(bns);
    const succeededBn = bns.find((j) => j.status === 'succeeded');
    if (preferredBnId) {
      setSelectedBnJobId(preferredBnId);
    } else if (succeededBn && !bns.some((j) => j.id === selectedBnJobId)) {
      setSelectedBnJobId(succeededBn.id);
    } else if (bns.length === 0) {
      setSelectedBnJobId('');
      setBnResult(null);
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
      setProfile(activeScenario.config_json.profile);
      setMatrix(activeScenario.config_json.capacity ?? buildPresetMatrix('default'));
      setTargetBuffer(activeScenario.config_json.target_buffer ?? 0);
      setInspectJobId('');
      setInspectedJob(null);
      void loadJobs(activeScenario.id);
    }
  }, [activeScenario?.id]);

  useEffect(() => {
    if (!inspectJobId) {
      setInspectedJob(null);
      return;
    }
    let cancelled = false;
    api.getJob(inspectJobId).then((j) => {
      if (!cancelled) setInspectedJob(j);
    }).catch(() => {
      if (!cancelled) setInspectedJob(null);
    });
    return () => {
      cancelled = true;
    };
  }, [inspectJobId]);

  useEffect(() => {
    if (!selectedBnJobId) {
      setBnResult(null);
      return;
    }
    let cancelled = false;
    api.getJobResults(selectedBnJobId, false).then((r) => {
      if (!cancelled) setBnResult(r);
    }).catch(() => {
      if (!cancelled) setBnResult(null);
    });
    return () => {
      cancelled = true;
    };
  }, [selectedBnJobId]);

  if (!activeScenario) {
    return (
      <div className="empty-state">
        <strong>No scenario loaded</strong>
        <span>Import a scenario on Operations overview first.</span>
      </div>
    );
  }

  const computeOverrides = (): Record<string, number> => {
    const presetMat = buildPresetMatrix(
      (['default', 'tight', 'loose', 'shortage'].includes(profile) ? profile : 'default') as
        | 'default'
        | 'tight'
        | 'loose'
        | 'shortage'
    );
    const overrides: Record<string, number> = {};
    Object.entries(matrix).forEach(([k, v]) => {
      if (presetMat[k] !== v) {
        overrides[k] = v;
      }
    });
    return overrides;
  };

  const handleSaveConfig = async () => {
    setSaving(true);
    setSaveMsg(null);
    setError(null);
    try {
      await api.updateResourceConfig(activeScenario.id, {
        profile,
        capacity_overrides: computeOverrides(),
        target_buffer: targetBuffer,
      });
      await onScenarioConfigSaved();
      setSaveMsg('Saved scenario what-if capacity configuration (existing job snapshots remain immutable).');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save resource config');
    } finally {
      setSaving(false);
    }
  };

  const handleRunBottleneck = async () => {
    if (poller.busy) return;
    setError(null);
    await poller.submit({
      scenario_id: activeScenario.id,
      job_type: 'bottleneck',
      profile,
      capacity_overrides: computeOverrides(),
      target_buffer: targetBuffer,
    });
    onJobUpdated();
  };

  const bnMetrics = bnResult?.results?.[0]?.metrics;
  const pools: BottleneckPoolResult[] = bnMetrics?.all_pools ?? [];
  const improvedPools = pools.filter((p) => p.delta_tardiness !== null && p.delta_tardiness < 0);
  const maxImpact = Math.max(1, ...improvedPools.map((p) => Math.abs(p.delta_tardiness ?? 0)));
  const inspectedCap = inspectedJob?.input_snapshot?.capacity;

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Resources & bottleneck analysis</h1>
          <p className="page-subtitle">
            Configure provider-specific equipment capacities and evaluate one-unit pool expansions using deterministic greedy sensitivity analysis.
          </p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-sm" onClick={() => void handleSaveConfig()} disabled={saving}>
            <Save size={14} strokeWidth={1.5} />
            {saving ? 'Saving...' : 'Save config'}
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void handleRunBottleneck()} disabled={poller.busy}>
            <Play size={14} strokeWidth={1.5} />
            {poller.busy ? 'Sweeping 35 pools...' : 'Run bottleneck sweep'}
          </button>
        </div>
      </div>

      <div className="notice">
        <AlertCircle size={16} strokeWidth={1.5} />
        <span>
          Equipment capacities are configurable benchmark assumptions (default per provider: [3, 2, 2, 2, 1, 1, 2] for types 1–7), not observed airport fleet inventory. Pools are strictly provider-isolated.
        </span>
      </div>

      {(error || poller.error) && (
        <div className="notice danger" role="alert">
          <AlertCircle size={16} strokeWidth={1.5} />
          <span>{error ?? poller.error}</span>
        </div>
      )}

      {saveMsg && (
        <div className="notice ok" role="status">
          <CheckCircle2 size={16} strokeWidth={1.5} />
          <span>{saveMsg}</span>
        </div>
      )}

      <div className="split-2">
        {/* Editable Capacity Matrix */}
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2 className="panel-title">Provider × equipment capacity matrix</h2>
              <span className="panel-meta">Select a base profile or adjust individual (SP, type) pool units</span>
            </div>
            <div style={{ display: 'flex', gap: '6px' }}>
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
                  {p}
                </button>
              ))}
            </div>
          </div>

          <div className="table-wrap">
            <table className="data-table compact">
              <thead>
                <tr>
                  <th>Provider</th>
                  {EQUIPMENT_TYPES.map((rt) => (
                    <th key={rt} className="right">
                      <div>{RESOURCE_TYPE_LABELS[rt]}</div>
                      <div className="mono" style={{ fontSize: '11px' }}>T{rt}</div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {PROVIDER_IDS.map((sp) => (
                  <tr key={sp}>
                    <td className="mono" style={{ fontWeight: 500 }}>SP {sp}</td>
                    {EQUIPMENT_TYPES.map((rt) => {
                      const key = `${sp}:${rt}`;
                      return (
                        <td key={key} className="right">
                          <input
                            type="number"
                            min={0}
                            max={50}
                            aria-label={`SP ${sp} ${RESOURCE_TYPE_LABELS[rt]} capacity`}
                            className="input input-sm mono"
                            style={{ width: '50px', textAlign: 'right' }}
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
        </section>

        {/* Effective Capacity Inspector per Job */}
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2 className="panel-title">Effective capacity snapshot by job</h2>
              <span className="panel-meta">Immutable capacity configuration captured at job submission</span>
            </div>
          </div>

          <div className="field-group" style={{ marginBottom: '12px' }}>
            <label htmlFor="inspect-cap-job" className="field-label">Select job</label>
            <select
              id="inspect-cap-job"
              className="select select-sm mono"
              value={inspectJobId}
              onChange={(e) => setInspectJobId(e.target.value)}
            >
              {allJobs.length === 0 ? (
                <option value="">No jobs submitted yet</option>
              ) : (
                allJobs.map((j) => (
                  <option key={j.id} value={j.id}>
                    {j.id.slice(0, 8)} · {j.job_type} · {j.status}
                  </option>
                ))
              )}
            </select>
          </div>

          {!inspectedJob || !inspectedCap ? (
            <div className="empty-state" style={{ padding: '20px' }}>
              <span>Submit a job to inspect its frozen effective capacity configuration.</span>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div className="mono" style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
                profile={inspectedJob.input_snapshot?.profile} · target_buffer={inspectedJob.input_snapshot?.target_buffer}m · horizon={inspectedJob.input_snapshot?.horizon}m
              </div>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>SP</th>
                      {EQUIPMENT_TYPES.map((rt) => (
                        <th key={rt} className="right">T{rt}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {PROVIDER_IDS.map((sp) => (
                      <tr key={sp}>
                        <td className="mono">SP{sp}</td>
                        {EQUIPMENT_TYPES.map((rt) => (
                          <td key={rt} className="right mono">{inspectedCap[`${sp}:${rt}`] ?? '—'}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Bottleneck Sweep Results */}
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">One-unit bottleneck sensitivity sweep (all 35 pools)</h2>
            <span className="panel-meta">
              {bnMetrics
                ? `Baseline tardiness: ${bnMetrics.baseline_tardiness} min · ${bnMetrics.pools_improved} / ${bnMetrics.pools_tested} pools improved · Greedy sensitivity (not global optimality proof)`
                : 'Run bottleneck sweep above to rank every (SP, type) pool'}
            </span>
          </div>
          {bnJobs.length > 0 && (
            <select
              aria-label="Select bottleneck run"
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
            <span>No bottleneck analysis persisted yet for this scenario.</span>
          </div>
        ) : (
          <div className="split-equal">
            {/* Ranked Improvement SVG Bars */}
            <div>
              <h3 style={{ fontSize: '13px', fontWeight: 600, margin: '0 0 10px 0', color: 'var(--text-secondary)' }}>
                Ranked tardiness reduction (+1 unit)
              </h3>
              {improvedPools.length === 0 ? (
                <div className="notice">No single-unit addition reduced total tardiness under this configuration.</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {improvedPools.map((p) => {
                    const absDelta = Math.abs(p.delta_tardiness ?? 0);
                    const pct = Math.max(4, Math.round((absDelta / maxImpact) * 100));
                    return (
                      <div key={`${p.sp}-${p.resource_type}`} style={{ display: 'grid', gridTemplateColumns: '148px 1fr 78px', alignItems: 'center', gap: '10px' }}>
                        <span className="mono" style={{ fontSize: '12px' }}>
                          SP{p.sp} · {RESOURCE_TYPE_LABELS[p.resource_type]}
                        </span>
                        <div style={{ height: '14px', background: 'var(--bg-rail)', borderRadius: '3px', overflow: 'hidden' }}>
                          <div
                            style={{
                              width: `${pct}%`,
                              height: '100%',
                              background: 'var(--accent)',
                            }}
                          />
                        </div>
                        <span className="mono" style={{ fontSize: '12px', textAlign: 'right', color: 'var(--ok)' }}>
                          {p.delta_tardiness} min
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Complete 35-pool table including zero-improvement pools */}
            <div className="table-wrap" style={{ maxHeight: '420px', overflowY: 'auto' }}>
              <table className="data-table compact">
                <thead>
                  <tr>
                    <th>Pool</th>
                    <th className="right">Cap+1</th>
                    <th className="right">New tard</th>
                    <th className="right">Δ tard</th>
                    <th className="right">Δ extra</th>
                    <th className="right">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {pools.map((p) => (
                    <tr key={`${p.sp}-${p.resource_type}`}>
                      <td className="mono">
                        SP{p.sp} · {RESOURCE_TYPE_LABELS[p.resource_type]}
                      </td>
                      <td className="right mono">{p.augmented_cap}</td>
                      <td className="right mono">{p.new_total_tardiness ?? '—'}</td>
                      <td
                        className="right mono"
                        style={{
                          color:
                            p.delta_tardiness !== null && p.delta_tardiness < 0
                              ? 'var(--ok)'
                              : 'var(--text-muted)',
                        }}
                      >
                        {p.delta_tardiness === 0 ? '0 (no change)' : p.delta_tardiness ?? '—'}
                      </td>
                      <td className="right mono">{p.delta_extra_sched ?? '—'}</td>
                      <td className="right">
                        <span className={`status-tag ${statusTagClass(p.checker_passed)}`}>
                          {p.checker_passed ? 'PASS' : 'FAIL'}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>
    </>
  );
}
