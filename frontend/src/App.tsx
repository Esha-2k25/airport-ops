import { useCallback, useEffect, useState } from 'react';
import { api } from './api/client';
import { Shell } from './components/Shell';
import { AircraftPage } from './pages/AircraftPage';
import { HowItWorksPage } from './pages/HowItWorksPage';
import { OverviewPage } from './pages/OverviewPage';
import { PlannerPage } from './pages/PlannerPage';
import { ReportsPage } from './pages/ReportsPage';
import type { AlertItem, JobRecord, PlannerTabId, Scenario, SectionId } from './types/api';
import { formatUserError } from './utils/plainText';

const ACTIVE_SCENARIO_STORAGE_KEY = 'airportops_active_scenario_id';

export function App() {
  const [section, setSection] = useState<SectionId>('overview');
  const [plannerTab, setPlannerTab] = useState<PlannerTabId>('best-plan');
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

  const loadScenarios = useCallback(
    async (preferredId?: string) => {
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

        if (preferredId && list.some((s) => s.id === preferredId)) {
          selectScenario(preferredId);
          return;
        }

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
    },
    [selectScenario]
  );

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
      // Individual sections report fetch errors explicitly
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
  const formattedBootError = bootError ? formatUserError(bootError) : null;

  return (
    <Shell activeSection={section} onSelectSection={setSection}>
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
          onRefreshFeed={() => loadSystemFeed(activeScenarioId)}
          onRunDefaultJob={runDefaultQuickJob}
          onOpenPlannerTab={(tab) => {
            setPlannerTab(tab);
            setSection('planner');
          }}
          onNavigate={setSection}
          submittingType={submittingType}
        />
      )}

      {section === 'aircraft' && (
        <AircraftPage activeScenario={activeScenario} jobs={jobs} />
      )}

      {section === 'planner' && (
        <PlannerPage
          activeScenario={activeScenario}
          jobs={jobs}
          activeTab={plannerTab}
          onSelectTab={setPlannerTab}
          onSubmitJob={submitScenarioJob}
        />
      )}

      {section === 'reports' && (
        <ReportsPage
          scenarios={scenarios}
          activeScenario={activeScenario}
          jobs={jobs}
          alerts={alerts}
          onRefresh={() => loadSystemFeed(activeScenarioId)}
          onSelectScenario={(id) => {
            selectScenario(id);
            setSection('overview');
          }}
          onScenarioImported={async (id) => {
            await loadScenarios(id);
            await loadSystemFeed(id);
            setSection('overview');
          }}
        />
      )}

      {section === 'how-it-works' && <HowItWorksPage />}
    </Shell>
  );
}
