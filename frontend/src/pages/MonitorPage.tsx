import { useState } from 'react';
import { Check, Download, RefreshCw } from 'lucide-react';
import { api } from '../api/client';
import type { AlertItem, JobRecord, Scenario } from '../types/api';
import { formatTimestamp, statusTagClass } from '../utils/domain';

interface MonitorPageProps {
  activeScenario: Scenario | null;
  jobs: JobRecord[];
  alerts: AlertItem[];
  onRefresh: () => Promise<void>;
}

export function MonitorPage({ activeScenario, jobs, alerts, onRefresh }: MonitorPageProps) {
  const [statusFilter, setStatusFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [ackingId, setAckingId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const filteredJobs = jobs.filter((j) => {
    if (statusFilter !== 'all' && j.status !== statusFilter) return false;
    if (typeFilter !== 'all' && j.job_type !== typeFilter) return false;
    return true;
  });

  const handleAck = async (alertId: string) => {
    setAckingId(alertId);
    try {
      await api.ackAlert(alertId);
      await onRefresh();
    } finally {
      setAckingId(null);
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const calcDuration = (j: JobRecord): string => {
    if (!j.started_at || !j.finished_at) return '—';
    const ms = new Date(j.finished_at).getTime() - new Date(j.started_at).getTime();
    if (Number.isNaN(ms) || ms < 0) return '—';
    return `${(ms / 1000).toFixed(2)}s`;
  };

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Jobs & notifications</h1>
          <p className="page-subtitle">
            Background worker execution state across typed queues (optimization and risk), persisted deduplicated alerts, and JSON/CSV report exports.
          </p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-sm" onClick={() => void handleRefresh()} disabled={refreshing}>
            <RefreshCw size={14} strokeWidth={1.5} />
            {refreshing ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>
      </div>

      {/* Job Queue Table */}
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Background jobs</h2>
            <span className="panel-meta">
              {activeScenario ? `Scenario ${activeScenario.name} v${activeScenario.version}` : 'All scenarios'} · {filteredJobs.length} shown
            </span>
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <select
              aria-label="Filter job type"
              className="select select-sm"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
            >
              <option value="all">All types</option>
              <option value="schedule">schedule</option>
              <option value="bottleneck">bottleneck</option>
              <option value="recovery">recovery</option>
              <option value="risk_simulation">risk_simulation</option>
            </select>
            <select
              aria-label="Filter job status"
              className="select select-sm"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="all">All statuses</option>
              <option value="queued">queued</option>
              <option value="running">running</option>
              <option value="succeeded">succeeded</option>
              <option value="failed">failed</option>
            </select>
          </div>
        </div>

        {filteredJobs.length === 0 ? (
          <div className="empty-state" style={{ padding: '24px' }}>
            <span>No matching background jobs found.</span>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Job ID</th>
                  <th>Type</th>
                  <th>Queue</th>
                  <th>Status</th>
                  <th>Worker</th>
                  <th className="right">Attempts</th>
                  <th className="right">Created</th>
                  <th className="right">Duration</th>
                  <th>Error</th>
                  <th className="right">Export</th>
                </tr>
              </thead>
              <tbody>
                {filteredJobs.map((j) => (
                  <tr key={j.id}>
                    <td className="mono">{j.id.slice(0, 8)}</td>
                    <td className="mono">{j.job_type}</td>
                    <td className="mono">{j.queue_name}</td>
                    <td>
                      <span className={`status-tag ${statusTagClass(j.status)}`}>{j.status}</span>
                    </td>
                    <td className="mono" style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
                      {j.worker_id ?? '—'}
                    </td>
                    <td className="right mono">
                      {j.attempts}/{j.max_attempts}
                    </td>
                    <td className="right mono">{formatTimestamp(j.created_at)}</td>
                    <td className="right mono">{calcDuration(j)}</td>
                    <td style={{ maxWidth: '240px', fontSize: '12px', color: j.error_message ? 'var(--danger)' : 'var(--text-muted)' }}>
                      {j.error_message ?? '—'}
                    </td>
                    <td className="right">
                      {j.status === 'succeeded' ? (
                        <div style={{ display: 'inline-flex', gap: '6px' }}>
                          <a
                            href={api.exportReportUrl(j.id, 'json')}
                            className="btn btn-sm"
                            style={{ textDecoration: 'none' }}
                            download
                          >
                            <Download size={12} strokeWidth={1.5} />
                            JSON
                          </a>
                          <a
                            href={api.exportReportUrl(j.id, 'csv')}
                            className="btn btn-sm"
                            style={{ textDecoration: 'none' }}
                            download
                          >
                            <Download size={12} strokeWidth={1.5} />
                            CSV
                          </a>
                        </div>
                      ) : (
                        <span className="panel-meta">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Persisted Notifications */}
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Persisted deduplicated notifications</h2>
            <span className="panel-meta">{alerts.length} alerts recorded by Analytics event consumer</span>
          </div>
        </div>

        {alerts.length === 0 ? (
          <div className="empty-state" style={{ padding: '24px' }}>
            <span>No alerts recorded yet.</span>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Severity</th>
                  <th>Alert</th>
                  <th>Message</th>
                  <th className="right">Job</th>
                  <th className="right">Time</th>
                  <th className="right">Action</th>
                </tr>
              </thead>
              <tbody>
                {alerts.map((al) => (
                  <tr key={al.id}>
                    <td>
                      <span className={`status-tag ${statusTagClass(al.severity)}`}>{al.severity}</span>
                    </td>
                    <td style={{ fontWeight: 500 }}>{al.title}</td>
                    <td style={{ color: 'var(--text-secondary)', fontSize: '12.5px' }}>{al.message}</td>
                    <td className="right mono">{al.job_id.slice(0, 8)}</td>
                    <td className="right mono">{formatTimestamp(al.created_at)}</td>
                    <td className="right">
                      {al.acknowledged ? (
                        <span className="status-tag ok">Acknowledged</span>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={ackingId === al.id}
                          onClick={() => void handleAck(al.id)}
                        >
                          <Check size={12} strokeWidth={1.5} />
                          {ackingId === al.id ? 'Saving...' : 'Acknowledge'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
