import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  RefreshCw,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import type {
  BottleneckPoolResult,
  JobRecord,
  JobResultsResponse,
  PerPushbackKPI,
  RiskPerAircraft,
  Scenario,
} from '../types/api';
import { aircraftLabel, aircraftStandLabel, formatTimeOfDay, resourceTypeName, zoneName } from '../utils/plainText';
import { formatDuration } from '../utils/timeFormat';

interface ReportsPageProps {
  activeScenario: Scenario | null;
  scenarios: Scenario[];
  jobs: JobRecord[];
  onSelectScenario: (id: string) => void;
  onRefreshScenarios: () => Promise<void>;
  onRefreshFeed: () => Promise<void>;
}

const REPORT_CATEGORY_LABEL: Record<string, string> = {
  schedule: 'Schedule Optimization',
  bottleneck: 'Equipment Bottlenecks',
  risk_simulation: 'Delay Risk',
  recovery: 'Disruption Recovery',
};

function reportQuestionFor(j: JobRecord): string {
  if (j.job_type === 'schedule') {
    if (j.input_snapshot?.equipment_delta) return 'Equipment Fleet Expansion Impact';
    if (j.profile === 'tight' || j.profile === 'limited') return 'Constrained Fleet Schedule Plan';
    return 'Standard vs CP-SAT Turnaround Schedule';
  }
  if (j.job_type === 'bottleneck') return 'Ground Equipment Upgrade Ranking';
  if (j.job_type === 'risk_simulation') return 'Daily Schedule Reliability Assessment';
  if (j.job_type === 'recovery') return j.disruption_name ? `Recovery: ${j.disruption_name}` : 'Disruption Recovery Action Plan';
  return 'Operational Report';
}

