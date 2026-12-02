import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Clock,
  CloudFog,
  FastForward,
  Pause,
  Play,
  RotateCcw,
  Search,
  Users,
} from 'lucide-react';
import { api } from '../api/client';
import type {
  JobRecord,
  JobResultsResponse,
  Scenario,
  SectionId,
  SimulationSession,
  StandRow,
  TaskInterval,
  TurnaroundRow,
  WeatherSimulationResult,
} from '../types/api';
import {
  aircraftLabel,
  aircraftStandLabel,
  formatTeamLabel,
  formatTimeOfDay,
  friendlyTaskName,
  resourceTypeName,
} from '../utils/plainText';
import { formatDuration, formatSignedDuration } from '../utils/timeFormat';

interface OperationsCentrePageProps {
  activeScenario: Scenario | null;
  jobs: JobRecord[];
  session: SimulationSession | null;
  onRefreshFeed: () => Promise<void>;
  onRefreshSession: () => Promise<void>;
  onNavigate: (sec: SectionId, params?: Record<string, string>) => void;
}

type AircraftPhase = 'upcoming' | 'waiting_stand' | 'servicing' | 'held' | 'departed';

interface AircraftLiveState {
  ta: TurnaroundRow;
  standSlot: number;
  isOverflow: boolean;
  isSynthetic: boolean;
  phase: AircraftPhase;
  arrivalMin: number;
  admissionMin: number;
  pushbackStartMin: number;
  pushbackFinishMin: number;
  targetMin: number;
  activeTasks: TaskInterval[];
  completedTasks: number;
  totalTasks: number;
  lateMin: number;
}

const PHASE_LABEL: Record<AircraftPhase, string> = {
  upcoming: 'Scheduled arrival',
  waiting_stand: 'Waiting for stand',
  servicing: 'Servicing at stand',
  held: 'Held for departure',
  departed: 'Departed',
};

const PHASE_BADGE: Record<AircraftPhase, string> = {
  upcoming: 'badge',
  waiting_stand: 'badge badge-warn',
  servicing: 'badge badge-ok',
  held: 'badge badge-crit',
  departed: 'badge badge-sand',
};

