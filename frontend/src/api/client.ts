import type {
  AlertItem,
  ComparisonRow,
  Disruption,
  HistoricalInsightsResponse,
  JobRecord,
  JobResultsResponse,
  OverviewResponse,
  Scenario,
  ScenarioConfig,
  StandRow,
  TaskRow,
  TurnaroundRow,
} from '../types/api';

const REQUEST_TIMEOUT_MS = 20000;

async function request<T>(path: string, init?: RequestInit, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(path, {
      ...init,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    });
    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const body = await res.json();
        if (body?.detail) detail = typeof body.detail === 'string' ? body.detail : JSON.stringify(body.detail);
      } catch {
        const txt = await res.text().catch(() => '');
        if (txt) detail = txt;
      }
      throw new Error(detail);
    }
    return (await res.json()) as T;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`);
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

export const api = {
  // Scenarios & source data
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

  // Disruptions
  listDisruptions: (scenarioId: string) =>
    request<{ scenario_id: string; disruptions: Disruption[] }>(
      `/api/operations/scenarios/${scenarioId}/disruptions`
    ),

  createDisruption: (
    scenarioId: string,
    payload: { name: string; disruption_type: string; parameters: Record<string, number> }
  ) =>
    request<{ disruption_id: string; scenario_id: string }>(
      `/api/operations/scenarios/${scenarioId}/disruptions`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  // Jobs
  submitJob: (payload: Record<string, unknown>) =>
    request<{ job_id: string; scenario_id: string; job_type: string; queue_name: string; status: string }>(
      '/api/operations/jobs',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  listJobs: (scenarioId?: string, jobType?: string) => {
    const params = new URLSearchParams();
    if (scenarioId) params.set('scenario_id', scenarioId);
    if (jobType) params.set('job_type', jobType);
    const qs = params.toString();
    return request<{ jobs: JobRecord[] }>(`/api/operations/jobs${qs ? `?${qs}` : ''}`);
  },

  getJob: (jobId: string) => request<JobRecord>(`/api/operations/jobs/${jobId}`),

  getJobResults: (jobId: string, includeIntervals = true) =>
    request<JobResultsResponse>(
      `/api/operations/jobs/${jobId}/results?include_intervals=${includeIntervals ? 'true' : 'false'}`
    ),

  // Analytics & Notifications
  getOverview: (scenarioId?: string) => {
    const q = scenarioId ? `?scenario_id=${scenarioId}` : '';
    return request<OverviewResponse>(`/api/analytics/overview${q}`);
  },

  compareJobs: (scenarioId: string, jobIds?: string[]) => {
    const params = new URLSearchParams({ scenario_id: scenarioId });
    if (jobIds) {
      jobIds.forEach((id) => params.append('job_ids', id));
    }
    return request<{ count: number; comparisons: ComparisonRow[] }>(
      `/api/analytics/compare?${params.toString()}`
    );
  },

  listAlerts: (scenarioId?: string) => {
    const q = scenarioId ? `?scenario_id=${scenarioId}` : '';
    return request<{ count: number; alerts: AlertItem[] }>(`/api/analytics/alerts${q}`);
  },

  ackAlert: (alertId: string) =>
    request<{ id: string; acknowledged: boolean }>(`/api/analytics/alerts/${alertId}/ack`, {
      method: 'POST',
    }),

  getHistoricalInsights: () =>
    request<HistoricalInsightsResponse>('/api/analytics/historical-insights'),

  exportReportUrl: (jobId: string, format: 'json' | 'csv') =>
    `/api/analytics/reports/${jobId}/export?format=${format}`,
};
