export type SectionId =
  | 'home'
  | 'operations'
  | 'aircraft'
  | 'optimizer'
  | 'simulator'
  | 'risk'
  | 'performance'
  | 'reports';

export type SimulatorTabId = 'equipment' | 'disruptions' | 'weather';

export interface ScenarioSummaryCounts {
  turnarounds: number;
  tasks: number;
  edges: number;
  stands: number;
  providers: number;
  pushbacks: number;
}

export interface CriticalPathSummary {
  total_turnarounds_with_pushback: number;
  unreachable_targets: number;
  sum_lb_tardiness_min: number;
}

export interface ScenarioConfig {
  profile: string;
  capacity_overrides: Record<string, number>;
  capacity: Record<string, number>;
  target_buffer: number;
  default_horizon: number;
}

export interface Scenario {
  id: string;
  name: string;
  source_filename: string;
  version: number;
  config_json: ScenarioConfig;
  metadata_json: {
    summary: ScenarioSummaryCounts;
    critical_path: CriticalPathSummary;
    is_demo?: boolean;
  };
  created_at: string;
}

export interface TurnaroundRow {
  turnaround_id: number;
  stand_id: number;
  sibt: number;
  sobt: number;
  pushback_op_id: number;
  cp_pushback_start: number;
  original_sobt: number;
  adjusted_sobt: number;
  lb_tardiness: number;
  adjusted_lb_tardiness: number;
}

export interface TaskRow {
  op_id: number;
  turnaround_id: number;
  operation_name: string;
  duration: number;
  successors: number[];
  resource_type: number;
  sp: number;
  required_units: number;
  consumption: number;
  sibt: number;
  sobt: number;
  stand_id: number;
  is_pushback: boolean;
}

export interface StandRow {
  stand_id: number;
  turnaround_count: number;
  earliest_sibt: number;
  latest_sobt: number;
}

export type JobType = 'schedule' | 'bottleneck' | 'recovery' | 'risk_simulation';
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export interface JobRecord {
  id: string;
  scenario_id: string;
  job_type: JobType;
  queue_name: string;
  status: JobStatus;
  attempts: number;
  max_attempts: number;
  worker_id: string | null;
  error_message: string | null;
  fingerprint?: string | null;
  progress?: { phase?: string; message?: string; completed?: number; total?: number };
  session_id?: string | null;
  profile?: string | null;
  target_buffer?: number | null;
  disruption_name?: string | null;
  uncertainty_level?: 'medium' | 'high' | null;
  n_runs?: number | null;
  seed?: number | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
  input_snapshot?: {
    profile: string;
    capacity: Record<string, number>;
    target_buffer: number;
    horizon: number;
    time_limit_sec: number;
    run_cpsat: boolean;
    disruption?: {
      name: string;
      disruption_type: string;
      parameters: Record<string, number>;
    } | null;
    equipment_delta?: Record<string, unknown> | null;
    risk?: {
      uncertainty_level: 'medium' | 'high';
      n_runs: number;
      seed: number;
      batch_key: string;
    } | null;
    task_count?: number;
  };
}

export interface TaskInterval {
  task_id: number;
  turnaround_id: number;
  stand_id: number;
  name: string;
  sp: number;
  resource_type: number;
  required_units: number;
  release: number;
  target: number;
  duration: number;
  start: number;
  finish: number;
  is_pushback: boolean;
}

export interface PerPushbackKPI {
  ta_id: number;
  pb_task_id: number;
  stand_id: number;
  release: number;
  P: number;
  E: number;
  T: number;
  adjusted_target: number;
  orig_tardiness: number;
  adjusted_tardiness: number;
  lb_tardiness: number;
  extra_sched_time: number;
  excess_tardiness: number;
}

export interface ScheduleKPIs {
  total_orig_tardiness: number;
  total_lb_tardiness: number;
  total_extra_sched_time: number;
  total_excess_tardiness: number;
  num_late: number;
  num_lb_late: number;
  target_buffer: number;
  total_adjusted_tardiness: number;
  num_adjusted_late: number;
  solver_bound?: number | null;
  gap_minutes?: number | null;
  gap_pct?: number | null;
  per_pushback: PerPushbackKPI[];
}

export interface CandidateSummary {
  algorithm: string;
  method: string;
  solver_status: string;
  feasible: boolean;
  runtime_s: number;
  objective: number | null;
  bound: number | null;
  validation: { passed: boolean; violation_count: number; violations: string[] };
  total_tardiness: number | null;
  num_late: number | null;
  total_adjusted_tardiness: number | null;
  kpis?: ScheduleKPIs | null;
  intervals?: TaskInterval[];
  error: string | null;
}

export interface BottleneckPoolResult {
  sp: number;
  resource_type: number;
  augmented_cap: number;
  has_active_tasks: boolean;
  new_total_tardiness: number | null;
  delta_tardiness: number | null;
  new_extra_sched_time: number | null;
  delta_extra_sched: number | null;
  new_num_late: number | null;
  feasible: boolean;
  checker_passed: boolean;
  error: string | null;
}

export interface RiskPerAircraft {
  ta_id: number;
  pb_task_id: number;
  target: number;
  adjusted_target: number;
  nominal_start: number;
  nominal_tardiness: number;
  mean_sample_start: number | null;
  prob_late: number | null;
  prob_late_adjusted: number | null;
  mean_tardiness: number | null;
  p10_tardiness?: number | null;
  p50_tardiness?: number | null;
  p90_tardiness?: number | null;
  mean_pushback_shift_vs_nominal: number | null;
  mean_additional_tardiness_vs_nominal: number | null;
  prob_worse_than_nominal: number | null;
}

