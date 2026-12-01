import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { api } from '../api/client';
import type { AlertItem, HistoricalInsightsResponse, JobRecord, Scenario } from '../types/api';
import { formatAircraftCode, formatLastRun, formatUserError, toPlainText } from '../utils/plainText';

interface ReportsPageProps {
  scenarios: Scenario[];
  activeScenario: Scenario | null;
  jobs: JobRecord[];
  alerts: AlertItem[];
  onRefresh: () => Promise<void>;
  onSelectScenario: (id: string) => void;
  onScenarioImported: (id: string) => Promise<void>;
}

const KNOWN_FILES = ['FPE.csv', 'FPS.csv', 'FFE.csv', 'FFS.csv', 'MPE.csv', 'MPS.csv'];

function plainJobTitle(j: JobRecord): string {
  const map: Record<string, string> = {
    schedule: 'Servicing plan',
    bottleneck: 'Equipment check',
    recovery: 'Test a problem',
    risk_simulation: 'Delay risk check',
  };
  const label = map[j.job_type] ?? 'Calculation';
  if (j.status === 'succeeded') return `${label} finished`;
  if (j.status === 'failed') return `${label} did not finish`;
  if (j.status === 'running') return `${label} running`;
  return `${label} waiting`;
}

export function ReportsPage({
  scenarios,
  activeScenario,
  jobs,
  alerts,
  onRefresh,
  onSelectScenario,
  onScenarioImported,
}: ReportsPageProps) {
  const [historical, setHistorical] = useState<HistoricalInsightsResponse | null>(null);
  const [ackPending, setAckPending] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Scenario switching / CSV import inside collapsed disclosure
  const [importFile, setImportFile] = useState('FPE.csv');
  const [customName, setCustomName] = useState('');
  const [csvContent, setCsvContent] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    api
      .getHistoricalInsights()
      .then(setHistorical)
      .catch(() => setHistorical(null));
  }, []);

  const handleAck = async (alertId: string) => {
    setAckPending(alertId);
    setErrorMsg(null);
    try {
      await api.ackAlert(alertId);
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update notification');
    } finally {
      setAckPending(null);
    }
  };

  const handleFileUpload = async (file: File | undefined) => {
    if (!file) return;
    setCsvContent(await file.text());
    setImportFile(file.name);
  };

  const handleImport = async () => {
    setImporting(true);
    setErrorMsg(null);
    try {
      const resp = await api.importScenario({
        filename: importFile,
        name: customName.trim() || undefined,
        csv_content: csvContent ?? undefined,
        profile: 'default',
        target_buffer: 0,
      });
      setCsvContent(null);
      setCustomName('');
      await onScenarioImported(resp.scenario_id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setImporting(false);
    }
  };

  const formattedError = errorMsg ? formatUserError(errorMsg) : null;

  return (
    <>
      <header className="page-head">
        <div>
          <h1 className="page-headline">Reports</h1>
          <p className="page-subtitle">
            Download finished results, review updates, and check typical airport turnaround times.
          </p>
        </div>
        <button type="button" className="btn btn-sm" onClick={() => void onRefresh()}>
          Refresh list
        </button>
      </header>

      {formattedError && (
        <div className="error-card" role="alert">
          <strong>What happened: {formattedError.whatHappened}</strong>
          <span>Why: {formattedError.why}</span>
          <span>What to do: {formattedError.whatToDo}</span>
        </div>
      )}

      {/* Recent Calculations */}
      <section className="section-block" aria-label="Recent calculations">
        <h2 className="section-title">Recent calculations</h2>
        {jobs.length === 0 ? (
          <p style={{ margin: 0, color: 'var(--text-secondary)' }}>
            No calculations recorded yet. Run an analysis from Overview or Planner.
          </p>
        ) : (
          <div className="table-wrap">
            <table className="way-table">
              <thead>
                <tr>
                  <th>Calculation</th>
                  <th className="right">Finished</th>
                  <th className="right">Downloads</th>
                </tr>
              </thead>
              <tbody>
                {jobs.slice(0, 12).map((j) => (
                  <tr key={j.id}>
                    <td>
                      <div style={{ fontWeight: 500 }}>{plainJobTitle(j)}</div>
                      {j.error_message && (
                        <div style={{ color: 'var(--danger)', fontSize: '15px', marginTop: '4px' }}>
                          {toPlainText(j.error_message)}
                        </div>
                      )}
                      <details style={{ marginTop: '6px', fontSize: '14px', color: 'var(--text-muted)' }}>
                        <summary style={{ cursor: 'pointer' }}>Technical details</summary>
                        <div style={{ marginTop: '4px' }}>
                          UUID: {j.id} · Queue: {j.queue_name} · Worker: {j.worker_id ?? 'unassigned'} ·
                          Attempts: {j.attempts}/{j.max_attempts}
                        </div>
                      </details>
                    </td>
                    <td className="right time-col" style={{ color: 'var(--text-secondary)' }}>
                      {formatLastRun(j.finished_at || j.created_at)}
                    </td>
                    <td className="right">
                      {j.status === 'succeeded' ? (
                        <span style={{ display: 'inline-flex', gap: '8px' }}>
                          <a href={api.exportReportUrl(j.id, 'json')} className="btn btn-sm" download>
                            <Download size={14} /> JSON
                          </a>
                          <a href={api.exportReportUrl(j.id, 'csv')} className="btn btn-sm" download>
                            <Download size={14} /> CSV
                          </a>
                        </span>
                      ) : (
                        <span style={{ color: 'var(--text-muted)' }}>—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Notifications */}
      <section className="section-block" aria-label="Notifications">
        <h2 className="section-title">Notifications</h2>
        {alerts.length === 0 ? (
          <p style={{ margin: 0, color: 'var(--text-secondary)' }}>
            No notifications right now.
          </p>
        ) : (
          <div style={{ borderTop: '1px solid var(--border-divider)' }}>
            {alerts.slice(0, 12).map((al) => (
              <div
                key={al.id}
                style={{
                  padding: '14px 0',
                  borderBottom: '1px solid var(--border-divider)',
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '16px',
                }}
              >
                <div style={{ flex: '1 1 420px' }}>
                  <div style={{ fontWeight: 600 }}>{toPlainText(al.title)}</div>
                  <div style={{ color: 'var(--text-secondary)' }}>{toPlainText(al.message)}</div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
                  <span className="time-col" style={{ fontSize: '14px', color: 'var(--text-muted)' }}>
                    {formatLastRun(al.created_at)}
                  </span>
                  {al.acknowledged ? (
                    <span style={{ fontSize: '14px', color: 'var(--text-muted)' }}>Acknowledged</span>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={ackPending === al.id}
                      onClick={() => void handleAck(al.id)}
                    >
                      {ackPending === al.id ? 'Saving...' : 'Acknowledge'}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Typical Turnaround Times (separate reference data with full aircraft names) */}
      <section className="section-block" aria-label="Typical turnaround times">
        <h2 className="section-title">Typical turnaround times</h2>
        {!historical ? (
          <p style={{ margin: 0, color: 'var(--text-secondary)' }}>
            Reference airport turnaround averages are unavailable right now.
          </p>
        ) : (
          <>
            <p style={{ margin: 0, color: 'var(--text-secondary)' }}>
              Observed averages across {historical.record_count.toLocaleString()} flights at a 20-stand airport
              (median <span className="time-col">{historical.overall.median_minutes} min</span>, average{' '}
              <span className="time-col">{historical.overall.mean_minutes} min</span>).
            </p>
            <div className="table-wrap">
              <table className="way-table">
                <thead>
                  <tr>
                    <th>Aircraft type</th>
                    <th className="right">Flights observed</th>
                    <th className="right">Average time</th>
                    <th className="right">Typical (median)</th>
                    <th className="right">Range</th>
                  </tr>
                </thead>
                <tbody>
                  {historical.by_aircraft_type.map((row) => (
                    <tr key={row.aircraft_type}>
                      <td style={{ fontWeight: 500 }}>{formatAircraftCode(row.aircraft_type)}</td>
                      <td className="right">{row.count.toLocaleString()}</td>
                      <td className="right time-col">{row.mean_minutes} min</td>
                      <td className="right time-col">{row.median_minutes} min</td>
                      <td className="right time-col">
                        {row.min_minutes}–{row.max_minutes} min
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {/* Collapsed Scenario Switching & Custom CSV Upload */}
      <details className="disclosure">
        <summary>
          <span>Technical details: switch dataset or upload CSV</span>
          <span>{scenarios.length} stored</span>
        </summary>
        <div className="disclosure-body">
          <div className="table-wrap">
            <table className="way-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Source file</th>
                  <th>Version</th>
                  <th className="right">Action</th>
                </tr>
              </thead>
              <tbody>
                {scenarios.map((s) => {
                  const isActive = activeScenario?.id === s.id;
                  return (
                    <tr key={s.id}>
                      <td style={{ fontWeight: isActive ? 600 : 400 }}>{s.name}</td>
                      <td>{s.source_filename}</td>
                      <td>v{s.version}</td>
                      <td className="right">
                        {isActive ? (
                          <span style={{ color: 'var(--success)', fontWeight: 600 }}>Active</span>
                        ) : (
                          <button type="button" className="btn btn-sm" onClick={() => onSelectScenario(s.id)}>
                            Open
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'flex-end', paddingTop: '8px' }}>
            <div className="field-group">
              <label htmlFor="rp-file" className="field-label">Sample file</label>
              <select
                id="rp-file"
                className="select select-sm"
                value={importFile}
                onChange={(e) => {
                  setImportFile(e.target.value);
                  setCsvContent(null);
                }}
              >
                {KNOWN_FILES.map((f) => (
                  <option key={f} value={f}>{f}</option>
                ))}
              </select>
            </div>
            <div className="field-group">
              <label htmlFor="rp-name" className="field-label">Name (optional)</label>
              <input
                id="rp-name"
                className="input input-sm"
                placeholder="e.g. Test runs"
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
              />
            </div>
            <div className="field-group">
              <label htmlFor="rp-csv" className="field-label">Or upload CSV</label>
              <input
                id="rp-csv"
                type="file"
                accept=".csv,text/csv"
                className="input input-sm"
                style={{ paddingTop: '4px' }}
                onChange={(e) => void handleFileUpload(e.target.files?.[0])}
              />
            </div>
            <button type="button" className="btn btn-sm btn-primary" disabled={importing} onClick={() => void handleImport()}>
              {importing ? 'Importing...' : 'Import scenario'}
            </button>
          </div>
        </div>
      </details>
    </>
  );
}
