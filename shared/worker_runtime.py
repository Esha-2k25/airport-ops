"""
Shared resilient worker runtime for optimization_worker and risk_worker.

Provides atomic DB job-claim ownership checks against duplicate SQS deliveries,
long-running visibility + DB lease heartbeats, post-commit notification/ack
isolation, DLQ/crash reconciliation, and transient poll-error backoff.
"""

from __future__ import annotations
import json
import time
import threading
from typing import Any, Callable, Dict, Optional, Tuple

from .db import get_conn
from .log import log_json
from .queue import (
    QueueAdapter,
    QueueMessage,
    SqsQueueAdapter,
    publish_completion_event,
)


TERMINAL_JOB_STATUSES = ("succeeded", "failed")


def _claim_job_record(
    job_id: str,
    worker_id: str,
    msg_attempts: int,
    lease_timeout_s: int,
) -> Tuple[str, Optional[Dict[str, Any]]]:
    """
    Atomically inspect and claim `jobs` row `job_id` under FOR UPDATE.

    Returns:
      ("missing", None)
      ("terminal", job_row)     -- already 'succeeded' or 'failed'; must not recompute
      ("concurrent", job_row)   -- another active worker holds an unexpired running lease
      ("claimed", job_row)      -- ownership claimed in 'running' state
    """
    lease_window_s = max(10, int(lease_timeout_s))
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id::text AS id,
                       scenario_id::text AS scenario_id,
                       job_type,
                       queue_name,
                       input_snapshot_json,
                       status,
                       attempts,
                       max_attempts,
                       worker_id,
                       (updated_at <= NOW() - make_interval(secs => %s)) AS lease_expired
                FROM jobs
                WHERE id = %s
                FOR UPDATE
                """,
                (lease_window_s, job_id),
            )
            row = cur.fetchone()
            if not row:
                conn.commit()
                return "missing", None

            if row["status"] in TERMINAL_JOB_STATUSES:
                conn.commit()
                return "terminal", row

            if row["status"] == "running" and not row["lease_expired"]:
                conn.commit()
                return "concurrent", row

            cur.execute(
                """
                UPDATE jobs
                SET status = 'running',
                    attempts = GREATEST(attempts, %s),
                    worker_id = %s,
                    started_at = COALESCE(started_at, NOW()),
                    updated_at = NOW()
                WHERE id = %s
                RETURNING id::text AS id,
                          scenario_id::text AS scenario_id,
                          job_type,
                          queue_name,
                          input_snapshot_json,
                          status,
                          attempts,
                          max_attempts
                """,
                (int(msg_attempts), worker_id, job_id),
            )
            claimed = cur.fetchone()
        conn.commit()
    return "claimed", claimed


def update_job_progress(job_id: str, progress: Dict[str, Any]) -> None:
    """Safely persist throttled job progress metadata without touching terminal status."""
    try:
        with get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE jobs
                    SET progress_json = %s::jsonb,
                        updated_at = NOW()
                    WHERE id = %s
                      AND status = 'running'
                    """,
                    (json.dumps(progress), job_id),
                )
            conn.commit()
    except Exception:
        pass


