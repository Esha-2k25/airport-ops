import { useCallback, useEffect, useState } from 'react';
import { api } from './api/client';
import { Shell } from './components/Shell';
import { DisruptionsPage } from './pages/DisruptionsPage';
import { InsightsPage } from './pages/InsightsPage';
import { MonitorPage } from './pages/MonitorPage';
import { OverviewPage } from './pages/OverviewPage';
import { ResourcesPage } from './pages/ResourcesPage';
import { RiskPage } from './pages/RiskPage';
import { SchedulePage } from './pages/SchedulePage';
import type { AlertItem, JobRecord, Scenario, SectionId } from './types/api';

export function App() {
  const [section, setSection] = useState<SectionId>('overview');
  const [scenarios, setScenarios] = useState<Scenario[]>([]);
  const [activeScenarioId, setActiveScenarioId] = useState<string>('');
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [bootError, setBootError] = useState<string | null>(null);

  const loadScenarios = useCallback(async (preferredId?: string) => {
    try {
      const resp = await api.listScenarios();
      setScenarios(resp.scenarios);
      setBootError(null);
      if (preferredId) {
        setActiveScenarioId(preferredId);
      } else if (resp.scenarios.length > 0 && !resp.scenarios.some((s) => s.id === activeScenarioId)) {
        setActiveScenarioId(resp.scenarios[0].id);
      }
    } catch (err) {
      setBootError(err instanceof Error ? err.message : 'Unable to connect to Operations API');
    }
  }, [activeScenarioId]);

  const loadSystemFeed = useCallback(async (scenarioId?: string) => {
    try {
      const [jResp, aResp] = await Promise.all([
        api.listJobs(scenarioId || undefined),
        api.listAlerts(scenarioId || undefined),
      ]);
      setJobs(jResp.jobs);
      setAlerts(aResp.alerts);
    } catch {
      // Errors surfaced in active section views
    }
  }, []);

  useEffect(() => {
    void loadScenarios();
  }, []);

  useEffect(() => {
    void loadSystemFeed(activeScenarioId || undefined);
  }, [activeScenarioId, loadSystemFeed]);

  // Keep job/alert counts fresh while any job is queued/running
  const activeJobsCount = jobs.filter((j) => j.status === 'queued' || j.status === 'running').length;
  useEffect(() => {
    if (activeJobsCount === 0) return;
    const id = window.setInterval(() => {
      void loadSystemFeed(activeScenarioId || undefined);
    }, 2000);
    return () => window.clearInterval(id);
  }, [activeJobsCount, activeScenarioId, loadSystemFeed]);

  const activeScenario = scenarios.find((s) => s.id === activeScenarioId) ?? null;
  const unackedAlertsCount = alerts.filter((a) => !a.acknowledged).length;

  return (
    <Shell
      activeSection={section}
      onSelectSection={setSection}
      scenarios={scenarios}
      activeScenarioId={activeScenarioId}
      onSelectScenario={setActiveScenarioId}
      activeJobsCount={activeJobsCount}
      unackedAlertsCount={unackedAlertsCount}
    >
      {bootError && (
        <div className="notice danger" role="alert">
          <span>Backend connection notice: {bootError}</span>
        </div>
      )}

      {section === 'overview' && (
        <OverviewPage
          scenarios={scenarios}
          activeScenario={activeScenario}
          onScenarioImported={async (id) => {
            await loadScenarios(id);
            await loadSystemFeed(id);
          }}
          onNavigate={setSection}
        />
      )}

      {section === 'schedule' && (
        <SchedulePage
          activeScenario={activeScenario}
          onJobUpdated={() => void loadSystemFeed(activeScenarioId || undefined)}
        />
      )}

      {section === 'resources' && (
        <ResourcesPage
          activeScenario={activeScenario}
          onScenarioConfigSaved={() => loadScenarios(activeScenarioId)}
          onJobUpdated={() => void loadSystemFeed(activeScenarioId || undefined)}
        />
      )}

      {section === 'disruptions' && (
        <DisruptionsPage
          activeScenario={activeScenario}
          onJobUpdated={() => void loadSystemFeed(activeScenarioId || undefined)}
        />
      )}

      {section === 'risk' && (
        <RiskPage
          activeScenario={activeScenario}
          onJobUpdated={() => void loadSystemFeed(activeScenarioId || undefined)}
        />
      )}

      {section === 'insights' && <InsightsPage />}

      {section === 'monitor' && (
        <MonitorPage
          activeScenario={activeScenario}
          jobs={jobs}
          alerts={alerts}
          onRefresh={() => loadSystemFeed(activeScenarioId || undefined)}
        />
      )}
    </Shell>
  );
}
