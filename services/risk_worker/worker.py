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
import threading
import time
import uuid

from engine.risk_sim import run_risk_simulation
from shared.db import get_conn, init_db
from shared.kpis import enrich_risk_metrics
from shared.log import log_json
from shared.queue import (
    QUEUE_RISK,
    QueueAdapter,
    get_queue_adapter,
)
from shared.snapshots import capacity_from_json, instance_from_snapshot_tasks
from shared.worker_runtime import poll_once, reconcile_dlq_jobs, run_worker_loop


POLL_INTERVAL_S = float(os.environ.get("WORKER_POLL_INTERVAL_S", "1.0"))
VISIBILITY_TIMEOUT_S = int(os.environ.get("VISIBILITY_TIMEOUT_S", "30"))
WORKER_ID = os.environ.get("WORKER_ID", f"risk-{socket.gethostname()}-{os.getpid()}")

_STOP = False


def _handle_sig(signum, _frame):
    global _STOP
    _STOP = True
    log_json("risk_worker", "sigterm_received", worker_id=WORKER_ID, signal=signum)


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

    metrics = enrich_risk_metrics({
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
    })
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


def process_one(queue: QueueAdapter, sns_client=None) -> bool:
    worked, _ = poll_once(
        queue,
        service_name="risk_worker",
        queue_name=QUEUE_RISK,
        worker_id=WORKER_ID,
        visibility_timeout_s=VISIBILITY_TIMEOUT_S,
        execute_fn=_execute_job,
        stop_flag=lambda: _STOP,
        sns_client=sns_client,
    )
    return worked


def reconcile_dlq(queue: QueueAdapter, dlq_url: str | None = None, sns_client=None) -> int:
    return reconcile_dlq_jobs(
        queue,
        service_name="risk_worker",
        worker_id=WORKER_ID,
        queue_name=QUEUE_RISK,
        visibility_timeout_s=VISIBILITY_TIMEOUT_S,
        dlq_url=dlq_url,
        sns_client=sns_client,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="AirportOps Risk Simulation Worker")
    parser.add_argument("--once", action="store_true", help="Process available jobs and exit")
    args = parser.parse_args()

    signal.signal(signal.SIGTERM, _handle_sig)
    signal.signal(signal.SIGINT, _handle_sig)

    init_db()
    queue = get_queue_adapter()
    log_json("risk_worker", "worker_started", worker_id=WORKER_ID, queue=QUEUE_RISK)

    run_worker_loop(
        queue,
        service_name="risk_worker",
        queue_name=QUEUE_RISK,
        worker_id=WORKER_ID,
        poll_interval_s=POLL_INTERVAL_S,
        visibility_timeout_s=VISIBILITY_TIMEOUT_S,
        execute_fn=_execute_job,
        stop_flag=lambda: _STOP,
        once=args.once,
    )

    log_json("risk_worker", "worker_stopped", worker_id=WORKER_ID)


if __name__ == "__main__":
    main()