def _touch_job_lease(job_id: str, worker_id: str) -> None:
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE jobs
                SET updated_at = NOW()
                WHERE id = %s
                  AND status = 'running'
                  AND worker_id = %s
                """,
                (job_id, worker_id),
            )
        conn.commit()


def _publish_and_ack(
    queue: QueueAdapter,
    service_name: str,
    worker_id: str,
    msg: QueueMessage,
    job: Dict[str, Any],
    terminal_status: str,
    sns_client=None,
) -> None:
    """
    Best-effort publish completion event and acknowledge message WITHOUT reverting
    already-committed terminal job status or durable results.
    """
    payload = {
        "event_type": "job_completed",
        "job_id": job["id"],
        "scenario_id": job["scenario_id"],
        "job_type": job["job_type"],
        "status": terminal_status,
    }
    try:
        publish_completion_event(queue, payload, sns_client=sns_client)
    except Exception as exc:
        log_json(
            service_name,
            "completion_event_publish_failed",
            level="ERROR",
            worker_id=worker_id,
            job_id=job["id"],
            terminal_status=terminal_status,
            error=f"{type(exc).__name__}: {exc}",
        )
        try:
            queue.nack(msg.receipt_handle, f"Completion event publish failed: {exc}", retry_delay_s=5)
        except Exception as nack_exc:
            log_json(
                service_name,
                "post_publish_nack_failed",
                level="ERROR",
                worker_id=worker_id,
                job_id=job["id"],
                error=f"{type(nack_exc).__name__}: {nack_exc}",
            )
        return

    try:
        queue.ack(msg.receipt_handle)
    except Exception as exc:
        log_json(
            service_name,
            "queue_ack_failed",
            level="ERROR",
            worker_id=worker_id,
            job_id=job["id"],
            terminal_status=terminal_status,
            error=f"{type(exc).__name__}: {exc}",
        )


def _mark_job_dlq_failed(
    queue: QueueAdapter,
    service_name: str,
    worker_id: str,
    job_id: str,
    reason: str,
    sns_client=None,
) -> bool:
    """Transition a non-terminal job to 'failed' (DLQ) and emit failure event idempotently."""
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE jobs
                SET status = 'failed',
                    error_message = CASE
                        WHEN error_message IS NULL OR error_message = '' OR error_message LIKE 'Retrying after error:%%'
                        THEN %s
                        ELSE error_message || ' | ' || %s
                    END,
                    finished_at = COALESCE(finished_at, NOW()),
                    updated_at = NOW()
                WHERE id = %s
                  AND status NOT IN ('succeeded', 'failed')
                RETURNING id::text AS id, scenario_id::text AS scenario_id, job_type
                """,
                (reason[:800], reason[:400], job_id),
            )
            row = cur.fetchone()
        conn.commit()
    if not row:
        return False

    try:
        publish_completion_event(
            queue,
            {
                "event_type": "job_completed",
                "job_id": row["id"],
                "scenario_id": row["scenario_id"],
                "job_type": row["job_type"],
                "status": "failed",
            },
            sns_client=sns_client,
        )
    except Exception as exc:
        log_json(
            service_name,
            "dlq_event_publish_failed",
            level="ERROR",
            worker_id=worker_id,
            job_id=row["id"],
            error=f"{type(exc).__name__}: {exc}",
        )
    return True


