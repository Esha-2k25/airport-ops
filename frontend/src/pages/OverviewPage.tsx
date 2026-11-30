import { useEffect, useState } from 'react';
import { AlertCircle, ArrowRight, CheckCircle2, FileUp, Play, RefreshCw } from 'lucide-react';
import { api } from '../api/client';
import type {
  AlertItem,
  JobResultsResponse,
  OverviewResponse,
  Scenario,
  SectionId,
} from '../types/api';
import { formatRelTime, formatTimestamp, RESOURCE_TYPE_LABELS, statusTagClass } from '../utils/domain';

interface OverviewPageProps {
  scenarios: Scenario[];
  activeScenario: Scenario | null;
  onScenarioImported: (newId: string) => Promise<void>;
  onNavigate: (section: SectionId) => void;
}

const KNOWN_BENCHMARK_FILES = ['FPE.csv', 'FE.csv', 'FU.csv', 'PE.csv', 'PU.csv', 'PPU.csv'];

export function OverviewPage({
  scenarios,
  activeScenario,
  onScenarioImported,
  onNavigate,
}: OverviewPageProps) {
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [latestScheduleRes, setLatestScheduleRes] = useState<JobResultsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Import state
  const [filename, setFilename] = useState('FPE.csv');
  const [scenarioName, setScenarioName] = useState('');
  const [importProfile, setImportProfile] = useState('default');
  const [csvContent, setCsvContent] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importMessage, setImportMessage] = useState<string | null>(null);

  const loadData = async (scenarioId: string) => {
    setLoading(true);
    setError(null);
    try {
      const [ov, al] = await Promise.all([api.getOverview(scenarioId), api.listAlerts(scenarioId)]);
      setOverview(ov);
      setAlerts(al.alerts.slice(0, 6));
      const schedJobId = ov.latest_results?.schedule?.job_id;
      if (schedJobId) {
        const res = await api.getJobResults(schedJobId, true);
        setLatestScheduleRes(res);
      } else {
        setLatestScheduleRes(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load scenario overview');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (activeScenario) {
      void loadData(activeScenario.id);
    } else {
      setOverview(null);
      setAlerts([]);
      setLatestScheduleRes(null);
    }
  }, [activeScenario?.id]);

  const handleImport = async () => {
    if (importing) return;
    setImporting(true);
    setImportMessage(null);
    setError(null);
    try {
      const res = await api.importScenario({
        filename,
        name: scenarioName.trim() || undefined,
        csv_content: csvContent ?? undefined,
        profile: importProfile,
        target_buffer: 0,
      });
      setImportMessage(`Imported ${res.name} v${res.version}`);
      setCsvContent(null);
      setScenarioName('');
      await onScenarioImported(res.scenario_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Scenario import failed');
    } finally {
      setImporting(false);
    }
  };

  const handleFileUpload = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    setFilename(file.name);
    setCsvContent(text);
    setImportMessage(`Loaded local CSV "${file.name}" (${text.split(/\r?\n/).length - 1} lines) ready to import`);
  };

  const latestSched = overview?.latest_results?.schedule;
  const latestRisk = overview?.latest_results?.risk_simulation;
  const scheduledIntervals = latestScheduleRes?.results?.[0]?.intervals ?? [];
  const upcomingWindow = [...scheduledIntervals]
    .sort((a, b) => a.start - b.start || a.task_id - b.task_id)
    .slice(0, 14);

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Operations overview</h1>
          <p className="page-subtitle">
            Ground-handling decision support over benchmark turnaround instances. Relative minute coordinates (T+0m = earliest arrival window); not a live airport feed.
          </p>
        </div>
        <div className="page-actions">
          {activeScenario && (
            <>
              <button type="button" className="btn btn-sm" onClick={() => void loadData(activeScenario.id)} disabled={loading}>
                <RefreshCw size={14} strokeWidth={1.5} />
                Refresh
              </button>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => onNavigate('schedule')}>
                Open schedule timeline
                <ArrowRight size={14} strokeWidth={1.5} />
              </button>
            </>
          )}
        </div>
      </div>

      {error && (
        <div className="notice danger" role="alert">
          <AlertCircle size={16} strokeWidth={1.5} />
          <span>{error}</span>
        </div>
      )}

      {importMessage && (
        <div className="notice ok" role="status">
          <CheckCircle2 size={16} strokeWidth={1.5} />
          <span>{importMessage}</span>
        </div>
      )}

      {/* Scenario Import Bar */}
      <section className="panel" aria-label="Dataset import">
        <div className="panel-header">
          <h2 className="panel-title">Import benchmark scenario or CSV</h2>
          <span className="panel-meta">Original SIBT, SOBT, durations and stand assignments remain immutable</span>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'flex-end' }}>
          <div className="field-group">
            <label htmlFor="import-file" className="field-label">Dataset file</label>
            <select
              id="import-file"
              className="select select-sm"
              value={filename}
              onChange={(e) => {
                setFilename(e.target.value);
                setCsvContent(null);
              }}
            >
              {KNOWN_BENCHMARK_FILES.map((f) => (
                <option key={f} value={f}>{f}</option>
              ))}
            </select>
          </div>

          <div className="field-group">
            <label htmlFor="import-name" className="field-label">Scenario label (optional)</label>
            <input
              id="import-name"
              className="input input-sm"
              placeholder="e.g. FPE baseline"
              value={scenarioName}
              onChange={(e) => setScenarioName(e.target.value)}
            />
          </div>

          <div className="field-group">
            <label htmlFor="import-profile" className="field-label">Initial capacity profile</label>
            <select
              id="import-profile"
              className="select select-sm"
              value={importProfile}
              onChange={(e) => setImportProfile(e.target.value)}
            >
              <option value="default">default</option>
              <option value="tight">tight</option>
              <option value="loose">loose</option>
              <option value="shortage">shortage</option>
            </select>
          </div>

          <div className="field-group">
            <label htmlFor="upload-csv" className="field-label">Or upload local CSV</label>
            <input
              id="upload-csv"
              type="file"
              accept=".csv,text/csv"
              className="input input-sm"
              style={{ paddingTop: '4px', width: '210px' }}
              onChange={(e) => void handleFileUpload(e.target.files?.[0])}
            />
          </div>

          <button type="button" className="btn btn-primary btn-sm" onClick={() => void handleImport()} disabled={importing}>
            <FileUp size={14} strokeWidth={1.5} />
            {importing ? 'Validating & importing...' : 'Import scenario'}
          </button>
        </div>
      </section>

      {!activeScenario ? (
        <div className="empty-state">
          <strong>No scenario selected</strong>
          <span>Import FPE.csv above to populate turnarounds, stands, critical-path bounds, and optimization jobs.</span>
        </div>
      ) : (
        <>
          {/* Scenario Summary Strip */}
          <section className="metric-strip" aria-label="Scenario metrics">
            <div className="metric-cell">
              <span className="metric-label">Aircraft turnarounds</span>
              <span className="metric-value">{activeScenario.metadata_json.summary.turnarounds}</span>
              <span className="metric-detail">
                {activeScenario.metadata_json.summary.pushbacks} push-back ops · {activeScenario.metadata_json.summary.stands} stands
              </span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">Ground operations</span>
              <span className="metric-value">{activeScenario.metadata_json.summary.tasks}</span>
              <span className="metric-detail">
                {activeScenario.metadata_json.summary.edges} precedence edges · {activeScenario.metadata_json.summary.providers} providers
              </span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">Nominal unreachable targets</span>
              <span className="metric-value" style={{ color: 'var(--warn)' }}>
                {activeScenario.metadata_json.critical_path.unreachable_targets} / {activeScenario.metadata_json.summary.turnarounds}
              </span>
              <span className="metric-detail">
                Critical-path lower bound: {activeScenario.metadata_json.critical_path.sum_lb_tardiness_min} min
              </span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">Latest schedule tardiness</span>
              <span className="metric-value" style={{ color: latestSched ? 'var(--accent)' : 'var(--text-muted)' }}>
                {latestSched ? `${latestSched.kpis.total_orig_tardiness} min` : '—'}
              </span>
              <span className="metric-detail">
                {latestSched
                  ? `${latestSched.kpis.num_late} late · ${latestSched.selected_algorithm} (${latestSched.solver_status})`
                  : 'No schedule generated yet'}
              </span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">Latest risk P(late)</span>
              <span className="metric-value">
                {latestRisk?.aggregate?.mean_prob_late !== undefined
                  ? `${(latestRisk.aggregate.mean_prob_late * 100).toFixed(1)}%`
                  : '—'}
              </span>
              <span className="metric-detail">
                {latestRisk
                  ? `${latestRisk.uncertainty_level} uncertainty · ${latestRisk.aggregate.valid_runs} runs`
                  : 'No risk simulation run yet'}
              </span>
            </div>
          </section>

          <div className="split-2">
            {/* Scheduled Activities Window */}
            <section className="panel">
              <div className="panel-header">
                <div>
                  <h2 className="panel-title">Scheduled activity sequence</h2>
                  <span className="panel-meta">
                    {latestSched
                      ? `Showing earliest 14 of ${scheduledIntervals.length} validated intervals (${latestSched.selected_algorithm})`
                      : 'Run a schedule optimization job to inspect interval assignments'}
                  </span>
                </div>
                {!latestSched && (
                  <button type="button" className="btn btn-sm" onClick={() => onNavigate('schedule')}>
                    <Play size={13} strokeWidth={1.5} />
                    Generate schedule
                  </button>
                )}
              </div>

              {upcomingWindow.length === 0 ? (
                <div className="empty-state">
                  <span>No validated schedule persisted for {activeScenario.name} v{activeScenario.version} yet.</span>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => onNavigate('schedule')}>
                    Go to Schedule optimization
                  </button>
                </div>
              ) : (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Turnaround</th>
                        <th>Stand</th>
                        <th>Operation</th>
                        <th>SP</th>
                        <th>Resource</th>
                        <th className="right">Start</th>
                        <th className="right">Finish</th>
                        <th className="right">Target</th>
                      </tr>
                    </thead>
                    <tbody>
                      {upcomingWindow.map((iv) => (
                        <tr key={iv.task_id}>
                          <td className="mono">TA-{String(iv.turnaround_id).padStart(2, '0')}</td>
                          <td className="mono">ST-{iv.stand_id}</td>
                          <td>{iv.name}</td>
                          <td className="mono">SP{iv.sp}</td>
                          <td>{RESOURCE_TYPE_LABELS[iv.resource_type] ?? `Type ${iv.resource_type}`}</td>
                          <td className="right mono">{formatRelTime(iv.start)}</td>
                          <td className="right mono">{formatRelTime(iv.finish)}</td>
                          <td className="right mono">{formatRelTime(iv.target)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Operational Alerts & Scenario Context */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <section className="panel">
                <div className="panel-header">
                  <h2 className="panel-title">Operational alerts</h2>
                  <button type="button" className="btn btn-sm" onClick={() => onNavigate('monitor')}>
                    View all
                  </button>
                </div>
                {alerts.length === 0 ? (
                  <div className="empty-state" style={{ padding: '20px' }}>
                    <span>No persisted alerts for this scenario yet. Alerts are created when jobs complete.</span>
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {alerts.map((al) => (
                      <div
                        key={al.id}
                        style={{
                          padding: '10px 12px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--bg-rail)',
                          border: '1px solid var(--border-subtle)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '4px',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                          <span className={`status-tag ${statusTagClass(al.severity)}`}>{al.severity}</span>
                          <span className="mono" style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                            {formatTimestamp(al.created_at)}
                          </span>
                        </div>
                        <div style={{ fontSize: '13px', fontWeight: 500 }}>{al.title}</div>
                        <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>{al.message}</div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="panel">
                <div className="panel-header">
                  <h2 className="panel-title">Available scenario versions</h2>
                  <span className="panel-meta">{scenarios.length} stored</span>
                </div>
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>Source</th>
                        <th className="right">Ver</th>
                        <th className="right">Profile</th>
                      </tr>
                    </thead>
                    <tbody>
                      {scenarios.slice(0, 5).map((s) => (
                        <tr key={s.id}>
                          <td>{s.name}</td>
                          <td className="mono">{s.source_filename}</td>
                          <td className="right mono">v{s.version}</td>
                          <td className="right mono">{s.config_json.profile}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          </div>
        </>
      )}
    </>
  );
}
