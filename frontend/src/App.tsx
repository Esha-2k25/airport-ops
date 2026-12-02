import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api/client';
import { Shell } from './components/Shell';
import { AircraftPage } from './pages/AircraftPage';
import { DelayRiskPage } from './pages/DelayRiskPage';
import { HomePage } from './pages/HomePage';
import { OperationsCentrePage } from './pages/OperationsCentrePage';
import { PerformanceInsightsPage } from './pages/PerformanceInsightsPage';
import { ReportsPage } from './pages/ReportsPage';
import { ScenarioSimulatorPage } from './pages/ScenarioSimulatorPage';
import { ScheduleOptimizerPage } from './pages/ScheduleOptimizerPage';
import type {
  AlertItem,
  JobRecord,
  Scenario,
  SectionId,
  SimulationSession,
  SimulatorTabId,
} from './types/api';
import { formatUserError } from './utils/plainText';

interface ParsedRoute {
  section: SectionId;
  taId: number | null;
  simTab: SimulatorTabId;
  preset: string | null;
}

const VALID_SECTIONS = new Set<SectionId>([
  'home',
  'operations',
  'aircraft',
  'optimizer',
  'simulator',
  'risk',
  'performance',
  'reports',
]);

function parseHashRoute(hashStr: string): ParsedRoute {
  const cleaned = (hashStr || '#/home').replace(/^#\/?/, '');
  const [rawPath, rawQuery = ''] = cleaned.split('?');
  const seg = (rawPath || 'home').toLowerCase() as SectionId;
  const section: SectionId = VALID_SECTIONS.has(seg) ? seg : 'home';
  const sp = new URLSearchParams(rawQuery);
  const taNum = Number(sp.get('ta'));
  const taId = sp.get('ta') && Number.isFinite(taNum) && taNum > 0 ? taNum : null;
  const tabRaw = sp.get('tab') as SimulatorTabId | null;
  const simTab: SimulatorTabId =
    tabRaw === 'equipment' || tabRaw === 'disruptions' || tabRaw === 'weather'
      ? tabRaw
      : 'equipment';
  const preset = sp.get('preset') || null;
  return { section, taId, simTab, preset };
}

function buildHashUrl(sec: SectionId, params?: Record<string, string>): string {
  if (!params || Object.keys(params).length === 0) {
    return `#/${sec}`;
  }
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') sp.set(k, v);
  }
  const qs = sp.toString();
  return qs ? `#/${sec}?${qs}` : `#/${sec}`;
}

