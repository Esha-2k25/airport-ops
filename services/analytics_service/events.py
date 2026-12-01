"""
Pure event-consumer, deduplicated alert persistence, and health-evaluation helpers
for Analytics Service (decoupled from FastAPI for standalone offline testing).
"""

from __future__ import annotations
import json
import re
import uuid
from typing import Any, Optional, Tuple

from shared.db import get_conn
from shared.log import log_json
from shared.queue import QUEUE_ANALYTICS_EVENTS, QueueAdapter


_PLAIN_RESOURCE = {
    0: "cabin crew",
    1: "baggage loader",
    2: "cabin cleaning crew",
    3: "catering truck",
    4: "fuel vehicle",
    5: "water truck",
    6: "toilet truck",
    7: "push-back tractor",
}

_PLAIN_JOB_LABEL = {
    "schedule": "Servicing plan",
    "recovery": "Revised plan",
    "bottleneck": "Equipment check",
    "risk_simulation": "Delay risk check",
}


def insert_alert(
    job_id: str,
    scenario_id: str,
    severity: str,
    alert_type: str,
    title: str,
    message: str,
    metadata: dict,
) -> None:
    """Persist alert idempotently using unique dedup_key = f'{job_id}:{alert_type}'."""
    dedup_key = f"{job_id}:{alert_type}"
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO alerts (id, job_id, scenario_id, dedup_key, severity, alert_type, title, message, metadata_json)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb)
                ON CONFLICT (dedup_key) DO NOTHING
                """,
                (str(uuid.uuid4()), job_id, scenario_id, dedup_key, severity, alert_type, title, message, json.dumps(metadata)),
            )
        conn.commit()


def plain_error_reason(raw: Optional[str]) -> str:
    if not raw:
        return "Some tasks could not fit within the available vehicles or time window."
    txt = re.sub(r"\s*\|?\s*cpsat=.*", "", raw).replace("greedy=INFEASIBLE:", "").strip()

    def _rep_sp(m: re.Match) -> str:
        sp = m.group(1)
        rt = int(m.group(2))
        return f"Provider {sp} {_PLAIN_RESOURCE.get(rt, 'equipment')}"

    txt = re.sub(r"SP(\d+)/type(\d+)", _rep_sp, txt)
    txt = re.sub(
        r"Insufficient capacity for task \d+ \(([^)]+)\): requires (\d+), capacity=0",
        r"\1 has 0 vehicles available, so scheduled tasks cannot run",
        txt,
    )
    txt = txt.replace("INFEASIBLE", "not possible with current limits").replace("greedy", "standard planner")
    return txt


def evaluate_and_persist_alerts(job_id: str) -> None:
    """Read durable job + result rows and generate deduplicated operational alerts in plain English."""
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id::text AS id, scenario_id::text AS scenario_id, job_type, status, error_message
                FROM jobs
                WHERE id = %s
                """,
                (job_id,),
            )
            job = cur.fetchone()
            if not job:
                return
            cur.execute(
                """
                SELECT method, batch_key, solver_status, selected_algorithm, runtime_s, validation_passed, metrics_json
                FROM results
                WHERE job_id = %s
                ORDER BY created_at ASC
                """,
                (job_id,),
            )
            results = cur.fetchall()

    scenario_id = job["scenario_id"]
    job_type = job["job_type"]
    job_label = _PLAIN_JOB_LABEL.get(job_type, "Calculation")

    if job["status"] != "succeeded" or not results:
        why = plain_error_reason(job["error_message"])
        insert_alert(
            job_id=job_id,
            scenario_id=scenario_id,
            severity="critical",
            alert_type="job_failed",
            title=f"{job_label} could not be completed",
            message=f"What happened: The planner could not build a working schedule. Why: {why}. What to do: Check equipment counts in What-if and try again.",
            metadata={"job_type": job_type, "status": job["status"]},
        )
        return

    for r in results:
        metrics = r["metrics_json"]
        if not r["validation_passed"]:
            insert_alert(
                job_id=job_id,
                scenario_id=scenario_id,
                severity="critical",
                alert_type=f"validation_failed:{r['batch_key']}",
                title=f"{job_label} failed safety checks",
                message="What happened: The plan broke a servicing rule. Why: A timing or vehicle limit overlap occurred. What to do: Re-run the plan or widen your time window.",
                metadata={"method": r["method"], "batch_key": r["batch_key"]},
            )

        if job_type in ("schedule", "recovery"):
            if metrics.get("fallback_used"):
                insert_alert(
                    job_id=job_id,
                    scenario_id=scenario_id,
                    severity="warning",
                    alert_type="solver_fallback",
                    title=f"{job_label} kept standard order",
                    message="The standard servicing order already produced the fewest late minutes within the time limit.",
                    metadata={"selected_algorithm": r["selected_algorithm"]},
                )
            kpis = metrics.get("kpis") or {}
            orig_tard = int(kpis.get("total_orig_tardiness", 0))
            num_late = int(kpis.get("num_late", 0))
            total_ta = len(kpis.get("per_pushback", []))
            if orig_tard > 0:
                sev = "critical" if (total_ta > 0 and num_late >= total_ta * 0.5) else "warning"
                insert_alert(
                    job_id=job_id,
                    scenario_id=scenario_id,
                    severity=sev,
                    alert_type="schedule_tardiness",
                    title=f"{job_label} ready: {num_late} aircraft late",
                    message=(
                        f"{num_late} of {total_ta} aircraft miss their target departure time "
                        f"({orig_tard} combined late minutes)."
                    ),
                    metadata={
                        "total_orig_tardiness": orig_tard,
                        "num_late": num_late,
                        "total_turnarounds": total_ta,
                        "selected_algorithm": r["selected_algorithm"],
                    },
                )
            else:
                insert_alert(
                    job_id=job_id,
                    scenario_id=scenario_id,
                    severity="info",
                    alert_type="job_completed",
                    title=f"{job_label} ready: all aircraft on time",
                    message=f"All {total_ta} aircraft are scheduled to depart on time.",
                    metadata={"selected_algorithm": r["selected_algorithm"]},
                )

        elif job_type == "bottleneck":
            improved = int(metrics.get("pools_improved", 0))
            top = (metrics.get("top_bottlenecks") or [{}])[0]
            rt = int(top.get("resource_type") or 0)
            sp = top.get("sp")
            delta = abs(int(top.get("delta_tardiness") or 0))
            top_name = f"Provider {sp} {_PLAIN_RESOURCE.get(rt, 'equipment')}" if sp else "equipment"
            insert_alert(
                job_id=job_id,
                scenario_id=scenario_id,
                severity="info" if improved == 0 else "warning",
                alert_type="bottleneck_identified",
                title="Equipment shortage check ready",
                message=(
                    f"Adding 1 {top_name} helps most, saving {delta} late minutes "
                    f"({improved} of 35 equipment groups improve delays)."
                    if improved > 0 and delta > 0
                    else "Adding one extra vehicle to any single equipment group did not reduce delays."
                ),
                metadata={"pools_improved": improved, "top_pool": top},
            )

        elif job_type == "risk_simulation":
            agg = metrics.get("aggregate") or {}
            mean_p = float(agg.get("mean_prob_late") or 0.0)
            add_tard = agg.get("total_mean_additional_tardiness_vs_nominal")
            mean_tard = float(agg.get("total_mean_tardiness") or 0.0)
            sev = "critical" if mean_p >= 0.75 else ("warning" if mean_p >= 0.4 else "info")
            pct = round(mean_p * 100)
            article = "an" if (pct in (8, 11, 18) or 80 <= pct <= 89) else "a"
            extra_str = (
                f"adding {round(float(add_tard))} expected extra late minutes across the schedule"
                if add_tard is not None
                else f"averaging {round(mean_tard)} combined late minutes across the schedule"
            )
            insert_alert(
                job_id=job_id,
                scenario_id=scenario_id,
                severity=sev,
                alert_type=f"risk_summary:{r['batch_key']}",
                title="Delay risk check ready",
                message=f"On average each aircraft has {article} {pct}% chance of leaving late, {extra_str}.",
                metadata={"aggregate": agg, "uncertainty_level": metrics.get("uncertainty_level")},
            )


