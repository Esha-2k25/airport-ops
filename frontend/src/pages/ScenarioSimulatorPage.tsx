import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Clock, CloudFog, CloudRain, Fuel, Luggage, Truck, Utensils, Wrench, X } from 'lucide-react';
import { api } from '../api/client';
import type {
  BottleneckPoolResult,
  JobRecord,
  JobResultsResponse,
  PerPushbackKPI,
  Scenario,
  SectionId,
  SimulationSession,
  SimulatorTabId,
  TaskRow,
  TurnaroundRow,
  WeatherSimulationResult,
} from '../types/api';
import { aircraftStandLabel, formatTeamLabel, friendlyTaskName, resourceTypeName, zoneName } from '../utils/plainText';
import { formatDuration, formatSignedDuration } from '../utils/timeFormat';

interface ScenarioSimulatorPageProps {
  activeScenario: Scenario | null;
  jobs: JobRecord[];
  session: SimulationSession | null;
  activeTab: SimulatorTabId;
  initialPreset?: string | null;
  initialTaId?: number | null;
  onSelectTab: (tab: SimulatorTabId) => void;
  onRefreshFeed: () => Promise<void>;
  onRefreshSession: () => Promise<void>;
  onNavigate: (sec: SectionId, params?: Record<string, string>) => void;
}

const EQUIP_TYPES = [1, 2, 3, 4, 5, 6, 7];

function buildDisKey(
  sid: string | undefined,
  dType: 'fuel_shortage' | 'longer_task' | 'delayed_arrival',
  sp: number,
  rt: number,
  cap: number,
  taId: number,
  taskId: number,
  ext: number,
  late: number
): string {
  if (!sid) return '';
  if (dType === 'fuel_shortage') return `${sid}|eq|${sp}:${rt}|cap=${cap}`;
  if (dType === 'longer_task') return `${sid}|lt|ta=${taId}|tk=${taskId}|ext=${ext}`;
  return `${sid}|da|ta=${taId}|late=${late}`;
}

function parseDisKey(res: JobResultsResponse | null, sid: string | undefined, tasks: TaskRow[]): string | null {
  const item = res?.results?.[0];
  const dis = item?.metrics?.disruption;
  if (!sid || !dis?.disruption_type) return null;
  const p = dis.parameters || {};
  if (dis.disruption_type === 'fuel_shortage') {
    return `${sid}|eq|${Number(p.provider ?? 2)}:${Number(p.resource_type ?? 4)}|cap=${Number(p.new_capacity ?? 1)}`;
  }
  if (dis.disruption_type === 'longer_task') {
    const tid = Number(p.task_id ?? 0);
    const tRow = tasks.find((t) => t.op_id === tid);
    if (!tRow) return null;
    return `${sid}|lt|ta=${tRow.turnaround_id}|tk=${tid}|ext=${Number(p.extra_duration ?? 1)}`;
  }
  if (dis.disruption_type === 'delayed_arrival') {
    return `${sid}|da|ta=${Number(p.turnaround_id ?? 0)}|late=${Number(p.delay_minutes ?? 1)}`;
  }
  return null;
}

