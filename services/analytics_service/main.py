"""
Analytics and Notification Service (FastAPI + background event consumer).

Consumes job completion events from 'analytics_events' queue, evaluates alert rules
and persists deduplicated alerts in PostgreSQL, computes live KPI overviews and
comparisons from persisted results, serves Mendeley historical insights (CSV-only,
no pickle/ML), and exports reports in JSON/CSV.
"""

from __future__ import annotations
import csv
import io
import json
import os
import threading
import time
import uuid
from contextlib import asynccontextmanager
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, HTTPException, Query, Response

from shared.db import get_conn, init_db
from shared.queue import QUEUE_ANALYTICS_EVENTS, PostgresQueueAdapter
from .mendeley import compute_historical_insights


DATA_ROOT = os.environ.get("DATA_ROOT", "data/raw")
POLL_INTERVAL_S = float(os.environ.get("WORKER_POLL_INTERVAL_S", "1.0"))
CONSUMER_ID = f"analytics-{os.getpid()}"

queue = PostgresQueueAdapter()
_stop_event = threading.Event()
_consumer_thread: Optional[threading.Thread] = None


def _validate_uuid(val: str, label: str = "id") -> str:
    try:
        return str(uuid.UUID(val))
    except ValueError:
        raise HTTPException(status_code=400, detail=f"Invalid UUID for {label}: {val!r}")