def poll_one_event_with_status(
    queue_adapter: QueueAdapter,
    consumer_id: str,
    visibility_timeout_s: int = 60,
) -> Tuple[bool, bool]:
    """Claim and process one analytics event safely. Returns (worked, had_error)."""
    try:
        msg = queue_adapter.claim(QUEUE_ANALYTICS_EVENTS, consumer_id, visibility_timeout_s=visibility_timeout_s)
    except Exception as exc:
        log_json(
            "analytics_service",
            "event_poll_error",
            level="ERROR",
            worker_id=consumer_id,
            queue=QUEUE_ANALYTICS_EVENTS,
            error=f"{type(exc).__name__}: {exc}",
        )
        return False, True

    if msg is None:
        return False, False

    try:
        job_id = msg.payload["job_id"]
        evaluate_and_persist_alerts(job_id)
        queue_adapter.ack(msg.receipt_handle)
        log_json("analytics_service", "event_processed", worker_id=consumer_id, job_id=job_id)
    except Exception as exc:
        log_json("analytics_service", "event_error", level="ERROR", worker_id=consumer_id, error=str(exc))
        try:
            queue_adapter.nack(msg.receipt_handle, f"{type(exc).__name__}: {exc}")
        except Exception as nack_exc:
            log_json(
                "analytics_service",
                "event_nack_error",
                level="ERROR",
                worker_id=consumer_id,
                error=f"{type(nack_exc).__name__}: {nack_exc}",
            )
        return True, True
    return True, False


def compute_health_status(
    queue_adapter: Any,
    consumer_alive: bool,
    last_error: Optional[str] = None,
) -> Tuple[int, dict]:
    """Check DB + consumer liveness and return (http_status, payload)."""
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT 1 AS ok")
            cur.fetchone()
    payload = {
        "status": "ok" if consumer_alive else "unhealthy",
        "service": "analytics_service",
        "database": "connected",
        "consumer_alive": consumer_alive,
        "consumer_last_error": last_error,
        "queues": queue_adapter.stats(),
    }
    return (200 if consumer_alive else 503), payload
