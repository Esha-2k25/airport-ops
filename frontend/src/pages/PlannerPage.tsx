import { useEffect, useMemo, useState } from 'react';
import { Play } from 'lucide-react';
import { api } from '../api/client';
import { SingleAircraftTimeline } from '../components/SingleAircraftTimeline';
import type {
  BottleneckPoolResult,
  CandidateSummary,
  JobRecord,
  JobResultsResponse,
  PerPushbackKPI,
  PlannerTabId,
  Scenario,
  ScheduleKPIs,
  TaskInterval,
  TaskRow,
  TurnaroundRow,
} from '../types/api';
import { PROFILE_LABELS } from '../utils/domain';
import {
  aircraftStandLabel,
  formatLastRun,
  formatUserError,
  friendlyTaskName,
  plainResourceName,
} from '../utils/plainText';

interface PlannerPageProps {
  activeScenario: Scenario | null;
  jobs: JobRecord[];
  activeTab: PlannerTabId;
  onSelectTab: (tab: PlannerTabId) => void;
  onSubmitJob: (payload: Record<string, unknown>) => Promise<string | null>;
}

function buildDisruptionKey(
  scenarioId: string | undefined,
  dType: 'fuel_shortage' | 'longer_task' | 'delayed_arrival',
  provider: number,
  remainingVehicles: number,
  disTaId: number,
  disTaskId: number,
  extraMin: number,
  lateArrivalMin: number,
  recBuffer: number
): string {
  if (!scenarioId) return '';
  if (dType === 'fuel_shortage') {
    return `${scenarioId}|fuel_shortage|p=${provider}|cap=${Math.max(1, remainingVehicles)}|buf=${recBuffer}`;
  }
  if (dType === 'longer_task') {
    return `${scenarioId}|longer_task|ta=${disTaId}|task=${disTaskId}|ext=${Math.max(1, extraMin)}|buf=${recBuffer}`;
  }
  return `${scenarioId}|delayed_arrival|ta=${disTaId}|late=${Math.max(1, lateArrivalMin)}|buf=${recBuffer}`;
}

function resultDisruptionKey(
  res: JobResultsResponse | null,
  scenarioId: string | undefined,
  tasks: TaskRow[]
): string | null {
  const item = res?.results?.[0];
  const dis = item?.metrics?.disruption;
  if (!scenarioId || !dis || !dis.disruption_type) return null;
  const params = dis.parameters || {};
  const buf = Number(item.metrics?.target_buffer ?? 0);
  if (dis.disruption_type === 'fuel_shortage') {
    return `${scenarioId}|fuel_shortage|p=${Number(params.provider ?? 2)}|cap=${Math.max(1, Number(params.new_capacity ?? 1))}|buf=${buf}`;
  }
  if (dis.disruption_type === 'longer_task') {
    const taskId = Number(params.task_id ?? 0);
    const taskRow = tasks.find((t) => t.op_id === taskId);
    if (!taskRow) return null;
    return `${scenarioId}|longer_task|ta=${taskRow.turnaround_id}|task=${taskId}|ext=${Math.max(1, Number(params.extra_duration ?? 1))}|buf=${buf}`;
  }
  if (dis.disruption_type === 'delayed_arrival') {
    return `${scenarioId}|delayed_arrival|ta=${Number(params.turnaround_id ?? 0)}|late=${Math.max(1, Number(params.delay_minutes ?? 1))}|buf=${buf}`;
  }
  return null;
}

