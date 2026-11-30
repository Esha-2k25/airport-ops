import { useState } from 'react';
import { AlertCircle, CheckCircle2, FileUp, RotateCcw } from 'lucide-react';
import { api } from '../api/client';
import type { Scenario } from '../types/api';
import { PROFILE_LABELS } from '../utils/domain';

interface SettingsPageProps {
  scenarios: Scenario[];
  activeScenario: Scenario | null;
  onSelectScenario: (id: string) => void;
  onScenarioImported: (id: string) => Promise<void>;
}

const KNOWN_BENCHMARK_FILES = ['FPE.csv', 'FE.csv', 'FU.csv', 'PE.csv', 'PU.csv', 'PPU.csv'];

export function SettingsPage({
  scenarios,
  activeScenario,
  onSelectScenario,
  onScenarioImported,
}: SettingsPageProps) {
  const [filename, setFilename] = useState('FPE.csv');
  const [scenarioName, setScenarioName] = useState('');
  const [importProfile, setImportProfile] = useState('default');
  const [csvContent, setCsvContent] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const demoScenario = scenarios.find((s) => s.name === 'Airport Operations Demo' && s.version === 1);

  const handleImport = async () => {
    if (importing) return;
    setImporting(true);
    setMessage(null);
    setError(null);
    try {
      const res = await api.importScenario({
        filename,
        name: scenarioName.trim() || undefined,
        csv_content: csvContent ?? undefined,
        profile: importProfile,
        target_buffer: 0,
      });
      setMessage(`Imported "${res.name}" v${res.version} and switched active scenario.`);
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
    setMessage(`Loaded "${file.name}" (${text.split(/\r?\n/).length - 1} rows) ready for validation.`);
  };

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Data &amp; Settings</h1>
          <p className="page-subtitle">
            Switch between stored benchmark scenarios, upload custom CSV datasets, and review dataset attribution.
          </p>
        </div>
        {demoScenario && activeScenario?.id !== demoScenario.id && (
          <div className="page-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => onSelectScenario(demoScenario.id)}
            >
              <RotateCcw size={14} strokeWidth={1.5} />
              Return to Airport Operations Demo
            </button>
          </div>
        )}
      </div>

      {error && (
        <div className="notice danger" role="alert">
          <AlertCircle size={16} strokeWidth={1.5} />
          <span>{error}</span>
        </div>
      )}

      {message && (
        <div className="notice ok" role="status">
          <CheckCircle2 size={16} strokeWidth={1.5} />
          <span>{message}</span>
        </div>
      )}

      <div className="split-2">
        {/* Scenario Switcher & Version Table */}
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">Stored scenarios ({scenarios.length})</h2>
            <span className="panel-meta">Existing research scenarios and demo data remain isolated</span>
          </div>
          <div className="table-wrap">
            <table className="data-table compact">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Source file</th>
                  <th className="right">Version</th>
                  <th>Equipment profile</th>
                  <th className="right">Action</th>
                </tr>
              </thead>
              <tbody>
                {scenarios.map((s) => {
                  const isActive = activeScenario?.id === s.id;
                  return (
                    <tr key={s.id} className={isActive ? 'selected' : ''}>
                      <td style={{ fontWeight: isActive ? 600 : 400 }}>{s.name}</td>
                      <td className="mono">{s.source_filename}</td>
                      <td className="right mono">v{s.version}</td>
                      <td>{PROFILE_LABELS[s.config_json.profile] ?? s.config_json.profile}</td>
                      <td className="right">
                        {isActive ? (
                          <span className="status-tag ok">Active</span>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => onSelectScenario(s.id)}
                          >
                            Select
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* Import Custom Dataset */}
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">Import benchmark file or custom CSV</h2>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div className="field-group">
              <label htmlFor="set-file" className="field-label">Benchmark instance</label>
              <select
                id="set-file"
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
              <label htmlFor="set-name" className="field-label">Scenario name (optional)</label>
              <input
                id="set-name"
                className="input input-sm"
                placeholder="e.g. Custom benchmark test"
                value={scenarioName}
                onChange={(e) => setScenarioName(e.target.value)}
              />
            </div>

            <div className="field-group">
              <label htmlFor="set-prof" className="field-label">Initial equipment profile</label>
              <select
                id="set-prof"
                className="select select-sm"
                value={importProfile}
                onChange={(e) => setImportProfile(e.target.value)}
              >
                {Object.entries(PROFILE_LABELS).map(([k, lbl]) => (
                  <option key={k} value={k}>{lbl}</option>
                ))}
              </select>
            </div>

            <div className="field-group">
              <label htmlFor="set-upload" className="field-label">Or upload local CSV</label>
              <input
                id="set-upload"
                type="file"
                accept=".csv,text/csv"
                className="input input-sm"
                style={{ paddingTop: '4px' }}
                onChange={(e) => void handleFileUpload(e.target.files?.[0])}
              />
            </div>

            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={importing}
              onClick={() => void handleImport()}
            >
              <FileUp size={14} strokeWidth={1.5} />
              {importing ? 'Validating & importing...' : 'Import scenario'}
            </button>
          </div>
        </section>
      </div>

      {/* Dataset Attribution & Benchmark Scope */}
      <section className="panel">
        <div className="panel-header">
          <h2 className="panel-title">Benchmark data attribution &amp; planning scope</h2>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '13px', color: 'var(--text-secondary)' }}>
          <p style={{ margin: 0 }}>
            <strong>Primary ground-handling benchmark:</strong> Constructed 65-arrival, 5-provider turnaround instances from{' '}
            <span className="mono">spadrona/airport_ground_handling_dataset</span> (Apache-2.0 License). Schedules use relative integer minutes, fixed parking stands, and configurable resource pool assumptions.
          </p>
          <p style={{ margin: 0 }}>
            <strong>Secondary historical reference:</strong> Mendeley Data (<span className="mono">k627wh2ydg/1</span>, CC BY 4.0) 20-stand turnaround dataset (7,122 records), displayed strictly for separate historical context with no ML training or pickle models.
          </p>
          <p style={{ margin: 0 }}>
            <strong>Decision-support boundary:</strong> This application evaluates ground-servicing schedules and disruption scenarios over benchmark data. It does not connect to live airport systems or authorize flight schedule changes.
          </p>
        </div>
      </section>
    </>
  );
}
