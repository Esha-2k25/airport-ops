"""
Optimization Worker Service.

Polls ONLY the 'optimization' queue and runs schedule, bottleneck,
and pre-start disruption recovery jobs using the pure Python engine.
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

from engine.bottleneck import bottleneck_sweep
from engine.checker import check_schedule, kpis_from_checked
from engine.cpsat_solver import solve_schedule
from engine.critical_path import compute_critical_path
from engine.disruption import (
    scenario_delayed_arrival,
    scenario_fuel_shortage,
    scenario_longer_task,
)
from engine.greedy import greedy_schedule
from shared.db import get_conn, init_db
from shared.kpis import enrich_schedule_metrics
from shared.log import log_json
from shared.queue import (
    QUEUE_OPTIMIZATION,
    QueueAdapter,
    get_queue_adapter,
)
from shared.snapshots import capacity_from_json, instance_from_snapshot_tasks
from shared.worker_runtime import poll_once, reconcile_dlq_jobs, run_worker_loop


POLL_INTERVAL_S = float(os.environ.get("WORKER_POLL_INTERVAL_S", "1.0"))
VISIBILITY_TIMEOUT_S = int(os.environ.get("VISIBILITY_TIMEOUT_S", "30"))
WORKER_ID = os.environ.get("WORKER_ID", f"opt-{socket.gethostname()}-{os.getpid()}")

SUPPORTED_JOB_TYPES = {"schedule", "bottleneck", "recovery"}
_STOP = False


def _handle_sig(signum, _frame):
    global _STOP
    _STOP = True
    log_json("optimization_worker", "sigterm_received", worker_id=WORKER_ID, signal=signum)


def _persist_result(
    job_id: str,
    method: str,
    batch_key: str,
    solver_status: str,
    selected_algorithm: str | None,
    runtime_s: float,
    validation_passed: bool,
    intervals: list,
    metrics: dict,
) -> None:
    """Persist result idempotently via UNIQUE (job_id, method, batch_key)."""
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO results (
                    id, job_id, method, batch_key, solver_status, selected_algorithm,
                    runtime_s, validation_passed, intervals_json, metrics_json
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s::jsonb)
                ON CONFLICT (job_id, method, batch_key) DO NOTHING
                """,
                (
                    str(uuid.uuid4()),
                    job_id,
                    method,
                    batch_key,
                    solver_status,
                    selected_algorithm,
                    float(runtime_s),
                    bool(validation_passed),
                    json.dumps(intervals),
                    json.dumps(metrics),
                ),
            )
        conn.commit()


