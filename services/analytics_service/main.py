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
from fastapi.responses import JSONResponse

from shared.dataset_store import resolve_data_root
from shared.db import get_conn, init_db
from shared.kpis import enrich_risk_metrics, enrich_schedule_metrics
from shared.log import log_json
from shared.queue import get_queue_adapter
from shared.report_store import store_and_stream_report
from .events import (
    compute_health_status,
    poll_one_event_with_status,
)
from .mendeley import compute_historical_insights


DATA_ROOT = os.environ.get("DATA_ROOT", "data/raw")
POLL_INTERVAL_S = float(os.environ.get("WORKER_POLL_INTERVAL_S", "1.0"))
CONSUMER_ID = f"analytics-{os.getpid()}"

queue = get_queue_adapter()
_stop_event = threading.Event()
_consumer_thread: Optional[threading.Thread] = None
_consumer_last_error: Optional[str] = None


def _validate_uuid(val: str, label: str = "id") -> str:
    try:
        return str(uuid.UUID(val))
    except ValueError:
        raise HTTPException(status_code=400, detail=f"Invalid UUID for {label}: {val!r}")


def process_one_event(queue_adapter=None) -> bool:
    q = queue if queue_adapter is None else queue_adapter
    worked, _ = poll_one_event_with_status(q, CONSUMER_ID, visibility_timeout_s=60)
    return worked


def _consumer_loop() -> None:
    global _consumer_last_error
    backoff_s = 0.0
    while not _stop_event.is_set():
        try:
            worked, had_err = poll_one_event_with_status(queue, CONSUMER_ID, visibility_timeout_s=60)
            if had_err:
                backoff_s = min(30.0, max(POLL_INTERVAL_S, (backoff_s * 2.0) if backoff_s > 0 else POLL_INTERVAL_S))
                _stop_event.wait(backoff_s)
                continue
            _consumer_last_error = None
            backoff_s = 0.0
            if not worked:
                _stop_event.wait(POLL_INTERVAL_S)
        except Exception as exc:
            _consumer_last_error = f"{type(exc).__name__}: {exc}"
            log_json(
                "analytics_service",
                "consumer_loop_error",
                level="ERROR",
                worker_id=CONSUMER_ID,
                error=_consumer_last_error,
            )
            backoff_s = min(30.0, max(POLL_INTERVAL_S, (backoff_s * 2.0) if backoff_s > 0 else POLL_INTERVAL_S))
            _stop_event.wait(backoff_s)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global _consumer_thread, DATA_ROOT
    DATA_ROOT = resolve_data_root()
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
    consumer_alive = bool(_consumer_thread and _consumer_thread.is_alive())
    try:
        status_code, payload = compute_health_status(queue, consumer_alive, _consumer_last_error)
        if status_code != 200:
            return JSONResponse(status_code=status_code, content=payload)
        return payload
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
                em = enrich_schedule_metrics(m, row["solver_status"], row["selected_algorithm"])
                kpis = em.get("kpis") or {}
                summary_entry["kpis"] = {
                    "total_orig_tardiness": kpis.get("total_orig_tardiness"),
                    "total_lb_tardiness": kpis.get("total_lb_tardiness"),
                    "total_extra_sched_time": kpis.get("total_extra_sched_time"),
                    "total_excess_tardiness": kpis.get("total_excess_tardiness"),
                    "num_late": kpis.get("num_late"),
                    "target_buffer": kpis.get("target_buffer"),
                    "total_adjusted_tardiness": kpis.get("total_adjusted_tardiness"),
                    "solver_bound": em.get("solver_bound"),
                    "gap_minutes": em.get("gap_minutes"),
                    "gap_pct": em.get("gap_pct"),
                }
            elif jt == "bottleneck":
                summary_entry["baseline_tardiness"] = m.get("baseline_tardiness")
                summary_entry["pools_improved"] = m.get("pools_improved")
                summary_entry["top_bottlenecks"] = (m.get("top_bottlenecks") or [])[:5]
            elif jt == "risk_simulation":
                em = enrich_risk_metrics(m)
                summary_entry["uncertainty_level"] = m.get("uncertainty_level")
                summary_entry["aggregate"] = em.get("aggregate")
                summary_entry["ranking_by_extra_minutes"] = em.get("ranking_by_extra_minutes")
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
                       COALESCE((j.input_snapshot_json->>'target_buffer')::int, 0) AS target_buffer,
                       j.created_at,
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
            "target_buffer": row["target_buffer"],
            "created_at": row["created_at"],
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