export function ReportsPage({
  activeScenario,
  jobs,
  onRefreshFeed,
}: ReportsPageProps) {
  const succeededJobs = useMemo(
    () => jobs.filter((j) => j.status === 'succeeded'),
    [jobs]
  );

  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [selectedJobId, setSelectedJobId] = useState<string>('');
  const [selectedDetail, setSelectedDetail] = useState<JobResultsResponse | null>(null);
  const [suiteRunning, setSuiteRunning] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const filteredReports = useMemo(() => {
    if (categoryFilter === 'all') return succeededJobs;
    return succeededJobs.filter((j) => j.job_type === categoryFilter);
  }, [succeededJobs, categoryFilter]);

  useEffect(() => {
    if (filteredReports.length > 0 && !filteredReports.some((j) => j.id === selectedJobId)) {
      setSelectedJobId(filteredReports[0].id);
    }
  }, [filteredReports, selectedJobId]);

  useEffect(() => {
    if (!selectedJobId) {
      setSelectedDetail(null);
      return;
    }
    let cancelled = false;
    api
      .getJobResults(selectedJobId, false)
      .then((res) => {
        if (!cancelled) setSelectedDetail(res);
      })
      .catch(() => {
        if (!cancelled) setSelectedDetail(null);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedJobId]);

  useEffect(() => {
    if (!actionMsg) return;
    const t = window.setTimeout(() => setActionMsg(null), 4500);
    return () => window.clearTimeout(t);
  }, [actionMsg]);

  const selectedJob = succeededJobs.find((j) => j.id === selectedJobId) || null;
  const r0 = selectedDetail?.results?.[0];

  const handleRunSuite = async () => {
    if (!activeScenario) return;
    setSuiteRunning(true);
    setErrorMsg(null);
    setActionMsg(null);
    try {
      const res = await api.runAllAnalyses(activeScenario.id, false);
      await onRefreshFeed();
      setActionMsg(
        `Reports refreshed (${res.queued.length} updated, ${res.skipped.length} up to date).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to refresh reports');
    } finally {
      setSuiteRunning(false);
    }
  };

  const summaryStats = useMemo(() => {
    if (!selectedJob || !r0) return null;
    if (selectedJob.job_type === 'schedule' || selectedJob.job_type === 'recovery') {
      const k = r0.metrics?.kpis;
      const g = r0.metrics?.candidates?.greedy;
      return {
        headline: `${formatDuration(k?.total_orig_tardiness ?? 0)} total delay (${k?.num_late ?? 0} delayed)`,
        baseline: g ? `${formatDuration(g.total_tardiness)} (${g.num_late ?? 0} delayed)` : '—',
        runtime: `${r0.runtime_s.toFixed(1)}s`,
        validated: r0.validation_passed,
      };
    }
    if (selectedJob.job_type === 'risk_simulation') {
      const agg = r0.metrics?.aggregate;
      return {
        headline: `${formatDuration(agg?.total_mean_tardiness ?? 0)} expected fleet delay`,
        baseline: `${formatDuration(agg?.nominal_total_tardiness ?? 0)} planned schedule`,
        runtime: `${r0.runtime_s.toFixed(1)}s`,
        validated: Boolean(agg?.all_runs_valid ?? r0.validation_passed),
      };
    }
    if (selectedJob.job_type === 'bottleneck') {
      const top = r0.metrics?.top_recommendations?.[0];
      return {
        headline: top
          ? `Best upgrade saves ${formatDuration(Math.abs(top.delta_tardiness ?? 0))}`
          : 'Equipment sweep complete',
        baseline: `${(r0.metrics?.all_pools || []).length} concourse fleets checked`,
        runtime: `${r0.runtime_s.toFixed(1)}s`,
        validated: r0.validation_passed,
      };
    }
    return null;
  }, [selectedJob, r0]);

  const schedulePreviewRows = useMemo(() => {
    if (!selectedJob || !r0 || (selectedJob.job_type !== 'schedule' && selectedJob.job_type !== 'recovery')) return [];
    const perPb = (r0.metrics?.kpis?.per_pushback ?? []) as PerPushbackKPI[];
    return [...perPb]
      .sort((a, b) => b.orig_tardiness - a.orig_tardiness || b.extra_sched_time - a.extra_sched_time)
      .slice(0, 12);
  }, [selectedJob, r0]);

  const riskPreviewRows = useMemo(() => {
    if (!selectedJob || !r0 || selectedJob.job_type !== 'risk_simulation') return [];
    const perAc = (r0.metrics?.per_aircraft ?? []) as RiskPerAircraft[];
    return [...perAc]
      .sort((a, b) => (b.prob_late ?? 0) - (a.prob_late ?? 0) || (b.mean_tardiness ?? 0) - (a.mean_tardiness ?? 0))
      .slice(0, 12);
  }, [selectedJob, r0]);

  const bottleneckPreviewRows = useMemo(() => {
    if (!selectedJob || !r0 || selectedJob.job_type !== 'bottleneck') return [];
    const pools = (r0.metrics?.all_pools ?? []) as BottleneckPoolResult[];
    return pools.filter((p) => (p.delta_tardiness ?? 0) < 0).slice(0, 12);
  }, [selectedJob, r0]);

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Operational Reports</h1>
          <p className="page-desc">
            Inspect flight-level findings from your schedules, disruptions, and forecasts, or export clean spreadsheets.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          disabled={!activeScenario || suiteRunning}
          onClick={() => void handleRunSuite()}
        >
          <RefreshCw size={14} />
          {suiteRunning ? 'Refreshing…' : 'Refresh all reports'}
        </button>
      </div>

      {actionMsg && (
        <div className="status-banner">
          <span>{actionMsg}</span>
          <button type="button" className="icon-circle-btn" style={{ width: 28, height: 28 }} aria-label="Dismiss" onClick={() => setActionMsg(null)}>
            <X size={14} />
          </button>
        </div>
      )}
      {errorMsg && (
        <div className="error-box">
          <strong>Report error:</strong> {errorMsg}
        </div>
      )}

      {/* Categorized Reports Split */}
      <div className="split-layout">
        <div className="card stack">
          <div>
            <h2 className="card-title">Completed Analyses</h2>
            <div className="card-sub">{succeededJobs.length} reports ready for export.</div>
          </div>

          <select
            className="select select-sm"
            aria-label="Filter report category"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
          >
            <option value="all">All categories ({succeededJobs.length})</option>
            <option value="schedule">Schedule Optimization</option>
            <option value="bottleneck">Equipment Bottlenecks</option>
            <option value="risk_simulation">Delay Risk</option>
            <option value="recovery">Disruption Recovery</option>
          </select>

          <div className="list-scroll" style={{ maxHeight: 460 }}>
            {filteredReports.length === 0 ? (
              <div style={{ padding: 14 }} className="muted">
                No completed reports in this category yet.
              </div>
            ) : (
              filteredReports.map((j) => (
                <button
                  key={j.id}
                  type="button"
                  className={`list-row-btn ${j.id === selectedJobId ? 'active' : ''}`}
                  onClick={() => setSelectedJobId(j.id)}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>
                      {reportQuestionFor(j)}
                    </div>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {REPORT_CATEGORY_LABEL[j.job_type] || j.job_type} ·{' '}
                      {formatTimeOfDay(j.finished_at || j.created_at)}
                    </div>
                  </div>
                  <FileText size={15} color="var(--text-muted)" />
                </button>
              ))
            )}
          </div>
        </div>

        {/* Report Detail Card */}
        <div className="card-crisp stack">
          {!selectedJob ? (
            <div className="muted">Select a report on the left to inspect its findings and download files.</div>
          ) : (
            <>
              <div className="row justify-between wrap gap-3">
                <div>
                  <span className="badge badge-sand">
                    {REPORT_CATEGORY_LABEL[selectedJob.job_type] || selectedJob.job_type}
                  </span>
                  <h2 className="card-title" style={{ marginTop: 8, fontSize: 20 }}>
                    {reportQuestionFor(selectedJob)}
                  </h2>
                  <div className="card-sub">
                    Completed {formatTimeOfDay(selectedJob.finished_at || selectedJob.created_at)}
                  </div>
                </div>
                <div className="row wrap gap-2">
                  <a
                    className="btn btn-primary btn-sm"
                    href={api.exportUrl(selectedJob.id, 'csv', 'readable')}
                    download
                  >
                    <FileSpreadsheet size={15} />
                    Download Excel CSV
                  </a>
                  <a
                    className="btn btn-sm"
                    href={api.exportUrl(selectedJob.id, 'json', 'readable')}
                    download
                  >
                    <Download size={14} />
                    Download JSON
                  </a>
                </div>
              </div>

              {summaryStats ? (
                <div className="grid-3">
                  <div className="card-raised">
                    <div className="kpi-num" style={{ fontSize: 19 }}>
                      {summaryStats.headline}
                    </div>
                    <div className="kpi-label">Key outcome</div>
                  </div>
                  <div className="card-raised">
                    <div className="kpi-num" style={{ fontSize: 19 }}>
                      {summaryStats.baseline}
                    </div>
                    <div className="kpi-label">Baseline reference</div>
                  </div>
                  <div className="card-raised">
                    <div className="kpi-num" style={{ fontSize: 19 }}>
                      {summaryStats.validated ? (
                        <span style={{ color: 'var(--green-ok)' }}>All Checks Passed</span>
                      ) : (
                        <span style={{ color: 'var(--brick-crit)' }}>Needs Review</span>
                      )}
                    </div>
                    <div className="kpi-label">Schedule rules verified ({summaryStats.runtime})</div>
                  </div>
                </div>
              ) : (
                <div className="muted" style={{ fontSize: 13 }}>
                  Loading report summary…
                </div>
              )}

              {/* Preview Table of Top Flights / Recommendations */}
              {schedulePreviewRows.length > 0 && (
                <div className="table-wrap" style={{ maxHeight: 280 }}>
                  <table className="ops-table sticky-head">
                    <thead>
                      <tr>
                        <th>Flight</th>
                        <th className="right">Target</th>
                        <th className="right">Planned</th>
                        <th className="right">Equip. Wait</th>
                        <th className="right">Delay</th>
                      </tr>
                    </thead>
                    <tbody>
                      {schedulePreviewRows.map((p) => (
                        <tr key={p.ta_id}>
                          <td style={{ fontWeight: 600 }}>{aircraftStandLabel(p.ta_id, p.stand_id)}</td>
                          <td className="right mono">{p.T}m</td>
                          <td className="right mono">{p.P}m</td>
                          <td className="right mono">{p.extra_sched_time} min</td>
                          <td className="right mono">
                            <span className={`badge ${p.orig_tardiness > 0 ? 'badge-warn' : 'badge-ok'}`}>
                              {p.orig_tardiness > 0 ? formatDuration(p.orig_tardiness) : 'On time'}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {riskPreviewRows.length > 0 && (
                <div className="table-wrap" style={{ maxHeight: 280 }}>
                  <table className="ops-table sticky-head">
                    <thead>
                      <tr>
                        <th>Flight</th>
                        <th className="right">Baseline</th>
                        <th className="right">Delay Risk</th>
                        <th className="right">Expected Delay</th>
                      </tr>
                    </thead>
                    <tbody>
                      {riskPreviewRows.map((a) => (
                        <tr key={a.ta_id}>
                          <td style={{ fontWeight: 600 }}>{aircraftLabel(a.ta_id)}</td>
                          <td className="right mono">
                            {a.nominal_tardiness > 0 ? formatDuration(a.nominal_tardiness) : 'On time'}
                          </td>
                          <td className="right mono">{Math.round((a.prob_late ?? 0) * 100)}%</td>
                          <td className="right mono">{formatDuration(a.mean_tardiness)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {bottleneckPreviewRows.length > 0 && (
                <div className="table-wrap" style={{ maxHeight: 280 }}>
                  <table className="ops-table sticky-head">
                    <thead>
                      <tr>
                        <th>Equipment &amp; Concourse</th>
                        <th className="right">New Fleet</th>
                        <th className="right">Delay Saved</th>
                        <th className="right">Late Flights</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bottleneckPreviewRows.map((p) => (
                        <tr key={`${p.sp}-${p.resource_type}`}>
                          <td style={{ fontWeight: 600 }}>
                            {resourceTypeName(p.resource_type)} · {zoneName(p.sp)}
                          </td>
                          <td className="right mono">{p.augmented_cap}</td>
                          <td className="right mono">
                            <span className="badge badge-ok">{formatDuration(Math.abs(p.delta_tardiness ?? 0))}</span>
                          </td>
                          <td className="right mono">{p.new_num_late ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="card-raised" style={{ fontSize: 13 }}>
                <div className="row gap-2">
                  <CheckCircle2 size={15} color="var(--green-ok)" />
                  <strong>Excel-Ready Export</strong>
                </div>
                <div className="muted" style={{ marginTop: 4 }}>
                  Full all-flight breakdowns open cleanly in Excel with plain labels (Flight, Stand, Arrival, Target
                  Departure, Planned Departure, Status, and Delay minutes).
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
