export type SectionId =
  | 'overview'
  | 'schedule'
  | 'resources'
  | 'disruptions'
  | 'risk'
  | 'insights'
  | 'monitor';

export interface ScenarioConfig {
  profile: string;
  capacity_overrides: Record<string, number>;
  capacity: Record<string, number>;
  target_buffer: number;
  default_horizon: number;
}

export interface ScenarioSummaryCounts {
  tasks: number;
  turnarounds: number;
  edges: number;
  pushbacks: number;
  stands: number;
  providers: number;
}

export interface CriticalPathSummary {
  total_turnarounds_with_pushback: number;
  unreachable_targets: number;
  sum_lb_tardiness_min: number;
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

export interface Disruption {
  id: string;
  scenario_id: string;
  name: string;
  disruption_type: 'fuel_shortage' | 'longer_task' | 'delayed_arrival';
  parameters: Record<string, number>;
  created_at: string;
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
  error: string | null;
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
  per_pushback: PerPushbackKPI[];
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

export interface ComparisonRow {
  job_id: string;
  scenario_id: string;
  job_type: JobType;
  profile: string | null;
  method: string;
  batch_key: string;
  solver_status: string;
  selected_algorithm: string | null;
  runtime_s: number;
  validation_passed: boolean;
  total_orig_tardiness: number | null;
  total_adjusted_tardiness: number | null;
  num_late: number | null;
  candidates: { greedy?: CandidateSummary; cpsat?: CandidateSummary | null } | null;
  risk_mean_prob_late: number | null;
  risk_total_mean_tardiness: number | null;
  risk_additional_tardiness_vs_nominal: number | null;
}

export interface HistoricalInsightsResponse {
  source_dataset: string;
  attribution: string;
  context_note: string;
  record_count: number;
  stand_count: number;
  overall: {
    mean_minutes: number;
    median_minutes: number;
    p10_minutes: number;
    p90_minutes: number;
    min_minutes: number;
    max_minutes: number;
  };
  duration_distribution_buckets: Record<string, number>;
  by_aircraft_type: Array<{
    aircraft_type: string;
    count: number;
    mean_minutes: number;
    median_minutes: number;
    min_minutes: number;
    max_minutes: number;
  }>;
  by_body_class: Array<{
    body_class: string;
    count: number;
    mean_minutes: number;
    median_minutes: number;
  }>;
}