_READABLE_EQUIP = {
    0: "Cabin Crew",
    1: "Baggage Loader",
    2: "Cabin Cleaning",
    3: "Catering",
    4: "Fuel Vehicle",
    5: "Water Service",
    6: "Lavatory Service",
    7: "Push-Back Tractor",
}


@app.get("/api/analytics/reports/{job_id}/export")
def export_report(
    job_id: str,
    format: str = Query(default="json", pattern="^(json|csv)$"),
    style: str = Query(default="raw", pattern="^(raw|readable)$"),
):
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

    r0 = rows[0]
    m = r0["metrics_json"]

    if style == "readable":
        if format == "json":
            if r0["job_type"] in ("schedule", "recovery"):
                k = m.get("kpis") or {}
                per_pb = k.get("per_pushback") or []
                clean_payload = {
                    "report_category": "Disruption Recovery" if r0["job_type"] == "recovery" else "Turnaround Schedule",
                    "generated_at": str(r0["finished_at"] or r0["created_at"]),
                    "all_safety_checks_passed": bool(r0["validation_passed"]),
                    "summary": {
                        "total_flights": len(per_pb),
                        "on_time_flights": len(per_pb) - int(k.get("num_late") or 0),
                        "delayed_flights": int(k.get("num_late") or 0),
                        "total_delay_minutes": int(k.get("total_orig_tardiness") or 0),
                    },
                    "flights": [
                        {
                            "flight": f"Aircraft {int(it['ta_id']):02d}",
                            "stand": f"Stand {it.get('stand_id')}",
                            "scheduled_arrival_min": it.get("release"),
                            "target_departure_min": it.get("T"),
                            "planned_departure_min": it.get("P"),
                            "status": "Delayed" if (it.get("orig_tardiness") or 0) > 0 else "On Time",
                            "delay_minutes": it.get("orig_tardiness") or 0,
                            "equipment_wait_minutes": it.get("extra_sched_time") or 0,
                        }
                        for it in per_pb
                    ],
                }
            elif r0["job_type"] == "risk_simulation":
                agg = m.get("aggregate") or {}
                per_ac = m.get("per_aircraft") or []
                clean_payload = {
                    "report_category": "Delay Risk Outlook",
                    "generated_at": str(r0["finished_at"] or r0["created_at"]),
                    "summary": {
                        "expected_total_delay_minutes": round(float(agg.get("total_mean_tardiness") or 0), 1),
                        "planned_delay_minutes": agg.get("nominal_total_tardiness"),
                        "trials_verified": f"{agg.get('valid_runs', 0)}/{agg.get('requested_runs', 0)}",
                    },
                    "flights": [
                        {
                            "flight": f"Aircraft {int(it['ta_id']):02d}",
                            "baseline_status": "Delayed" if (it.get("nominal_tardiness") or 0) > 0 else "On Time",
                            "chance_of_delay_pct": round(float(it.get("prob_late") or 0) * 100, 1),
                            "expected_delay_minutes": round(float(it.get("mean_tardiness") or 0), 1),
                        }
                        for it in per_ac
                    ],
                }
            else:
                pools = m.get("all_pools") or []
                clean_payload = {
                    "report_category": "Equipment Capacity Analysis",
                    "generated_at": str(r0["finished_at"] or r0["created_at"]),
                    "recommendations": [
                        {
                            "equipment": _READABLE_EQUIP.get(int(p.get("resource_type") or 0), "Equipment"),
                            "section": f"Section {p.get('sp')}",
                            "new_vehicle_count": p.get("augmented_cap"),
                            "delay_saved_minutes": abs(int(p.get("delta_tardiness") or 0)),
                            "resulting_delay_minutes": p.get("new_total_tardiness"),
                            "delayed_flights": p.get("new_num_late"),
                        }
                        for p in pools
                        if (p.get("delta_tardiness") or 0) < 0
                    ],
                }
            raw_bytes = json.dumps(clean_payload, indent=2, default=str).encode("utf-8")
            out_bytes = store_and_stream_report(jid, "json", raw_bytes)
            return Response(
                content=out_bytes,
                media_type="application/json",
                headers={"Content-Disposition": f'attachment; filename="airportops_report_{r0["job_type"]}.json"'},
            )

        buf = io.StringIO()
        if r0["job_type"] in ("schedule", "recovery"):
            per_pb = (m.get("kpis") or {}).get("per_pushback") or []
            fieldnames = [
                "Flight", "Stand", "Scheduled Arrival (min)", "Target Departure (min)",
                "Planned Departure (min)", "Status", "Delay (min)", "Equipment Wait Margin (min)",
            ]
            writer = csv.DictWriter(buf, fieldnames=fieldnames)
            writer.writeheader()
            for it in per_pb:
                delay = it.get("orig_tardiness") or 0
                writer.writerow({
                    "Flight": f"Aircraft {int(it['ta_id']):02d}",
                    "Stand": f"Stand {it.get('stand_id')}",
                    "Scheduled Arrival (min)": it.get("release"),
                    "Target Departure (min)": it.get("T"),
                    "Planned Departure (min)": it.get("P"),
                    "Status": "Delayed" if delay > 0 else "On Time",
                    "Delay (min)": delay,
                    "Equipment Wait Margin (min)": it.get("extra_sched_time") or 0,
                })
        elif r0["job_type"] == "risk_simulation":
            per_ac = m.get("per_aircraft") or []
            fieldnames = ["Flight", "Baseline Status", "Chance of Delay (%)", "Average Delay (min)"]
            writer = csv.DictWriter(buf, fieldnames=fieldnames)
            writer.writeheader()
            for it in per_ac:
                writer.writerow({
                    "Flight": f"Aircraft {int(it['ta_id']):02d}",
                    "Baseline Status": "Already Delayed" if (it.get("nominal_tardiness") or 0) > 0 else "On Time",
                    "Chance of Delay (%)": round(float(it.get("prob_late") or 0) * 100, 1),
                    "Average Delay (min)": round(float(it.get("mean_tardiness") or 0), 1),
                })
        elif r0["job_type"] == "bottleneck":
            pools = m.get("all_pools") or []
            fieldnames = ["Equipment Type", "Section", "Tested Fleet Size", "Resulting Total Delay (min)", "Minutes Saved", "Delayed Flights"]
            writer = csv.DictWriter(buf, fieldnames=fieldnames)
            writer.writeheader()
            for it in pools:
                writer.writerow({
                    "Equipment Type": _READABLE_EQUIP.get(int(it.get("resource_type") or 0), "Equipment"),
                    "Section": f"Section {it.get('sp')}",
                    "Tested Fleet Size": it.get("augmented_cap"),
                    "Resulting Total Delay (min)": it.get("new_total_tardiness"),
                    "Minutes Saved": abs(int(it.get("delta_tardiness") or 0)) if (it.get("delta_tardiness") or 0) < 0 else 0,
                    "Delayed Flights": it.get("new_num_late"),
                })

        csv_bytes = store_and_stream_report(jid, "csv", buf.getvalue().encode("utf-8"))
        return Response(
            content=csv_bytes,
            media_type="text/csv",
            headers={"Content-Disposition": f'attachment; filename="airportops_report_{r0["job_type"]}.csv"'},
        )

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
        raw_bytes = json.dumps(payload, indent=2, default=str).encode("utf-8")
        out_bytes = store_and_stream_report(jid, "json", raw_bytes)
        return Response(
            content=out_bytes,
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

    csv_bytes = store_and_stream_report(jid, "csv", buf.getvalue().encode("utf-8"))
    return Response(
        content=csv_bytes,
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="report_{jid}.csv"'},
    )
