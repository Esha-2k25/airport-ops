import { useCallback, useEffect, useState } from 'react';
import { api } from './api/client';
import { Shell } from './components/Shell';
import { OverviewPage } from './pages/OverviewPage';
import { SchedulePage } from './pages/SchedulePage';
import type { AlertItem, JobRecord, Scenario, SectionId } from './types/api';
import { formatUserError } from './utils/plainText';

const ACTIVE_SCENARIO_STORAGE_KEY = 'airportops_active_scenario_id';

export function App() {
  const [section, setSection] = useState<SectionId>('overview');
  const [scenarios, setScenarios] = useState<Scenario[]>([]);
  const [activeScenarioId, setActiveScenarioId] = useState<string>('');
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [bootError, setBootError] = useState<string | null>(null);
  const [submittingType, setSubmittingType] = useState<string | null>(null);

  const selectScenario = useCallback((id: string) => {
    setActiveScenarioId(id);
    try {
      window.localStorage.setItem(ACTIVE_SCENARIO_STORAGE_KEY, id);
    } catch {
      // ignore storage errors
    }
  }, []);

  const loadScenarios = useCallback(async () => {
    try {
      const resp = await api.listScenarios();
      let list = resp.scenarios;
      let demo = list.find((s) => s.name === 'Airport Operations Demo' && s.version === 1);
      if (!demo) {
        const ensured = await api.ensureDemoScenario();
        const refreshed = await api.listScenarios();
        list = refreshed.scenarios;
        demo = list.find((s) => s.id === ensured.id) ?? list[0];
      }
      setScenarios(list);
      setBootError(null);

      let stored = '';
      try {
        stored = window.localStorage.getItem(ACTIVE_SCENARIO_STORAGE_KEY) ?? '';
      } catch {
        stored = '';
      }
      if (stored && list.some((s) => s.id === stored)) {
        setActiveScenarioId(stored);
      } else if (demo) {
        selectScenario(demo.id);
      } else if (list.length > 0) {
        selectScenario(list[0].id);
      }
    } catch (err) {
      setBootError(err instanceof Error ? err.message : 'Network error');
    }
  }, [selectScenario]);

  const loadSystemFeed = useCallback(async (scenarioId: string) => {
    if (!scenarioId) return;
    try {
      const [jResp, aResp] = await Promise.all([
        api.listJobs(scenarioId),
        api.listAlerts(scenarioId),
      ]);
      setJobs(jResp.jobs);
      setAlerts(aResp.alerts);
    } catch {
      // Page sections handle explicit fetch errors
    }
  }, []);

  useEffect(() => {
    void loadScenarios();
  }, [loadScenarios]);

  useEffect(() => {
    if (activeScenarioId) {
      void loadSystemFeed(activeScenarioId);
    }
  }, [activeScenarioId, loadSystemFeed]);

  const activeJobsCount = jobs.filter((j) => j.status === 'queued' || j.status === 'running').length;
  useEffect(() => {
    if (!activeScenarioId || activeJobsCount === 0) return;
    const id = window.setInterval(() => {
      void loadSystemFeed(activeScenarioId);
    }, 1500);
    return () => window.clearInterval(id);
  }, [activeJobsCount, activeScenarioId, loadSystemFeed]);

  const submitScenarioJob = useCallback(
    async (payload: Record<string, unknown>): Promise<string | null> => {
      const jobType = String(payload.job_type ?? 'job');
      setSubmittingType(jobType);
      try {
        const res = await api.submitJob(payload);
        if (activeScenarioId) {
          await loadSystemFeed(activeScenarioId);
        }
        return res.job_id;
      } finally {
        setSubmittingType(null);
      }
    },
    [activeScenarioId, loadSystemFeed]
  );

  const runDefaultQuickJob = useCallback(
    async (jobType: 'schedule' | 'bottleneck' | 'risk_simulation') => {
      if (!activeScenarioId) return null;
      if (jobType === 'schedule') {
        return submitScenarioJob({
          scenario_id: activeScenarioId,
          job_type: 'schedule',
          profile: 'default',
          capacity_overrides: {},
          target_buffer: 0,
          time_limit_sec: 15.0,
          run_cpsat: true,
        });
      }
      if (jobType === 'bottleneck') {
        return submitScenarioJob({
          scenario_id: activeScenarioId,
          job_type: 'bottleneck',
          profile: 'default',
          capacity_overrides: {},
          target_buffer: 0,
        });
      }
      return submitScenarioJob({
        scenario_id: activeScenarioId,
        job_type: 'risk_simulation',
        profile: 'default',
        capacity_overrides: {},
        target_buffer: 0,
        uncertainty_level: 'medium',
        n_runs: 500,
        seed: 42,
        batch_key: `medium_s42_500_${Date.now()}`,
      });
    },
    [activeScenarioId, submitScenarioJob]
  );

  const activeScenario = scenarios.find((s) => s.id === activeScenarioId) ?? null;
  const unackedAlertsCount = alerts.filter((a) => !a.acknowledged).length;
  const formattedBootError = bootError ? formatUserError(bootError) : null;

  return (
    <Shell
      activeSection={section}
      onSelectSection={setSection}
      activeScenario={activeScenario}
      activeJobsCount={activeJobsCount}
      unackedAlertsCount={unackedAlertsCount}
    >
      {formattedBootError && (
        <div className="error-card" role="alert">
          <strong>What happened: {formattedBootError.whatHappened}</strong>
          <span>Why: {formattedBootError.why}</span>
          <span>What to do: {formattedBootError.whatToDo}</span>
        </div>
      )}

      {section === 'overview' && (
        <OverviewPage
          activeScenario={activeScenario}
          jobs={jobs}
          alerts={alerts}
          onRunDefaultJob={runDefaultQuickJob}
          submittingType={submittingType}
          onNavigate={setSection}
        />
      )}

      {section === 'plan' && (
        <SchedulePage
          activeScenario={activeScenario}
          jobs={jobs}
          onSubmitJob={submitScenarioJob}
        />
      )}

      {section !== 'overview' && section !== 'plan' && (
        <section className="panel">
          <h1 className="page-title" style={{ marginBottom: '8px' }}>
            {section === 'aircraft' && 'Aircraft'}
            {section === 'whatif' && 'What-if'}
            {section === 'risk' && 'Delay risk'}
            {section === 'activity' && 'Activity'}
            {section === 'how-it-works' && 'How this works'}
          </h1>
          <p style={{ margin: 0, color: 'var(--text-secondary)' }}>
            This section will be updated after you approve Overview and Plan.
          </p>
        </section>
      )}
    </Shell>
  );
}
