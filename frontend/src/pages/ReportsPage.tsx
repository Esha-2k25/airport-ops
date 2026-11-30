import { useState } from 'react';
import { Check, Download, RefreshCw } from 'lucide-react';
import { api } from '../api/client';
import type { AlertItem, JobRecord, Scenario } from '../types/api';
import { formatTimestamp, JOB_TYPE_TITLES, statusTagClass } from '../utils/domain';

interface ReportsPageProps {
  activeScenario: Scenario | null;
  jobs: JobRecord[];
  alerts: AlertItem[];
  onRefresh: () => Promise<void>;
}

export function ReportsPage({ activeScenario, jobs, alerts, onRefresh }: ReportsPageProps) {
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

  const readableStatus = (s: string) => {
    if (s === 'succeeded') return 'Completed';
    if (s === 'running') return 'Running';
    if (s === 'queued') return 'Waiting in queue';
    if (s === 'failed') return 'Failed';
    return s;
  };

  const readableTitle = (j: JobRecord) => {
    if (j.status === 'failed') return `${JOB_TYPE_TITLES[j.job_type]?.replace(' completed', '') ?? j.job_type} failed`;
    if (j.status === 'running' || j.status === 'queued') {
      return `${JOB_TYPE_TITLES[j.job_type]?.replace(' completed', '') ?? j.job_type} in progress`;
    }
    return JOB_TYPE_TITLES[j.job_type] ?? j.job_type;
  };

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Reports &amp; Activity</h1>
          <p className="page-subtitle">
            Review recent calculations, download schedule or risk reports in JSON/CSV format, and acknowledge operational notifications.
          </p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-sm" onClick={() => void handleRefresh()} disabled={refreshing}>
            <RefreshCw size={14} strokeWidth={1.5} />
            {refreshing ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>
      </div>

      {/* Recent Calculations */}
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Recent calculations</h2>
            <span className="panel-meta">
              {activeScenario ? `${activeScenario.name}` : 'Active plan'} · {filteredJobs.length} shown
            </span>
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <select
              aria-label="Filter calculation type"
              className="select select-sm"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
            >
              <option value="all">All analyses</option>
              <option value="schedule">Servicing schedule</option>
              <option value="bottleneck">Equipment analysis</option>
              <option value="recovery">Disruption recovery</option>
              <option value="risk_simulation">Delay risk analysis</option>
            </select>
            <select
              aria-label="Filter status"
              className="select select-sm"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="all">All statuses</option>
              <option value="queued">Queued</option>
              <option value="running">Running</option>
              <option value="succeeded">Completed</option>
              <option value="failed">Failed</option>
            </select>
          </div>
        </div>

        {filteredJobs.length === 0 ? (
          <div className="empty-state" style={{ padding: '24px' }}>
            <span>No calculations match the selected filters yet.</span>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {filteredJobs.map((j) => (
              <div
                key={j.id}
                style={{
                  padding: '12px 14px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--border-hairline)',
                  background: 'var(--bg-subtle)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                    <span className={`status-tag ${statusTagClass(j.status)}`}>{readableStatus(j.status)}</span>
                    <strong style={{ fontSize: '14px' }}>{readableTitle(j)}</strong>
                    <span style={{ fontSize: '12.5px', color: 'var(--text-secondary)' }}>
                      {formatTimestamp(j.created_at)} · Duration {calcDuration(j)}
                    </span>
                  </div>

                  {j.status === 'succeeded' && (
                    <div style={{ display: 'inline-flex', gap: '6px' }}>
                      <a
                        href={api.exportReportUrl(j.id, 'json')}
                        className="btn btn-sm"
                        style={{ textDecoration: 'none' }}
                        download
                      >
                        <Download size={13} strokeWidth={1.5} />
                        Download JSON
                      </a>
                      <a
                        href={api.exportReportUrl(j.id, 'csv')}
                        className="btn btn-sm"
                        style={{ textDecoration: 'none' }}
                        download
                      >
                        <Download size={13} strokeWidth={1.5} />
                        Download CSV
                      </a>
                    </div>
                  )}
                </div>

                {j.error_message && (
                  <div style={{ fontSize: '12.5px', color: 'var(--danger)' }}>
                    Reason: {j.error_message}
                  </div>
                )}

                <details style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
                  <summary style={{ cursor: 'pointer', color: 'var(--text-muted)' }}>
                    Technical execution details
                  </summary>
                  <div className="mono" style={{ marginTop: '6px', display: 'flex', flexWrap: 'wrap', gap: '14px' }}>
                    <span>Job ID: {j.id}</span>
                    <span>Queue: {j.queue_name}</span>
                    <span>Worker: {j.worker_id ?? 'unassigned'}</span>
                    <span>Attempts: {j.attempts}/{j.max_attempts}</span>
                    <span>Created: {j.created_at}</span>
                    {j.finished_at && <span>Finished: {j.finished_at}</span>}
                  </div>
                </details>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Persisted Notifications */}
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Notifications</h2>
            <span className="panel-meta">{alerts.length} persisted alerts for this scenario</span>
          </div>
        </div>

        {alerts.length === 0 ? (
          <div className="empty-state" style={{ padding: '24px' }}>
            <span>No notifications recorded yet.</span>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Level</th>
                  <th>Notification</th>
                  <th>Details</th>
                  <th className="right">Time</th>
                  <th className="right">Status</th>
                </tr>
              </thead>
              <tbody>
                {alerts.map((al) => (
                  <tr key={al.id}>
                    <td>
                      <span className={`status-tag ${statusTagClass(al.severity)}`}>
                        {al.severity === 'critical' ? 'Attention' : al.severity === 'warning' ? 'Notice' : 'Info'}
                      </span>
                    </td>
                    <td style={{ fontWeight: 600 }}>{al.title}</td>
                    <td style={{ color: 'var(--text-secondary)', fontSize: '13px' }}>{al.message}</td>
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
                          <Check size={13} strokeWidth={1.5} />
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