def reconcile_dlq_jobs(
    queue: QueueAdapter,
    service_name: str,
    worker_id: str,
    queue_name: str,
    visibility_timeout_s: int = 60,
    dlq_url: Optional[str] = None,
    sns_client=None,
) -> int:
    """
    Reconcile dead-lettered and crashed attempt-exhausted jobs so PostgreSQL reflects 'failed'.
    """
    reconciled = 0

    if isinstance(queue, SqsQueueAdapter):
        try:
            dlq_msgs = queue.inspect_dlq(queue_name, dlq_url=dlq_url, visibility_timeout_s=30)
            for dmsg in dlq_msgs:
                jid = str(dmsg.payload.get("job_id", "")).strip()
                if not jid:
                    continue
                if _mark_job_dlq_failed(
                    queue,
                    service_name,
                    worker_id,
                    jid,
                    f"Moved to DLQ after {dmsg.attempts} attempts or worker crash",
                    sns_client=sns_client,
                ):
                    reconciled += 1
                    log_json(
                        service_name,
                        "dlq_job_reconciled",
                        level="WARNING",
                        worker_id=worker_id,
                        job_id=jid,
                        source="sqs_dlq",
                    )
        except Exception as exc:
            log_json(
                service_name,
                "dlq_inspect_error",
                level="ERROR",
                worker_id=worker_id,
                queue=queue_name,
                error=f"{type(exc).__name__}: {exc}",
            )

    stale_s = max(60, int(visibility_timeout_s) * 2)
    try:
        with get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT j.id::text AS id
                    FROM jobs j
                    LEFT JOIN queue_messages qm
                      ON qm.queue_name = j.queue_name AND qm.message_id = j.id::text
                    WHERE j.queue_name = %s
                      AND j.status IN ('queued', 'running')
                      AND (
                            qm.status = 'dead_letter'
                            OR (
                                j.status = 'running'
                                AND j.attempts >= j.max_attempts
                                AND j.updated_at <= NOW() - make_interval(secs => %s)
                            )
                          )
                    """,
                    (queue_name, stale_s),
                )
                candidates = cur.fetchall()
        for row in candidates:
            if _mark_job_dlq_failed(
                queue,
                service_name,
                worker_id,
                row["id"],
                "Job failed: worker crashed or exceeded max attempts (moved to DLQ)",
                sns_client=sns_client,
            ):
                reconciled += 1
                log_json(
                    service_name,
                    "crashed_dlq_job_reconciled",
                    level="WARNING",
                    worker_id=worker_id,
                    job_id=row["id"],
                    source="db_reconcile",
                )
    except Exception as exc:
        log_json(
            service_name,
            "db_reconcile_error",
            level="ERROR",
            worker_id=worker_id,
            queue=queue_name,
            error=f"{type(exc).__name__}: {exc}",
        )

    return reconciled


def poll_once(
    queue: QueueAdapter,
    *,
    service_name: str,
    queue_name: str,
    worker_id: str,
    visibility_timeout_s: int,
    execute_fn: Callable[[dict], Tuple[bool, Optional[str]]],
    stop_flag: Optional[Callable[[], bool]] = None,
    sns_client=None,
) -> Tuple[bool, bool]:
    """
    Poll one message from `queue_name`, claim ownership, run `execute_fn`, and handle
    completion/retries safely.

    Returns (worked, had_claim_error).
    """
    try:
        msg = queue.claim(queue_name, worker_id, visibility_timeout_s=visibility_timeout_s)
    except Exception as exc:
        log_json(
            service_name,
            "queue_claim_error",
            level="ERROR",
            worker_id=worker_id,
            queue=queue_name,
            error=f"{type(exc).__name__}: {exc}",
        )
        return False, True

    if msg is None:
        return False, False

    job_id = str(msg.payload["job_id"])
    claim_state, job = _claim_job_record(
        job_id=job_id,
        worker_id=worker_id,
        msg_attempts=msg.attempts,
        lease_timeout_s=visibility_timeout_s,
    )

    if claim_state == "missing":
        try:
            queue.nack(msg.receipt_handle, f"Job {job_id} missing in jobs table")
        except Exception as exc:
            log_json(
                service_name,
                "missing_job_nack_failed",
                level="ERROR",
                worker_id=worker_id,
                job_id=job_id,
                error=f"{type(exc).__name__}: {exc}",
            )
        return True, False

    if claim_state == "terminal":
        assert job is not None
        log_json(
            service_name,
            "duplicate_terminal_delivery_skipped",
            worker_id=worker_id,
            job_id=job_id,
            existing_status=job["status"],
            attempt=msg.attempts,
        )
        _publish_and_ack(
            queue,
            service_name,
            worker_id,
            msg,
            job,
            terminal_status=job["status"],
            sns_client=sns_client,
        )
        return True, False

    if claim_state == "concurrent":
        assert job is not None
        log_json(
            service_name,
            "concurrent_claim_deferred",
            worker_id=worker_id,
            job_id=job_id,
            holder_worker=job.get("worker_id"),
            attempt=msg.attempts,
        )
        try:
            queue.nack(
                msg.receipt_handle,
                f"Job {job_id} is currently running on {job.get('worker_id')}",
                retry_delay_s=max(1, min(15, visibility_timeout_s // 2)),
            )
        except Exception as exc:
            log_json(
                service_name,
                "concurrent_nack_failed",
                level="ERROR",
                worker_id=worker_id,
                job_id=job_id,
                error=f"{type(exc).__name__}: {exc}",
            )
        return True, False

    assert job is not None
    log_json(
        service_name,
        "job_started",
        worker_id=worker_id,
        job_id=job_id,
        job_type=job["job_type"],
        attempt=msg.attempts,
    )

    hb_stop = threading.Event()
    interval = max(0.2, visibility_timeout_s / 3.0) if visibility_timeout_s < 6 else max(2.0, visibility_timeout_s / 3.0)

    def _heartbeat() -> None:
        while not hb_stop.wait(interval):
            if stop_flag and stop_flag():
                break
            try:
                queue.extend_visibility(msg.receipt_handle, visibility_timeout_s)
            except Exception as hb_exc:
                log_json(
                    service_name,
                    "visibility_extend_error",
                    level="WARNING",
                    worker_id=worker_id,
                    job_id=job_id,
                    error=f"{type(hb_exc).__name__}: {hb_exc}",
                )
            try:
                _touch_job_lease(job_id, worker_id)
            except Exception:
                pass

    hb_thread = threading.Thread(target=_heartbeat, daemon=True)
    hb_thread.start()

    try:
        update_job_progress(job_id, {"phase": "running", "message": f"Running {job['job_type']}"})
        ok, err = execute_fn(job)
        terminal_status = "succeeded" if ok else "failed"
        final_prog = json.dumps({"phase": "completed" if ok else "failed"})
        with get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE jobs
                    SET status = %s,
                        error_message = %s,
                        progress_json = %s::jsonb,
                        finished_at = COALESCE(finished_at, NOW()),
                        updated_at = NOW()
                    WHERE id = %s
                      AND status NOT IN ('succeeded', 'failed')
                    """,
                    (terminal_status, err, final_prog, job_id),
                )
            conn.commit()

        _publish_and_ack(
            queue,
            service_name,
            worker_id,
            msg,
            job,
            terminal_status=terminal_status,
            sns_client=sns_client,
        )
        log_json(
            service_name,
            "job_finished",
            worker_id=worker_id,
            job_id=job_id,
            job_type=job["job_type"],
            ok=ok,
        )
    except Exception as exc:
        err_str = f"{type(exc).__name__}: {exc}"
        new_q_status = "unknown"
        try:
            new_q_status = queue.nack(msg.receipt_handle, err_str)
        except Exception as nack_exc:
            log_json(
                service_name,
                "job_nack_failed",
                level="ERROR",
                worker_id=worker_id,
                job_id=job_id,
                error=f"{type(nack_exc).__name__}: {nack_exc}",
            )

        exhausted = (new_q_status == "dead_letter") or (int(msg.attempts) >= int(job["max_attempts"]))
        with get_conn() as conn:
            with conn.cursor() as cur:
                if exhausted:
                    cur.execute(
                        """
                        UPDATE jobs
                        SET status = 'failed',
                            error_message = %s,
                            finished_at = COALESCE(finished_at, NOW()),
                            updated_at = NOW()
                        WHERE id = %s
                          AND status NOT IN ('succeeded', 'failed')
                        """,
                        (f"Moved to DLQ after max attempts ({msg.attempts}): {err_str}", job_id),
                    )
                else:
                    cur.execute(
                        """
                        UPDATE jobs
                        SET status = 'queued',
                            error_message = %s,
                            updated_at = NOW()
                        WHERE id = %s
                          AND status = 'running'
                          AND worker_id = %s
                        """,
                        (f"Retrying after error: {err_str}", job_id, worker_id),
                    )
            conn.commit()

        if exhausted:
            try:
                publish_completion_event(
                    queue,
                    {
                        "event_type": "job_completed",
                        "job_id": job_id,
                        "scenario_id": job["scenario_id"],
                        "job_type": job["job_type"],
                        "status": "failed",
                    },
                    sns_client=sns_client,
                )
            except Exception:
                pass

        log_json(
            service_name,
            "job_error",
            level="ERROR",
            worker_id=worker_id,
            job_id=job_id,
            queue_status=new_q_status,
            exhausted=exhausted,
            error=err_str,
        )
    finally:
        hb_stop.set()
        hb_thread.join(timeout=1.5)

    return True, False