def _insert_alert(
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


def _plain_error_reason(raw: Optional[str]) -> str:
    if not raw:
        return "Some tasks could not fit within the available vehicles or time window."
    import re
    txt = re.sub(r"\s*\|?\s*cpsat=.*", "", raw).replace("greedy=INFEASIBLE:", "").strip()
    def _rep_sp(m: re.Match) -> str:
        sp = m.group(1)
        rt = int(m.group(2))
        return f"Provider {sp} {_PLAIN_RESOURCE.get(rt, 'equipment')}"
    txt = re.sub(r"SP(\d+)/type(\d+)", _rep_sp, txt)
    txt = re.sub(r"Insufficient capacity for task \d+ \(([^)]+)\): requires (\d+), capacity=0",
                 r"\1 has 0 vehicles available, so scheduled tasks cannot run", txt)
    txt = txt.replace("INFEASIBLE", "not possible with current limits").replace("greedy", "standard planner")
    return txt


def _evaluate_and_persist_alerts(job_id: str) -> None:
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
        why = _plain_error_reason(job["error_message"])
        _insert_alert(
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
            _insert_alert(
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
                _insert_alert(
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
                _insert_alert(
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
                _insert_alert(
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
            _insert_alert(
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
            extra_str = (
                f"adding {round(float(add_tard))} expected extra late minutes across the schedule"
                if add_tard is not None
                else f"averaging {round(mean_tard)} combined late minutes across the schedule"
            )
            _insert_alert(
                job_id=job_id,
                scenario_id=scenario_id,
                severity=sev,
                alert_type=f"risk_summary:{r['batch_key']}",
                title="Delay risk check ready",
                message=f"On average each aircraft has a {pct}% chance of leaving late, {extra_str}.",
                metadata={"aggregate": agg, "uncertainty_level": metrics.get("uncertainty_level")},
            )


def process_one_event() -> bool:
    msg = queue.claim(QUEUE_ANALYTICS_EVENTS, CONSUMER_ID, visibility_timeout_s=60)
    if msg is None:
        return False
    try:
        job_id = msg.payload["job_id"]
        _evaluate_and_persist_alerts(job_id)
        queue.ack(msg.receipt_handle)
    except Exception as exc:
        queue.nack(msg.receipt_handle, f"{type(exc).__name__}: {exc}")
    return True


def _consumer_loop() -> None:
    while not _stop_event.is_set():
        worked = process_one_event()
        if not worked:
            _stop_event.wait(POLL_INTERVAL_S)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global _consumer_thread
    init_db()
    _stop_event.clear()
    _consumer_thread = threading.Thread(target=_consumer_loop, daemon=True, name="analytics-event-consumer")
    _consumer_thread.start()
    yield
    _stop_event.set()
    if _consumer_thread is not None:
        _consumer_thread.join(timeout=5.0)


app = FastAPI(
    title="AirportOps Analytics & Notification Service",
    version="0.2.0",
    lifespan=lifespan,
)


# ── Health ────────────────────────────────────────────────────────────────────

@app.get("/health")
def health():
    try:
        with get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT 1 AS ok")
                cur.fetchone()
        return {
            "status": "ok",
            "service": "analytics_service",
            "database": "connected",
            "consumer_alive": bool(_consumer_thread and _consumer_thread.is_alive()),
            "queues": queue.stats(),
        }
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Database unavailable: {exc}")


# ── Overview & Comparison ─────────────────────────────────────────────────────

@app.get("/api/analytics/overview")
def analytics_overview(scenario_id: Optional[str] = None):
    if scenario_id:
        sid = _validate_uuid(scenario_id, "scenario_id")
    else:
        with get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT id::text AS id FROM scenarios ORDER BY created_at DESC LIMIT 1")
                row = cur.fetchone()
                if not row:
                    raise HTTPException(status_code=404, detail="No scenarios imported yet")
                sid = row["id"]

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id::text AS id, name, version, source_filename, config_json, metadata_json
                FROM scenarios
                WHERE id = %s
                """,
                (sid,),
            )
            scenario = cur.fetchone()
            if not scenario:
                raise HTTPException(status_code=404, detail="Scenario not found")

            cur.execute(
                """
                SELECT j.id::text AS job_id, j.job_type, j.status, j.created_at, j.finished_at,
                       r.method, r.batch_key, r.solver_status, r.selected_algorithm,
                       r.runtime_s, r.validation_passed, r.metrics_json
                FROM jobs j
                JOIN results r ON r.job_id = j.id
                WHERE j.scenario_id = %s AND j.status = 'succeeded'
                ORDER BY j.created_at DESC
                """,
                (sid,),
            )
            res_rows = cur.fetchall()

            cur.execute(
                """
                SELECT severity, COUNT(*)::int AS cnt
                FROM alerts
                WHERE scenario_id = %s
                GROUP BY severity
                """,
                (sid,),
            )
            alert_rows = cur.fetchall()

    latest_by_type: Dict[str, dict] = {}
    for row in res_rows:
        jt = row["job_type"]
        if jt not in latest_by_type:
            m = row["metrics_json"]
            summary_entry = {
                "job_id": row["job_id"],
                "method": row["method"],
                "solver_status": row["solver_status"],
                "selected_algorithm": row["selected_algorithm"],
                "runtime_s": row["runtime_s"],
                "validation_passed": row["validation_passed"],
                "finished_at": row["finished_at"],
            }
            if jt in ("schedule", "recovery"):
                kpis = m.get("kpis") or {}
                summary_entry["kpis"] = {
                    "total_orig_tardiness": kpis.get("total_orig_tardiness"),
                    "total_lb_tardiness": kpis.get("total_lb_tardiness"),
                    "total_extra_sched_time": kpis.get("total_extra_sched_time"),
                    "total_excess_tardiness": kpis.get("total_excess_tardiness"),
                    "num_late": kpis.get("num_late"),
                    "target_buffer": kpis.get("target_buffer"),
                    "total_adjusted_tardiness": kpis.get("total_adjusted_tardiness"),
                }
            elif jt == "bottleneck":
                summary_entry["baseline_tardiness"] = m.get("baseline_tardiness")
                summary_entry["pools_improved"] = m.get("pools_improved")
                summary_entry["top_bottlenecks"] = (m.get("top_bottlenecks") or [])[:5]
            elif jt == "risk_simulation":
                summary_entry["uncertainty_level"] = m.get("uncertainty_level")
                summary_entry["aggregate"] = m.get("aggregate")
            latest_by_type[jt] = summary_entry

    return {
        "scenario": {
            "id": scenario["id"],
            "name": scenario["name"],
            "version": scenario["version"],
            "source_filename": scenario["source_filename"],
            "profile": scenario["config_json"].get("profile"),
            "target_buffer": scenario["config_json"].get("target_buffer"),
            "summary": scenario["metadata_json"].get("summary"),
            "critical_path": scenario["metadata_json"].get("critical_path"),
        },
        "latest_results": latest_by_type,
        "alert_counts": {r["severity"]: r["cnt"] for r in alert_rows},
    }


@app.get("/api/analytics/compare")
def compare_jobs(
    scenario_id: Optional[str] = None,
    job_ids: Optional[List[str]] = Query(default=None),
):
    clauses = []
    params: List[Any] = []
    if scenario_id:
        clauses.append("j.scenario_id = %s")
        params.append(_validate_uuid(scenario_id, "scenario_id"))
    if job_ids:
        valid_ids = [_validate_uuid(jid, "job_id") for jid in job_ids]
        clauses.append("j.id = ANY(%s::uuid[])")
        params.append(valid_ids)

    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT j.id::text AS job_id, j.scenario_id::text AS scenario_id, j.job_type,
                       j.status, j.input_snapshot_json->>'profile' AS profile,
                       r.method, r.batch_key, r.solver_status, r.selected_algorithm,
                       r.runtime_s, r.validation_passed, r.metrics_json
                FROM jobs j
                JOIN results r ON r.job_id = j.id
                {where}
                ORDER BY j.created_at DESC
                LIMIT 50
                """,
                tuple(params),
            )
            rows = cur.fetchall()

    comparisons = []
    for row in rows:
        m = row["metrics_json"]
        kpis = m.get("kpis") or {}
        agg = m.get("aggregate") or {}
        comparisons.append({
            "job_id": row["job_id"],
            "scenario_id": row["scenario_id"],
            "job_type": row["job_type"],
            "profile": row["profile"],
            "method": row["method"],
            "batch_key": row["batch_key"],
            "solver_status": row["solver_status"],
            "selected_algorithm": row["selected_algorithm"],
            "runtime_s": row["runtime_s"],
            "validation_passed": row["validation_passed"],
            "total_orig_tardiness": kpis.get("total_orig_tardiness"),
            "total_adjusted_tardiness": kpis.get("total_adjusted_tardiness"),
            "num_late": kpis.get("num_late"),
            "candidates": m.get("candidates"),
            "risk_mean_prob_late": agg.get("mean_prob_late"),
            "risk_total_mean_tardiness": agg.get("total_mean_tardiness"),
            "risk_additional_tardiness_vs_nominal": agg.get("total_mean_additional_tardiness_vs_nominal"),
        })
    return {"count": len(comparisons), "comparisons": comparisons}


# ── Alerts ────────────────────────────────────────────────────────────────────

@app.get("/api/analytics/alerts")
def list_alerts(
    scenario_id: Optional[str] = None,
    severity: Optional[str] = None,
    acknowledged: Optional[bool] = None,
):
    clauses = []
    params: List[Any] = []
    if scenario_id:
        clauses.append("scenario_id = %s")
        params.append(_validate_uuid(scenario_id, "scenario_id"))
    if severity:
        clauses.append("severity = %s")
        params.append(severity)
    if acknowledged is not None:
        clauses.append("acknowledged = %s")
        params.append(acknowledged)

    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT id::text AS id, job_id::text AS job_id, scenario_id::text AS scenario_id,
                       dedup_key, severity, alert_type, title, message, metadata_json AS metadata,
                       acknowledged, created_at
                FROM alerts
                {where}
                ORDER BY created_at DESC
                """,
                tuple(params),
            )
            rows = cur.fetchall()
    return {"count": len(rows), "alerts": rows}


@app.post("/api/analytics/alerts/{alert_id}/ack")
def acknowledge_alert(alert_id: str):
    aid = _validate_uuid(alert_id, "alert_id")
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE alerts
                SET acknowledged = TRUE
                WHERE id = %s
                RETURNING id::text AS id, acknowledged
                """,
                (aid,),
            )
            row = cur.fetchone()
        conn.commit()
    if not row:
        raise HTTPException(status_code=404, detail="Alert not found")
    return row


# ── Historical Mendeley Insights ──────────────────────────────────────────────

@app.get("/api/analytics/historical-insights")
def historical_insights():
    try:
        return compute_historical_insights(DATA_ROOT)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Failed to compute historical insights: {exc}")


# ── Report Export ─────────────────────────────────────────────────────────────

@app.get("/api/analytics/reports/{job_id}/export")
def export_report(job_id: str, format: str = Query(default="json", pattern="^(json|csv)$")):
    jid = _validate_uuid(job_id, "job_id")
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT j.id::text AS job_id, j.scenario_id::text AS scenario_id, j.job_type,
                       j.status, j.created_at, j.finished_at,
                       s.name AS scenario_name, s.version AS scenario_version,
                       r.method, r.batch_key, r.solver_status, r.selected_algorithm,
                       r.runtime_s, r.validation_passed, r.intervals_json, r.metrics_json
                FROM jobs j
                JOIN scenarios s ON s.id = j.scenario_id
                JOIN results r ON r.job_id = j.id
                WHERE j.id = %s
                ORDER BY r.created_at ASC
                """,
                (jid,),
            )
            rows = cur.fetchall()
    if not rows:
        raise HTTPException(status_code=404, detail="No persisted results found for job")

    if format == "json":
        payload = {
            "job_id": jid,
            "scenario_id": rows[0]["scenario_id"],
            "scenario_name": rows[0]["scenario_name"],
            "scenario_version": rows[0]["scenario_version"],
            "job_type": rows[0]["job_type"],
            "status": rows[0]["status"],
            "results": [
                {
                    "method": r["method"],
                    "batch_key": r["batch_key"],
                    "solver_status": r["solver_status"],
                    "selected_algorithm": r["selected_algorithm"],
                    "runtime_s": r["runtime_s"],
                    "validation_passed": r["validation_passed"],
                    "metrics": r["metrics_json"],
                    "intervals": r["intervals_json"],
                }
                for r in rows
            ],
        }
        return Response(
            content=json.dumps(payload, indent=2, default=str),
            media_type="application/json",
            headers={"Content-Disposition": f'attachment; filename="report_{jid}.json"'},
        )

    # CSV export: per-aircraft KPIs, per-aircraft risk, or bottleneck table depending on job_type
    r0 = rows[0]
    m = r0["metrics_json"]
    buf = io.StringIO()
    if r0["job_type"] in ("schedule", "recovery"):
        per_pb = (m.get("kpis") or {}).get("per_pushback") or []
        fieldnames = [
            "ta_id", "pb_task_id", "stand_id", "release", "P", "E", "T",
            "adjusted_target", "orig_tardiness", "adjusted_tardiness",
            "lb_tardiness", "extra_sched_time", "excess_tardiness",
        ]
        writer = csv.DictWriter(buf, fieldnames=fieldnames)
        writer.writeheader()
        for item in per_pb:
            writer.writerow({k: item.get(k) for k in fieldnames})
    elif r0["job_type"] == "risk_simulation":
        per_ac = m.get("per_aircraft") or []
        fieldnames = [
            "ta_id", "pb_task_id", "target", "adjusted_target", "nominal_start",
            "nominal_tardiness", "mean_sample_start", "prob_late", "prob_late_adjusted",
            "mean_tardiness", "mean_pushback_shift_vs_nominal",
            "mean_additional_tardiness_vs_nominal", "prob_worse_than_nominal",
        ]
        writer = csv.DictWriter(buf, fieldnames=fieldnames)
        writer.writeheader()
        for item in per_ac:
            writer.writerow({k: item.get(k) for k in fieldnames})
    elif r0["job_type"] == "bottleneck":
        pools = m.get("all_pools") or []
        fieldnames = [
            "sp", "resource_type", "augmented_cap", "has_active_tasks",
            "new_total_tardiness", "delta_tardiness", "new_extra_sched_time",
            "delta_extra_sched", "new_num_late", "checker_passed",
        ]
        writer = csv.DictWriter(buf, fieldnames=fieldnames)
        writer.writeheader()
        for item in pools:
            writer.writerow({k: item.get(k) for k in fieldnames})

    return Response(
        content=buf.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="report_{jid}.csv"'},
    )