export function OperationsCentrePage({
  activeScenario,
  jobs,
  session,
  onRefreshFeed,
  onRefreshSession,
  onNavigate,
}: OperationsCentrePageProps) {
  const [turnarounds, setTurnarounds] = useState<TurnaroundRow[]>([]);
  const [stands, setStands] = useState<StandRow[]>([]);
  const [jobResult, setJobResult] = useState<JobResultsResponse | null>(null);
  const [weatherSim, setWeatherSim] = useState<WeatherSimulationResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [controlBusy, setControlBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Smooth client display clock synced to session
  const [displaySimTime, setDisplaySimTime] = useState<number>(session?.sim_time_now ?? 0);
  const syncWallRef = useRef<number>(Date.now());
  const syncSimRef = useRef<number>(session?.sim_time_now ?? 0);

  // Selection & filters
  const [selectedStand, setSelectedStand] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  const [phaseFilter, setPhaseFilter] = useState<'all' | AircraftPhase>('all');
  const [teamView, setTeamView] = useState<'category' | 'pools'>('category');

  const schedJobs = useMemo(
    () => jobs.filter((j) => j.job_type === 'schedule' && j.status === 'succeeded'),
    [jobs]
  );

  // Target job: applied job if set and exists, otherwise latest succeeded schedule job
  const effectiveJobId = useMemo(() => {
    if (session?.applied_job_id) return session.applied_job_id;
    return schedJobs[0]?.id ?? '';
  }, [session?.applied_job_id, schedJobs]);

  // Keep client clock synced with server session updates
  useEffect(() => {
    const serverTime = Number(session?.sim_time_now ?? 0);
    syncSimRef.current = serverTime;
    syncWallRef.current = Date.now();
    setDisplaySimTime(serverTime);
  }, [session?.sim_time_now, session?.clock_state, session?.clock_rate, session?.revision]);

  // Determine simulation horizon
  const horizonMax = useMemo(() => {
    const intervals = weatherSim?.intervals?.length
      ? weatherSim.intervals
      : jobResult?.results?.[0]?.metrics?.candidates?.[
          session?.applied_method || jobResult?.results?.[0]?.selected_algorithm || 'cpsat'
        ]?.intervals ||
        jobResult?.results?.[0]?.intervals ||
        [];
    const maxIv = intervals.reduce((m: number, iv: TaskInterval) => Math.max(m, iv.finish), 0);
    const maxT = turnarounds.reduce((m, t) => Math.max(m, t.sobt + 60), 0);
    return Math.max(360, maxIv + 30, maxT);
  }, [weatherSim, jobResult, session?.applied_method, turnarounds]);

  useEffect(() => {
    if (session?.clock_state !== 'running') return;
    const rate = Number(session.clock_rate || 1);
    const timer = window.setInterval(() => {
      const elapsedSec = (Date.now() - syncWallRef.current) / 1000;
      const next = Math.min(horizonMax, syncSimRef.current + elapsedSec * rate);
      setDisplaySimTime(next);
    }, 350);
    return () => window.clearInterval(timer);
  }, [session?.clock_state, session?.clock_rate, horizonMax]);

  // Load turnarounds & stands when scenario changes
  useEffect(() => {
    if (!activeScenario) {
      setTurnarounds([]);
      setStands([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    Promise.all([api.getTurnarounds(activeScenario.id), api.getStands(activeScenario.id)])
      .then(([taRes, stRes]) => {
        if (cancelled) return;
        setTurnarounds(taRes.turnarounds);
        setStands(stRes.stands);
        if (stRes.stands.length > 0 && selectedStand === null) {
          setSelectedStand(stRes.stands[0].stand_id);
        }
      })
      .catch((err) => {
        if (!cancelled) setErrorMsg(err instanceof Error ? err.message : 'Unable to load scenario stands');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeScenario?.id]);

  // Load intervals from effective applied schedule job
  useEffect(() => {
    if (!effectiveJobId) {
      setJobResult(null);
      return;
    }
    let cancelled = false;
    api
      .getJobResults(effectiveJobId, true)
      .then((res) => {
        if (!cancelled) setJobResult(res);
      })
      .catch(() => {
        if (!cancelled) setJobResult(null);
      });
    return () => {
      cancelled = true;
    };
  }, [effectiveJobId]);

  // If weather policy is applied in the session, run deterministic weather sim so stand closures/holds reflect accurately
  const weatherSig = JSON.stringify(session?.weather_policy ?? {});
  useEffect(() => {
    const wp = session?.weather_policy;
    if (!activeScenario || !wp || !wp.weather_type) {
      setWeatherSim(null);
      return;
    }
    let cancelled = false;
    const capVal = wp.usable_stands !== undefined ? Number(wp.usable_stands) : undefined;
    api
      .simulateWeather(activeScenario.id, {
        weather_type: String(wp.weather_type),
        hold_start: Number(wp.hold_start ?? 120),
        hold_duration: Number(wp.hold_duration ?? 60),
        service_multiplier: Number(wp.service_multiplier ?? 1.0),
        usable_stands: capVal ?? (stands.length || 65),
        overflow_stands: Number(wp.overflow_stands ?? 0),
        extra_arrivals: Number(wp.extra_arrivals ?? 0),
        target_buffer: 0,
      })
      .then((resp) => {
        if (!cancelled) setWeatherSim(resp.simulation);
      })
      .catch(() => {
        if (!cancelled) setWeatherSim(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeScenario?.id, weatherSig]);

  // Active intervals for current plan (weather overrides baseline if weather policy applied)
  const activeIntervals: TaskInterval[] = useMemo(() => {
    if (weatherSim?.intervals?.length) return weatherSim.intervals;
    const item = jobResult?.results?.[0];
    if (!item) return [];
    const pref = session?.applied_method || item.selected_algorithm || 'cpsat';
    const cands = item.metrics?.candidates as Record<string, { intervals?: TaskInterval[] } | null> | undefined;
    if (cands?.[pref]?.intervals?.length) return cands[pref]!.intervals!;
    if (cands?.cpsat?.intervals?.length) return cands.cpsat.intervals;
    if (cands?.greedy?.intervals?.length) return cands.greedy.intervals;
    return item.intervals || [];
  }, [weatherSim, jobResult, session?.applied_method]);

  const intervalsByTa = useMemo(() => {
    const m = new Map<number, TaskInterval[]>();
    for (const iv of activeIntervals) {
      const arr = m.get(iv.turnaround_id) || [];
      arr.push(iv);
      m.set(iv.turnaround_id, arr);
    }
    return m;
  }, [activeIntervals]);

  const weatherOutcomeByTa = useMemo(() => {
    const m = new Map<number, WeatherSimulationResult['stand_outcomes'][number]>();
    for (const o of weatherSim?.stand_outcomes || []) {
      m.set(o.ta_id, o);
    }
    return m;
  }, [weatherSim]);

  // Compute live aircraft phases cleanly & mutually exclusively at `t`
  const tNow = Math.round(displaySimTime * 10) / 10;
  const aircraftStates: AircraftLiveState[] = useMemo(() => {
    const holdStart = weatherSim?.policy?.hold_start ?? null;
    const holdEnd = weatherSim?.policy?.hold_end ?? null;
    const baseStates: AircraftLiveState[] = turnarounds.map((ta) => {
      const ivs = intervalsByTa.get(ta.turnaround_id) || [];
      const wo = weatherOutcomeByTa.get(ta.turnaround_id);
      const arrivalMin = wo ? wo.scheduled_arrival : ta.sibt;
      const admissionMin = wo ? wo.admission_time : ta.sibt;
      const pushbackIv = ivs.find((x) => x.is_pushback);
      const maxFinish = ivs.reduce((m, x) => Math.max(m, x.finish), ta.sibt + 40);
      const pushbackStartMin = wo ? wo.simulated_pushback_start : (pushbackIv?.start ?? maxFinish - 4);
      const pushbackFinishMin = wo ? wo.simulated_pushback_finish : (pushbackIv?.finish ?? maxFinish);
      const standSlot = wo ? wo.assigned_slot : ta.stand_id;
      const isOverflow = Boolean(wo?.is_overflow);
      const targetMin = wo ? wo.target_departure : ta.sobt;
      const lateMin = wo ? wo.late_minutes : Math.max(0, pushbackStartMin - ta.sobt);

      // Half-open [start, finish) active tasks
      const activeTasks = ivs.filter((iv) => iv.start <= tNow && tNow < iv.finish);
      const completedTasks = ivs.filter((iv) => iv.finish <= tNow).length;

      let phase: AircraftPhase = 'upcoming';
      if (tNow >= pushbackFinishMin) {
        phase = 'departed';
      } else if (wo && tNow >= arrivalMin && tNow < admissionMin) {
        phase = 'waiting_stand';
      } else if (tNow < arrivalMin) {
        phase = 'upcoming';
      } else if (
        wo?.held_by_weather &&
        holdStart !== null &&
        holdEnd !== null &&
        tNow >= holdStart &&
        tNow < holdEnd &&
        tNow >= (pushbackIv ? pushbackIv.start - 5 : admissionMin + 25)
      ) {
        phase = 'held';
      } else {
        phase = 'servicing';
      }

      return {
        ta,
        standSlot,
        isOverflow,
        isSynthetic: false,
        phase,
        arrivalMin,
        admissionMin,
        pushbackStartMin,
        pushbackFinishMin,
        targetMin,
        activeTasks,
        completedTasks,
        totalTasks: ivs.length,
        lateMin,
      };
    });

    // Include synthetic extra arrivals if a weather scenario injected them
    if (weatherSim) {
      for (const wo of weatherSim.stand_outcomes) {
        if (!wo.is_synthetic) continue;
        const ivs = intervalsByTa.get(wo.ta_id) || [];
        const activeTasks = ivs.filter((iv) => iv.start <= tNow && tNow < iv.finish);
        const completedTasks = ivs.filter((iv) => iv.finish <= tNow).length;
        let phase: AircraftPhase = 'upcoming';
        if (tNow >= wo.simulated_pushback_finish) phase = 'departed';
        else if (tNow >= wo.scheduled_arrival && tNow < wo.admission_time) phase = 'waiting_stand';
        else if (tNow < wo.scheduled_arrival) phase = 'upcoming';
        else if (wo.held_by_weather && tNow >= weatherSim.policy.hold_start && tNow < weatherSim.policy.hold_end) phase = 'held';
        else phase = 'servicing';

        baseStates.push({
          ta: {
            turnaround_id: wo.ta_id,
            sibt: wo.scheduled_arrival,
            sobt: wo.target_departure,
            stand_id: wo.assigned_slot,
            pushback_op_id: 0,
            cp_pushback_start: wo.simulated_pushback_start,
            original_sobt: wo.target_departure,
            adjusted_sobt: wo.target_departure,
            lb_tardiness: 0,
            adjusted_lb_tardiness: 0,
          },
          standSlot: wo.assigned_slot,
          isOverflow: wo.is_overflow,
          isSynthetic: true,
          phase,
          arrivalMin: wo.scheduled_arrival,
          admissionMin: wo.admission_time,
          pushbackStartMin: wo.simulated_pushback_start,
          pushbackFinishMin: wo.simulated_pushback_finish,
          targetMin: wo.target_departure,
          activeTasks,
          completedTasks,
          totalTasks: ivs.length,
          lateMin: wo.late_minutes,
        });
      }
    }

    return baseStates;
  }, [turnarounds, intervalsByTa, weatherOutcomeByTa, weatherSim, tNow]);

  const counts = useMemo(() => {
    const c = { upcoming: 0, waiting_stand: 0, servicing: 0, held: 0, departed: 0 };
    for (const s of aircraftStates) c[s.phase] += 1;
    return c;
  }, [aircraftStates]);

  // Build stand tiles (ordered stand_id from stands list + overflow if weather active)
  const standSlots = useMemo(() => {
    const baseIds = stands.map((s) => s.stand_id).sort((a, b) => a - b);
    const totalBase = baseIds.length || 65;
    const usableCount =
      weatherSim?.policy?.usable_stands ??
      (session?.stand_config?.usable_stands !== undefined
        ? Number(session.stand_config.usable_stands)
        : totalBase);
    const overflowCount =
      weatherSim?.policy?.overflow_stands ?? Number(session?.stand_config?.overflow_stands ?? 0);

    const slots: Array<{ slotId: number; isOverflow: boolean; closed: boolean; occupant: AircraftLiveState | null }> = [];
    const activeBySlot = new Map<number, AircraftLiveState>();
    for (const st of aircraftStates) {
      if (st.phase === 'servicing' || st.phase === 'held') {
        if (!activeBySlot.has(st.standSlot)) activeBySlot.set(st.standSlot, st);
      }
    }

    baseIds.forEach((sid, idx) => {
      const closed = idx >= usableCount;
      slots.push({
        slotId: sid,
        isOverflow: false,
        closed,
        occupant: activeBySlot.get(sid) || null,
      });
    });

    for (let k = 1; k <= overflowCount; k++) {
      const ovSlot = (baseIds[baseIds.length - 1] ?? 65) + k;
      slots.push({
        slotId: ovSlot,
        isOverflow: true,
        closed: false,
        occupant: activeBySlot.get(ovSlot) || null,
      });
    }
    return slots;
  }, [stands, weatherSim, session?.stand_config, aircraftStates]);

  const standStats = useMemo(() => {
    let occupied = 0;
    let closed = 0;
    let free = 0;
    for (const sl of standSlots) {
      if (sl.closed) closed += 1;
      else if (sl.occupant) occupied += 1;
      else free += 1;
    }
    return { occupied, closed, free, total: standSlots.length };
  }, [standSlots]);

  // Live resource occupancy at `tNow` using strict half-open intervals [start, finish)
  const resourceLive = useMemo(() => {
    const capMap = activeScenario?.config_json?.capacity || {};
    const poolRows: Array<{ key: string; sp: number; rt: number; active: number; cap: number }> = [];
    const activeByPool = new Map<string, number>();

    for (const iv of activeIntervals) {
      if (iv.start <= tNow && tNow < iv.finish) {
        const k = `${iv.sp}:${iv.resource_type}`;
        activeByPool.set(k, (activeByPool.get(k) || 0) + Math.max(1, iv.required_units || 1));
      }
    }

    for (const [k, capVal] of Object.entries(capMap)) {
      const [spStr, rtStr] = k.split(':');
      const sp = Number(spStr);
      const rt = Number(rtStr);
      if (Number.isNaN(sp) || Number.isNaN(rt)) continue;
      poolRows.push({
        key: k,
        sp,
        rt,
        active: activeByPool.get(k) || 0,
        cap: Number(capVal),
      });
    }
    poolRows.sort((a, b) => a.rt - b.rt || a.sp - b.sp);

    // Group by category 0..7
    const catMap = new Map<number, { rt: number; label: string; active: number; cap: number }>();
    for (const p of poolRows) {
      const prev = catMap.get(p.rt) || {
        rt: p.rt,
        label: resourceTypeName(p.rt),
        active: 0,
        cap: 0,
      };
      prev.active += p.active;
      prev.cap += p.cap;
      catMap.set(p.rt, prev);
    }

    return {
      pools: poolRows,
      categories: Array.from(catMap.values()).sort((a, b) => b.active - a.active || a.rt - b.rt),
    };
  }, [activeScenario?.config_json?.capacity, activeIntervals, tNow]);

  // Session control handler
  const sendControl = async (
    action: 'start' | 'pause' | 'reset' | 'set_speed' | 'apply_weather',
    extra: Record<string, unknown> = {}
  ) => {
    if (!session) return;
    if (action === 'reset' && !window.confirm('Reset simulated time to 0 min and clear temporary overrides?')) {
      return;
    }
    setControlBusy(true);
    setErrorMsg(null);
    try {
      await api.controlSession(session.id, {
        action,
        expected_revision: session.revision,
        ...extra,
      });
      await onRefreshSession();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update simulation control');
      await onRefreshSession();
    } finally {
      setControlBusy(false);
    }
  };

  const runAndApplyBaseline = async () => {
    if (!activeScenario || !session) return;
    setControlBusy(true);
    setErrorMsg(null);
    try {
      const sub = await api.submitJob({
        scenario_id: activeScenario.id,
        job_type: 'schedule',
        profile: activeScenario.config_json.profile || 'default',
        target_buffer: 0,
        time_limit_sec: 15,
        run_cpsat: true,
        use_cache: true,
      });
      if (sub.status === 'succeeded') {
        await api.controlSession(session.id, {
          action: 'apply_plan',
          expected_revision: session.revision,
          job_id: sub.job_id,
          applied_method: 'cpsat',
          applied_label: 'Optimized turnaround schedule',
        });
        await onRefreshSession();
      }
      await onRefreshFeed();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to start schedule optimization');
    } finally {
      setControlBusy(false);
    }
  };

  const selectedSlotInfo = standSlots.find((s) => s.slotId === selectedStand) || null;
  const filteredAircraft = useMemo(() => {
    const q = search.trim().toLowerCase();
    return aircraftStates.filter((a) => {
      if (phaseFilter !== 'all' && a.phase !== phaseFilter) return false;
      if (!q) return true;
      return (
        aircraftLabel(a.ta.turnaround_id).toLowerCase().includes(q) ||
        `stand ${a.standSlot}`.includes(q) ||
        String(a.ta.turnaround_id) === q ||
        String(a.standSlot) === q
      );
    });
  }, [aircraftStates, phaseFilter, search]);

  const holdActiveNow = Boolean(
    weatherSim &&
      tNow >= weatherSim.policy.hold_start &&
      tNow < weatherSim.policy.hold_end &&
      weatherSim.policy.hold_duration > 0
  );

  if (!activeScenario) {
    return (
      <div className="stack-lg">
        <div className="page-header">
          <div>
            <h1 className="page-title">Operations Centre</h1>
            <p className="page-desc">Select an airport dataset to inspect live stands and teams.</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="stack-lg">
      {/* Header */}
      <div className="page-header">
        <div>
          <h1 className="page-title">Operations Centre</h1>
          <p className="page-desc">
            Step through arrivals, ground servicing, stand occupancy, and equipment usage minute by minute.
          </p>
        </div>
        <div className="row wrap gap-2">
          <span className="badge">{session?.applied_label || 'Optimized turnaround schedule'}</span>
          {session?.weather_policy?.label && (
            <span className="badge badge-warn">
              <CloudFog size={13} />
              {String(session.weather_policy.label)}
              <button
                type="button"
                className="btn-sm"
                style={{
                  border: 0,
                  background: 'transparent',
                  cursor: 'pointer',
                  fontWeight: 700,
                  padding: '0 4px',
                  height: 'auto',
                }}
                title="Clear weather override"
                onClick={() =>
                  void sendControl('apply_weather', { weather_policy: {}, stand_config: {} })
                }
              >
                ×
              </button>
            </span>
          )}
        </div>
      </div>

      {errorMsg && (
        <div className="error-box">
          <strong>Control notice:</strong> {errorMsg}
        </div>
      )}

      {/* Simulation Clock & Control Strip */}
      <div className="card">
        <div className="row wrap justify-between gap-3">
          <div className="row wrap gap-2">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!session || controlBusy}
              onClick={() =>
                void sendControl(session?.clock_state === 'running' ? 'pause' : 'start')
              }
            >
              {session?.clock_state === 'running' ? <Pause size={15} /> : <Play size={15} />}
              {session?.clock_state === 'running' ? 'Pause clock' : 'Play simulation'}
            </button>

            <div className="row gap-1" role="group" aria-label="Playback speed">
              {[1, 5, 10].map((rate) => (
                <button
                  key={rate}
                  type="button"
                  className={`btn btn-sm ${(session?.clock_rate ?? 1) === rate ? 'btn-sage' : ''}`}
                  disabled={!session || controlBusy}
                  onClick={() => void sendControl('set_speed', { clock_rate: rate })}
                >
                  <FastForward size={13} />
                  {rate}×
                </button>
              ))}
            </div>

            <button
              type="button"
              className="btn btn-sm"
              disabled={!session || controlBusy}
              onClick={() =>
                void sendControl(session?.clock_state === 'running' ? 'start' : 'pause', {
                  sim_time_override: Math.min(horizonMax, Math.round(displaySimTime) + 15),
                })
              }
            >
              +15 min
            </button>

            <button
              type="button"
              className="btn btn-sm"
              disabled={!session || controlBusy}
              onClick={() => void sendControl('reset')}
            >
              <RotateCcw size={14} />
              Reset
            </button>
          </div>

          <div className="row wrap gap-3">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 240 }}>
              <Clock size={16} color="var(--olive-primary)" />
              <div className="mono" style={{ fontWeight: 700, fontSize: 15 }}>
                T + {formatDuration(Math.round(displaySimTime))}
              </div>
              <input
                type="range"
                min={0}
                max={horizonMax}
                step={5}
                value={Math.round(displaySimTime)}
                aria-label="Jump to simulated minute"
                style={{ width: 150, accentColor: 'var(--olive-primary)' }}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setDisplaySimTime(val);
                }}
                onMouseUp={(e) =>
                  void sendControl(session?.clock_state === 'running' ? 'start' : 'pause', {
                    sim_time_override: Number((e.target as HTMLInputElement).value),
                  })
                }
                onTouchEnd={(e) =>
                  void sendControl(session?.clock_state === 'running' ? 'start' : 'pause', {
                    sim_time_override: Number((e.target as HTMLInputElement).value),
                  })
                }
              />
              <span className="muted" style={{ fontSize: 12 }}>
                / {formatDuration(horizonMax)}
              </span>
            </div>

            {!effectiveJobId && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={controlBusy}
                onClick={() => void runAndApplyBaseline()}
              >
                <Play size={14} />
                Run & apply plan
              </button>
            )}
          </div>
        </div>

        {holdActiveNow && weatherSim && (
          <div className="status-banner" style={{ marginTop: 12, background: 'var(--amber-bg)', borderColor: 'var(--amber-warn)' }}>
            <span>
              <strong>Departure ground hold active:</strong> Runways paused until minute{' '}
              {formatDuration(weatherSim.policy.hold_end)} ({weatherSim.summary.held_departures_count} flights held).
            </span>
          </div>
        )}
      </div>

      {/* Mutually Exclusive Lifecycle KPI Strip */}
      <div className="stats-strip">
        <div className="stat-cell">
          <div>
            <div className="kpi-num">{counts.servicing}</div>
            <div className="kpi-label">
              Servicing now {counts.held > 0 ? `(${counts.held} held)` : ''}
            </div>
          </div>
        </div>
        <div className="stat-cell">
          <div>
            <div className="kpi-num">{counts.upcoming}</div>
            <div className="kpi-label">
              Upcoming arrivals {counts.waiting_stand > 0 ? `· ${counts.waiting_stand} queuing` : ''}
            </div>
          </div>
        </div>
        <div className="stat-cell">
          <div>
            <div className="kpi-num">{counts.departed}</div>
            <div className="kpi-label">Departed ({aircraftStates.length} total aircraft)</div>
          </div>
        </div>
        <div className="stat-cell">
          <div>
            <div className="kpi-num">
              {standStats.occupied}/{standStats.total}
            </div>
            <div className="kpi-label">
              Stands occupied · {standStats.free} free
              {standStats.closed > 0 ? ` · ${standStats.closed} closed` : ''}
            </div>
          </div>
        </div>
      </div>

      {loading ? (
        <div className="card muted">Loading stand layout and aircraft schedule…</div>
      ) : (
        <div className="grid-2" style={{ alignItems: 'start' }}>
          {/* Stand Map & Inspector */}
          <div className="card stack">
            <div className="row justify-between wrap gap-2">
              <div>
                <h2 className="card-title">Live Stand Layout</h2>
                <div className="card-sub">
                  Select any stand to inspect its active aircraft and task progress.
                </div>
              </div>
              <div className="row gap-2" style={{ fontSize: 12 }}>
                <span className="badge badge-ok">Servicing</span>
                <span className="badge badge-warn">Held</span>
                <span className="badge badge-crit">Closed</span>
              </div>
            </div>

            {selectedSlotInfo && (
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--bg-canvas)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <div className="row justify-between wrap gap-2">
                  <div>
                    <strong>
                      {selectedSlotInfo.isOverflow
                        ? `Overflow Stand ${selectedSlotInfo.slotId}`
                        : `Stand ${selectedSlotInfo.slotId}`}
                    </strong>
                    <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>
                      {selectedSlotInfo.closed
                        ? 'Temporarily closed under active weather policy.'
                        : selectedSlotInfo.occupant
                          ? `${aircraftLabel(selectedSlotInfo.occupant.ta.turnaround_id)} · ${
                              selectedSlotInfo.occupant.activeTasks.length > 0
                                ? selectedSlotInfo.occupant.activeTasks
                                    .map((t) => friendlyTaskName(t.name))
                                    .join(', ')
                                : PHASE_LABEL[selectedSlotInfo.occupant.phase]
                            } (${selectedSlotInfo.occupant.completedTasks}/${selectedSlotInfo.occupant.totalTasks} tasks complete)`
                          : 'Stand currently unoccupied.'}
                    </div>
                  </div>
                  {selectedSlotInfo.occupant && !selectedSlotInfo.occupant.isSynthetic && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        onNavigate('aircraft', {
                          ta: String(selectedSlotInfo.occupant!.ta.turnaround_id),
                        })
                      }
                    >
                      Inspect aircraft <ArrowRight size={14} />
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="stand-grid">
              {standSlots.map((slot) => {
                const occ = slot.occupant;
                const cls = [
                  'stand-tile',
                  slot.closed
                    ? 'closed'
                    : occ?.phase === 'held'
                      ? 'held'
                      : occ
                        ? 'occupied'
                        : '',
                  selectedStand === slot.slotId ? 'selected' : '',
                ]
                  .filter(Boolean)
                  .join(' ');
                return (
                  <button
                    key={slot.slotId}
                    type="button"
                    className={cls}
                    onClick={() => setSelectedStand(slot.slotId)}
                  >
                    <div className="row justify-between" style={{ width: '100%' }}>
                      <strong>{slot.isOverflow ? `OV-${slot.slotId}` : `S${slot.slotId}`}</strong>
                      {occ && <span className="mono">A{String(occ.ta.turnaround_id).padStart(2, '0')}</span>}
                    </div>
                    <span className="muted" style={{ fontSize: 11, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {slot.closed
                        ? 'Closed'
                        : occ
                          ? occ.activeTasks[0]
                            ? friendlyTaskName(occ.activeTasks[0].name)
                            : occ.phase === 'held'
                              ? 'Held'
                              : 'Active'
                          : 'Free'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Ground Team Workload + Recent Session Events */}
          <div className="stack">
            <div className="card stack">
              <div className="row justify-between wrap gap-2">
                <div className="row gap-2">
                  <Users size={17} color="var(--olive-primary)" />
                  <div>
                    <h2 className="card-title">Ground Team Workload</h2>
                    <div className="card-sub">
                      Vehicles currently busy out of each fleet at {formatDuration(Math.round(displaySimTime))}.
                    </div>
                  </div>
                </div>
                <div className="row gap-1">
                  <button
                    type="button"
                    className={`btn btn-sm ${teamView === 'category' ? 'btn-sage' : ''}`}
                    onClick={() => setTeamView('category')}
                  >
                    Total fleet
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${teamView === 'pools' ? 'btn-sage' : ''}`}
                    onClick={() => setTeamView('pools')}
                  >
                    By concourse
                  </button>
                </div>
              </div>

              {teamView === 'category' ? (
                <div className="stack-sm">
                  {resourceLive.categories.map((cat) => {
                    const pct = cat.cap > 0 ? Math.min(100, Math.round((cat.active / cat.cap) * 100)) : 0;
                    return (
                      <div key={cat.rt} className="stack-sm" style={{ gap: 4 }}>
                        <div className="row justify-between" style={{ fontSize: 13 }}>
                          <span style={{ fontWeight: 600 }}>{cat.label}</span>
                          <span className="mono">
                            {cat.active}/{cat.cap} busy ({pct}%)
                          </span>
                        </div>
                        <div
                          style={{
                            height: 8,
                            borderRadius: 999,
                            background: 'var(--bg-raised)',
                            overflow: 'hidden',
                          }}
                        >
                          <div
                            style={{
                              width: `${pct}%`,
                              height: '100%',
                              background:
                                pct >= 95
                                  ? 'var(--brick-crit)'
                                  : pct >= 75
                                    ? 'var(--amber-warn)'
                                    : 'var(--sage-secondary)',
                              transition: 'width 180ms ease',
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="table-wrap" style={{ maxHeight: 310 }}>
                  <table className="ops-table sticky-head">
                    <thead>
                      <tr>
                        <th>Team pool</th>
                        <th className="right">Active</th>
                        <th className="right">Capacity</th>
                      </tr>
                    </thead>
                    <tbody>
                      {resourceLive.pools.map((p) => (
                        <tr key={p.key}>
                          <td>{formatTeamLabel(p.sp, p.rt)}</td>
                          <td className="right mono">{p.active}</td>
                          <td className="right mono">{p.cap}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Session Activity Log */}
            <div className="card stack">
              <div className="row justify-between">
                <h2 className="card-title">Session Timeline</h2>
                <span className="muted" style={{ fontSize: 12 }}>
                  Revision {session?.revision ?? 1}
                </span>
              </div>
              {session?.events && session.events.length > 0 ? (
                <div className="stack-sm" style={{ maxHeight: 230, overflowY: 'auto' }}>
                  {session.events.slice(0, 12).map((ev) => (
                    <div
                      key={ev.id}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--bg-canvas)',
                        border: '1px solid var(--border-subtle)',
                        fontSize: 13,
                      }}
                    >
                      <div className="row justify-between">
                        <strong>{ev.title}</strong>
                        <span className="muted" style={{ fontSize: 11 }}>
                          T+{formatDuration(Math.round(ev.sim_time))} · {formatTimeOfDay(ev.created_at)}
                        </span>
                      </div>
                      {ev.detail && (
                        <div className="muted" style={{ marginTop: 2 }}>
                          {ev.detail}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="muted" style={{ fontSize: 13 }}>
                  Press Play or apply a plan/weather scenario to record live timeline milestones.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Searchable Live Aircraft Status Table */}
      <div className="card stack">
        <div className="row justify-between wrap gap-3">
          <div>
            <h2 className="card-title">Live Aircraft Status</h2>
            <div className="card-sub">
              Showing {filteredAircraft.length} of {aircraftStates.length} aircraft at{' '}
              {formatDuration(Math.round(displaySimTime))}.
            </div>
          </div>
          <div className="row wrap gap-2">
            <div style={{ position: 'relative' }}>
              <Search
                size={15}
                style={{
                  position: 'absolute',
                  left: 10,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: 'var(--text-muted)',
                }}
              />
              <input
                type="search"
                className="input input-sm"
                placeholder="Search aircraft or stand"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                style={{ paddingLeft: 30, width: 200 }}
              />
            </div>
            <select
              className="select select-sm"
              value={phaseFilter}
              onChange={(e) => setPhaseFilter(e.target.value as 'all' | AircraftPhase)}
            >
              <option value="all">All phases ({aircraftStates.length})</option>
              <option value="servicing">Servicing ({counts.servicing})</option>
              <option value="held">Held ({counts.held})</option>
              <option value="waiting_stand">Queuing ({counts.waiting_stand})</option>
              <option value="upcoming">Upcoming ({counts.upcoming})</option>
              <option value="departed">Departed ({counts.departed})</option>
            </select>
          </div>
        </div>

        <div className="table-wrap" style={{ maxHeight: 420 }}>
          <table className="ops-table sticky-head">
            <thead>
              <tr>
                <th>Aircraft</th>
                <th>Phase</th>
                <th>Current activity</th>
                <th className="right">Target dep.</th>
                <th className="right">Push-back start</th>
                <th className="right">Delay</th>
                <th className="right">Details</th>
              </tr>
            </thead>
            <tbody>
              {filteredAircraft.map((st) => (
                <tr key={`${st.isSynthetic ? 'syn-' : ''}${st.ta.turnaround_id}`}>
                  <td style={{ fontWeight: 600 }}>
                    {aircraftStandLabel(st.ta.turnaround_id, st.standSlot)}
                    {st.isSynthetic && (
                      <span className="badge badge-warn" style={{ marginLeft: 6 }}>
                        Extra
                      </span>
                    )}
                  </td>
                  <td>
                    <span className={PHASE_BADGE[st.phase]}>{PHASE_LABEL[st.phase]}</span>
                  </td>
                  <td>
                    {st.activeTasks.length > 0
                      ? st.activeTasks.map((t) => friendlyTaskName(t.name)).join(', ')
                      : st.phase === 'departed'
                        ? 'All tasks finished'
                        : st.phase === 'waiting_stand'
                          ? `Waiting until ${formatDuration(Math.round(st.admissionMin))}`
                          : st.phase === 'upcoming'
                            ? `Arrives at ${formatDuration(Math.round(st.arrivalMin))}`
                            : 'Awaiting next clearance'}
                  </td>
                  <td className="right mono">{formatDuration(Math.round(st.targetMin))}</td>
                  <td className="right mono">{formatDuration(Math.round(st.pushbackStartMin))}</td>
                  <td className="right mono">
                    <span className={st.lateMin > 0 ? 'badge badge-warn' : 'badge badge-ok'}>
                      {st.lateMin > 0 ? formatSignedDuration(st.lateMin) : 'On time'}
                    </span>
                  </td>
                  <td className="right">
                    {!st.isSynthetic ? (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => onNavigate('aircraft', { ta: String(st.ta.turnaround_id) })}
                      >
                        Inspect
                      </button>
                    ) : (
                      <span className="muted" style={{ fontSize: 12 }}>
                        Weather arrival
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
