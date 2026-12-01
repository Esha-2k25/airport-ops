import { useEffect, useState } from 'react';
import { ArrowRight, Check, Play } from 'lucide-react';
import { api } from '../api/client';
import type { JobRecord, OverviewResponse, PlannerTabId, Scenario, SectionId } from '../types/api';
import { formatLastRun, formatUserError, plainResourceName } from '../utils/plainText';

interface OverviewPageProps {
  activeScenario: Scenario | null;
  jobs: JobRecord[];
  onRefreshFeed: () => Promise<void>;
  onRunDefaultJob: (jobType: 'schedule' | 'bottleneck' | 'risk_simulation') => Promise<string | null>;
  onOpenPlannerTab: (tab: PlannerTabId) => void;
  onNavigate: (section: SectionId) => void;
  submittingType: string | null;
}

export function OverviewPage({
  activeScenario,
  jobs,
  onRefreshFeed,
  onRunDefaultJob,
  onOpenPlannerTab,
  onNavigate,
  submittingType,
}: OverviewPageProps) {
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [runningAll, setRunningAll] = useState(false);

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
      <div>
        <h1 className="page-headline">Loading airport plan...</h1>
      </div>
    );
  }

  const summary = activeScenario.metadata_json.summary;
  const latestSched = overview?.latest_results?.schedule;
  const latestBn = overview?.latest_results?.bottleneck;
  const latestRisk = overview?.latest_results?.risk_simulation;

  const schedLateCount = latestSched?.kpis?.num_late as number | undefined;
  const schedDelay = latestSched?.kpis?.total_orig_tardiness as number | undefined;
  const topBn = latestBn?.top_bottlenecks?.[0];
  const atRiskCount = latestRisk?.aggregate?.at_risk_count as number | undefined;
  const extraRiskMin = latestRisk?.aggregate?.total_mean_additional_tardiness_vs_nominal as number | undefined;

  const schedJob = jobs.find((j) => j.job_type === 'schedule' && j.status === 'succeeded');
  const bnJob = jobs.find((j) => j.job_type === 'bottleneck' && j.status === 'succeeded');
  const riskJob = jobs.find((j) => j.job_type === 'risk_simulation' && j.status === 'succeeded');

  const latestTimestamps = [schedJob?.finished_at, bnJob?.finished_at, riskJob?.finished_at].filter(
    Boolean
  ) as string[];
  const lastUpdatedIso = latestTimestamps.sort().reverse()[0];

  const nothingHasRun = !latestSched && !latestBn && !latestRisk;
  const nextUndoneStep: 2 | 3 | 4 | null = !latestSched
    ? 2
    : !latestBn
      ? 3
      : !latestRisk
        ? 4
        : null;

  const handleRunAll = async () => {
    setErrorMsg(null);
    setRunningAll(true);
    try {
      await api.runAllAnalyses(activeScenario.id);
      await onRefreshFeed();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to start full analysis');
    } finally {
      setRunningAll(false);
    }
  };

  const handleRunSingle = async (jt: 'schedule' | 'bottleneck' | 'risk_simulation') => {
    setErrorMsg(null);
    try {
      await onRunDefaultJob(jt);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to start calculation');
    }
  };

  const formattedError = errorMsg ? formatUserError(errorMsg) : null;

  const headline =
    schedLateCount !== undefined
      ? `${summary.turnarounds} aircraft need servicing. With current equipment, ${schedLateCount} will leave late.`
      : `${summary.turnarounds} aircraft need servicing across ${summary.stands} stands.`;

  return (
    <>
      <header className="page-head">
        <div>
          <h1 className="page-headline">{headline}</h1>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '8px' }}>
          {nothingHasRun ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={runningAll || activeCount > 0}
              onClick={() => void handleRunAll()}
            >
              <Play size={16} />
              {runningAll || activeCount > 0 ? 'Running the full analysis...' : 'Run the full analysis'}
            </button>
          ) : (
            <div className="last-run-bar">
              <span>
                Last run: <span className="time-col">{formatLastRun(lastUpdatedIso)}</span>
              </span>
              <button
                type="button"
                className="btn btn-sm"
                disabled={runningAll || activeCount > 0 || submittingType !== null}
                onClick={() => void handleRunAll()}
              >
                Re-run
              </button>
            </div>
          )}
        </div>
      </header>

      {formattedError && (
        <div className="error-card" role="alert">
          <strong>What happened: {formattedError.whatHappened}</strong>
          <span>Why: {formattedError.why}</span>
          <span>What to do: {formattedError.whatToDo}</span>
        </div>
      )}

      {(activeCount > 0 || runningAll) && (
        <div className="progress-line" role="status">
          Working through the schedule, equipment checks, and delay risk ({activeCount || 1} active)...
        </div>
      )}

      {/* 4-step guide in ONE horizontal row */}
      <section aria-label="Four-step workflow" className="step-row">
        {/* Step 1: Look at the aircraft */}
        <div className="step-cell">
          <div>
            <div className="step-kicker">
              <Check size={16} style={{ color: 'var(--success)' }} aria-hidden="true" />
              Step 1
            </div>
            <h2 className="step-heading">Look at the aircraft</h2>
            <p className="step-summary">
              {summary.turnarounds} aircraft and {summary.tasks} servicing steps are ready across{' '}
              {summary.stands} stands.
            </p>
          </div>
          <div>
            <button type="button" className="link-action" onClick={() => onNavigate('aircraft')}>
              View <ArrowRight size={16} />
            </button>
          </div>
        </div>

        {/* Step 2: Build the best plan */}
        <div className="step-cell">
          <div>
            <div className="step-kicker">
              {latestSched && <Check size={16} style={{ color: 'var(--success)' }} aria-hidden="true" />}
              Step 2
            </div>
            <h2 className="step-heading">Build the best plan</h2>
            <p className="step-summary">
              {latestSched
                ? `${schedLateCount} aircraft leave late (${schedDelay} combined late minutes).`
                : 'Reorder ground tasks to cut departure delays.'}
            </p>
          </div>
          <div>
            {latestSched ? (
              <button type="button" className="link-action" onClick={() => onOpenPlannerTab('best-plan')}>
                View <ArrowRight size={16} />
              </button>
            ) : !nothingHasRun && nextUndoneStep === 2 ? (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={submittingType !== null}
                onClick={() => void handleRunSingle('schedule')}
              >
                Build best plan
              </button>
            ) : (
              <span style={{ fontSize: '15px', color: 'var(--text-muted)' }}>Waiting to run</span>
            )}
          </div>
        </div>

        {/* Step 3: Test a change */}
        <div className="step-cell">
          <div>
            <div className="step-kicker">
              {latestBn && <Check size={16} style={{ color: 'var(--success)' }} aria-hidden="true" />}
              Step 3
            </div>
            <h2 className="step-heading">Test a change</h2>
            <p className="step-summary">
              {latestBn
                ? topBn && topBn.delta_tardiness < 0
                  ? `Adding 1 ${plainResourceName(topBn.sp, topBn.resource_type)} saves ${Math.abs(topBn.delta_tardiness)} minutes.`
                  : 'Checked all teams; no single extra vehicle cuts delays.'
                : 'See which extra vehicle helps or test a delay.'}
            </p>
          </div>
          <div>
            {latestBn ? (
              <button type="button" className="link-action" onClick={() => onOpenPlannerTab('what-if')}>
                View <ArrowRight size={16} />
              </button>
            ) : !nothingHasRun && nextUndoneStep === 3 ? (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={submittingType !== null}
                onClick={() => void handleRunSingle('bottleneck')}
              >
                Check equipment
              </button>
            ) : (
              <span style={{ fontSize: '15px', color: 'var(--text-muted)' }}>Waiting to run</span>
            )}
          </div>
        </div>

        {/* Step 4: Check delay risk */}
        <div className="step-cell">
          <div>
            <div className="step-kicker">
              {latestRisk && <Check size={16} style={{ color: 'var(--success)' }} aria-hidden="true" />}
              Step 4
            </div>
            <h2 className="step-heading">Check delay risk</h2>
            <p className="step-summary">
              {latestRisk
                ? `${atRiskCount ?? 0} on-time aircraft are likely to slip when times vary.`
                : 'Test how small task delays affect departures.'}
            </p>
          </div>
          <div>
            {latestRisk ? (
              <button type="button" className="link-action" onClick={() => onOpenPlannerTab('delay-risk')}>
                View <ArrowRight size={16} />
              </button>
            ) : !nothingHasRun && nextUndoneStep === 4 ? (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={submittingType !== null}
                onClick={() => void handleRunSingle('risk_simulation')}
              >
                Check delay risk
              </button>
            ) : (
              <span style={{ fontSize: '15px', color: 'var(--text-muted)' }}>Waiting to run</span>
            )}
          </div>
        </div>
      </section>

      {/* 3 plain-sentence findings (no metric cards, no table) */}
      <section className="section-block" aria-label="Key findings">
        <h2 className="section-title">What stands out</h2>

        <p style={{ margin: 0, paddingBottom: '14px', borderBottom: '1px solid var(--border-divider)' }}>
          {latestSched
            ? `Scheduling tasks smartly leaves ${schedLateCount} of ${summary.turnarounds} aircraft behind target (${schedDelay} combined late minutes).`
            : 'Click "Run the full analysis" above to build today’s servicing plan, check extra equipment, and test delay risks.'}
        </p>

        <p style={{ margin: 0, paddingBottom: '14px', borderBottom: '1px solid var(--border-divider)' }}>
          {latestBn
            ? topBn && topBn.delta_tardiness < 0
              ? `The single strongest equipment upgrade is adding one ${plainResourceName(topBn.sp, topBn.resource_type)}, cutting ${Math.abs(topBn.delta_tardiness)} late minutes.`
              : 'Adding one extra truck or crew to any team did not lower total late minutes.'
            : 'Once equipment options finish running, the single vehicle upgrade that cuts delays most will appear here.'}
        </p>

        <p style={{ margin: 0 }}>
          {latestRisk
            ? `Under everyday arrival and servicing variations, ${atRiskCount ?? 0} aircraft that look on time will slip past target in most runs, adding ${extraRiskMin !== undefined ? `+${Math.round(extraRiskMin)}` : 'extra'} expected late minutes overall.`
            : 'Delay risk checks will highlight flights that look fine on paper but slip when tasks run slightly long.'}
        </p>
      </section>
    </>
  );
}