def _execute_job(job: dict) -> tuple[bool, str | None]:
    """Execute one optimization job from its immutable snapshot."""
    job_id = job["id"]
    job_type = job["job_type"]
    snap = job["input_snapshot_json"]

    if job_type not in SUPPORTED_JOB_TYPES:
        raise ValueError(f"Optimization worker cannot handle job_type={job_type!r}")

    inst = instance_from_snapshot_tasks(snap["tasks"])
    capacity = capacity_from_json(snap["capacity"])
    horizon = int(snap["horizon"])
    profile = str(snap.get("profile", "default"))
    target_buffer = int(snap.get("target_buffer", 0))
    time_limit_sec = float(snap.get("time_limit_sec", 15.0))
    run_cpsat = bool(snap.get("run_cpsat", True))
    cp_starts = compute_critical_path(inst)

    if job_type == "schedule":
        outcome = solve_schedule(
            inst=inst,
            capacity=capacity,
            horizon=horizon,
            cp_starts=cp_starts,
            time_limit_sec=time_limit_sec,
            profile_name=profile,
            target_buffer=target_buffer,
            run_cpsat=run_cpsat,
        )
        metrics = enrich_schedule_metrics(
            {
                "profile": profile,
                "target_buffer": target_buffer,
                "horizon": horizon,
                "fallback_used": outcome.fallback_used,
                "objective": outcome.objective,
                "bound": outcome.bound,
                "validation": outcome.validation,
                "kpis": outcome.kpis,
                "candidates": outcome.candidates,
                "error": outcome.error,
            },
            solver_status=outcome.solver_status,
            selected_algorithm=outcome.selected_algorithm,
        )
        _persist_result(
            job_id=job_id,
            method=outcome.selected_algorithm or "failed",
            batch_key="main",
            solver_status=outcome.solver_status,
            selected_algorithm=outcome.selected_algorithm,
            runtime_s=outcome.runtime_s,
            validation_passed=bool(outcome.success and outcome.validation.get("passed")),
            intervals=outcome.task_intervals,
            metrics=metrics,
        )
        return outcome.success, outcome.error

    if job_type == "bottleneck":
        t0 = time.perf_counter()
        baseline = greedy_schedule(inst, capacity, horizon, profile_name=profile)
        base_chk = check_schedule(inst, baseline, capacity, horizon=horizon)
        if not baseline.feasible or not base_chk.passed:
            err = baseline.error or "; ".join(base_chk.violations[:3])
            _persist_result(
                job_id=job_id,
                method="bottleneck_sweep",
                batch_key="main",
                solver_status=baseline.solver_status,
                selected_algorithm="greedy",
                runtime_s=time.perf_counter() - t0,
                validation_passed=False,
                intervals=[],
                metrics={"error": err, "baseline_validation": base_chk.to_dict()},
            )
            return False, err

        base_kpis = kpis_from_checked(inst, baseline, cp_starts, target_buffer=target_buffer)
        sweep = bottleneck_sweep(
            inst, baseline, base_kpis, capacity, horizon, cp_starts,
            profile_name=profile, target_buffer=target_buffer,
        )
        elapsed = time.perf_counter() - t0
        all_valid = all(r["checker_passed"] for r in sweep)
        improvements = [r for r in sweep if r["delta_tardiness"] is not None and r["delta_tardiness"] < 0]
        metrics = {
            "profile": profile,
            "method_note": "Greedy sensitivity sweep (+1 unit per SP/type pool independently)",
            "baseline_tardiness": base_kpis["total_orig_tardiness"],
            "baseline_adjusted_tardiness": base_kpis["total_adjusted_tardiness"],
            "baseline_num_late": base_kpis["num_late"],
            "pools_tested": len(sweep),
            "pools_improved": len(improvements),
            "top_bottlenecks": sweep[:10],
            "all_pools": sweep,
        }
        _persist_result(
            job_id=job_id,
            method="bottleneck_sweep",
            batch_key="main",
            solver_status="COMPLETED",
            selected_algorithm="greedy",
            runtime_s=elapsed,
            validation_passed=all_valid,
            intervals=[],
            metrics=metrics,
        )
        return all_valid, None if all_valid else "One or more bottleneck sweep runs failed validation"

    # job_type == "recovery"
    dis = snap.get("disruption") or {}
    d_type = dis.get("disruption_type")
    params = dis.get("parameters") or {}

    if d_type == "fuel_shortage":
        dr = scenario_fuel_shortage(
            inst, capacity, horizon, cp_starts,
            time_limit_sec=time_limit_sec,
            provider=int(params.get("provider", 2)),
            new_capacity=int(params["new_capacity"]) if "new_capacity" in params else None,
            target_buffer=target_buffer,
            resource_type=int(params.get("resource_type", 4)),
        )
    elif d_type == "longer_task":
        task_id = int(params.get("task_id", 5))
        extra_duration = int(params.get("extra_duration", 10))
        dr = scenario_longer_task(
            inst, capacity, horizon, cp_starts,
            task_id=task_id,
            extra_duration=extra_duration,
            time_limit_sec=time_limit_sec,
            target_buffer=target_buffer,
        )
    elif d_type == "delayed_arrival":
        turnaround_id = int(params.get("turnaround_id", inst.turnaround_ids[-1]))
        delay_minutes = int(params.get("delay_minutes", 20))
        dr = scenario_delayed_arrival(
            inst, capacity, horizon, cp_starts,
            turnaround_id=turnaround_id,
            delay_minutes=delay_minutes,
            time_limit_sec=time_limit_sec,
            target_buffer=target_buffer,
        )
    else:
        raise ValueError(f"Unsupported disruption_type: {d_type!r}")

    outcome = dr.outcome
    metrics = enrich_schedule_metrics(
        {
            "scenario": dr.scenario,
            "description": dr.description,
            "disruption": dis,
            "target_buffer": target_buffer,
            "fallback_used": outcome.fallback_used,
            "objective": outcome.objective,
            "bound": outcome.bound,
            "validation": outcome.validation,
            "kpis": outcome.kpis,
            "candidates": outcome.candidates,
            "error": outcome.error,
        },
        solver_status=outcome.solver_status,
        selected_algorithm=outcome.selected_algorithm,
    )
    _persist_result(
        job_id=job_id,
        method="recovery",
        batch_key="main",
        solver_status=outcome.solver_status,
        selected_algorithm=outcome.selected_algorithm,
        runtime_s=outcome.runtime_s,
        validation_passed=bool(outcome.success and outcome.validation.get("passed")),
        intervals=outcome.task_intervals,
        metrics=metrics,
    )
    return outcome.success, outcome.error


def process_one(queue: QueueAdapter, sns_client=None) -> bool:
    worked, _ = poll_once(
        queue,
        service_name="optimization_worker",
        queue_name=QUEUE_OPTIMIZATION,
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
        service_name="optimization_worker",
        worker_id=WORKER_ID,
        queue_name=QUEUE_OPTIMIZATION,
        visibility_timeout_s=VISIBILITY_TIMEOUT_S,
        dlq_url=dlq_url,
        sns_client=sns_client,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="AirportOps Optimization Worker")
    parser.add_argument("--once", action="store_true", help="Process available jobs and exit")
    args = parser.parse_args()

    signal.signal(signal.SIGTERM, _handle_sig)
    signal.signal(signal.SIGINT, _handle_sig)

    init_db()
    queue = get_queue_adapter()
    log_json("optimization_worker", "worker_started", worker_id=WORKER_ID, queue=QUEUE_OPTIMIZATION)

    run_worker_loop(
        queue,
        service_name="optimization_worker",
        queue_name=QUEUE_OPTIMIZATION,
        worker_id=WORKER_ID,
        poll_interval_s=POLL_INTERVAL_S,
        visibility_timeout_s=VISIBILITY_TIMEOUT_S,
        execute_fn=_execute_job,
        stop_flag=lambda: _STOP,
        once=args.once,
    )

    log_json("optimization_worker", "worker_stopped", worker_id=WORKER_ID)


if __name__ == "__main__":
    main()
