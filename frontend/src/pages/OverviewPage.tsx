import { useEffect, useState } from 'react';
import { CalendarClock, Clock, Plane, SlidersHorizontal } from 'lucide-react';
import { api } from '../api/client';
import type { AlertItem, JobRecord, OverviewResponse, Scenario, SectionId } from '../types/api';
import { formatTimestamp } from '../utils/domain';
import { formatUserError, toPlainText } from '../utils/plainText';

interface OverviewPageProps {
  activeScenario: Scenario | null;
  jobs: JobRecord[];
  alerts: AlertItem[];
  onRunDefaultJob: (jobType: 'schedule' | 'bottleneck' | 'risk_simulation') => Promise<string | null>;
  submittingType: string | null;
  onNavigate: (section: SectionId) => void;
}

export function OverviewPage({
  activeScenario,
  jobs,
  alerts,
  onRunDefaultJob,
  submittingType,
  onNavigate,
}: OverviewPageProps) {
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const succeededCount = jobs.filter((j) => j.status === 'succeeded').length;
  const activeCount = jobs.filter((j) => j.status === 'queued' || j.status === 'running').length;

  useEffect(() => {
    if (!activeScenario) {
      setOverview(null);
      return;
    }
    let cancelled = false;
    setErrorMsg(null);
    api
      .getOverview(activeScenario.id)
      .then((ov) => {
        if (!cancelled) setOverview(ov);
      })
      .catch((err) => {
        if (!cancelled) setErrorMsg(err instanceof Error ? err.message : 'Network error');
      });
    return () => {
      cancelled = true;
    };
  }, [activeScenario?.id, succeededCount]);

  if (!activeScenario) {
    return (
      <div className="empty-state">
        <strong>Loading airport plan...</strong>
        <span>Preparing aircraft schedules and service teams.</span>
      </div>
    );
  }

  const summary = activeScenario.metadata_json.summary;
  const latestSched = overview?.latest_results?.schedule;
  const schedLateCount = latestSched?.kpis?.num_late as number | undefined;
  const schedDelay = latestSched?.kpis?.total_orig_tardiness as number | undefined;
  const onTimeCount =
    schedLateCount !== undefined ? Math.max(0, summary.turnarounds - schedLateCount) : undefined;

  const triggerQuickAction = async (jobType: 'schedule' | 'bottleneck' | 'risk_simulation') => {
    setErrorMsg(null);
    try {
      await onRunDefaultJob(jobType);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Request failed');
    }
  };

  const formattedError = errorMsg ? formatUserError(errorMsg) : null;

  const headlineSentence =
    schedLateCount !== undefined
      ? `${summary.turnarounds} aircraft need servicing; ${schedLateCount} will leave late with current equipment.`
      : `${summary.turnarounds} aircraft need servicing across ${summary.stands} parking stands.`;

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Overview</h1>
          <p className="page-subtitle">{headlineSentence}</p>
        </div>
      </div>

      {formattedError && (
        <div className="error-card" role="alert">
          <strong>What happened: {formattedError.whatHappened}</strong>
          <span>Why: {formattedError.why}</span>
          <span>What to do: {formattedError.whatToDo}</span>
        </div>
      )}

      {activeCount > 0 && (
        <div className="progress-strip" role="status">
          Updating your plan ({activeCount} calculation{activeCount > 1 ? 's' : ''} in progress)...
        </div>
      )}

      {/* 4 Clear Action Buttons */}
      <section aria-label="Quick actions" className="action-row">
        <button
          type="button"
          className="action-tile action-tile-primary"
          disabled={submittingType !== null}
          onClick={() => void triggerQuickAction('schedule')}
        >
          <CalendarClock size={20} strokeWidth={1.75} />
          <strong style={{ fontSize: '16px' }}>
            {submittingType === 'schedule' ? 'Starting...' : 'Build best plan'}
          </strong>
          <span style={{ fontSize: '14px', color: '#DCE7F3' }}>
            Reduce delays by reordering ground tasks
          </span>
        </button>

        <button
          type="button"
          className="action-tile"
          disabled={submittingType !== null}
          onClick={() => onNavigate('whatif')}
        >
          <SlidersHorizontal size={20} strokeWidth={1.75} style={{ color: 'var(--accent)' }} />
          <strong style={{ fontSize: '16px' }}>Test a change</strong>
          <span style={{ fontSize: '14px', color: 'var(--text-secondary)' }}>
            Try extra trucks or handle a delay
          </span>
        </button>

        <button
          type="button"
          className="action-tile"
          disabled={submittingType !== null}
          onClick={() => void triggerQuickAction('risk_simulation')}
        >
          <Clock size={20} strokeWidth={1.75} style={{ color: 'var(--accent)' }} />
          <strong style={{ fontSize: '16px' }}>Check delay risk</strong>
          <span style={{ fontSize: '14px', color: 'var(--text-secondary)' }}>
            See which flights are most fragile
          </span>
        </button>

        <button
          type="button"
          className="action-tile"
          onClick={() => onNavigate('aircraft')}
        >
          <Plane size={20} strokeWidth={1.75} style={{ color: 'var(--accent)' }} />
          <strong style={{ fontSize: '16px' }}>Inspect aircraft</strong>
          <span style={{ fontSize: '14px', color: 'var(--text-secondary)' }}>
            View stands and servicing steps
          </span>
        </button>
      </section>

      {/* Max 3 Headline Numbers */}
      <section className="metric-strip" aria-label="Key numbers">
        <div className="metric-cell">
          <span className="metric-label">Aircraft today</span>
          <span className="metric-value">{summary.turnarounds}</span>
          <span className="metric-detail">{summary.stands} assigned parking stands</span>
        </div>

        <div className="metric-cell">
          <span className="metric-label">Leaving late</span>
          <span className="metric-value">
            {schedLateCount !== undefined ? schedLateCount : '—'}
          </span>
          <span className="metric-detail">
            {onTimeCount !== undefined
              ? `${onTimeCount} leave on or before target`
              : 'Build best plan to calculate'}
          </span>
        </div>

        <div className="metric-cell">
          <span className="metric-label">Combined late minutes</span>
          <span className="metric-value">
            {schedDelay !== undefined ? `${schedDelay} min` : '—'}
          </span>
          <span className="metric-detail">
            {latestSched
              ? 'Total minutes past target across all flights'
              : 'Click "Build best plan" above'}
          </span>
        </div>
      </section>

      {/* Recent Plain-Language Updates */}
      <section className="panel">
        <div className="panel-header">
          <h2 className="panel-title">Latest updates</h2>
          <button type="button" className="btn btn-sm" onClick={() => onNavigate('plan')}>
            View plan timeline
          </button>
        </div>

        {alerts.length === 0 ? (
          <p style={{ margin: 0, color: 'var(--text-secondary)' }}>
            No updates yet. Run any action above to see a plain summary here.
          </p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Summary</th>
                  <th className="right">Time</th>
                </tr>
              </thead>
              <tbody>
                {alerts.slice(0, 4).map((al) => (
                  <tr key={al.id}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{toPlainText(al.title)}</div>
                      <div style={{ fontSize: '15px', color: 'var(--text-secondary)' }}>
                        {toPlainText(al.message)}
                      </div>
                    </td>
                    <td className="right time-col" style={{ color: 'var(--text-muted)', fontSize: '14px' }}>
                      {formatTimestamp(al.created_at)}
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