export interface RiskAggregate {
  requested_runs: number;
  valid_runs: number;
  failed_runs: number;
  all_runs_valid: boolean;
  mean_prob_late: number | null;
  total_mean_tardiness: number | null;
  total_mean_additional_tardiness_vs_nominal: number | null;
  mean_pushback_shift_vs_nominal: number | null;
  num_always_late: number | null;
  num_always_ontime: number | null;
  nominal_total_tardiness: number;
  nominal_num_late: number;
  target_buffer: number;
  already_late_count?: number;
  at_risk_count?: number;
  total_delay_p10?: number;
  total_delay_p50?: number;
  total_delay_p90?: number;
  tardiness_histogram?: Array<{ bin_min: number; bin_max: number; count: number }>;
}

export interface JobResultItem {
  id: string;
  job_id: string;
  method: string;
  batch_key: string;
  solver_status: string;
  selected_algorithm: string | null;
  runtime_s: number;
  validation_passed: boolean;
  intervals?: TaskInterval[];
  interval_count?: number;
  metrics: Record<string, any>;
  created_at: string;
}

export interface JobResultsResponse {
  job_id: string;
  job_type: JobType;
  status: JobStatus;
  error_message: string | null;
  results: JobResultItem[];
}

export interface AlertItem {
  id: string;
  job_id: string;
  scenario_id: string;
  dedup_key: string;
  severity: 'info' | 'warning' | 'critical';
  alert_type: string;
  title: string;
  message: string;
  metadata: Record<string, any>;
  acknowledged: boolean;
  created_at: string;
}

export interface OverviewResponse {
  scenario: {
    id: string;
    name: string;
    version: number;
    source_filename: string;
    profile: string;
    target_buffer: number;
    summary: ScenarioSummaryCounts;
    critical_path: CriticalPathSummary;
  };
  latest_results: Record<string, any>;
  alert_counts: Record<string, number>;
}

export interface CompareResponse {
  count: number;
  comparisons: Array<{
    job_id: string;
    scenario_id: string;
    job_type: JobType;
    profile: string | null;
    target_buffer?: number;
    created_at?: string;
    method: string;
    batch_key: string;
    solver_status: string;
    selected_algorithm: string | null;
    runtime_s: number;
    validation_passed: boolean;
    total_orig_tardiness: number | null;
    total_adjusted_tardiness: number | null;
    num_late: number | null;
    candidates?: Record<string, CandidateSummary | null>;
    risk_mean_prob_late: number | null;
    risk_total_mean_tardiness: number | null;
    risk_additional_tardiness_vs_nominal: number | null;
  }>;
}

export interface HistoricalInsightsResponse {
  source_dataset: string;
  attribution: string;
  context_note?: string;
  scope_warning?: string;
  record_count: number;
  stand_count?: number;
  distinct_stands?: number;
  overall?: {
    mean_minutes: number;
    median_minutes: number;
    p10_minutes: number;
    p90_minutes: number;
    min_minutes: number;
    max_minutes: number;
  };
  overall_stats?: {
    mean_minutes: number;
    median_minutes: number;
    p10_minutes: number;
    p90_minutes: number;
    min_minutes: number;
    max_minutes: number;
  };
  aircraft_types?: Array<{
    aircraft_type: string;
    count: number;
    mean_minutes: number;
    median_minutes: number;
    min_minutes: number;
    max_minutes: number;
  }>;
}

export interface WeatherSimulationResult {
  success: boolean;
  weather_type: string;
  policy: {
    hold_start: number;
    hold_duration: number;
    hold_end: number;
    service_multiplier: number;
    usable_stands: number;
    overflow_stands: number;
    total_modeled_stands: number;
    extra_arrivals: number;
  };
  assumptions: string;
  summary: {
    total_aircraft: number;
    synthetic_aircraft: number;
    late_aircraft: number;
    total_delay_minutes: number;
    peak_occupancy: number;
    max_waiting_queue: number;
    queued_for_stand_count: number;
    held_departures_count: number;
    backlog_clearance_minute: number;
    target_buffer: number;
  };
  occupancy_series: Array<{
    t: number;
    occupied_stands: number;
    waiting_queue: number;
    held_departures: number;
    in_hold: boolean;
  }>;
  stand_outcomes: Array<{
    ta_id: number;
    is_synthetic: boolean;
    preferred_stand: number;
    assigned_slot: number;
    is_overflow: boolean;
    scheduled_arrival: number;
    admission_time: number;
    stand_wait_minutes: number;
    target_departure: number;
    simulated_pushback_start: number;
    simulated_pushback_finish: number;
    late_minutes: number;
    held_by_weather: boolean;
  }>;
  intervals: TaskInterval[];
}

export interface SimulationSession {
  id: string;
  name: string;
  scenario_id: string;
  revision: number;
  applied_job_id: string | null;
  applied_method: string | null;
  applied_label: string | null;
  applied_config: Record<string, any>;
  clock_state: 'paused' | 'running';
  clock_rate: number;
  sim_time_now: number;
  weather_policy: Record<string, any>;
  stand_config: Record<string, any>;
  events: Array<{
    id: string;
    sim_time: number;
    event_type: string;
    title: string;
    detail: string;
    created_at: string;
  }>;
  updated_at: string;
}