export function ScenarioSimulatorPage({
  activeScenario,
  jobs,
  session,
  activeTab,
  initialPreset,
  initialTaId,
  onSelectTab,
  onRefreshFeed,
  onRefreshSession,
  onNavigate,
}: ScenarioSimulatorPageProps) {
  const [turnarounds, setTurnarounds] = useState<TurnaroundRow[]>([]);
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Baseline schedule result for comparison
  const baseSchedJob = useMemo(
    () =>
      jobs.find(
        (j) =>
          j.job_type === 'schedule' &&
          j.status === 'succeeded' &&
          (j.profile ?? 'default') === (activeScenario?.config_json.profile ?? 'default') &&
          (j.target_buffer ?? 0) === 0
      ) ?? jobs.find((j) => j.job_type === 'schedule' && j.status === 'succeeded'),
    [jobs, activeScenario?.config_json.profile]
  );
  const [baseResult, setBaseResult] = useState<JobResultsResponse | null>(null);

  useEffect(() => {
    if (!baseSchedJob?.id) {
      setBaseResult(null);
      return;
    }
    api.getJobResults(baseSchedJob.id, false).then(setBaseResult).catch(() => { });
  }, [baseSchedJob?.id]);

  // ── Equipment Tab State ───────────────────────────────────────────────────
  const [eqRt, setEqRt] = useState(3); // Catering default
  const [eqSp, setEqSp] = useState(4); // Team 4
  const currentPoolCap = useMemo(() => {
    const cap = activeScenario?.config_json.capacity ?? {};
    return Math.max(1, Number(cap[`${eqSp}:${eqRt}`] ?? 2));
  }, [activeScenario?.config_json.capacity, eqSp, eqRt]);
  const [eqNewCap, setEqNewCap] = useState<number>(3);
  const [eqJobId, setEqJobId] = useState('');
  const [eqResult, setEqResult] = useState<JobResultsResponse | null>(null);

  const bnJob = useMemo(() => jobs.find((j) => j.job_type === 'bottleneck' && j.status === 'succeeded'), [jobs]);
  const [bnResult, setBnResult] = useState<JobResultsResponse | null>(null);
  const [showSweep, setShowSweep] = useState(false);

  useEffect(() => {
    setEqNewCap(currentPoolCap + 1);
  }, [eqSp, eqRt, currentPoolCap]);

  useEffect(() => {
    if (!bnJob?.id) {
      setBnResult(null);
      return;
    }
    api.getJobResults(bnJob.id, false).then(setBnResult).catch(() => { });
  }, [bnJob?.id]);

  const eqJobStatus = jobs.find((j) => j.id === eqJobId)?.status;
  useEffect(() => {
    if (!eqJobId || eqJobStatus === 'queued' || eqJobStatus === 'running') return;
    api.getJobResults(eqJobId, false).then(setEqResult).catch(() => setEqResult(null));
  }, [eqJobId, eqJobStatus]);

  // ── Disruption Tab State ──────────────────────────────────────────────────
  const recJobs = useMemo(() => jobs.filter((j) => j.job_type === 'recovery'), [jobs]);
  const [dType, setDType] = useState<'fuel_shortage' | 'longer_task' | 'delayed_arrival'>('fuel_shortage');
  const [disSp, setDisSp] = useState(2);
  const [disRt, setDisRt] = useState(4);
  const disPoolBaseCap = useMemo(() => {
    const cap = activeScenario?.config_json.capacity ?? {};
    return Math.max(1, Number(cap[`${disSp}:${disRt}`] ?? 2));
  }, [activeScenario?.config_json.capacity, disSp, disRt]);
  const [disRemCap, setDisRemCap] = useState(1);
  const [disTaId, setDisTaId] = useState(initialTaId ?? 1);
  const [disTaskId, setDisTaskId] = useState(5);
  const [disExtraMin, setDisExtraMin] = useState(15);
  const [disLateMin, setDisLateMin] = useState(20);
  const [recJobId, setRecJobId] = useState('');
  const [recResult, setRecResult] = useState<JobResultsResponse | null>(null);
  const [allowRecAuto, setAllowRecAuto] = useState(true);
  const [submittedRecKey, setSubmittedRecKey] = useState('');

  useEffect(() => {
    if (initialTaId) {
      setDType('delayed_arrival');
      setDisTaId(initialTaId);
    }
  }, [initialTaId]);

  useEffect(() => {
    setDisRemCap((prev) => Math.max(1, Math.min(disPoolBaseCap, prev)));
  }, [disPoolBaseCap]);

  const currentDisKey = useMemo(
    () => buildDisKey(activeScenario?.id, dType, disSp, disRt, disRemCap, disTaId, disTaskId, disExtraMin, disLateMin),
    [activeScenario?.id, dType, disSp, disRt, disRemCap, disTaId, disTaskId, disExtraMin, disLateMin]
  );

  const clearDisResult = () => {
    setAllowRecAuto(false);
    setSubmittedRecKey('');
    setRecJobId('');
    setRecResult(null);
    setErrorMsg(null);
  };

  useEffect(() => {
    if (!activeScenario) return;
    Promise.all([api.getTurnarounds(activeScenario.id), api.getTasks(activeScenario.id)])
      .then(([ta, tk]) => {
        setTurnarounds(ta.turnarounds);
        setTasks(tk.tasks);
        if (ta.turnarounds.length > 0 && !initialTaId) setDisTaId(ta.turnarounds[0].turnaround_id);
        const nonPb = tk.tasks.find((t) => !t.is_pushback);
        if (nonPb) setDisTaskId(nonPb.op_id);
      })
      .catch(() => { });
  }, [activeScenario?.id]);

  const tasksForDisTa = useMemo(() => tasks.filter((t) => t.turnaround_id === disTaId && !t.is_pushback), [tasks, disTaId]);
  useEffect(() => {
    if (tasksForDisTa.length > 0 && !tasksForDisTa.some((t) => t.op_id === disTaskId)) {
      setDisTaskId(tasksForDisTa[0].op_id);
    }
  }, [tasksForDisTa, disTaskId]);

  useEffect(() => {
    if (!allowRecAuto) return;
    const ok = recJobs.find((j) => j.status === 'succeeded');
    if (ok && !recJobId) setRecJobId(ok.id);
  }, [recJobs, recJobId, allowRecAuto]);

  const recStatus = recJobs.find((j) => j.id === recJobId)?.status;
  useEffect(() => {
    if (!recJobId || recStatus === 'queued' || recStatus === 'running') return;
    let cancelled = false;
    const expected = currentDisKey;
    api
      .getJobResults(recJobId, false)
      .then((res) => {
        if (cancelled) return;
        const k = parseDisKey(res, activeScenario?.id, tasks);
        setRecResult(k === expected ? res : null);
      })
      .catch(() => {
        if (!cancelled) setRecResult(null);
      });
    return () => {
      cancelled = true;
    };
  }, [recJobId, recStatus, currentDisKey, activeScenario?.id, tasks]);

  // ── Weather Tab State ─────────────────────────────────────────────────────
  const [weatherType, setWeatherType] = useState<'heavy_rain' | 'dense_fog' | 'custom'>('dense_fog');
  const [holdStart, setHoldStart] = useState(45);
  const [holdDuration, setHoldDuration] = useState(60);
  const [serviceMult, setServiceMult] = useState(1.15);
  const [usableStands, setUsableStands] = useState(52);
  const [overflowStands, setOverflowStands] = useState(6);
  const [extraArrivals, setExtraArrivals] = useState(3);
  const [weatherRes, setWeatherRes] = useState<WeatherSimulationResult | null>(null);
  const [weatherRunning, setWeatherRunning] = useState(false);

  // Trigger preset auto-load when navigated from Home quick presets
  useEffect(() => {
    if (!activeScenario || !initialPreset) return;
    if (initialPreset === 'catering_team4_plus1') {
      onSelectTab('equipment');
      setEqRt(3);
      setEqSp(4);
      setEqNewCap(Number(activeScenario.config_json.capacity?.['4:3'] ?? 2) + 1);
      void runEquipmentEval(4, 3, Number(activeScenario.config_json.capacity?.['4:3'] ?? 2) + 1);
    } else if (initialPreset === 'baggage_team2_plus1') {
      onSelectTab('equipment');
      setEqRt(1);
      setEqSp(2);
      setEqNewCap(Number(activeScenario.config_json.capacity?.['2:1'] ?? 3) + 1);
      void runEquipmentEval(2, 1, Number(activeScenario.config_json.capacity?.['2:1'] ?? 3) + 1);
    } else if (initialPreset === 'dense_fog') {
      onSelectTab('weather');
      void runWeatherPreset('dense_fog');
    } else if (initialPreset === 'heavy_rain') {
      onSelectTab('weather');
      void runWeatherPreset('heavy_rain');
    }
  }, [initialPreset, activeScenario?.id]);

  // ── Handlers ──────────────────────────────────────────────────────────────
  const runEquipmentEval = async (sp: number, rt: number, targetCap: number) => {
    if (!activeScenario) return;
    setSubmitting(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const overrides = {
        ...activeScenario.config_json.capacity_overrides,
        [`${sp}:${rt}`]: Math.max(1, targetCap),
      };
      const res = await api.submitJob({
        scenario_id: activeScenario.id,
        job_type: 'schedule',
        profile: activeScenario.config_json.profile || 'default',
        capacity_overrides: overrides,
        target_buffer: 0,
        time_limit_sec: 15,
        run_cpsat: true,
        equipment_delta: { sp, resource_type: rt, new_capacity: Math.max(1, targetCap) },
        use_cache: true,
      });
      setEqJobId(res.job_id);
      if (res.cached) setStatusMsg('Loaded matching pre-evaluated equipment scenario.');
      await onRefreshFeed();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to evaluate equipment change');
    } finally {
      setSubmitting(false);
    }
  };

  const applyEquipmentConfig = async (sp: number, rt: number, cap: number) => {
    if (!activeScenario) return;
    setErrorMsg(null);
    try {
      if (session && eqJobId && eqJobStatus === 'succeeded') {
        await api.controlSession(session.id, {
          action: 'apply_plan',
          expected_revision: session.revision,
          job_id: eqJobId,
          applied_label: `${resourceTypeName(rt)} · ${zoneName(sp)} (${cap} units)`,
        });
        await onRefreshSession();
      } else {
        await api.updateResourceConfig(activeScenario.id, {
          profile: activeScenario.config_json.profile || 'default',
          capacity_overrides: {
            ...activeScenario.config_json.capacity_overrides,
            [`${sp}:${rt}`]: cap,
          },
          target_buffer: activeScenario.config_json.target_buffer || 0,
        });
      }
      await onRefreshFeed();
      setStatusMsg(`Applied ${resourceTypeName(rt)} · ${zoneName(sp)} (${cap} units) to Live Operations.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to apply fleet update');
    }
  };

  const runDisruption = async (
    kind: 'fuel_shortage' | 'longer_task' | 'delayed_arrival',
    opts?: { sp?: number; rt?: number; rem?: number; taId?: number; taskId?: number; ext?: number; late?: number }
  ) => {
    if (!activeScenario) return;
    setSubmitting(true);
    setErrorMsg(null);
    setStatusMsg(null);
    setAllowRecAuto(false);
    setRecResult(null);

    const spVal = opts?.sp ?? disSp;
    const rtVal = opts?.rt ?? disRt;
    const remVal = opts?.rem ?? disRemCap;
    const taVal = opts?.taId ?? disTaId;
    const taskVal = opts?.taskId ?? disTaskId;
    const extVal = opts?.ext ?? disExtraMin;
    const lateVal = opts?.late ?? disLateMin;

    const kStr = buildDisKey(activeScenario.id, kind, spVal, rtVal, remVal, taVal, taskVal, extVal, lateVal);
    setSubmittedRecKey(kStr);

    try {
      const parameters: Record<string, number> =
        kind === 'fuel_shortage'
          ? { provider: spVal, resource_type: rtVal, new_capacity: Math.max(1, remVal) }
          : kind === 'longer_task'
            ? { task_id: taskVal, extra_duration: Math.max(1, extVal) }
            : { turnaround_id: taVal, delay_minutes: Math.max(1, lateVal) };

      const disName =
        kind === 'fuel_shortage'
          ? `${formatTeamLabel(spVal, rtVal)} reduced to ${remVal}`
          : kind === 'longer_task'
            ? `Step extends by +${extVal} min`
            : `${aircraftStandLabel(taVal)} arrives +${lateVal} min late`;

      const created = await api.createDisruption(activeScenario.id, {
        name: disName,
        disruption_type: kind,
        parameters,
      });
      const res = await api.submitJob({
        scenario_id: activeScenario.id,
        job_type: 'recovery',
        profile: activeScenario.config_json.profile || 'default',
        capacity_overrides: activeScenario.config_json.capacity_overrides || {},
        disruption_id: created.disruption_id,
        target_buffer: 0,
        time_limit_sec: 15,
        use_cache: true,
      });
      setRecJobId(res.job_id);
      await onRefreshFeed();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to evaluate disruption');
    } finally {
      setSubmitting(false);
    }
  };

  const runWeatherPreset = async (preset: 'heavy_rain' | 'dense_fog') => {
    const cfg =
      preset === 'heavy_rain'
        ? { w: 'heavy_rain' as const, hs: 60, hd: 15, mult: 1.25, us: 60, ov: 5, ex: 0 }
        : { w: 'dense_fog' as const, hs: 45, hd: 60, mult: 1.15, us: 52, ov: 6, ex: 3 };
    setWeatherType(cfg.w);
    setHoldStart(cfg.hs);
    setHoldDuration(cfg.hd);
    setServiceMult(cfg.mult);
    setUsableStands(cfg.us);
    setOverflowStands(cfg.ov);
    setExtraArrivals(cfg.ex);
    await executeWeather(cfg.w, cfg.hs, cfg.hd, cfg.mult, cfg.us, cfg.ov, cfg.ex);
  };

  const executeWeather = async (
    w: string,
    hs: number,
    hd: number,
    mult: number,
    us: number,
    ov: number,
    ex: number
  ) => {
    if (!activeScenario) return;
    setWeatherRunning(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const resp = await api.simulateWeather(activeScenario.id, {
        weather_type: w,
        hold_start: hs,
        hold_duration: hd,
        service_multiplier: mult,
        usable_stands: us,
        overflow_stands: ov,
        extra_arrivals: ex,
        target_buffer: 0,
      });
      setWeatherRes(resp.simulation);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Weather simulation failed');
    } finally {
      setWeatherRunning(false);
    }
  };

  const applyWeatherToSession = async () => {
    if (!session || !weatherRes) return;
    try {
      const updated = await api.controlSession(session.id, {
        action: 'apply_weather',
        expected_revision: session.revision,
        weather_policy: {
          ...weatherRes.policy,
          weather_type: weatherRes.weather_type,
          label:
            weatherRes.weather_type === 'dense_fog'
              ? 'Dense fog departure hold'
              : weatherRes.weather_type === 'heavy_rain'
                ? 'Heavy rainfall slowdown & hold'
                : 'Custom weather capacity policy',
        },
        stand_config: {
          usable_stands: weatherRes.policy.usable_stands,
          overflow_stands: weatherRes.policy.overflow_stands,
        },
      });
      await onRefreshSession();
      setStatusMsg(`Applied weather & stand policy to Operations Centre (Session rev ${updated.revision}).`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not apply weather to session');
    }
  };

  const basePerPb = (baseResult?.results?.[0]?.metrics?.kpis?.per_pushback ?? []) as PerPushbackKPI[];
  const baseDelay = baseResult?.results?.[0]?.metrics?.kpis?.total_orig_tardiness as number | undefined;
  const baseLateCount = baseResult?.results?.[0]?.metrics?.kpis?.num_late as number | undefined;
  const eqKpis = eqResult?.results?.[0]?.metrics?.kpis;
  const eqDelay = eqKpis?.total_orig_tardiness as number | undefined;
  const eqLateCount = eqKpis?.num_late as number | undefined;

  const eqAffectedFlights = useMemo(() => {
    const modList = (eqKpis?.per_pushback ?? []) as PerPushbackKPI[];
    if (basePerPb.length === 0 || modList.length === 0) return [];
    const baseMap = new Map(basePerPb.map((p) => [p.ta_id, p]));
    return modList
      .map((m) => {
        const b = baseMap.get(m.ta_id);
        const beforeDelay = b?.orig_tardiness ?? m.orig_tardiness;
        const delta = m.orig_tardiness - beforeDelay;
        return { ta_id: m.ta_id, stand_id: m.stand_id, beforeDelay, afterDelay: m.orig_tardiness, delta };
      })
      .filter((r) => r.delta !== 0)
      .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
      .slice(0, 8);
  }, [basePerPb, eqKpis]);

  const visibleRecResult =
    recResult && parseDisKey(recResult, activeScenario?.id, tasks) === currentDisKey && (allowRecAuto || submittedRecKey === currentDisKey)
      ? recResult
      : null;
  const recItem = visibleRecResult?.results?.[0];
  const recKpis = recItem?.metrics?.kpis;
  const recGreedyDelay = recItem?.metrics?.candidates?.greedy?.total_tardiness as number | undefined;
  const recBestDelay = recKpis?.total_orig_tardiness as number | undefined;

  const disAffectedFlights = useMemo(() => {
    const recList = (recKpis?.per_pushback ?? []) as PerPushbackKPI[];
    const gList = (recItem?.metrics?.candidates?.greedy?.kpis?.per_pushback ?? []) as PerPushbackKPI[];
    if (recList.length === 0) return [];
    const baseMap = new Map(basePerPb.map((p) => [p.ta_id, p]));
    const gMap = new Map(gList.map((p) => [p.ta_id, p]));
    return recList
      .map((r) => {
        const b = baseMap.get(r.ta_id);
        const g = gMap.get(r.ta_id);
        const beforeDelay = b?.orig_tardiness ?? 0;
        const standardDisrupted = g?.orig_tardiness ?? r.orig_tardiness;
        const recoveredDelay = r.orig_tardiness;
        const impactVsBase = Math.max(Math.abs(standardDisrupted - beforeDelay), Math.abs(recoveredDelay - beforeDelay));
        return {
          ta_id: r.ta_id,
          stand_id: r.stand_id,
          beforeDelay,
          standardDisrupted,
          recoveredDelay,
          impactVsBase,
        };
      })
      .filter((r) => r.impactVsBase > 0 || r.recoveredDelay > 0 || r.standardDisrupted > 0)
      .sort((a, b) => b.impactVsBase - a.impactVsBase || b.standardDisrupted - a.standardDisrupted)
      .slice(0, 8);
  }, [basePerPb, recKpis, recItem]);

  useEffect(() => {
    if (!statusMsg) return;
    const t = window.setTimeout(() => setStatusMsg(null), 4500);
    return () => window.clearTimeout(t);
  }, [statusMsg]);

  const bnPools: BottleneckPoolResult[] = bnResult?.results?.[0]?.metrics?.all_pools ?? [];

  if (!activeScenario) return <div className="card">Loading scenario simulator…</div>;

  return (
    <>
      <header className="page-header">
        <div>
          <h1 className="page-title">Scenario Simulator</h1>
          <p className="page-desc">
            Test adding ground vehicles, equipment breakdowns, late arrivals, and weather holds to see exactly which flights are impacted.
          </p>
        </div>
      </header>

      <div className="tabs" role="tablist" aria-label="Scenario categories">
        <button type="button" role="tab" aria-selected={activeTab === 'equipment'} className={`tab-btn ${activeTab === 'equipment' ? 'active' : ''}`} onClick={() => { setErrorMsg(null); onSelectTab('equipment'); }}>
          1. Equipment Changes
        </button>
        <button type="button" role="tab" aria-selected={activeTab === 'disruptions'} className={`tab-btn ${activeTab === 'disruptions' ? 'active' : ''}`} onClick={() => { setErrorMsg(null); onSelectTab('disruptions'); }}>
          2. Operational Disruptions
        </button>
        <button type="button" role="tab" aria-selected={activeTab === 'weather'} className={`tab-btn ${activeTab === 'weather' ? 'active' : ''}`} onClick={() => { setErrorMsg(null); onSelectTab('weather'); }}>
          3. Weather &amp; Airport Capacity
        </button>
      </div>

      {errorMsg && (
        <div className="error-box" role="alert" style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>{errorMsg}</span>
          <button type="button" className="icon-circle-btn" style={{ width: 28, height: 28 }} aria-label="Dismiss error" onClick={() => setErrorMsg(null)}>
            <X size={14} />
          </button>
        </div>
      )}
      {statusMsg && (
        <div className="status-banner" role="status">
          <span>{statusMsg}</span>
          <button type="button" className="icon-circle-btn" style={{ width: 28, height: 28 }} aria-label="Dismiss notice" onClick={() => setStatusMsg(null)}>
            <X size={14} />
          </button>
        </div>
      )}

      {/* ── TAB 1: EQUIPMENT CHANGES ────────────────────────────────────────── */}
      {activeTab === 'equipment' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
          <section className="grid-2" aria-label="Equipment examples">
            <div className="card-crisp" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <span className="cat-icon-box cat-catering" aria-hidden="true">
                  <Utensils size={19} />
                </span>
                <div>
                  <h2 style={{ margin: '0 0 3px 0', fontSize: '16px' }}>Add Extra Catering Truck</h2>
                  <p style={{ margin: 0, fontSize: '13px', color: 'var(--text-secondary)' }}>
                    Add 1 catering truck at {zoneName(4)} ({activeScenario.config_json.capacity?.['4:3'] ?? 2} → {(activeScenario.config_json.capacity?.['4:3'] ?? 2) + 1} trucks).
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={submitting}
                onClick={() => {
                  const target = Number(activeScenario.config_json.capacity?.['4:3'] ?? 2) + 1;
                  setEqRt(3);
                  setEqSp(4);
                  setEqNewCap(target);
                  void runEquipmentEval(4, 3, target);
                }}
              >
                Test impact
              </button>
            </div>

            <div className="card-crisp" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <span className="cat-icon-box cat-baggage" aria-hidden="true">
                  <Luggage size={19} />
                </span>
                <div>
                  <h2 style={{ margin: '0 0 3px 0', fontSize: '16px' }}>Add Extra Baggage Loader</h2>
                  <p style={{ margin: 0, fontSize: '13px', color: 'var(--text-secondary)' }}>
                    Add 1 baggage loader at {zoneName(2)} ({activeScenario.config_json.capacity?.['2:1'] ?? 3} → {(activeScenario.config_json.capacity?.['2:1'] ?? 3) + 1} loaders).
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={submitting}
                onClick={() => {
                  const target = Number(activeScenario.config_json.capacity?.['2:1'] ?? 3) + 1;
                  setEqRt(1);
                  setEqSp(2);
                  setEqNewCap(target);
                  void runEquipmentEval(2, 1, target);
                }}
              >
                Test impact
              </button>
            </div>
          </section>

          <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <h2 style={{ margin: 0, fontSize: '18px' }}>Adjust Concourse Equipment Fleet Size</h2>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '14px', alignItems: 'flex-end' }}>
              <div className="field-group">
                <label htmlFor="eq-rt" className="field-label">Equipment category</label>
                <select id="eq-rt" className="select" value={eqRt} onChange={(e) => setEqRt(Number(e.target.value))}>
                  {EQUIP_TYPES.map((rt) => (
                    <option key={rt} value={rt}>{resourceTypeName(rt)}</option>
                  ))}
                </select>
              </div>

              <div className="field-group">
                <label htmlFor="eq-sp" className="field-label">Concourse handling zone</label>
                <select id="eq-sp" className="select" value={eqSp} onChange={(e) => setEqSp(Number(e.target.value))}>
                  {[1, 2, 3, 4, 5].map((sp) => (
                    <option key={sp} value={sp}>
                      {zoneName(sp)} ({activeScenario.config_json.capacity?.[`${sp}:${eqRt}`] ?? 1} active)
                    </option>
                  ))}
                </select>
              </div>

              <div className="field-group">
                <label htmlFor="eq-qty" className="field-label">New fleet size</label>
                <input
                  id="eq-qty"
                  type="number"
                  min={1}
                  max={20}
                  className="input"
                  style={{ width: '110px' }}
                  value={eqNewCap}
                  onChange={(e) => setEqNewCap(Math.max(1, Math.min(20, Number(e.target.value) || 1)))}
                />
              </div>

              <button type="button" className="btn btn-primary" disabled={submitting} onClick={() => void runEquipmentEval(eqSp, eqRt, eqNewCap)}>
                <Truck size={16} />
                {eqJobStatus === 'queued' || eqJobStatus === 'running' ? 'Evaluating…' : 'Test fleet change'}
              </button>
            </div>

            {(eqJobStatus === 'queued' || eqJobStatus === 'running') && (
              <div className="status-banner" role="status">
                Calculating schedule impact across all 65 aircraft…
              </div>
            )}

            {eqResult && eqDelay !== undefined && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', borderTop: '1px solid var(--border-subtle)', paddingTop: '14px' }}>
                <div className="grid-3">
                  <div className="card-raised">
                    <div className="kpi-num" style={{ fontSize: '22px' }}>{baseDelay !== undefined ? formatDuration(baseDelay) : '—'}</div>
                    <div className="kpi-label">Current delay ({baseLateCount ?? '—'} late)</div>
                  </div>
                  <div className="card-raised">
                    <div className="kpi-num" style={{ fontSize: '22px', color: 'var(--olive-primary)' }}>{formatDuration(eqDelay)}</div>
                    <div className="kpi-label">Modified delay ({eqLateCount} late)</div>
                  </div>
                  <div className="card-raised">
                    <div className="kpi-num" style={{ fontSize: '22px', color: baseDelay !== undefined && eqDelay < baseDelay ? 'var(--green-ok)' : 'var(--text-primary)' }}>
                      {baseDelay !== undefined ? formatSignedDuration(eqDelay - baseDelay) : '—'}
                    </div>
                    <div className="kpi-label">Net fleet change</div>
                  </div>
                </div>
                {eqAffectedFlights.length > 0 && (
                  <div className="table-wrap" style={{ maxHeight: '240px', overflowY: 'auto' }}>
                    <table className="ops-table">
                      <thead>
                        <tr>
                          <th>Affected Flight</th>
                          <th className="right">Before</th>
                          <th className="right">After Change</th>
                          <th className="right">Impact</th>
                          <th className="right">Inspect</th>
                        </tr>
                      </thead>
                      <tbody>
                        {eqAffectedFlights.map((r) => (
                          <tr key={r.ta_id}>
                            <td style={{ fontWeight: 600 }}>{aircraftStandLabel(r.ta_id, r.stand_id)}</td>
                            <td className="right mono">{formatDuration(r.beforeDelay)}</td>
                            <td className="right mono">{formatDuration(r.afterDelay)}</td>
                            <td className="right mono">
                              <span className={`badge ${r.delta < 0 ? 'badge-ok' : 'badge-warn'}`}>
                                {formatSignedDuration(r.delta)}
                              </span>
                            </td>
                            <td className="right">
                              <button type="button" className="btn btn-sm" onClick={() => onNavigate('aircraft', { ta: String(r.ta_id) })}>
                                Inspect
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <div>
                  <button type="button" className="btn btn-sage btn-sm" onClick={() => void applyEquipmentConfig(eqSp, eqRt, eqNewCap)}>
                    Apply fleet update to Operations Centre
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* Secondary 35-pool Sweep Explorer */}
          <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '16px' }}>Find the most useful equipment upgrade (+1 sweep)</h3>
                <span style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>
                  Fast standard-schedule sensitivity sweep adding +1 unit across every team pool independently.
                </span>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => setShowSweep((v) => !v)}>
                {showSweep ? 'Hide 35-pool ranking' : `Show ranking (${bnPools.length} pools)`}
              </button>
            </div>
            {showSweep && bnPools.length > 0 && (
              <div className="table-wrap sticky-head" style={{ maxHeight: '320px', overflowY: 'auto' }}>
                <table className="ops-table">
                  <thead>
                    <tr>
                      <th>Equipment team</th>
                      <th className="right">Tested capacity</th>
                      <th className="right">Combined delay</th>
                      <th className="right">Standard delta</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bnPools.map((p) => (
                      <tr key={`${p.sp}-${p.resource_type}`}>
                        <td style={{ fontWeight: 500 }}>{formatTeamLabel(p.sp, p.resource_type)}</td>
                        <td className="right mono">{p.augmented_cap}</td>
                        <td className="right mono">{p.new_total_tardiness !== null ? formatDuration(p.new_total_tardiness) : '—'}</td>
                        <td className="right mono">
                          {p.delta_tardiness !== null && p.delta_tardiness < 0 ? (
                            <span className="badge badge-ok">{formatSignedDuration(p.delta_tardiness)}</span>
                          ) : (
                            'No change'
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* ── TAB 2: OPERATIONAL DISRUPTIONS ─────────────────────────────────── */}
      {activeTab === 'disruptions' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
          <section className="grid-2" aria-label="Disruption scenarios">
            <div className="card-crisp" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <span className="cat-icon-box cat-fuel" aria-hidden="true">
                  <Fuel size={19} />
                </span>
                <div>
                  <h2 style={{ margin: '0 0 3px 0', fontSize: '16px' }}>Fuel Vehicle Breakdown</h2>
                  <p style={{ margin: 0, fontSize: '13px', color: 'var(--text-secondary)' }}>
                    {zoneName(2)} loses 1 fuel tanker ({activeScenario.config_json.capacity?.['2:4'] ?? 2} → 1 truck active).
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={submitting}
                onClick={() => {
                  setDType('fuel_shortage');
                  setDisSp(2);
                  setDisRt(4);
                  setDisRemCap(1);
                  void runDisruption('fuel_shortage', { sp: 2, rt: 4, rem: 1 });
                }}
              >
                Simulate outage
              </button>
            </div>

            <div className="card-crisp" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <span className="cat-icon-box cat-delay" aria-hidden="true">
                  <Clock size={19} />
                </span>
                <div>
                  <h2 style={{ margin: '0 0 3px 0', fontSize: '16px' }}>Late Aircraft Arrival (+20 min)</h2>
                  <p style={{ margin: 0, fontSize: '13px', color: 'var(--text-secondary)' }}>
                    {turnarounds[0] ? aircraftStandLabel(turnarounds[0].turnaround_id, turnarounds[0].stand_id) : 'First aircraft'} touches down 20 minutes late.
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={submitting || turnarounds.length === 0}
                onClick={() => {
                  const ta = turnarounds[0]?.turnaround_id ?? 1;
                  setDType('delayed_arrival');
                  setDisTaId(ta);
                  setDisLateMin(20);
                  void runDisruption('delayed_arrival', { taId: ta, late: 20 });
                }}
              >
                Simulate delay
              </button>
            </div>
          </section>

          <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <h2 style={{ margin: 0, fontSize: '18px' }}>Test Custom Operational Disruption</h2>
            <p style={{ margin: 0, fontSize: '13px', color: 'var(--text-secondary)' }}>
              See how standard operations absorb a disruption compared with re-optimizing crew schedules using CP-SAT.
            </p>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '14px', alignItems: 'flex-end' }}>
              <div className="field-group">
                <label htmlFor="dis-what" className="field-label">What happened?</label>
                <select
                  id="dis-what"
                  className="select"
                  value={dType}
                  onChange={(e) => {
                    clearDisResult();
                    setDType(e.target.value as typeof dType);
                  }}
                >
                  <option value="fuel_shortage">Vehicle / equipment breakdown</option>
                  <option value="delayed_arrival">Aircraft arrives late</option>
                  <option value="longer_task">Ground service takes longer</option>
                </select>
              </div>

              {dType === 'fuel_shortage' && (
                <>
                  <div className="field-group">
                    <label htmlFor="dis-rt" className="field-label">Affected equipment</label>
                    <select id="dis-rt" className="select" value={disRt} onChange={(e) => { clearDisResult(); setDisRt(Number(e.target.value)); }}>
                      {EQUIP_TYPES.map((rt) => (
                        <option key={rt} value={rt}>{resourceTypeName(rt)}</option>
                      ))}
                    </select>
                  </div>
                  <div className="field-group">
                    <label htmlFor="dis-prov" className="field-label">Concourse handling zone</label>
                    <select id="dis-prov" className="select" value={disSp} onChange={(e) => { clearDisResult(); setDisSp(Number(e.target.value)); }}>
                      {[1, 2, 3, 4, 5].map((sp) => (
                        <option key={sp} value={sp}>{zoneName(sp)} ({activeScenario.config_json.capacity?.[`${sp}:${disRt}`] ?? 1} normal)</option>
                      ))}
                    </select>
                  </div>
                  <div className="field-group">
                    <label htmlFor="dis-rem" className="field-label">Working vehicles during outage</label>
                    <select id="dis-rem" className="select" value={disRemCap} onChange={(e) => { clearDisResult(); setDisRemCap(Number(e.target.value)); }}>
                      {Array.from({ length: Math.max(1, disPoolBaseCap) }, (_, i) => i + 1).map((n) => (
                        <option key={n} value={n}>
                          {n} of {disPoolBaseCap} active
                        </option>
                      ))}
                    </select>
                  </div>
                </>
              )}

              {dType === 'delayed_arrival' && (
                <>
                  <div className="field-group">
                    <label htmlFor="dis-arr-ac" className="field-label">Aircraft</label>
                    <select id="dis-arr-ac" className="select" value={disTaId} onChange={(e) => { clearDisResult(); setDisTaId(Number(e.target.value)); }}>
                      {turnarounds.map((t) => (
                        <option key={t.turnaround_id} value={t.turnaround_id}>{aircraftStandLabel(t.turnaround_id, t.stand_id)}</option>
                      ))}
                    </select>
                  </div>
                  <div className="field-group">
                    <label htmlFor="dis-arr-m" className="field-label">Arrival delay (min)</label>
                    <input id="dis-arr-m" type="number" min={1} max={180} className="input" style={{ width: '100px' }} value={disLateMin} onChange={(e) => { clearDisResult(); setDisLateMin(Math.max(1, Number(e.target.value) || 20)); }} />
                  </div>
                </>
              )}

              {dType === 'longer_task' && (
                <>
                  <div className="field-group">
                    <label htmlFor="dis-ac" className="field-label">Aircraft</label>
                    <select id="dis-ac" className="select" value={disTaId} onChange={(e) => { clearDisResult(); setDisTaId(Number(e.target.value)); }}>
                      {turnarounds.map((t) => (
                        <option key={t.turnaround_id} value={t.turnaround_id}>{aircraftStandLabel(t.turnaround_id, t.stand_id)}</option>
                      ))}
                    </select>
                  </div>
                  <div className="field-group">
                    <label htmlFor="dis-step" className="field-label">Activity</label>
                    <select id="dis-step" className="select" value={disTaskId} onChange={(e) => { clearDisResult(); setDisTaskId(Number(e.target.value)); }}>
                      {tasksForDisTa.map((t) => (
                        <option key={t.op_id} value={t.op_id}>{friendlyTaskName(t.operation_name)} ({t.duration}m)</option>
                      ))}
                    </select>
                  </div>
                  <div className="field-group">
                    <label htmlFor="dis-ext" className="field-label">Extra time (min)</label>
                    <input id="dis-ext" type="number" min={1} max={120} className="input" style={{ width: '100px' }} value={disExtraMin} onChange={(e) => { clearDisResult(); setDisExtraMin(Math.max(1, Number(e.target.value) || 15)); }} />
                  </div>
                </>
              )}

              <button type="button" className="btn btn-primary" disabled={submitting || recStatus === 'queued' || recStatus === 'running'} onClick={() => void runDisruption(dType)}>
                <Wrench size={16} />
                {recStatus === 'queued' || recStatus === 'running' ? 'Testing impact…' : 'Test impact'}
              </button>
            </div>

            {(recStatus === 'queued' || recStatus === 'running') && (
              <div className="status-banner" role="status">Running disruption recovery optimization…</div>
            )}

            {!recKpis ? (
              <p style={{ margin: 0, fontSize: '13.5px', color: 'var(--text-secondary)' }}>
                Choose parameters above and click &ldquo;Test impact&rdquo; to see affected flights and recovery savings.
              </p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', borderTop: '1px solid var(--border-subtle)', paddingTop: '14px' }}>
                <div className="grid-3">
                  <div className="card-raised">
                    <div className="kpi-num" style={{ fontSize: '22px' }}>{baseDelay !== undefined ? formatDuration(baseDelay) : '—'}</div>
                    <div className="kpi-label">Before disruption ({baseLateCount ?? '—'} late)</div>
                  </div>
                  <div className="card-raised">
                    <div className="kpi-num" style={{ fontSize: '22px', color: 'var(--amber-warn)' }}>{recGreedyDelay !== undefined ? formatDuration(recGreedyDelay) : '—'}</div>
                    <div className="kpi-label">Disrupted · Standard policy ({recItem?.metrics?.candidates?.greedy?.num_late ?? '—'} late)</div>
                  </div>
                  <div className="card-raised">
                    <div className="kpi-num" style={{ fontSize: '22px', color: 'var(--olive-primary)' }}>{recBestDelay !== undefined ? formatDuration(recBestDelay) : '—'}</div>
                    <div className="kpi-label">
                      Disrupted · CP-SAT recovery ({recKpis.num_late} late)
                      {recGreedyDelay !== undefined && recBestDelay !== undefined && recGreedyDelay > recBestDelay
                        ? ` · saves ${formatDuration(recGreedyDelay - recBestDelay)}`
                        : ''}
                    </div>
                  </div>
                </div>

                {disAffectedFlights.length > 0 && (
                  <div className="table-wrap" style={{ maxHeight: '260px', overflowY: 'auto' }}>
                    <table className="ops-table">
                      <thead>
                        <tr>
                          <th>Most Affected Flights</th>
                          <th className="right">Before</th>
                          <th className="right">Unrecovered</th>
                          <th className="right">With Recovery</th>
                          <th className="right">Inspect</th>
                        </tr>
                      </thead>
                      <tbody>
                        {disAffectedFlights.map((r) => (
                          <tr key={r.ta_id}>
                            <td style={{ fontWeight: 600 }}>{aircraftStandLabel(r.ta_id, r.stand_id)}</td>
                            <td className="right mono">{formatDuration(r.beforeDelay)}</td>
                            <td className="right mono">
                              <span className={r.standardDisrupted > r.beforeDelay ? 'badge badge-warn' : ''}>
                                {formatDuration(r.standardDisrupted)}
                              </span>
                            </td>
                            <td className="right mono">
                              <span className={r.recoveredDelay < r.standardDisrupted ? 'badge badge-ok' : ''}>
                                {formatDuration(r.recoveredDelay)}
                              </span>
                            </td>
                            <td className="right">
                              <button type="button" className="btn btn-sm" onClick={() => onNavigate('aircraft', { ta: String(r.ta_id) })}>
                                Inspect
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      )}

      {/* ── TAB 3: WEATHER & AIRPORT CAPACITY ───────────────────────────────── */}
      {activeTab === 'weather' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
          <section className="grid-2" aria-label="Weather examples">
            <div className="card-crisp" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <span className="cat-icon-box cat-baggage" aria-hidden="true">
                  <CloudRain size={19} />
                </span>
                <div>
                  <h2 style={{ margin: '0 0 3px 0', fontSize: '16px' }}>Heavy Rainfall</h2>
                  <p style={{ margin: 0, fontSize: '13px', color: 'var(--text-secondary)' }}>
                    25% slower ramp servicing, 15m departure hold, 60 usable + 5 overflow stands.
                  </p>
                </div>
              </div>
              <button type="button" className="btn btn-primary btn-sm" disabled={weatherRunning} onClick={() => void runWeatherPreset('heavy_rain')}>
                Simulate rain
              </button>
            </div>

            <div className="card-crisp" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <span className="cat-icon-box cat-weather" aria-hidden="true">
                  <CloudFog size={19} />
                </span>
                <div>
                  <h2 style={{ margin: '0 0 3px 0', fontSize: '16px' }}>Dense Fog</h2>
                  <p style={{ margin: 0, fontSize: '13px', color: 'var(--text-secondary)' }}>
                    60m departure hold starting at 45m, 52 usable + 6 overflow stands, +3 extra arrivals.
                  </p>
                </div>
              </div>
              <button type="button" className="btn btn-primary btn-sm" disabled={weatherRunning} onClick={() => void runWeatherPreset('dense_fog')}>
                Simulate fog
              </button>
            </div>
          </section>

          <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <h2 style={{ margin: 0, fontSize: '18px' }}>Weather &amp; Stand Capacity Controls</h2>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '14px', alignItems: 'flex-end' }}>
              <div className="field-group">
                <label htmlFor="w-hold-s" className="field-label">Hold starts (min)</label>
                <input id="w-hold-s" type="number" min={0} max={500} className="input" style={{ width: '105px' }} value={holdStart} onChange={(e) => { setWeatherType('custom'); setHoldStart(Math.max(0, Number(e.target.value) || 0)); }} />
              </div>
              <div className="field-group">
                <label htmlFor="w-hold-d" className="field-label">Hold length (min)</label>
                <input id="w-hold-d" type="number" min={0} max={240} className="input" style={{ width: '105px' }} value={holdDuration} onChange={(e) => { setWeatherType('custom'); setHoldDuration(Math.max(0, Number(e.target.value) || 0)); }} />
              </div>
              <div className="field-group">
                <label htmlFor="w-mult" className="field-label">Service slowdown</label>
                <select id="w-mult" className="select" value={serviceMult} onChange={(e) => { setWeatherType('custom'); setServiceMult(Number(e.target.value)); }}>
                  <option value={1.0}>Normal speed (1.0x)</option>
                  <option value={1.15}>Light restriction (1.15x)</option>
                  <option value={1.25}>Heavy rain (1.25x)</option>
                  <option value={1.5}>Severe storm (1.50x)</option>
                </select>
              </div>
              <div className="field-group">
                <label htmlFor="w-us" className="field-label">Usable stands</label>
                <input id="w-us" type="number" min={10} max={100} className="input" style={{ width: '105px' }} value={usableStands} onChange={(e) => { setWeatherType('custom'); setUsableStands(Math.max(10, Number(e.target.value) || 10)); }} />
              </div>
              <div className="field-group">
                <label htmlFor="w-ov" className="field-label">Overflow stands</label>
                <input id="w-ov" type="number" min={0} max={40} className="input" style={{ width: '105px' }} value={overflowStands} onChange={(e) => { setWeatherType('custom'); setOverflowStands(Math.max(0, Number(e.target.value) || 0)); }} />
              </div>
              <div className="field-group">
                <label htmlFor="w-ex" className="field-label">Extra arrivals</label>
                <input id="w-ex" type="number" min={0} max={20} className="input" style={{ width: '105px' }} value={extraArrivals} onChange={(e) => { setWeatherType('custom'); setExtraArrivals(Math.max(0, Math.min(20, Number(e.target.value) || 0))); }} />
              </div>

              <button
                type="button"
                className="btn btn-primary"
                disabled={weatherRunning}
                onClick={() => void executeWeather(weatherType, holdStart, holdDuration, serviceMult, usableStands, overflowStands, extraArrivals)}
              >
                <CloudRain size={16} />
                {weatherRunning ? 'Simulating…' : 'Run weather simulation'}
              </button>
            </div>

            {weatherRes && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', borderTop: '1px solid var(--border-subtle)', paddingTop: '14px' }}>
                <div className="status-banner" style={{ background: 'var(--amber-bg)' }}>
                  <span style={{ fontSize: '13.5px' }}>
                    <strong>Active simulation:</strong> Departure ground hold from {weatherRes.policy.hold_start}m to{' '}
                    {weatherRes.policy.hold_end}m ({weatherRes.policy.usable_stands} primary + {weatherRes.policy.overflow_stands} overflow stands).
                  </span>
                  {session && (
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => void applyWeatherToSession()}>
                      Apply to Operations Centre <ArrowRight size={14} />
                    </button>
                  )}
                </div>

                <div className="grid-4">
                  <div className="card-raised">
                    <div className="kpi-num" style={{ fontSize: '22px' }}>
                      {weatherRes.summary.peak_occupancy} / {weatherRes.policy.total_modeled_stands}
                    </div>
                    <div className="kpi-label">Peak stand occupancy (usable + overflow)</div>
                  </div>
                  <div className="card-raised">
                    <div className="kpi-num" style={{ fontSize: '22px', color: 'var(--amber-warn)' }}>
                      {weatherRes.summary.max_waiting_queue}
                    </div>
                    <div className="kpi-label">Peak waiting queue ({weatherRes.summary.held_departures_count} held departures)</div>
                  </div>
                  <div className="card-raised">
                    <div className="kpi-num" style={{ fontSize: '22px' }}>
                      {formatDuration(weatherRes.summary.total_delay_minutes)}
                    </div>
                    <div className="kpi-label">Simulated combined delay ({weatherRes.summary.late_aircraft} aircraft)</div>
                  </div>
                  <div className="card-raised">
                    <div className="kpi-num" style={{ fontSize: '22px', color: 'var(--olive-primary)' }}>
                      {weatherRes.summary.backlog_clearance_minute}m
                    </div>
                    <div className="kpi-label">Queue cleared time</div>
                  </div>
                </div>

                {/* Stand Occupancy & Queue SVG Time Series */}
                <div>
                  <h3 style={{ margin: '0 0 8px 0', fontSize: '15px' }}>Stand Occupancy &amp; Waiting Queue Over Simulated Time</h3>
                  {(() => {
                    const pts = weatherRes.occupancy_series;
                    const maxT = Math.max(1, ...pts.map((p) => p.t));
                    const maxY = Math.max(1, weatherRes.policy.total_modeled_stands, ...pts.map((p) => p.occupied_stands + p.waiting_queue));
                    const occPath = pts
                      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${46 + (p.t / maxT) * 580} ${170 - (p.occupied_stands / maxY) * 140}`)
                      .join(' ');
                    const waitPath = pts
                      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${46 + (p.t / maxT) * 580} ${170 - (p.waiting_queue / maxY) * 140}`)
                      .join(' ');
                    const holdX1 = 46 + (weatherRes.policy.hold_start / maxT) * 580;
                    const holdX2 = 46 + (weatherRes.policy.hold_end / maxT) * 580;
                    const capY = 170 - (weatherRes.policy.usable_stands / maxY) * 140;

                    return (
                      <svg viewBox="0 0 650 200" role="img" aria-label="Stand occupancy and waiting queue over time" style={{ width: '100%', maxWidth: '720px', height: 'auto', background: 'var(--bg-canvas)', borderRadius: '8px', border: '1px solid var(--border-subtle)' }}>
                        {weatherRes.policy.hold_duration > 0 && (
                          <rect x={holdX1} y="16" width={Math.max(2, holdX2 - holdX1)} height="154" fill="var(--amber-bg)" opacity="0.85" />
                        )}
                        <line x1="46" y1={capY} x2="626" y2={capY} stroke="var(--brick-crit)" strokeDasharray="4 4" strokeWidth="1.5" />
                        <text x="52" y={capY - 5} fontSize="10.5" fill="var(--brick-crit)" fontWeight="600">
                          Usable stands ({weatherRes.policy.usable_stands})
                        </text>
                        <path d={occPath} fill="none" stroke="var(--olive-primary)" strokeWidth="2.5" />
                        <path d={waitPath} fill="none" stroke="var(--amber-warn)" strokeWidth="2.5" />
                        <line x1="46" y1="170" x2="626" y2="170" stroke="var(--border-strong)" />
                        <text x="46" y="188" fontSize="11" fill="var(--text-muted)">0m</text>
                        <text x="320" y="188" fontSize="11" fill="var(--text-muted)">{Math.round(maxT / 2)}m</text>
                        <text x="595" y="188" fontSize="11" fill="var(--text-muted)">{maxT}m</text>
                        <text x="8" y="28" fontSize="11" fill="var(--text-muted)">{maxY}</text>
                        <text x="20" y="172" fontSize="11" fill="var(--text-muted)">0</text>
                      </svg>
                    );
                  })()}
                  <div style={{ display: 'flex', gap: '16px', fontSize: '12px', color: 'var(--text-secondary)', marginTop: '6px' }}>
                    <span>Blue line: Occupied stands</span>
                    <span>Amber line: Aircraft in stand admission queue</span>
                    <span>Shaded zone: Active departure suspension</span>
                  </div>
                </div>

                <div>
                  <button type="button" className="chip-btn" onClick={() => onNavigate('operations')}>
                    Open Operations Centre live map <ArrowRight size={14} />
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </>
  );
}
