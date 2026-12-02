import type {
  AlertItem,
  CompareResponse,
  HistoricalInsightsResponse,
  JobRecord,
  JobResultsResponse,
  OverviewResponse,
  Scenario,
  ScenarioConfig,
  SimulationSession,
  StandRow,
  TaskRow,
  TurnaroundRow,
  WeatherSimulationResult,
} from '../types/api';

const REQUEST_TIMEOUT_MS = 20000;

async function request<T>(path: string, init?: RequestInit, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase();
  const maxAttempts = method === 'GET' ? 2 : 1;
  let lastErr: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = { ...(init?.headers as Record<string, string> | undefined) };
      if (init?.body !== undefined && !headers['Content-Type']) {
        headers['Content-Type'] = 'application/json';
      }

      const res = await fetch(path, {
        ...init,
        signal: controller.signal,
        headers,
      });

      if (!res.ok) {
        if ((res.status === 502 || res.status === 503) && attempt < maxAttempts) {
          await new Promise((r) => window.setTimeout(r, 450));
          continue;
        }
        let detail = `HTTP ${res.status}`;
        try {
          const body = await res.json();
          if (body?.detail) {
            detail = typeof body.detail === 'string' ? body.detail : JSON.stringify(body.detail);
          }
        } catch {
          const txt = await res.text().catch(() => '');
          if (txt) detail = txt;
        }
        throw new Error(detail);
      }

      return (await res.json()) as T;
    } catch (err) {
      lastErr = err;
      if (err instanceof DOMException && err.name === 'AbortError') {
        lastErr = new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`);
        break;
      }
      if (attempt < maxAttempts) {
        await new Promise((r) => window.setTimeout(r, 450));
        continue;
      }
    } finally {
      window.clearTimeout(timer);
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Network request failed');
}

export const api = {
  ensureDemoScenario: () =>
    request<Scenario & { created: boolean }>('/api/operations/scenarios/ensure-demo', { method: 'POST' }, 30000),

  runAllAnalyses: (scenarioId: string, force = false) =>
    request<{ scenario_id: string; queued: Array<{ job_id: string; job_type: string }>; skipped: Array<{ job_type: string; existing_job_id?: string }> }>(
      `/api/operations/scenarios/${scenarioId}/run-all${force ? '?force=true' : ''}`,
      { method: 'POST' },
      30000
    ),

  listScenarios: () => request<{ scenarios: Scenario[] }>('/api/operations/scenarios'),

  importScenario: (payload: {
    filename?: string;
    name?: string;
    csv_content?: string;
    profile?: string;
    capacity_overrides?: Record<string, number>;
    target_buffer?: number;
  }) =>
    request<{ scenario_id: string; name: string; version: number }>(
      '/api/operations/scenarios/import',
      { method: 'POST', body: JSON.stringify(payload) },
      30000
    ),

  getTurnarounds: (scenarioId: string, targetBuffer?: number) => {
    const q = targetBuffer !== undefined ? `?target_buffer=${targetBuffer}` : '';
    return request<{ scenario_id: string; target_buffer: number; turnarounds: TurnaroundRow[] }>(
      `/api/operations/scenarios/${scenarioId}/turnarounds${q}`
    );
  },

  getTasks: (scenarioId: string) =>
    request<{ scenario_id: string; count: number; tasks: TaskRow[] }>(
      `/api/operations/scenarios/${scenarioId}/tasks`
    ),

  getStands: (scenarioId: string) =>
    request<{ scenario_id: string; stand_count: number; stands: StandRow[] }>(
      `/api/operations/scenarios/${scenarioId}/stands`
    ),

  updateResourceConfig: (
    scenarioId: string,
    payload: { profile: string; capacity_overrides?: Record<string, number>; target_buffer: number }
  ) =>
    request<{ scenario_id: string; config: ScenarioConfig }>(
      `/api/operations/scenarios/${scenarioId}/resource-config`,
      { method: 'PUT', body: JSON.stringify(payload) }
    ),

  createDisruption: (
    scenarioId: string,
    payload: { name: string; disruption_type: string; parameters: Record<string, number> }
  ) =>
    request<{ disruption_id: string; scenario_id: string }>(
      `/api/operations/scenarios/${scenarioId}/disruptions`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  submitJob: (payload: Record<string, unknown>) =>
    request<{ job_id: string; scenario_id: string; job_type: string; queue_name: string; status: string; cached?: boolean }>(
      '/api/operations/jobs',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  listJobs: (scenarioId?: string, jobType?: string) => {
    const params = new URLSearchParams();
    if (scenarioId) params.set('scenario_id', scenarioId);
    if (jobType) params.set('job_type', jobType);
    const q = params.toString();
    return request<{ jobs: JobRecord[] }>(`/api/operations/jobs${q ? `?${q}` : ''}`);
  },

  getJob: (jobId: string, includeTasks = false) =>
    request<JobRecord>(`/api/operations/jobs/${jobId}?include_tasks=${includeTasks}`),

  getJobResults: (jobId: string, includeIntervals = true) =>
    request<JobResultsResponse>(`/api/operations/jobs/${jobId}/results?include_intervals=${includeIntervals}`),

  simulateWeather: (
    scenarioId: string,
    payload: {
      weather_type: string;
      hold_start: number;
      hold_duration: number;
      service_multiplier: number;
      usable_stands: number;
      overflow_stands: number;
      extra_arrivals: number;
      target_buffer?: number;
    }
  ) =>
    request<{ scenario_id: string; simulation: WeatherSimulationResult }>(
      `/api/operations/scenarios/${scenarioId}/weather-simulate`,
      { method: 'POST', body: JSON.stringify(payload) },
      30000
    ),

  getSessions: (scenarioId: string) =>
    request<{ sessions: SimulationSession[]; active_session: SimulationSession }>(
      `/api/operations/sessions?scenario_id=${scenarioId}`
    ),

  controlSession: (
    sessionId: string,
    payload: {
      action: 'start' | 'pause' | 'reset' | 'set_speed' | 'apply_plan' | 'apply_weather' | 'record_event';
      expected_revision?: number;
      clock_rate?: number;
      sim_time_override?: number;
      job_id?: string;
      applied_method?: string;
      applied_label?: string;
      weather_policy?: Record<string, unknown>;
      stand_config?: Record<string, unknown>;
      event?: Record<string, unknown>;
    }
  ) =>
    request<SimulationSession>(`/api/operations/sessions/${sessionId}/control`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getOverview: (scenarioId?: string) =>
    request<OverviewResponse>(`/api/analytics/overview${scenarioId ? `?scenario_id=${scenarioId}` : ''}`),

  compareJobs: (scenarioId?: string) =>
    request<CompareResponse>(`/api/analytics/compare${scenarioId ? `?scenario_id=${scenarioId}` : ''}`),

  listAlerts: (scenarioId?: string) =>
    request<{ count: number; alerts: AlertItem[] }>(
      `/api/analytics/alerts${scenarioId ? `?scenario_id=${scenarioId}` : ''}`
    ),

  ackAlert: (alertId: string) =>
    request<{ id: string; acknowledged: boolean }>(`/api/analytics/alerts/${alertId}/ack`, { method: 'POST' }),

  getHistoricalInsights: () => request<HistoricalInsightsResponse>('/api/analytics/historical-insights'),

  exportUrl: (jobId: string, format: 'json' | 'csv', style: 'readable' | 'raw' = 'readable') =>
    `/api/analytics/reports/${jobId}/export?format=${format}&style=${style}`,
};
