"""
Risk Simulation Worker Service.

Polls ONLY the 'risk' queue and runs seeded Monte Carlo risk simulations
using the reusable greedy scheduler and independent validation.
Persists idempotent results before acknowledging messages and publishes
completion events to 'analytics_events'.
"""

from __future__ import annotations
import argparse
import json
import os
import signal
import socket
import sys
import time
import uuid

from engine.risk_sim import run_risk_simulation
from shared.db import get_conn, init_db
from shared.queue import QUEUE_ANALYTICS_EVENTS, QUEUE_RISK, PostgresQueueAdapter
from shared.snapshots import capacity_from_json, instance_from_snapshot_tasks


POLL_INTERVAL_S = float(os.environ.get("WORKER_POLL_INTERVAL_S", "1.0"))
VISIBILITY_TIMEOUT_S = int(os.environ.get("VISIBILITY_TIMEOUT_S", "180"))
WORKER_ID = os.environ.get("WORKER_ID", f"risk-{socket.gethostname()}-{os.getpid()}")

_STOP = False


def _handle_sig(_signum, _frame):
    global _STOP
    _STOP = True


def _persist_result(
    job_id: str,
    method: str,
    batch_key: str,
    solver_status: str,
    runtime_s: float,
    validation_passed: bool,
    metrics: dict,
) -> None:
    """Persist risk result idempotently via UNIQUE (job_id, method, batch_key)."""
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO results (
                    id, job_id, method, batch_key, solver_status, selected_algorithm,
                    runtime_s, validation_passed, intervals_json, metrics_json
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, '[]'::jsonb, %s::jsonb)
                ON CONFLICT (job_id, method, batch_key) DO NOTHING
                """,
                (
                    str(uuid.uuid4()),
                    job_id,
                    method,
                    batch_key,
                    solver_status,
                    "greedy",
                    float(runtime_s),
                    bool(validation_passed),
                    json.dumps(metrics),
                ),
            )
        conn.commit()


def _execute_job(job: dict) -> tuple[bool, str | None]:
    job_id = job["id"]
    job_type = job["job_type"]
    snap = job["input_snapshot_json"]

    if job_type != "risk_simulation":
        raise ValueError(f"Risk worker cannot handle job_type={job_type!r}")

    inst = instance_from_snapshot_tasks(snap["tasks"])
    capacity = capacity_from_json(snap["capacity"])
    horizon = int(snap["horizon"])
    profile = str(snap.get("profile", "default"))
    target_buffer = int(snap.get("target_buffer", 0))
    risk_cfg = snap.get("risk") or {}

    uncertainty_level = str(risk_cfg.get("uncertainty_level", "medium"))
    n_runs = int(risk_cfg.get("n_runs", 500))
    seed = int(risk_cfg.get("seed", 42))
    batch_key = str(risk_cfg.get("batch_key", "main"))

    rr = run_risk_simulation(
        inst=inst,
        capacity=capacity,
        horizon=horizon,
        uncertainty_level=uncertainty_level,
        n_runs=n_runs,
        seed=seed,
        profile_name=profile,
        target_buffer=target_buffer,
    )

    metrics = {
        "profile": profile,
        "uncertainty_level": rr.profile,
        "requested_runs": rr.n_runs,
        "valid_runs": rr.valid_runs,
        "failed_runs": rr.failed_runs,
        "all_runs_valid": rr.all_runs_valid,
        "failure_details": rr.failure_details,
        "elapsed_s": round(rr.elapsed_s, 4),
        "seed": rr.seed,
        "target_buffer": target_buffer,
        "aggregate": rr.aggregate,
        "per_aircraft": rr.per_aircraft,
        "excluded_uncertainty": rr.excluded_uncertainty,
    }
    ok = rr.valid_runs > 0
    err = None if ok else f"All {rr.n_runs} risk simulation runs failed validation"
    _persist_result(
        job_id=job_id,
        method=f"risk_{uncertainty_level}",
        batch_key=batch_key,
        solver_status="COMPLETED" if rr.all_runs_valid else ("PARTIAL" if ok else "FAILED"),
        runtime_s=rr.elapsed_s,
        validation_passed=rr.all_runs_valid,
        metrics=metrics,
    )
    return ok, err


def process_one(queue: PostgresQueueAdapter) -> bool:
    msg = queue.claim(QUEUE_RISK, WORKER_ID, visibility_timeout_s=VISIBILITY_TIMEOUT_S)
    if msg is None:
        return False

    job_id = msg.payload["job_id"]
    try:
        with get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE jobs
                    SET status = 'running',
                        attempts = %s,
                        worker_id = %s,
                        started_at = COALESCE(started_at, NOW()),
                        updated_at = NOW()
                    WHERE id = %s
                    RETURNING id::text AS id, scenario_id::text AS scenario_id, job_type,
                              input_snapshot_json, attempts, max_attempts
                    """,
                    (msg.attempts, WORKER_ID, job_id),
                )
                job = cur.fetchone()
            conn.commit()

        if not job:
            queue.nack(msg.receipt_handle, f"Job {job_id} missing in jobs table")
            return True

        ok, err = _execute_job(job)

        with get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE jobs
                    SET status = %s,
                        error_message = %s,
                        finished_at = NOW(),
                        updated_at = NOW()
                    WHERE id = %s
                    """,
                    ("succeeded" if ok else "failed", err, job_id),
                )
            conn.commit()

        queue.enqueue(
            QUEUE_ANALYTICS_EVENTS,
            f"job_completed:{job_id}",
            {
                "event_type": "job_completed",
                "job_id": job_id,
                "scenario_id": job["scenario_id"],
                "job_type": job["job_type"],
                "status": "succeeded" if ok else "failed",
            },
        )
        queue.ack(msg.receipt_handle)
        print(f"[{WORKER_ID}] processed job={job_id} ok={ok}", flush=True)
    except Exception as exc:
        err_str = f"{type(exc).__name__}: {exc}"
        new_q_status = queue.nack(msg.receipt_handle, err_str)
        with get_conn() as conn:
            with conn.cursor() as cur:
                if new_q_status == "dead_letter":
                    cur.execute(
                        """
                        UPDATE jobs
                        SET status = 'failed',
                            error_message = %s,
                            finished_at = NOW(),
                            updated_at = NOW()
                        WHERE id = %s
                        """,
                        (f"Moved to DLQ after max attempts: {err_str}", job_id),
                    )
                else:
                    cur.execute(
                        """
                        UPDATE jobs
                        SET status = 'queued',
                            error_message = %s,
                            updated_at = NOW()
                        WHERE id = %s
                        """,
                        (f"Retrying after error: {err_str}", job_id),
                    )
            conn.commit()
        print(f"[{WORKER_ID}] error job={job_id} q_status={new_q_status}: {err_str}", file=sys.stderr, flush=True)
    return True


def main() -> None:
    parser = argparse.ArgumentParser(description="AirportOps Risk Simulation Worker")
    parser.add_argument("--once", action="store_true", help="Process available jobs and exit")
    args = parser.parse_args()

    signal.signal(signal.SIGTERM, _handle_sig)
    signal.signal(signal.SIGINT, _handle_sig)

    init_db()
    queue = PostgresQueueAdapter()
    print(f"[{WORKER_ID}] started; listening on queue={QUEUE_RISK}", flush=True)

    while not _STOP:
        worked = process_one(queue)
        if args.once and not worked:
            break
        if not worked:
            time.sleep(POLL_INTERVAL_S)


if __name__ == "__main__":
    main()