def run_worker_loop(
    queue: QueueAdapter,
    *,
    service_name: str,
    queue_name: str,
    worker_id: str,
    poll_interval_s: float,
    visibility_timeout_s: int,
    execute_fn: Callable[[dict], Tuple[bool, Optional[str]]],
    stop_flag: Callable[[], bool],
    once: bool = False,
) -> None:
    """Main worker loop with bounded error backoff and periodic DLQ/crash reconciliation."""
    backoff_s = 0.0
    last_reconcile = 0.0
    reconcile_every_s = 15.0

    while not stop_flag():
        now = time.monotonic()
        if (now - last_reconcile) >= reconcile_every_s:
            reconcile_dlq_jobs(
                queue,
                service_name=service_name,
                worker_id=worker_id,
                queue_name=queue_name,
                visibility_timeout_s=visibility_timeout_s,
            )
            last_reconcile = time.monotonic()

        worked, had_err = poll_once(
            queue,
            service_name=service_name,
            queue_name=queue_name,
            worker_id=worker_id,
            visibility_timeout_s=visibility_timeout_s,
            execute_fn=execute_fn,
            stop_flag=stop_flag,
        )
        if had_err:
            backoff_s = min(30.0, max(poll_interval_s, (backoff_s * 2.0) if backoff_s > 0 else poll_interval_s))
            if not stop_flag():
                time.sleep(backoff_s)
            continue

        backoff_s = 0.0
        if once and not worked:
            break
        if not worked and not stop_flag():
            time.sleep(poll_interval_s)
