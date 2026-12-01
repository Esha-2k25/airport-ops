import { useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import { ApronIllustration } from '../components/ApronIllustration';
import { SingleAircraftTimeline } from '../components/SingleAircraftTimeline';
import type {
  JobRecord,
  PerPushbackKPI,
  Scenario,
  TaskInterval,
  TaskRow,
  TurnaroundRow,
} from '../types/api';
import { aircraftStandLabel, formatUserError } from '../utils/plainText';

interface AircraftPageProps {
  activeScenario: Scenario | null;
  jobs: JobRecord[];
}

export function AircraftPage({ activeScenario, jobs }: AircraftPageProps) {
  const [turnarounds, setTurnarounds] = useState<TurnaroundRow[]>([]);
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [intervalsByTa, setIntervalsByTa] = useState<Map<number, TaskInterval[]>>(new Map());
  const [pbByTa, setPbByTa] = useState<Map<number, PerPushbackKPI>>(new Map());
  const [search, setSearch] = useState('');
  const [selectedTaId, setSelectedTaId] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const latestSchedId = useMemo(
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
    setErrorMsg(null);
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
        if (!cancelled) setErrorMsg(err instanceof Error ? err.message : 'Unable to load aircraft');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeScenario?.id]);

  useEffect(() => {
    if (!latestSchedId) {
      setIntervalsByTa(new Map());
      setPbByTa(new Map());
      return;
    }
    let cancelled = false;
    api
      .getJobResults(latestSchedId, true)
      .then((res) => {
        if (cancelled) return;
        const r0 = res.results?.[0];
        const map = new Map<number, TaskInterval[]>();
        (r0?.intervals ?? []).forEach((iv) => {
          const list = map.get(iv.turnaround_id) ?? [];
          list.push(iv);
          map.set(iv.turnaround_id, list);
        });
        const pbMap = new Map<number, PerPushbackKPI>();
        ((r0?.metrics?.kpis?.per_pushback ?? []) as PerPushbackKPI[]).forEach((p) => pbMap.set(p.ta_id, p));
        setIntervalsByTa(map);
        setPbByTa(pbMap);
      })
      .catch(() => {
        if (!cancelled) {
          setIntervalsByTa(new Map());
          setPbByTa(new Map());
        }
      });
    return () => {
      cancelled = true;
    };
  }, [latestSchedId]);

  const filteredTurnarounds = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return turnarounds;
    return turnarounds.filter((t) => {
      const lbl = aircraftStandLabel(t.turnaround_id, t.stand_id).toLowerCase();
      return lbl.includes(q) || String(t.turnaround_id) === q || String(t.stand_id) === q;
    });
  }, [turnarounds, search]);

  const tasksByTa = useMemo(() => {
    const map = new Map<number, TaskRow[]>();
    tasks.forEach((t) => {
      const list = map.get(t.turnaround_id) ?? [];
      list.push(t);
      map.set(t.turnaround_id, list);
    });
    return map;
  }, [tasks]);

  const selectedTa = turnarounds.find((t) => t.turnaround_id === selectedTaId) ?? null;
  const selectedPb = selectedTa ? pbByTa.get(selectedTa.turnaround_id) : undefined;
  const selectedIntervals: TaskInterval[] = useMemo(() => {
    if (!selectedTa) return [];
    const scheduled = intervalsByTa.get(selectedTa.turnaround_id);
    if (scheduled && scheduled.length > 0) return scheduled;
    // Fallback before plan runs: earliest feasible start per task
    let cursor = selectedTa.sibt;
    return (tasksByTa.get(selectedTa.turnaround_id) ?? []).map((t) => {
      const s = t.is_pushback ? selectedTa.cp_pushback_start : Math.max(t.sibt, cursor);
      const e = s + t.duration;
      if (!t.is_pushback) cursor = e;
      return {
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
      };
    });
  }, [selectedTa, intervalsByTa, tasksByTa]);

  const formattedError = errorMsg ? formatUserError(errorMsg) : null;

  return (
    <>
      <header className="page-head">
        <div>
          <h1 className="page-headline">Aircraft</h1>
          <p className="page-subtitle">
            Choose an aircraft on the left to view its parking stand, departure times, and servicing steps.
          </p>
        </div>
      </header>

      {formattedError && (
        <div className="error-card" role="alert">
          <strong>What happened: {formattedError.whatHappened}</strong>
          <span>Why: {formattedError.why}</span>
          <span>What to do: {formattedError.whatToDo}</span>
        </div>
      )}

      <div className="split-aircraft">
        {/* Searchable List */}
        <div>
          <div style={{ marginBottom: '12px' }}>
            <label htmlFor="ac-search" className="field-label" style={{ display: 'block', marginBottom: '6px' }}>
              Find aircraft or stand
            </label>
            <input
              id="ac-search"
              type="search"
              className="input"
              style={{ width: '100%' }}
              placeholder="e.g. Aircraft 01 or Stand 5"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <div
            style={{
              maxHeight: '520px',
              overflowY: 'auto',
              borderTop: '1px solid var(--border-divider)',
            }}
          >
            {loading ? (
              <p style={{ color: 'var(--text-secondary)' }}>Loading aircraft...</p>
            ) : filteredTurnarounds.length === 0 ? (
              <p style={{ color: 'var(--text-secondary)' }}>No aircraft match your search.</p>
            ) : (
              filteredTurnarounds.map((t) => {
                const pb = pbByTa.get(t.turnaround_id);
                const isSelected = selectedTaId === t.turnaround_id;
                return (
                  <button
                    key={t.turnaround_id}
                    type="button"
                    className={`list-row-btn ${isSelected ? 'active' : ''}`}
                    onClick={() => setSelectedTaId(t.turnaround_id)}
                  >
                    <span style={{ fontWeight: isSelected ? 600 : 500 }}>
                      {aircraftStandLabel(t.turnaround_id, t.stand_id)}
                    </span>
                    <span className="time-col" style={{ fontSize: '14px', color: 'var(--text-secondary)' }}>
                      {pb
                        ? pb.orig_tardiness > 0
                          ? `+${pb.orig_tardiness}m`
                          : 'On time'
                        : `${t.original_sobt}m`}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Selected Aircraft Detail + Simple Timeline + Small Illustration */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          {!selectedTa ? (
            <p style={{ color: 'var(--text-secondary)' }}>Select an aircraft from the list.</p>
          ) : (
            <>
              <div style={{ borderBottom: '1px solid var(--border-divider)', paddingBottom: '16px' }}>
                <h2 className="section-title">
                  {aircraftStandLabel(selectedTa.turnaround_id, selectedTa.stand_id)}
                </h2>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '28px', marginTop: '10px', fontSize: '16px' }}>
                  <span>
                    Target departure:{' '}
                    <strong className="time-col">{selectedTa.original_sobt} min</strong>
                  </span>
                  <span>
                    {selectedPb ? 'Planned departure' : 'Earliest possible departure'}:{' '}
                    <strong className="time-col">
                      {selectedPb ? `${selectedPb.P} min` : `${selectedTa.cp_pushback_start} min`}
                    </strong>
                  </span>
                  {selectedPb && (
                    <span
                      style={{
                        fontWeight: 600,
                        color: selectedPb.orig_tardiness > 0 ? 'var(--warn-text)' : 'var(--success)',
                      }}
                    >
                      {selectedPb.orig_tardiness > 0
                        ? `Late by ${selectedPb.orig_tardiness} min`
                        : 'Meets target departure'}
                    </span>
                  )}
                </div>
              </div>

              <SingleAircraftTimeline tasks={selectedIntervals} pushback={selectedPb} />

              <ApronIllustration />
            </>
          )}
        </div>
      </div>
    </>
  );
}
