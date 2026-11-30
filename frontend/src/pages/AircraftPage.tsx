import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Search } from 'lucide-react';
import { api } from '../api/client';
import { ApronIllustration } from '../components/ApronIllustration';
import type {
  JobRecord,
  PerPushbackKPI,
  Scenario,
  TaskInterval,
  TaskRow,
  TurnaroundRow,
} from '../types/api';
import { aircraftLabel, RESOURCE_TYPE_LABELS } from '../utils/domain';

interface AircraftPageProps {
  activeScenario: Scenario | null;
  jobs: JobRecord[];
}

export function AircraftPage({ activeScenario, jobs }: AircraftPageProps) {
  const [turnarounds, setTurnarounds] = useState<TurnaroundRow[]>([]);
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [intervalsByTask, setIntervalsByTask] = useState<Map<number, TaskInterval>>(new Map());
  const [pushbackByTa, setPushbackByTa] = useState<Map<number, PerPushbackKPI>>(new Map());
  const [search, setSearch] = useState('');
  const [selectedTaId, setSelectedTaId] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const latestSucceededSchedId = useMemo(
    () => jobs.find((j) => j.job_type === 'schedule' && j.status === 'succeeded')?.id ?? '',
    [jobs]
  );

  useEffect(() => {
    if (!activeScenario) {
      setTurnarounds([]);
      setTasks([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.all([api.getTurnarounds(activeScenario.id), api.getTasks(activeScenario.id)])
      .then(([taResp, taskResp]) => {
        if (cancelled) return;
        setTurnarounds(taResp.turnarounds);
        setTasks(taskResp.tasks);
        if (taResp.turnarounds.length > 0 && !taResp.turnarounds.some((t) => t.turnaround_id === selectedTaId)) {
          setSelectedTaId(taResp.turnarounds[0].turnaround_id);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Unable to load aircraft data');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeScenario?.id]);

  useEffect(() => {
    if (!latestSucceededSchedId) {
      setIntervalsByTask(new Map());
      setPushbackByTa(new Map());
      return;
    }
    let cancelled = false;
    api
      .getJobResults(latestSucceededSchedId, true)
      .then((res) => {
        if (cancelled) return;
        const r0 = res.results?.[0];
        const ivMap = new Map<number, TaskInterval>();
        (r0?.intervals ?? []).forEach((iv) => ivMap.set(iv.task_id, iv));
        const pbMap = new Map<number, PerPushbackKPI>();
        ((r0?.metrics?.kpis?.per_pushback ?? []) as PerPushbackKPI[]).forEach((p) => pbMap.set(p.ta_id, p));
        setIntervalsByTask(ivMap);
        setPushbackByTa(pbMap);
      })
      .catch(() => {
        if (!cancelled) {
          setIntervalsByTask(new Map());
          setPushbackByTa(new Map());
        }
      });
    return () => {
      cancelled = true;
    };
  }, [latestSucceededSchedId]);

  const tasksByTa = useMemo(() => {
    const map = new Map<number, TaskRow[]>();
    tasks.forEach((t) => {
      const list = map.get(t.turnaround_id) ?? [];
      list.push(t);
      map.set(t.turnaround_id, list);
    });
    map.forEach((list) => list.sort((a, b) => a.op_id - b.op_id));
    return map;
  }, [tasks]);

  const filteredTurnarounds = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return turnarounds;
    return turnarounds.filter((t) => {
      const label = aircraftLabel(t.turnaround_id).toLowerCase();
      return (
        label.includes(q) ||
        String(t.turnaround_id) === q ||
        `stand ${t.stand_id}`.includes(q) ||
        String(t.stand_id) === q
      );
    });
  }, [turnarounds, search]);

  const selectedTa = turnarounds.find((t) => t.turnaround_id === selectedTaId) ?? filteredTurnarounds[0] ?? null;
  const selectedTasks = selectedTa ? tasksByTa.get(selectedTa.turnaround_id) ?? [] : [];
  const selectedPb = selectedTa ? pushbackByTa.get(selectedTa.turnaround_id) : undefined;

  // Build predecessor lookup per task within selected aircraft
  const predecessorsByTask = useMemo(() => {
    const preds = new Map<number, string[]>();
    const nameMap = new Map<number, string>();
    selectedTasks.forEach((t) => nameMap.set(t.op_id, t.operation_name));
    selectedTasks.forEach((t) => {
      t.successors.forEach((succId) => {
        const list = preds.get(succId) ?? [];
        list.push(nameMap.get(t.op_id) ?? `Task ${t.op_id}`);
        preds.set(succId, list);
      });
    });
    return preds;
  }, [selectedTasks]);

  if (!activeScenario) {
    return (
      <div className="empty-state">
        <strong>Loading aircraft data...</strong>
      </div>
    );
  }

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Aircraft &amp; Ground Services</h1>
          <p className="page-subtitle">
            Browse every arriving aircraft, its assigned parking stand, departure target, and required servicing steps before push-back.
          </p>
        </div>
      </div>

      {error && (
        <div className="notice danger" role="alert">
          <AlertCircle size={16} strokeWidth={1.5} />
          <span>{error}</span>
        </div>
      )}

      <ApronIllustration />

      <div className="split-equal">
        {/* Searchable Aircraft Table */}
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2 className="panel-title">Arriving aircraft ({filteredTurnarounds.length})</h2>
              <span className="panel-meta">Click any row to inspect its ground services and dependencies</span>
            </div>
            <div style={{ position: 'relative' }}>
              <Search
                size={14}
                strokeWidth={1.5}
                style={{ position: 'absolute', left: '10px', top: '9px', color: 'var(--text-muted)' }}
                aria-hidden="true"
              />
              <input
                type="search"
                aria-label="Search aircraft or stand"
                placeholder="Search aircraft or stand"
                className="input input-sm"
                style={{ paddingLeft: '30px', width: '200px' }}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          </div>

          {loading ? (
            <div style={{ padding: '20px', color: 'var(--text-secondary)' }}>Loading aircraft records...</div>
          ) : filteredTurnarounds.length === 0 ? (
            <div className="empty-state" style={{ padding: '24px' }}>
              <span>No aircraft match &ldquo;{search}&rdquo;.</span>
            </div>
          ) : (
            <div className="table-wrap" style={{ maxHeight: '520px', overflowY: 'auto' }}>
              <table className="data-table compact">
                <thead>
                  <tr>
                    <th>Aircraft</th>
                    <th className="right">Stand</th>
                    <th className="right">Earliest</th>
                    <th className="right">Target</th>
                    <th className="right">Tasks</th>
                    <th className="right">Planned</th>
                    <th className="right">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredTurnarounds.map((ta) => {
                    const count = (tasksByTa.get(ta.turnaround_id) ?? []).length;
                    const pb = pushbackByTa.get(ta.turnaround_id);
                    const isSelected = selectedTa?.turnaround_id === ta.turnaround_id;
                    return (
                      <tr
                        key={ta.turnaround_id}
                        className={isSelected ? 'selected' : ''}
                        style={{ cursor: 'pointer' }}
                        onClick={() => setSelectedTaId(ta.turnaround_id)}
                      >
                        <td style={{ fontWeight: 600 }}>{aircraftLabel(ta.turnaround_id)}</td>
                        <td className="right mono">Stand {ta.stand_id}</td>
                        <td className="right mono">{ta.sibt} min</td>
                        <td className="right mono">{ta.original_sobt} min</td>
                        <td className="right mono">{count}</td>
                        <td className="right mono">{pb ? `${pb.P} min` : '—'}</td>
                        <td className="right">
                          {pb ? (
                            <span className={`status-tag ${pb.orig_tardiness > 0 ? 'warn' : 'ok'}`}>
                              {pb.orig_tardiness > 0 ? `+${pb.orig_tardiness} min` : 'On time'}
                            </span>
                          ) : (
                            <span className="panel-meta">Not run</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Selected Aircraft Ground Services */}
        <section className="panel">
          {!selectedTa ? (
            <div className="empty-state">
              <span>Select an aircraft on the left to inspect its servicing requirements.</span>
            </div>
          ) : (
            <>
              <div className="panel-header">
                <div>
                  <h2 className="panel-title">{aircraftLabel(selectedTa.turnaround_id)}</h2>
                  <span className="panel-meta">
                    Stand {selectedTa.stand_id} · Benchmark turnaround #{selectedTa.turnaround_id} · Push-back op #{selectedTa.pushback_op_id}
                  </span>
                </div>
                {selectedPb ? (
                  <span className={`status-tag ${selectedPb.orig_tardiness > 0 ? 'warn' : 'ok'}`}>
                    {selectedPb.orig_tardiness > 0
                      ? `Delayed +${selectedPb.orig_tardiness} min`
                      : 'Meets departure target'}
                  </span>
                ) : (
                  <span className="status-tag">
                    Min time needed: {selectedTa.cp_pushback_start} min
                  </span>
                )}
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                  gap: '8px',
                  marginBottom: '12px',
                  padding: '10px 12px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--bg-subtle)',
                  fontSize: '12.5px',
                }}
              >
                <div>
                  <span style={{ color: 'var(--text-muted)', display: 'block' }}>Arrival window</span>
                  <strong className="mono">{selectedTa.sibt} min</strong>
                </div>
                <div>
                  <span style={{ color: 'var(--text-muted)', display: 'block' }}>Target push-back</span>
                  <strong className="mono">{selectedTa.original_sobt} min</strong>
                </div>
                <div>
                  <span style={{ color: 'var(--text-muted)', display: 'block' }}>
                    {selectedPb ? 'Scheduled push-back' : 'Theoretical earliest'}
                  </span>
                  <strong className="mono">
                    {selectedPb ? `${selectedPb.P} min` : `${selectedTa.cp_pushback_start} min`}
                  </strong>
                </div>
              </div>

              <div className="table-wrap" style={{ maxHeight: '420px', overflowY: 'auto', overflowX: 'auto' }}>
                <table className="data-table compact">
                  <thead>
                    <tr>
                      <th>Ground service</th>
                      <th className="right">Duration</th>
                      <th>Provider</th>
                      <th>Equipment</th>
                      <th>Preceded by</th>
                      <th className="right">Scheduled</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedTasks.map((t) => {
                      const preds = predecessorsByTask.get(t.op_id) ?? [];
                      const iv = intervalsByTask.get(t.op_id);
                      const eqLabel =
                        t.resource_type === 0 || t.required_units === 0
                          ? 'None'
                          : `${t.required_units} × ${RESOURCE_TYPE_LABELS[t.resource_type]}`;
                      return (
                        <tr key={t.op_id}>
                          <td style={{ fontWeight: t.is_pushback ? 600 : 500 }}>{t.operation_name}</td>
                          <td className="right mono">{t.duration} min</td>
                          <td className="mono">P{t.sp}</td>
                          <td style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>{eqLabel}</td>
                          <td style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
                            {preds.length > 0 ? preds.join(', ') : 'Arrival'}
                          </td>
                          <td className="right mono">
                            {iv ? `${iv.start}–${iv.finish}m` : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      </div>
    </>
  );
}