export function PlannerPage({
  activeScenario,
  jobs,
  activeTab,
  onSelectTab,
  onSubmitJob,
}: PlannerPageProps) {
  // ── Shared Error / Submission ─────────────────────────────────────────────
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // ── Tab 1: Best plan state ────────────────────────────────────────────────
  const scheduleJobs = useMemo(() => jobs.filter((j) => j.job_type === 'schedule'), [jobs]);
  const [schedJobId, setSchedJobId] = useState('');
  const [schedResult, setSchedResult] = useState<JobResultsResponse | null>(null);
  const [selectedTaId, setSelectedTaId] = useState<number | null>(null);
  const [profile, setProfile] = useState('default');
  const [runCpsat, setRunCpsat] = useState(true);
  const [timeLimitSec, setTimeLimitSec] = useState(15);
  const [targetBuffer, setTargetBuffer] = useState(0);

  // ── Tab 2: Test a change state ────────────────────────────────────────────
  const [changeMode, setChangeMode] = useState<'add-equipment' | 'disruption'>('add-equipment');
  const bnJobs = useMemo(() => jobs.filter((j) => j.job_type === 'bottleneck'), [jobs]);
  const [bnJobId, setBnJobId] = useState('');
  const [bnResult, setBnResult] = useState<JobResultsResponse | null>(null);
  const [showAllEquip, setShowAllEquip] = useState(false);

  const recJobs = useMemo(() => jobs.filter((j) => j.job_type === 'recovery'), [jobs]);
  const [recJobId, setRecJobId] = useState('');
  const [recResult, setRecResult] = useState<JobResultsResponse | null>(null);
  const [allowRecAutoSelect, setAllowRecAutoSelect] = useState(true);
  const [submittedRecKey, setSubmittedRecKey] = useState('');
  const [turnarounds, setTurnarounds] = useState<TurnaroundRow[]>([]);
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [dType, setDType] = useState<'fuel_shortage' | 'longer_task' | 'delayed_arrival'>('fuel_shortage');
  const [provider, setProvider] = useState(2);
  const [remainingVehicles, setRemainingVehicles] = useState(1);
  const [disTaId, setDisTaId] = useState(1);
  const [disTaskId, setDisTaskId] = useState(5);
  const [extraMin, setExtraMin] = useState(15);
  const [lateArrivalMin, setLateArrivalMin] = useState(20);
  const [recBuffer, setRecBuffer] = useState(0);

  const currentDisruptionKey = useMemo(
    () =>
      buildDisruptionKey(
        activeScenario?.id,
        dType,
        provider,
        remainingVehicles,
        disTaId,
        disTaskId,
        extraMin,
        lateArrivalMin,
        recBuffer
      ),
    [activeScenario?.id, dType, provider, remainingVehicles, disTaId, disTaskId, extraMin, lateArrivalMin, recBuffer]
  );

  const invalidateDisruptionResult = () => {
    setAllowRecAutoSelect(false);
    setSubmittedRecKey('');
    setRecJobId('');
    setRecResult(null);
    setErrorMsg(null);
  };

  // ── Tab 3: Delay risk state ───────────────────────────────────────────────
  const riskJobs = useMemo(() => jobs.filter((j) => j.job_type === 'risk_simulation'), [jobs]);
  const [riskJobId, setRiskJobId] = useState('');
  const [riskResult, setRiskResult] = useState<JobResultsResponse | null>(null);
  const [riskLevel, setRiskLevel] = useState<'medium' | 'high'>('medium');
  const [riskRuns, setRiskRuns] = useState(500);
  const [riskSeed, setRiskSeed] = useState(42);

  // Auto-select latest succeeded jobs for each job type
  useEffect(() => {
    const ok = scheduleJobs.find((j) => j.status === 'succeeded');
    if (ok && (!schedJobId || scheduleJobs.find((j) => j.id === schedJobId)?.status !== 'succeeded')) {
      setSchedJobId(ok.id);
    } else if (!ok && scheduleJobs.length === 0) {
      setSchedJobId('');
      setSchedResult(null);
    }
  }, [scheduleJobs, schedJobId]);

  useEffect(() => {
    const ok = bnJobs.find((j) => j.status === 'succeeded');
    if (ok && (!bnJobId || bnJobs.find((j) => j.id === bnJobId)?.status !== 'succeeded')) {
      setBnJobId(ok.id);
    } else if (!ok && bnJobs.length === 0) {
      setBnJobId('');
      setBnResult(null);
    }
  }, [bnJobs, bnJobId]);

  useEffect(() => {
    setAllowRecAutoSelect(true);
    setSubmittedRecKey('');
    setRecJobId('');
    setRecResult(null);
  }, [activeScenario?.id]);

  useEffect(() => {
    if (!allowRecAutoSelect) return;
    const ok = recJobs.find((j) => j.status === 'succeeded');
    if (ok && (!recJobId || recJobs.find((j) => j.id === recJobId)?.status !== 'succeeded')) {
      setRecJobId(ok.id);
    } else if (!ok && recJobs.length === 0) {
      setRecJobId('');
      setRecResult(null);
    }
  }, [recJobs, recJobId, allowRecAutoSelect]);

  useEffect(() => {
    const ok = riskJobs.find((j) => j.status === 'succeeded');
    if (ok && (!riskJobId || riskJobs.find((j) => j.id === riskJobId)?.status !== 'succeeded')) {
      setRiskJobId(ok.id);
    } else if (!ok && riskJobs.length === 0) {
      setRiskJobId('');
      setRiskResult(null);
    }
  }, [riskJobs, riskJobId]);

  // Fetch turnaround/task options for disruptions when scenario changes
  useEffect(() => {
    if (!activeScenario) return;
    Promise.all([api.getTurnarounds(activeScenario.id), api.getTasks(activeScenario.id)])
      .then(([ta, tk]) => {
        setTurnarounds(ta.turnarounds);
        setTasks(tk.tasks);
        if (ta.turnarounds.length > 0) setDisTaId(ta.turnarounds[0].turnaround_id);
        const nonPb = tk.tasks.find((t) => !t.is_pushback);
        if (nonPb) setDisTaskId(nonPb.op_id);
      })
      .catch(() => {});
  }, [activeScenario?.id]);

  // Fetch results on ID/status transitions
  const schedStatus = scheduleJobs.find((j) => j.id === schedJobId)?.status;
  useEffect(() => {
    if (!schedJobId || schedStatus === 'queued' || schedStatus === 'running') return;
    api.getJobResults(schedJobId, true).then(setSchedResult).catch(() => setSchedResult(null));
  }, [schedJobId, schedStatus]);

  const bnStatus = bnJobs.find((j) => j.id === bnJobId)?.status;
  useEffect(() => {
    if (!bnJobId || bnStatus === 'queued' || bnStatus === 'running') return;
    api.getJobResults(bnJobId, false).then(setBnResult).catch(() => setBnResult(null));
  }, [bnJobId, bnStatus]);

  const recStatus = recJobs.find((j) => j.id === recJobId)?.status;
  useEffect(() => {
    if (!recJobId || recStatus === 'queued' || recStatus === 'running') return;
    let cancelled = false;
    const expectedKey = currentDisruptionKey;
    api
      .getJobResults(recJobId, false)
      .then((res) => {
        if (cancelled) return;
        const rKey = resultDisruptionKey(res, activeScenario?.id, tasks);
        if (rKey && rKey === expectedKey) {
          setRecResult(res);
        } else {
          setRecResult(null);
        }
      })
      .catch(() => {
        if (!cancelled) setRecResult(null);
      });
    return () => {
      cancelled = true;
    };
  }, [recJobId, recStatus, currentDisruptionKey, activeScenario?.id, tasks]);

  const riskStatus = riskJobs.find((j) => j.id === riskJobId)?.status;
  useEffect(() => {
    if (!riskJobId || riskStatus === 'queued' || riskStatus === 'running') return;
    api.getJobResults(riskJobId, false).then(setRiskResult).catch(() => setRiskResult(null));
  }, [riskJobId, riskStatus]);

  // Derived Best Plan data
  const schedItem = schedResult?.results?.[0];
  const schedKpis: ScheduleKPIs | undefined = schedItem?.metrics?.kpis;
  const candidates: { greedy?: CandidateSummary; cpsat?: CandidateSummary | null } | undefined =
    schedItem?.metrics?.candidates;
  const intervals: TaskInterval[] = schedItem?.intervals ?? [];

  const pbByTa = useMemo(() => {
    const map = new Map<number, PerPushbackKPI>();
    schedKpis?.per_pushback?.forEach((p) => map.set(p.ta_id, p));
    return map;
  }, [schedKpis]);

  const aircraftList = useMemo(() => {
    const map = new Map<number, { taId: number; standId: number; lateMin?: number }>();
    intervals.forEach((iv) => {
      if (!map.has(iv.turnaround_id)) {
        const pb = pbByTa.get(iv.turnaround_id);
        map.set(iv.turnaround_id, {
          taId: iv.turnaround_id,
          standId: iv.stand_id,
          lateMin: pb?.orig_tardiness,
        });
      }
    });
    return Array.from(map.values()).sort((a, b) => a.taId - b.taId);
  }, [intervals, pbByTa]);

  useEffect(() => {
    if (aircraftList.length > 0 && (selectedTaId === null || !aircraftList.some((a) => a.taId === selectedTaId))) {
      setSelectedTaId(aircraftList[0].taId);
    }
  }, [aircraftList, selectedTaId]);

  const activeTaId = selectedTaId ?? aircraftList[0]?.taId ?? null;
  const activeTaTasks = useMemo(
    () => (activeTaId === null ? [] : intervals.filter((iv) => iv.turnaround_id === activeTaId)),
    [intervals, activeTaId]
  );

  // Providers & valid vehicle counts for fuel shortage (prevent 0!)
  const fuelCountForProvider = useMemo(() => {
    const capMap = activeScenario?.config_json?.capacity ?? {};
    return Math.max(1, Number(capMap[`${provider}:4`] ?? 2));
  }, [activeScenario, provider]);

  useEffect(() => {
    if (remainingVehicles < 1) setRemainingVehicles(1);
    else if (remainingVehicles > fuelCountForProvider) setRemainingVehicles(Math.max(1, fuelCountForProvider - 1));
  }, [fuelCountForProvider, remainingVehicles]);

  const tasksForDisTa = useMemo(
    () => tasks.filter((t) => t.turnaround_id === disTaId && !t.is_pushback),
    [tasks, disTaId]
  );

  useEffect(() => {
    if (tasksForDisTa.length > 0 && !tasksForDisTa.some((t) => t.op_id === disTaskId)) {
      setDisTaskId(tasksForDisTa[0].op_id);
    }
  }, [tasksForDisTa, disTaskId]);

  if (!activeScenario) {
    return (
      <div>
        <h1 className="page-headline">Loading planner...</h1>
      </div>
    );
  }

  const runningSchedule = scheduleJobs.some((j) => j.status === 'queued' || j.status === 'running');
  const runningBn = bnJobs.some((j) => j.status === 'queued' || j.status === 'running');
  const runningRec = recJobs.some((j) => j.status === 'queued' || j.status === 'running');
  const runningRisk = riskJobs.some((j) => j.status === 'queued' || j.status === 'running');

  const submitBestPlan = async (useDefaults: boolean) => {
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const id = await onSubmitJob({
        scenario_id: activeScenario.id,
        job_type: 'schedule',
        profile: useDefaults ? 'default' : profile,
        capacity_overrides: {},
        target_buffer: useDefaults ? 0 : targetBuffer,
        time_limit_sec: useDefaults ? 15 : timeLimitSec,
        run_cpsat: useDefaults ? true : runCpsat,
      });
      if (id) setSchedJobId(id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not run best plan');
    } finally {
      setSubmitting(false);
    }
  };

  const submitEquipmentCheck = async () => {
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const id = await onSubmitJob({
        scenario_id: activeScenario.id,
        job_type: 'bottleneck',
        profile: 'default',
        capacity_overrides: {},
        target_buffer: 0,
      });
      if (id) setBnJobId(id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not check extra equipment');
    } finally {
      setSubmitting(false);
    }
  };

  const submitDisruptionCheck = async () => {
    setSubmitting(true);
    setErrorMsg(null);
    setAllowRecAutoSelect(false);
    setRecResult(null);
    const submittedKey = currentDisruptionKey;
    setSubmittedRecKey(submittedKey);
    try {
      const parameters: Record<string, number> =
        dType === 'fuel_shortage'
          ? { provider, new_capacity: Math.max(1, remainingVehicles) }
          : dType === 'longer_task'
            ? { task_id: disTaskId, extra_duration: Math.max(1, extraMin) }
            : { turnaround_id: disTaId, delay_minutes: Math.max(1, lateArrivalMin) };

      const disName =
        dType === 'fuel_shortage'
          ? `Provider ${provider} has ${remainingVehicles} fuel vehicle`
          : dType === 'longer_task'
            ? `Step needs +${extraMin} minutes`
            : `${aircraftStandLabel(disTaId)} arrives ${lateArrivalMin} min late`;

      const created = await api.createDisruption(activeScenario.id, {
        name: disName,
        disruption_type: dType,
        parameters,
      });

      const id = await onSubmitJob({
        scenario_id: activeScenario.id,
        job_type: 'recovery',
        profile: 'default',
        capacity_overrides: {},
        disruption_id: created.disruption_id,
        target_buffer: recBuffer,
        time_limit_sec: 15,
      });
      if (id && submittedKey === currentDisruptionKey) {
        setRecJobId(id);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not test change');
    } finally {
      setSubmitting(false);
    }
  };

  const submitRiskCheck = async (useDefaults: boolean) => {
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const lvl = useDefaults ? 'medium' : riskLevel;
      const runs = useDefaults ? 500 : riskRuns;
      const seedVal = useDefaults ? 42 : riskSeed;
      const id = await onSubmitJob({
        scenario_id: activeScenario.id,
        job_type: 'risk_simulation',
        profile: 'default',
        capacity_overrides: {},
        target_buffer: 0,
        uncertainty_level: lvl,
        n_runs: runs,
        seed: seedVal,
        batch_key: `${lvl}_s${seedVal}_${runs}_${Date.now()}`,
      });
      if (id) setRiskJobId(id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not check delay risk');
    } finally {
      setSubmitting(false);
    }
  };

  const formattedError = errorMsg ? formatUserError(errorMsg) : null;

  // Derived KPIs for Tab 1
  const greedyDelay = candidates?.greedy?.total_tardiness ?? null;
  const bestDelay = schedKpis?.total_orig_tardiness ?? null;
  const savedMin = greedyDelay !== null && bestDelay !== null ? Math.max(0, greedyDelay - bestDelay) : null;
  const solverBound = schedKpis?.solver_bound ?? null;
  const gapMin = schedKpis?.gap_minutes ?? null;
  const gapPct = schedKpis?.gap_pct ?? null;
  const schedFinishedAt = scheduleJobs.find((j) => j.id === schedJobId)?.finished_at;

  // Derived KPIs for Tab 2
  const bnMetrics = bnResult?.results?.[0]?.metrics;
  const bnPools: BottleneckPoolResult[] = bnMetrics?.all_pools ?? [];
  const top3Improved = bnPools.filter((p) => (p.delta_tardiness ?? 0) < 0).slice(0, 3);
  const maxImpact = Math.max(1, ...top3Improved.map((p) => Math.abs(p.delta_tardiness ?? 0)));
  const bnFinishedAt = bnJobs.find((j) => j.id === bnJobId)?.finished_at;

  const visibleRecResult =
    recResult &&
    resultDisruptionKey(recResult, activeScenario?.id, tasks) === currentDisruptionKey &&
    (allowRecAutoSelect || submittedRecKey === currentDisruptionKey)
      ? recResult
      : null;
  const recItem = visibleRecResult?.results?.[0];
  const recKpis: ScheduleKPIs | undefined = recItem?.metrics?.kpis;
  const recGreedyDelay = recItem?.metrics?.candidates?.greedy?.total_tardiness as number | undefined;
  const recBestDelay = recKpis?.total_orig_tardiness;

  // Derived KPIs for Tab 3
  const riskItem = riskResult?.results?.[0];
  const riskMetrics = riskItem?.metrics;
  const riskAgg = riskMetrics?.aggregate;
  const riskRanking: Array<{
    ta_id: number;
    target: number;
    nominal_tardiness: number;
    mean_tardiness: number;
    expected_extra_late_minutes: number;
    prob_late: number;
  }> = riskMetrics?.ranking_by_extra_minutes ?? [];
  const riskFinishedAt = riskJobs.find((j) => j.id === riskJobId)?.finished_at;

  return (
    <>
      <header className="page-head">
        <div>
          <h1 className="page-headline">Planner</h1>
          <p className="page-subtitle">
            Build the best servicing order, test equipment changes or problems, and check which flights face delay risk.
          </p>
        </div>
      </header>

      {/* 3 Planner Tabs */}
      <div className="tab-strip" role="tablist" aria-label="Planner views">
        {(
          [
            { id: 'best-plan', label: 'Best plan' },
            { id: 'what-if', label: 'Test a change' },
            { id: 'delay-risk', label: 'Delay risk' },
          ] as Array<{ id: PlannerTabId; label: string }>
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={activeTab === t.id}
            className={`tab-btn ${activeTab === t.id ? 'active' : ''}`}
            onClick={() => {
              setErrorMsg(null);
              onSelectTab(t.id);
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      {formattedError && (
        <div className="error-card" role="alert">
          <strong>What happened: {formattedError.whatHappened}</strong>
          <span>Why: {formattedError.why}</span>
          <span>What to do: {formattedError.whatToDo}</span>
        </div>
      )}

      {/* ── TAB A: BEST PLAN ───────────────────────────────────────────────── */}
      {activeTab === 'best-plan' && (
        <>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '16px' }}>
            <div>
              <h2 className="section-title" style={{ fontSize: '24px' }}>
                {savedMin !== null && greedyDelay !== null && bestDelay !== null
                  ? savedMin > 0
                    ? `Reordering the work saves ${savedMin} late minutes (${greedyDelay} to ${bestDelay}).`
                    : `Total late minutes stay at ${bestDelay}.`
                  : 'Compare the standard servicing order with an improved plan.'}
              </h2>
              {solverBound !== null && gapMin !== null && gapPct !== null && gapPct <= 5.0 && (
                <p style={{ margin: '6px 0 0 0', color: 'var(--text-secondary)' }}>
                  The solver proved no plan can do better than {solverBound}; this plan is {gapMin} above that.
                </p>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap' }}>
              {schedFinishedAt && (
                <span className="last-run-bar">
                  Last run: <span className="time-col">{formatLastRun(schedFinishedAt)}</span>
                </span>
              )}
              <button
                type="button"
                className="btn btn-primary"
                disabled={submitting || runningSchedule}
                onClick={() => void submitBestPlan(true)}
              >
                <Play size={16} />
                {runningSchedule ? 'Building best plan...' : schedItem ? 'Re-run plan' : 'Run best plan'}
              </button>
            </div>
          </div>

          {runningSchedule && (
            <div className="progress-line" role="status">
              Finding a servicing schedule with fewer late departures...
            </div>
          )}

          {/* Two numbers side by side, no more */}
          {schedItem && schedKpis && (
            <div className="two-numbers" aria-label="Before and after comparison">
              <div>
                <div className="big-figure">{greedyDelay !== null ? `${greedyDelay} min` : '—'}</div>
                <div className="big-label">Standard order</div>
              </div>
              <div>
                <div className="big-figure" style={{ color: 'var(--accent)' }}>
                  {bestDelay} min
                </div>
                <div className="big-label">Best plan ({schedKpis.num_late} aircraft late)</div>
              </div>
            </div>
          )}

          {/* Single-aircraft timeline below */}
          {intervals.length === 0 ? (
            <p style={{ color: 'var(--text-secondary)' }}>
              Click &ldquo;Run best plan&rdquo; above to see the timeline for each aircraft.
            </p>
          ) : (
            <SingleAircraftTimeline
              tasks={activeTaTasks}
              pushback={activeTaId !== null ? pbByTa.get(activeTaId) : undefined}
              aircraftList={aircraftList}
              selectedTaId={activeTaId}
              onSelectTaId={setSelectedTaId}
            />
          )}

          {/* Technical details strictly collapsed */}
          <details className="disclosure">
            <summary>
              <span>Technical details</span>
              <span>Solver parameters &amp; diagnostics</span>
            </summary>
            <div className="disclosure-body">
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '14px', alignItems: 'flex-end' }}>
                {scheduleJobs.length > 0 && (
                  <div className="field-group">
                    <label htmlFor="bp-uuid" className="field-label">Saved run (UUID)</label>
                    <select
                      id="bp-uuid"
                      className="select select-sm"
                      value={schedJobId}
                      onChange={(e) => setSchedJobId(e.target.value)}
                    >
                      {scheduleJobs.map((j) => (
                        <option key={j.id} value={j.id}>
                          {j.id} · {j.status}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="field-group">
                  <label htmlFor="bp-prof" className="field-label">Equipment profile</label>
                  <select
                    id="bp-prof"
                    className="select select-sm"
                    value={profile}
                    onChange={(e) => setProfile(e.target.value)}
                  >
                    {Object.entries(PROFILE_LABELS).map(([k, lbl]) => (
                      <option key={k} value={k}>{lbl}</option>
                    ))}
                  </select>
                </div>

                <div className="field-group">
                  <label htmlFor="bp-alg" className="field-label">Solver mode</label>
                  <select
                    id="bp-alg"
                    className="select select-sm"
                    value={runCpsat ? 'cpsat' : 'greedy'}
                    onChange={(e) => setRunCpsat(e.target.value === 'cpsat')}
                  >
                    <option value="cpsat">Greedy baseline + CP-SAT</option>
                    <option value="greedy">Greedy only</option>
                  </select>
                </div>

                <div className="field-group">
                  <label htmlFor="bp-sec" className="field-label">CP-SAT limit (s)</label>
                  <input
                    id="bp-sec"
                    type="number"
                    min={5}
                    max={60}
                    className="input input-sm"
                    style={{ width: '90px' }}
                    value={timeLimitSec}
                    onChange={(e) => setTimeLimitSec(Math.min(60, Math.max(5, Number(e.target.value) || 15)))}
                  />
                </div>

                <div className="field-group">
                  <label htmlFor="bp-buf" className="field-label">Target buffer (min)</label>
                  <input
                    id="bp-buf"
                    type="number"
                    min={0}
                    max={30}
                    className="input input-sm"
                    style={{ width: '90px' }}
                    value={targetBuffer}
                    onChange={(e) => setTargetBuffer(Math.min(30, Math.max(0, Number(e.target.value) || 0)))}
                  />
                </div>

                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={submitting || runningSchedule}
                  onClick={() => void submitBestPlan(false)}
                >
                  Run with custom solver settings
                </button>
              </div>

              {schedItem && schedKpis && (
                <div style={{ fontSize: '14px', color: 'var(--text-secondary)' }}>
                  Algorithm: <strong>{schedItem.selected_algorithm}</strong> · CP-SAT status:{' '}
                  <strong>{schedItem.solver_status}</strong> · Validation:{' '}
                  <strong>{schedItem.validation_passed ? 'Passed' : 'Failed'}</strong> · Greedy
                  tardiness: <strong>{greedyDelay ?? '—'}</strong> · Solver bound:{' '}
                  <strong>{solverBound ?? '—'}</strong> · Critical path lower bound:{' '}
                  <strong>{schedKpis.total_lb_tardiness}</strong> · Runtime:{' '}
                  <span className="time-col">{schedItem.runtime_s.toFixed(2)}s</span>
                </div>
              )}
            </div>
          </details>
        </>
      )}

      {/* ── TAB B: TEST A CHANGE ───────────────────────────────────────────── */}
      {activeTab === 'what-if' && (
        <>
          <div className="choice-row" role="radiogroup" aria-label="Type of change to test">
            <button
              type="button"
              className={`choice-btn ${changeMode === 'add-equipment' ? 'active' : ''}`}
              onClick={() => {
                setErrorMsg(null);
                setChangeMode('add-equipment');
              }}
            >
              <strong style={{ display: 'block', fontSize: '18px' }}>Add equipment</strong>
              <span style={{ color: 'var(--text-secondary)' }}>
                Find which extra truck or crew cuts departure delays most.
              </span>
            </button>

            <button
              type="button"
              className={`choice-btn ${changeMode === 'disruption' ? 'active' : ''}`}
              onClick={() => {
                setErrorMsg(null);
                setChangeMode('disruption');
              }}
            >
              <strong style={{ display: 'block', fontSize: '18px' }}>Something goes wrong</strong>
              <span style={{ color: 'var(--text-secondary)' }}>
                See what happens when a vehicle is missing, a step takes longer, or a flight arrives late.
              </span>
            </button>
          </div>

          {changeMode === 'add-equipment' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '16px' }}>
                <p style={{ margin: 0, color: 'var(--text-secondary)' }}>
                  Tests adding one unit to each service team and ranks the biggest time savings.
                </p>
                <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap' }}>
                  {bnFinishedAt && (
                    <span className="last-run-bar">
                      Last run: <span className="time-col">{formatLastRun(bnFinishedAt)}</span>
                    </span>
                  )}
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={submitting || runningBn}
                    onClick={() => void submitEquipmentCheck()}
                  >
                    <Play size={16} />
                    {runningBn ? 'Checking equipment...' : bnMetrics ? 'Re-run check' : 'Check equipment'}
                  </button>
                </div>
              </div>

              {runningBn && (
                <div className="progress-line" role="status">
                  Testing each equipment pool (+1 unit)...
                </div>
              )}

              {!bnMetrics ? (
                <p style={{ color: 'var(--text-secondary)' }}>
                  Click &ldquo;Check equipment&rdquo; above to find the 3 best upgrades.
                </p>
              ) : top3Improved.length === 0 ? (
                <p style={{ color: 'var(--text-secondary)' }}>
                  No single extra vehicle cut combined late minutes.
                </p>
              ) : (
                <div style={{ borderTop: '1px solid var(--border-divider)' }}>
                  {top3Improved.map((p, idx) => {
                    const saved = Math.abs(p.delta_tardiness ?? 0);
                    const pct = Math.max(8, Math.round((saved / maxImpact) * 100));
                    return (
                      <div
                        key={`${p.sp}-${p.resource_type}`}
                        style={{
                          padding: '16px 0',
                          borderBottom: '1px solid var(--border-divider)',
                          display: 'grid',
                          gridTemplateColumns: 'minmax(0, 1.4fr) minmax(0, 1fr)',
                          alignItems: 'center',
                          gap: '20px',
                        }}
                      >
                        <div>
                          <strong>
                            {idx + 1}. Add one {plainResourceName(p.sp, p.resource_type)}
                          </strong>
                          <div style={{ color: 'var(--text-secondary)' }}>
                            Saves {saved} late minutes (now {p.augmented_cap} units total).
                          </div>
                        </div>
                        <div style={{ height: '10px', background: 'var(--bg-tint)', borderRadius: '2px', overflow: 'hidden' }}>
                          <div style={{ width: `${pct}%`, height: '100%', background: 'var(--accent)' }} />
                        </div>
                      </div>
                    );
                  })}

                  <div style={{ marginTop: '16px' }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setShowAllEquip((v) => !v)}
                    >
                      {showAllEquip ? 'Hide full list' : `Show all (${bnPools.length})`}
                    </button>
                  </div>

                  {showAllEquip && (
                    <div className="table-wrap" style={{ marginTop: '16px' }}>
                      <table className="way-table">
                        <thead>
                          <tr>
                            <th>Equipment team</th>
                            <th className="right">Tested units</th>
                            <th className="right">Resulting late minutes</th>
                            <th className="right">Time saved</th>
                          </tr>
                        </thead>
                        <tbody>
                          {bnPools.map((p) => {
                            const delta = p.delta_tardiness ?? 0;
                            return (
                              <tr key={`${p.sp}-${p.resource_type}`}>
                                <td>{plainResourceName(p.sp, p.resource_type)}</td>
                                <td className="right">{p.augmented_cap}</td>
                                <td className="right time-col">
                                  {p.new_total_tardiness !== null ? `${p.new_total_tardiness} min` : '—'}
                                </td>
                                <td className="right">
                                  {delta < 0 ? `${Math.abs(delta)} min saved` : 'No change'}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {changeMode === 'disruption' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '16px',
                  alignItems: 'flex-end',
                  paddingBottom: '20px',
                  borderBottom: '1px solid var(--border-divider)',
                }}
              >
                <div className="field-group">
                  <label htmlFor="dis-what" className="field-label">What happened</label>
                  <select
                    id="dis-what"
                    className="select"
                    value={dType}
                    onChange={(e) => {
                      invalidateDisruptionResult();
                      setDType(e.target.value as typeof dType);
                    }}
                  >
                    <option value="fuel_shortage">A vehicle is unavailable</option>
                    <option value="longer_task">A step takes longer</option>
                    <option value="delayed_arrival">An aircraft arrives late</option>
                  </select>
                </div>

                {dType === 'fuel_shortage' && (
                  <>
                    <div className="field-group">
                      <label htmlFor="dis-prov" className="field-label">Service team</label>
                      <select
                        id="dis-prov"
                        className="select"
                        value={provider}
                        onChange={(e) => {
                          invalidateDisruptionResult();
                          setProvider(Number(e.target.value));
                        }}
                      >
                        {[1, 2, 3, 4, 5].map((sp) => (
                          <option key={sp} value={sp}>Provider {sp} fuel vehicles</option>
                        ))}
                      </select>
                    </div>
                    <div className="field-group">
                      <label htmlFor="dis-rem" className="field-label">Vehicles remaining</label>
                      <select
                        id="dis-rem"
                        className="select"
                        value={remainingVehicles}
                        onChange={(e) => {
                          invalidateDisruptionResult();
                          setRemainingVehicles(Number(e.target.value));
                        }}
                      >
                        {Array.from({ length: Math.max(1, fuelCountForProvider - 1) }, (_, idx) => idx + 1).map((n) => (
                          <option key={n} value={n}>
                            {n} remaining (out of {fuelCountForProvider})
                          </option>
                        ))}
                      </select>
                    </div>
                  </>
                )}

                {dType === 'longer_task' && (
                  <>
                    <div className="field-group">
                      <label htmlFor="dis-ac" className="field-label">Aircraft</label>
                      <select
                        id="dis-ac"
                        className="select"
                        value={disTaId}
                        onChange={(e) => {
                          invalidateDisruptionResult();
                          setDisTaId(Number(e.target.value));
                        }}
                      >
                        {turnarounds.map((t) => (
                          <option key={t.turnaround_id} value={t.turnaround_id}>
                            {aircraftStandLabel(t.turnaround_id, t.stand_id)}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field-group">
                      <label htmlFor="dis-step" className="field-label">Step</label>
                      <select
                        id="dis-step"
                        className="select"
                        value={disTaskId}
                        onChange={(e) => {
                          invalidateDisruptionResult();
                          setDisTaskId(Number(e.target.value));
                        }}
                      >
                        {tasksForDisTa.map((t) => (
                          <option key={t.op_id} value={t.op_id}>
                            {friendlyTaskName(t.operation_name)} ({t.duration}m)
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field-group">
                      <label htmlFor="dis-ext" className="field-label">Extra minutes</label>
                      <input
                        id="dis-ext"
                        type="number"
                        min={1}
                        max={120}
                        className="input"
                        style={{ width: '100px' }}
                        value={extraMin}
                        onChange={(e) => {
                          invalidateDisruptionResult();
                          setExtraMin(Math.max(1, Number(e.target.value) || 10));
                        }}
                      />
                    </div>
                  </>
                )}

                {dType === 'delayed_arrival' && (
                  <>
                    <div className="field-group">
                      <label htmlFor="dis-arr-ac" className="field-label">Aircraft</label>
                      <select
                        id="dis-arr-ac"
                        className="select"
                        value={disTaId}
                        onChange={(e) => {
                          invalidateDisruptionResult();
                          setDisTaId(Number(e.target.value));
                        }}
                      >
                        {turnarounds.map((t) => (
                          <option key={t.turnaround_id} value={t.turnaround_id}>
                            {aircraftStandLabel(t.turnaround_id, t.stand_id)}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field-group">
                      <label htmlFor="dis-arr-m" className="field-label">Minutes late</label>
                      <input
                        id="dis-arr-m"
                        type="number"
                        min={1}
                        max={180}
                        className="input"
                        style={{ width: '100px' }}
                        value={lateArrivalMin}
                        onChange={(e) => {
                          invalidateDisruptionResult();
                          setLateArrivalMin(Math.max(1, Number(e.target.value) || 15));
                        }}
                      />
                    </div>
                  </>
                )}

                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={submitting || runningRec}
                  onClick={() => void submitDisruptionCheck()}
                >
                  <Play size={16} />
                  {runningRec ? 'Testing change...' : 'Test impact'}
                </button>
              </div>

              {runningRec && (
                <div className="progress-line" role="status">
                  Calculating how this problem affects departure times...
                </div>
              )}

              {!recKpis ? (
                <p style={{ color: 'var(--text-secondary)' }}>
                  Choose what went wrong above and click &ldquo;Test impact&rdquo;.
                </p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  <div style={{ padding: '12px 0', borderBottom: '1px solid var(--border-divider)' }}>
                    <strong>No problem:</strong>{' '}
                    {bestDelay !== null
                      ? `${bestDelay} combined late minutes (${schedKpis?.num_late} aircraft late)`
                      : 'Run Best plan first to compare.'}
                  </div>
                  <div style={{ padding: '12px 0', borderBottom: '1px solid var(--border-divider)' }}>
                    <strong>Problem with the old order:</strong>{' '}
                    {recGreedyDelay !== undefined
                      ? `${recGreedyDelay} combined late minutes (${recItem?.metrics?.candidates?.greedy?.num_late ?? '—'} aircraft late)`
                      : '—'}
                  </div>
                  <div style={{ padding: '12px 0', borderBottom: '1px solid var(--border-divider)' }}>
                    <strong>Problem with the new plan:</strong>{' '}
                    <span style={{ color: 'var(--accent)', fontWeight: 600 }}>
                      {recBestDelay} combined late minutes ({recKpis.num_late} aircraft late)
                    </span>
                    {recGreedyDelay !== undefined && recBestDelay !== undefined && recGreedyDelay > recBestDelay
                      ? ` — saves ${recGreedyDelay - recBestDelay} minutes vs keeping the old order.`
                      : ''}
                  </div>
                </div>
              )}

              <details className="disclosure">
                <summary>
                  <span>Technical details</span>
                  <span>Recovery options</span>
                </summary>
                <div className="disclosure-body">
                  <div className="field-group" style={{ maxWidth: '180px' }}>
                    <label htmlFor="rec-buf" className="field-label">Target buffer (min)</label>
                    <input
                      id="rec-buf"
                      type="number"
                      min={0}
                      max={30}
                      className="input input-sm"
                      value={recBuffer}
                      onChange={(e) => {
                        invalidateDisruptionResult();
                        setRecBuffer(Math.min(30, Math.max(0, Number(e.target.value) || 0)));
                      }}
                    />
                  </div>
                </div>
              </details>
            </div>
          )}
        </>
      )}

      {/* ── TAB C: DELAY RISK ──────────────────────────────────────────────── */}
      {activeTab === 'delay-risk' && (
        <>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '16px' }}>
            <div>
              <h2 className="section-title" style={{ fontSize: '24px' }}>
                {riskAgg
                  ? `${riskAgg.at_risk_count ?? 0} aircraft are on time in the plan but likely to slip`
                  : 'See which aircraft are most likely to slip when times vary.'}
              </h2>
              {riskAgg && (
                <p style={{ margin: '6px 0 0 0', color: 'var(--text-secondary)' }}>
                  {schedKpis?.num_late !== undefined
                    ? `These forecasts start from the standard order of work (${riskAgg.nominal_num_late} aircraft late), not the improved plan (${schedKpis.num_late}).`
                    : `These forecasts start from the standard order of work (${riskAgg.nominal_num_late} aircraft late).`}
                </p>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap' }}>
              {riskFinishedAt && (
                <span className="last-run-bar">
                  Last run: <span className="time-col">{formatLastRun(riskFinishedAt)}</span>
                </span>
              )}
              <button
                type="button"
                className="btn btn-primary"
                disabled={submitting || runningRisk}
                onClick={() => void submitRiskCheck(true)}
              >
                <Play size={16} />
                {runningRisk ? 'Checking delay risk...' : riskAgg ? 'Re-run risk check' : 'Check delay risk'}
              </button>
            </div>
          </div>

          {runningRisk && (
            <div className="progress-line" role="status">
              Running 500 arrival and servicing variations...
            </div>
          )}

          {riskAgg && (
            <div className="two-numbers" aria-label="Delay risk headlines">
              <div>
                <div className="big-figure">{riskAgg.at_risk_count ?? 0}</div>
                <div className="big-label">On time in plan, likely to slip</div>
              </div>
              <div>
                <div className="big-figure" style={{ color: 'var(--warn-text)' }}>
                  {riskAgg.total_mean_additional_tardiness_vs_nominal !== null
                    ? `+${Math.round(riskAgg.total_mean_additional_tardiness_vs_nominal)} min`
                    : '—'}
                </div>
                <div className="big-label">Expected extra late minutes across all aircraft</div>
              </div>
            </div>
          )}

          {riskRanking.length === 0 ? (
            <p style={{ color: 'var(--text-secondary)' }}>
              Click &ldquo;Check delay risk&rdquo; above to build the watch list.
            </p>
          ) : (
            <div>
              <h3 className="section-title" style={{ marginBottom: '12px' }}>
                Watch list ranked by expected extra late minutes
              </h3>
              <div className="table-wrap" style={{ maxHeight: '460px', overflowY: 'auto' }}>
                <table className="way-table">
                  <thead>
                    <tr>
                      <th>Aircraft</th>
                      <th className="right">Late in standard order</th>
                      <th className="right">Expected extra</th>
                      <th className="right">Chance of slip</th>
                    </tr>
                  </thead>
                  <tbody>
                    {riskRanking.slice(0, 30).map((row) => {
                      const extra = row.expected_extra_late_minutes ?? 0;
                      return (
                        <tr key={row.ta_id}>
                          <td style={{ fontWeight: 500 }}>{aircraftStandLabel(row.ta_id)}</td>
                          <td className="right time-col">
                            {row.nominal_tardiness > 0 ? `${row.nominal_tardiness} min` : 'On time'}
                          </td>
                          <td
                            className="right time-col"
                            style={{
                              fontWeight: 600,
                              color: extra > 2 ? 'var(--warn-text)' : 'var(--text-primary)',
                            }}
                          >
                            {extra >= 0 ? `+${extra.toFixed(1)} min` : `${extra.toFixed(1)} min`}
                          </td>
                          <td className="right" style={{ color: 'var(--text-secondary)' }}>
                            {Math.round((row.prob_late ?? 0) * 100)}%
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <details className="disclosure">
            <summary>
              <span>Technical details</span>
              <span>Simulation sample settings</span>
            </summary>
            <div className="disclosure-body">
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '14px', alignItems: 'flex-end' }}>
                <div className="field-group">
                  <label htmlFor="rk-var" className="field-label">Variability</label>
                  <select
                    id="rk-var"
                    className="select select-sm"
                    value={riskLevel}
                    onChange={(e) => setRiskLevel(e.target.value as 'medium' | 'high')}
                  >
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                  </select>
                </div>
                <div className="field-group">
                  <label htmlFor="rk-n" className="field-label">Runs</label>
                  <input
                    id="rk-n"
                    type="number"
                    min={50}
                    max={2000}
                    step={50}
                    className="input input-sm"
                    style={{ width: '96px' }}
                    value={riskRuns}
                    onChange={(e) => setRiskRuns(Math.min(2000, Math.max(50, Number(e.target.value) || 500)))}
                  />
                </div>
                <div className="field-group">
                  <label htmlFor="rk-seed" className="field-label">Random seed</label>
                  <input
                    id="rk-seed"
                    type="number"
                    className="input input-sm"
                    style={{ width: '96px' }}
                    value={riskSeed}
                    onChange={(e) => setRiskSeed(Number(e.target.value) || 42)}
                  />
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={submitting || runningRisk}
                  onClick={() => void submitRiskCheck(false)}
                >
                  Run with custom simulation settings
                </button>
              </div>
              {riskMetrics && (
                <div style={{ fontSize: '14px', color: 'var(--text-secondary)' }}>
                  Valid runs: {riskMetrics.valid_runs}/{riskMetrics.requested_runs} · Failed:{' '}
                  {riskMetrics.failed_runs} · Seed: {riskMetrics.seed} · Mean P(late):{' '}
                  {riskAgg?.mean_prob_late} · Runtime:{' '}
                  <span className="time-col">{Number(riskMetrics.elapsed_s).toFixed(2)}s</span>
                </div>
              )}
            </div>
          </details>
        </>
      )}
    </>
  );
}
