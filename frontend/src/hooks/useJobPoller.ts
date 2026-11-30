import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import type { JobRecord } from '../types/api';

interface PollerOptions {
  onComplete?: (job: JobRecord) => void | Promise<void>;
  pollIntervalMs?: number;
  timeoutMs?: number;
}

export function useJobPoller(options: PollerOptions = {}) {
  const { onComplete, pollIntervalMs = 1200, timeoutMs = 120000 } = options;
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [job, setJob] = useState<JobRecord | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!activeJobId) return;
    let cancelled = false;
    const startedAt = Date.now();

    const tick = async () => {
      if (cancelled) return;
      if (Date.now() - startedAt > timeoutMs) {
        if (mountedRef.current) {
          setError(`Polling timed out after ${Math.round(timeoutMs / 1000)}s while job ${activeJobId.slice(0, 8)} is still running`);
          setActiveJobId(null);
        }
        return;
      }
      try {
        const j = await api.getJob(activeJobId);
        if (cancelled || !mountedRef.current) return;
        setJob(j);
        if (j.status === 'succeeded' || j.status === 'failed') {
          setActiveJobId(null);
          if (j.status === 'failed' && j.error_message) {
            setError(j.error_message);
          }
          await onCompleteRef.current?.(j);
          return;
        }
      } catch (err) {
        if (!cancelled && mountedRef.current) {
          setError(err instanceof Error ? err.message : 'Failed to poll job status');
          setActiveJobId(null);
          return;
        }
      }
      if (!cancelled) {
        window.setTimeout(tick, pollIntervalMs);
      }
    };

    const timer = window.setTimeout(tick, 400);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeJobId, pollIntervalMs, timeoutMs]);

  const submit = useCallback(
    async (payload: Record<string, unknown>) => {
      if (submitting || activeJobId) return null;
      setSubmitting(true);
      setError(null);
      try {
        const resp = await api.submitJob(payload);
        if (!mountedRef.current) return null;
        setJob({
          id: resp.job_id,
          scenario_id: resp.scenario_id,
          job_type: resp.job_type as JobRecord['job_type'],
          queue_name: resp.queue_name,
          status: 'queued',
          attempts: 0,
          max_attempts: 3,
          worker_id: null,
          error_message: null,
          created_at: new Date().toISOString(),
          started_at: null,
          finished_at: null,
          updated_at: new Date().toISOString(),
        });
        setActiveJobId(resp.job_id);
        return resp.job_id;
      } catch (err) {
        if (mountedRef.current) {
          setError(err instanceof Error ? err.message : 'Failed to submit job');
        }
        return null;
      } finally {
        if (mountedRef.current) setSubmitting(false);
      }
    },
    [submitting, activeJobId]
  );

  return {
    submit,
    submitting,
    polling: Boolean(activeJobId),
    busy: submitting || Boolean(activeJobId),
    job,
    error,
    clearError: () => setError(null),
  };
}