export function App() {
  const [route, setRoute] = useState<ParsedRoute>(() => parseHashRoute(window.location.hash));
  const [scenarios, setScenarios] = useState<Scenario[]>([]);
  const [activeScenarioId, setActiveScenarioId] = useState<string>('');
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [session, setSession] = useState<SimulationSession | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);

  const scenarioReqRef = useRef(0);

  // Hash URL navigation sync
  useEffect(() => {
    const onHashChange = () => setRoute(parseHashRoute(window.location.hash));
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const navigate = useCallback((sec: SectionId, params?: Record<string, string>) => {
    const target = buildHashUrl(sec, params);
    if (window.location.hash !== target) {
      window.location.hash = target;
    } else {
      setRoute(parseHashRoute(target));
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const loadScenarios = useCallback(async () => {
    try {
      const res = await api.listScenarios();
      setScenarios(res.scenarios);
      setBootError(null);
      setActiveScenarioId((prev) => {
        const primary =
          res.scenarios.find((s) => Boolean((s.metadata_json as Record<string, unknown>)?.is_primary)) ??
          res.scenarios.find((s) => s.name === 'Airport Operations Hub') ??
          res.scenarios.find((s) => Boolean(s.metadata_json?.is_demo)) ??
          res.scenarios[0];
        if (prev && primary && prev === primary.id) return prev;
        return primary?.id ?? '';
      });
    } catch (err) {
      setBootError(err instanceof Error ? err.message : 'Could not connect to backend services');
    }
  }, []);

  useEffect(() => {
    void loadScenarios();
  }, [loadScenarios]);

  const loadFeed = useCallback(async (scenarioId: string) => {
    if (!scenarioId) return;
    const reqSeq = ++scenarioReqRef.current;
    try {
      const [jobsRes, alertsRes] = await Promise.all([
        api.listJobs(scenarioId),
        api.listAlerts(scenarioId).catch(() => ({ alerts: [] as AlertItem[] })),
      ]);
      if (reqSeq !== scenarioReqRef.current) return;
      setJobs(jobsRes.jobs);
      setAlerts(alertsRes.alerts);
      setBootError(null);
    } catch (err) {
      if (reqSeq === scenarioReqRef.current) {
        setBootError(err instanceof Error ? err.message : 'Unable to refresh operations feed');
      }
    }
  }, []);

  const loadSession = useCallback(async (scenarioId: string) => {
    if (!scenarioId) {
      setSession(null);
      return;
    }
    try {
      const res = await api.getSessions(scenarioId);
      const first = res.active_session || res.sessions[0] || null;
      setSession((prev) => {
        if (prev && first && prev.id === first.id && prev.scenario_id === scenarioId) {
          return first.revision >= prev.revision ? first : prev;
        }
        return first;
      });
    } catch {
      // Non-fatal while services start
    }
  }, []);

  // Load jobs, alerts, and simulation session when scenario changes
  useEffect(() => {
    if (!activeScenarioId) return;
    setJobs([]);
    setAlerts([]);
    setSession(null);
    void loadFeed(activeScenarioId);
    void loadSession(activeScenarioId);
  }, [activeScenarioId, loadFeed, loadSession]);

  const activeJobsCount = useMemo(
    () => jobs.filter((j) => j.status === 'queued' || j.status === 'running').length,
    [jobs]
  );

  // Adaptive visibility-aware polling when jobs are running or clock is running
  useEffect(() => {
    if (!activeScenarioId) return;
    const fast = activeJobsCount > 0 || session?.clock_state === 'running';
    const intervalMs = fast ? 2500 : 12000;

    const id = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      void loadFeed(activeScenarioId);
      if (session?.clock_state === 'running' || activeJobsCount > 0) {
        void loadSession(activeScenarioId);
      }
    }, intervalMs);

    return () => window.clearInterval(id);
  }, [activeScenarioId, activeJobsCount, session?.clock_state, loadFeed, loadSession]);

  const activeScenario = useMemo(
    () => scenarios.find((s) => s.id === activeScenarioId) ?? null,
    [scenarios, activeScenarioId]
  );

  const handleAckAlert = async (alertId: string) => {
    try {
      await api.ackAlert(alertId);
      if (activeScenarioId) await loadFeed(activeScenarioId);
    } catch {
      // Ignore single ack error
    }
  };

  const refreshFeed = useCallback(async () => {
    if (activeScenarioId) await loadFeed(activeScenarioId);
  }, [activeScenarioId, loadFeed]);

  const refreshSession = useCallback(async () => {
    if (activeScenarioId) await loadSession(activeScenarioId);
  }, [activeScenarioId, loadSession]);

  const openPreset = useCallback(
    (tab: SimulatorTabId, presetId: string) => {
      navigate('simulator', { tab, preset: presetId });
    },
    [navigate]
  );

  const openSimulatorForAircraft = useCallback(
    (tab: SimulatorTabId, taId?: number) => {
      navigate('simulator', taId ? { tab, ta: String(taId) } : { tab });
    },
    [navigate]
  );

  const formattedBootError = bootError ? formatUserError(bootError) : null;

  return (
    <Shell
      activeSection={route.section}
      onNavigate={(sec) => navigate(sec)}
      scenarios={scenarios}
      activeScenario={activeScenario}
      onSelectScenario={(id) => {
        setActiveScenarioId(id);
      }}
      session={session}
      alerts={alerts}
      onAckAlert={handleAckAlert}
      activeJobsCount={activeJobsCount}
    >
      {formattedBootError && (
        <div className="error-box" style={{ marginBottom: 16 }}>
          <strong>{formattedBootError.whatHappened}</strong>
          <span>
            {formattedBootError.why} — {formattedBootError.whatToDo}
          </span>
        </div>
      )}

      {route.section === 'home' && (
        <HomePage
          activeScenario={activeScenario}
          onNavigate={(sec) => navigate(sec)}
          onOpenPreset={openPreset}
        />
      )}

      {route.section === 'operations' && (
        <OperationsCentrePage
          activeScenario={activeScenario}
          jobs={jobs}
          session={session}
          onRefreshFeed={refreshFeed}
          onRefreshSession={refreshSession}
          onNavigate={navigate}
        />
      )}

      {route.section === 'aircraft' && (
        <AircraftPage
          activeScenario={activeScenario}
          jobs={jobs}
          session={session}
          initialTaId={route.taId}
          onNavigate={navigate}
          onOpenSimulator={openSimulatorForAircraft}
        />
      )}

      {route.section === 'optimizer' && (
        <ScheduleOptimizerPage
          activeScenario={activeScenario}
          jobs={jobs}
          session={session}
          initialTaId={route.taId}
          onRefreshFeed={refreshFeed}
          onRefreshSession={refreshSession}
          onNavigate={navigate}
        />
      )}

      {route.section === 'simulator' && (
        <ScenarioSimulatorPage
          activeScenario={activeScenario}
          jobs={jobs}
          session={session}
          activeTab={route.simTab}
          initialPreset={route.preset}
          initialTaId={route.taId}
          onSelectTab={(tab) => navigate('simulator', { tab })}
          onRefreshFeed={refreshFeed}
          onRefreshSession={refreshSession}
          onNavigate={navigate}
        />
      )}

      {route.section === 'risk' && (
        <DelayRiskPage
          activeScenario={activeScenario}
          jobs={jobs}
          onRefreshFeed={refreshFeed}
          onNavigate={navigate}
        />
      )}

      {route.section === 'performance' && (
        <PerformanceInsightsPage
          activeScenario={activeScenario}
          jobs={jobs}
          onNavigate={navigate}
        />
      )}

      {route.section === 'reports' && (
        <ReportsPage
          activeScenario={activeScenario}
          scenarios={scenarios}
          jobs={jobs}
          onSelectScenario={setActiveScenarioId}
          onRefreshScenarios={loadScenarios}
          onRefreshFeed={refreshFeed}
        />
      )}
    </Shell>
  );
}
