"""
Operations API Service (FastAPI).

Owns source scenario inputs, turnarounds, ground tasks, stands,
what-if resource configurations, disruptions, and immutable job submission.
"""

from __future__ import annotations
import csv
import io
import json
import os
import uuid
from contextlib import asynccontextmanager
from typing import Any, Dict, List, Literal, Optional

from fastapi import FastAPI, HTTPException, Query
from pydantic import BaseModel, Field

from engine.config import CAPACITY_PROFILES, compute_default_horizon
from engine.critical_path import compute_critical_path, critical_path_summary, pushback_cp_metrics
from engine.loader import find_csv, instance_summary, load_csv, parse_instance
from shared.dataset_store import resolve_data_root
from shared.db import get_conn, init_db
from shared.kpis import enrich_risk_metrics, enrich_schedule_metrics
from shared.log import log_json
from shared.queue import QUEUE_OPTIMIZATION, QUEUE_RISK, get_queue_adapter
from shared.snapshots import (
    build_snapshot_capacity,
    capacity_to_json,
    instance_from_snapshot_tasks,
    instance_to_snapshot_tasks,
    parse_overrides_payload,
)


DATA_ROOT = os.environ.get("DATA_ROOT", "data/raw")
queue = get_queue_adapter()


DEMO_SCENARIO_NAME = "Airport Operations Demo"
DEMO_SOURCE_FILENAME = "FPE.csv"


def _ensure_demo_scenario_sync() -> dict:
    """Idempotently ensure the default Airport Operations Demo scenario exists."""
    with get_conn() as conn:
        with conn.cursor() as cur:
            # Advisory lock prevents duplicate creation under concurrent requests
            cur.execute("SELECT pg_advisory_xact_lock(742019)")
            cur.execute(
                """
                SELECT id::text AS id, name, source_filename, version, config_json, metadata_json, created_at
                FROM scenarios
                WHERE name = %s AND version = 1
                LIMIT 1
                """,
                (DEMO_SCENARIO_NAME,),
            )
            existing = cur.fetchone()
            if existing:
                # Demo hygiene: ensure Demo never retains stale failed jobs or their alerts
                cur.execute(
                    "DELETE FROM alerts WHERE job_id IN (SELECT id FROM jobs WHERE scenario_id = %s AND status = 'failed')",
                    (existing["id"],),
                )
                cur.execute(
                    "DELETE FROM jobs WHERE scenario_id = %s AND status = 'failed'",
                    (existing["id"],),
                )
                conn.commit()
                return {**existing, "created": False}

    csv_path = find_csv(DATA_ROOT, DEMO_SOURCE_FILENAME)
    rows = load_csv(csv_path)
    inst = parse_instance(rows)
    cap = build_snapshot_capacity(inst, "default", None)
    cp_starts = compute_critical_path(inst)
    cp_metrics = pushback_cp_metrics(inst, cp_starts)
    cp_by_ta = {m["ta_id"]: m for m in cp_metrics}
    cp_summary = critical_path_summary(cp_metrics)
    summary = instance_summary(inst)
    horizon = compute_default_horizon(inst)
    scenario_id = str(uuid.uuid4())
    config_json = {
        "profile": "default",
        "capacity_overrides": {},
        "capacity": capacity_to_json(cap),
        "target_buffer": 0,
        "default_horizon": horizon,
    }
    metadata_json = {
        "summary": summary,
        "critical_path": cp_summary,
        "is_demo": True,
    }

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT pg_advisory_xact_lock(742019)")
            cur.execute(
                """
                SELECT id::text AS id, name, source_filename, version, config_json, metadata_json, created_at
                FROM scenarios
                WHERE name = %s AND version = 1
                LIMIT 1
                """,
                (DEMO_SCENARIO_NAME,),
            )
            existing = cur.fetchone()
            if existing:
                # Demo hygiene: ensure Demo never retains stale failed jobs or their alerts
                cur.execute(
                    "DELETE FROM alerts WHERE job_id IN (SELECT id FROM jobs WHERE scenario_id = %s AND status = 'failed')",
                    (existing["id"],),
                )
                cur.execute(
                    "DELETE FROM jobs WHERE scenario_id = %s AND status = 'failed'",
                    (existing["id"],),
                )
                conn.commit()
                return {**existing, "created": False}

            cur.execute(
                """
                INSERT INTO scenarios (id, name, source_filename, version, config_json, metadata_json)
                VALUES (%s, %s, %s, 1, %s::jsonb, %s::jsonb)
                """,
                (scenario_id, DEMO_SCENARIO_NAME, DEMO_SOURCE_FILENAME, json.dumps(config_json), json.dumps(metadata_json)),
            )
            ta_rows = [
                (
                    scenario_id,
                    ta_id,
                    inst.tasks[cp_by_ta[ta_id]["pb_task_id"]].stand_id,
                    inst.tasks[cp_by_ta[ta_id]["pb_task_id"]].release,
                    inst.tasks[cp_by_ta[ta_id]["pb_task_id"]].target,
                    inst.tasks[cp_by_ta[ta_id]["pb_task_id"]].id,
                    cp_by_ta[ta_id]["cp_start"],
                )
                for ta_id in inst.turnaround_ids
            ]
            cur.executemany(
                """
                INSERT INTO turnarounds
                    (scenario_id, turnaround_id, stand_id, sibt, sobt, pushback_op_id, cp_pushback_start)
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                """,
                ta_rows,
            )
            op_rows = [
                (
                    scenario_id, t.id, t.turnaround_id, t.name, t.duration,
                    json.dumps(t.successors), t.resource_type, t.sp,
                    t.required_units, t.consumption, t.release, t.target,
                    t.stand_id, t.is_pushback,
                )
                for t in inst.tasks.values()
            ]
            cur.executemany(
                """
                INSERT INTO operations
                    (scenario_id, op_id, turnaround_id, operation_name, duration, successors_json,
                     resource_type, sp, required_units, consumption, sibt, sobt, stand_id, is_pushback)
                VALUES (%s, %s, %s, %s, %s, %s::jsonb, %s, %s, %s, %s, %s, %s, %s, %s)
                """,
                op_rows,
            )
            cur.execute(
                """
                SELECT id::text AS id, name, source_filename, version, config_json, metadata_json, created_at
                FROM scenarios
                WHERE id = %s
                """,
                (scenario_id,),
            )
            created_row = cur.fetchone()
        conn.commit()
    return {**created_row, "created": True}


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global DATA_ROOT
    DATA_ROOT = resolve_data_root()
    init_db()
    try:
        _ensure_demo_scenario_sync()
    except FileNotFoundError:
        pass
    yield


app = FastAPI(
    title="AirportOps Operations API",
    version="0.2.0",
    lifespan=lifespan,
)


# ── Pydantic models ───────────────────────────────────────────────────────────

class ImportScenarioRequest(BaseModel):
    filename: str = "FPE.csv"
    name: Optional[str] = None
    csv_content: Optional[str] = None
    profile: str = "default"
    capacity_overrides: Optional[Dict[str, int]] = None
    target_buffer: int = 0


class ResourceConfigUpdateRequest(BaseModel):
    profile: str = "default"
    capacity_overrides: Optional[Dict[str, int]] = None
    target_buffer: int = 0


class DisruptionCreateRequest(BaseModel):
    name: str
    disruption_type: Literal["fuel_shortage", "longer_task", "delayed_arrival"]
    parameters: Dict[str, Any] = Field(default_factory=dict)


class JobSubmitRequest(BaseModel):
    scenario_id: str
    job_type: Literal["schedule", "bottleneck", "recovery", "risk_simulation"]
    profile: Optional[str] = None
    capacity_overrides: Optional[Dict[str, int]] = None
    target_buffer: Optional[int] = None
    horizon: Optional[int] = None
    time_limit_sec: float = Field(default=15.0, gt=0.0, le=300.0)
    run_cpsat: bool = True
    # For recovery jobs
    disruption_id: Optional[str] = None
    disruption: Optional[DisruptionCreateRequest] = None
    # For risk_simulation jobs
    uncertainty_level: Literal["medium", "high"] = "medium"
    n_runs: int = Field(default=500, ge=1, le=5000)
    seed: int = 42
    batch_key: str = "main"


# ── Helpers ───────────────────────────────────────────────────────────────────

def _validate_uuid(val: str, label: str = "id") -> str:
    try:
        return str(uuid.UUID(val))
    except ValueError:
        raise HTTPException(status_code=400, detail=f"Invalid UUID for {label}: {val!r}")


_EQUIP_PLAIN_META: Dict[int, tuple[str, str]] = {
    1: ("baggage loader", "have baggage loaded"),
    2: ("cabin cleaning crew", "have cabins cleaned"),
    3: ("catering truck", "receive catering"),
    4: ("fuel vehicle", "be refuelled"),
    5: ("water truck", "receive potable water"),
    6: ("toilet truck", "receive toilet servicing"),
    7: ("push-back tractor", "be pushed back"),
}


def _validate_capacity_against_tasks(inst, cap: Dict[tuple[int, int], int]) -> None:
    """Reject 0 or insufficient capacity for any (sp, resource_type) pool that has tasks (HTTP 422)."""
    max_req_by_pool: Dict[tuple[int, int], int] = {}
    for t in inst.tasks.values():
        if t.resource_type > 0 and t.required_units > 0:
            key = (t.sp, t.resource_type)
            max_req_by_pool[key] = max(max_req_by_pool.get(key, 0), t.required_units)

    for (sp, rt), req_units in sorted(max_req_by_pool.items()):
        avail = cap.get((sp, rt), 0)
        equip_name, action_verb = _EQUIP_PLAIN_META.get(rt, ("equipment unit", "be serviced"))
        if avail <= 0:
            raise HTTPException(
                status_code=422,
                detail=f"Provider {sp} would have no {equip_name}, so its aircraft could not {action_verb}. Keep at least {req_units}.",
            )
        if avail < req_units:
            raise HTTPException(
                status_code=422,
                detail=f"Provider {sp} needs at least {req_units} {equip_name}(s) for a single task (got {avail}).",
            )


def _validate_disruption_against_tasks(inst, d_type: str, params: Dict[str, Any]) -> None:
    """Reject impossible disruption parameters cleanly (HTTP 422)."""
    if d_type == "fuel_shortage":
        sp = int(params.get("provider", 2))
        new_cap = int(params.get("new_capacity", 1))
        max_req = max(
            (t.required_units for t in inst.tasks.values() if t.sp == sp and t.resource_type == 4),
            default=0,
        )
        if max_req > 0 and new_cap <= 0:
            raise HTTPException(
                status_code=422,
                detail=f"Provider {sp} would have no fuel vehicle, so its aircraft could not be refuelled. Keep at least {max_req}.",
            )
        if max_req > 0 and new_cap < max_req:
            raise HTTPException(
                status_code=422,
                detail=f"Provider {sp} needs at least {max_req} fuel vehicle(s) to refuel an aircraft (got {new_cap}).",
            )
    elif d_type == "longer_task":
        extra = int(params.get("extra_duration", 10))
        if extra < 1:
            raise HTTPException(status_code=422, detail="Extra minutes must be at least 1.")
        if "task_id" in params and int(params["task_id"]) not in inst.tasks:
            raise HTTPException(status_code=422, detail=f"Task {params['task_id']} was not found in this scenario.")
    elif d_type == "delayed_arrival":
        delay = int(params.get("delay_minutes", 20))
        if delay < 1:
            raise HTTPException(status_code=422, detail="Arrival delay must be at least 1 minute.")
        if "turnaround_id" in params and int(params["turnaround_id"]) not in inst.turnaround_ids:
            raise HTTPException(status_code=422, detail=f"Aircraft {params['turnaround_id']} was not found in this scenario.")


def _load_scenario_tasks_from_db(conn, scenario_id: str) -> List[dict]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT op_id, turnaround_id, operation_name, duration, successors_json,
                   resource_type, sp, required_units, consumption, sibt, sobt, stand_id, is_pushback
            FROM operations
            WHERE scenario_id = %s
            ORDER BY op_id ASC
            """,
            (scenario_id,),
        )
        rows = cur.fetchall()
    if not rows:
        raise HTTPException(status_code=404, detail=f"No operations found for scenario {scenario_id}")

    # Recompute predecessors cleanly from successors
    preds: Dict[int, List[int]] = {r["op_id"]: [] for r in rows}
    for r in rows:
        for s in r["successors_json"]:
            preds[int(s)].append(r["op_id"])

    return [
        {
            "id": r["op_id"],
            "name": r["operation_name"],
            "duration": r["duration"],
            "successors": r["successors_json"],
            "predecessors": preds[r["op_id"]],
            "resource_type": r["resource_type"],
            "sp": r["sp"],
            "required_units": r["required_units"],
            "consumption": r["consumption"],
            "turnaround_id": r["turnaround_id"],
            "release": r["sibt"],
            "target": r["sobt"],
            "stand_id": r["stand_id"],
            "is_pushback": r["is_pushback"],
        }
        for r in rows
    ]


# ── Health ────────────────────────────────────────────────────────────────────

@app.get("/health")
def health():
    try:
        with get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT 1 AS ok")
                cur.fetchone()
        return {"status": "ok", "service": "operations_api", "database": "connected"}
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Database unavailable: {exc}")


# ── Scenarios & Source Data ───────────────────────────────────────────────────

@app.post("/api/operations/scenarios/ensure-demo")
def ensure_demo_scenario():
    try:
        return _ensure_demo_scenario_sync()
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f"Demo validation failed: {exc}")


@app.post("/api/operations/scenarios/import", status_code=201)
def import_scenario(req: ImportScenarioRequest):
    if req.profile not in CAPACITY_PROFILES:
        raise HTTPException(status_code=400, detail=f"Unknown profile {req.profile!r}")

    try:
        if req.csv_content is not None:
            reader = csv.DictReader(io.StringIO(req.csv_content))
            rows = [dict(r) for r in reader]
            source_name = req.filename
        else:
            csv_path = find_csv(DATA_ROOT, req.filename)
            rows = load_csv(csv_path)
            source_name = req.filename

        inst = parse_instance(rows)
        cap = build_snapshot_capacity(inst, req.profile, req.capacity_overrides)
        overrides_parsed = parse_overrides_payload(req.capacity_overrides)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f"Validation failed: {exc}")

    _validate_capacity_against_tasks(inst, cap)

    cp_starts = compute_critical_path(inst)
    cp_metrics = pushback_cp_metrics(inst, cp_starts)
    cp_by_ta = {m["ta_id"]: m for m in cp_metrics}
    cp_summary = critical_path_summary(cp_metrics)
    summary = instance_summary(inst)
    horizon = compute_default_horizon(inst)

    scenario_name = req.name or os.path.splitext(source_name)[0]
    scenario_id = str(uuid.uuid4())

    config_json = {
        "profile": req.profile,
        "capacity_overrides": {f"{sp}:{rt}": val for (sp, rt), val in overrides_parsed.items()},
        "capacity": capacity_to_json(cap),
        "target_buffer": req.target_buffer,
        "default_horizon": horizon,
    }
    metadata_json = {
        "summary": summary,
        "critical_path": cp_summary,
    }

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT COALESCE(MAX(version), 0) + 1 AS next_ver FROM scenarios WHERE name = %s",
                (scenario_name,),
            )
            next_ver = cur.fetchone()["next_ver"]

            cur.execute(
                """
                INSERT INTO scenarios (id, name, source_filename, version, config_json, metadata_json)
                VALUES (%s, %s, %s, %s, %s::jsonb, %s::jsonb)
                """,
                (scenario_id, scenario_name, source_name, next_ver, json.dumps(config_json), json.dumps(metadata_json)),
            )

            ta_rows = []
            for ta_id in inst.turnaround_ids:
                m = cp_by_ta[ta_id]
                pb_task = inst.tasks[m["pb_task_id"]]
                ta_rows.append((
                    scenario_id,
                    ta_id,
                    pb_task.stand_id,
                    pb_task.release,
                    pb_task.target,
                    pb_task.id,
                    m["cp_start"],
                ))
            cur.executemany(
                """
                INSERT INTO turnarounds
                    (scenario_id, turnaround_id, stand_id, sibt, sobt, pushback_op_id, cp_pushback_start)
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                """,
                ta_rows,
            )

            op_rows = [
                (
                    scenario_id,
                    t.id,
                    t.turnaround_id,
                    t.name,
                    t.duration,
                    json.dumps(t.successors),
                    t.resource_type,
                    t.sp,
                    t.required_units,
                    t.consumption,
                    t.release,
                    t.target,
                    t.stand_id,
                    t.is_pushback,
                )
                for t in inst.tasks.values()
            ]
            cur.executemany(
                """
                INSERT INTO operations
                    (scenario_id, op_id, turnaround_id, operation_name, duration, successors_json,
                     resource_type, sp, required_units, consumption, sibt, sobt, stand_id, is_pushback)
                VALUES (%s, %s, %s, %s, %s, %s::jsonb, %s, %s, %s, %s, %s, %s, %s, %s)
                """,
                op_rows,
            )
        conn.commit()

    return {
        "scenario_id": scenario_id,
        "name": scenario_name,
        "version": next_ver,
        "source_filename": source_name,
        "config": config_json,
        "metadata": metadata_json,
    }


@app.get("/api/operations/scenarios")
def list_scenarios():
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id::text AS id, name, source_filename, version, config_json, metadata_json, created_at
                FROM scenarios
                ORDER BY created_at DESC
                """
            )
            rows = cur.fetchall()
    return {"scenarios": rows}


@app.get("/api/operations/scenarios/{scenario_id}")
def get_scenario(scenario_id: str):
    sid = _validate_uuid(scenario_id, "scenario_id")
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id::text AS id, name, source_filename, version, config_json, metadata_json, created_at
                FROM scenarios
                WHERE id = %s
                """,
                (sid,),
            )
            row = cur.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Scenario not found")
    return row


@app.get("/api/operations/scenarios/{scenario_id}/turnarounds")
def list_turnarounds(scenario_id: str, target_buffer: Optional[int] = None):
    sid = _validate_uuid(scenario_id, "scenario_id")
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT config_json FROM scenarios WHERE id = %s", (sid,))
            sc = cur.fetchone()
            if not sc:
                raise HTTPException(status_code=404, detail="Scenario not found")
            buf = target_buffer if target_buffer is not None else int(sc["config_json"].get("target_buffer", 0))
            cur.execute(
                """
                SELECT turnaround_id, stand_id, sibt, sobt, pushback_op_id, cp_pushback_start
                FROM turnarounds
                WHERE scenario_id = %s
                ORDER BY turnaround_id ASC
                """,
                (sid,),
            )
            rows = cur.fetchall()

    for r in rows:
        r["original_sobt"] = r["sobt"]
        r["adjusted_sobt"] = r["sobt"] + buf
        r["lb_tardiness"] = max(0, r["cp_pushback_start"] - r["sobt"])
        r["adjusted_lb_tardiness"] = max(0, r["cp_pushback_start"] - (r["sobt"] + buf))
    return {"scenario_id": sid, "target_buffer": buf, "turnarounds": rows}


@app.get("/api/operations/scenarios/{scenario_id}/tasks")
def list_tasks(
    scenario_id: str,
    turnaround_id: Optional[int] = None,
    sp: Optional[int] = None,
    resource_type: Optional[int] = None,
):
    sid = _validate_uuid(scenario_id, "scenario_id")
    clauses = ["scenario_id = %s"]
    params: List[Any] = [sid]
    if turnaround_id is not None:
        clauses.append("turnaround_id = %s")
        params.append(turnaround_id)
    if sp is not None:
        clauses.append("sp = %s")
        params.append(sp)
    if resource_type is not None:
        clauses.append("resource_type = %s")
        params.append(resource_type)

    sql = f"""
        SELECT op_id, turnaround_id, operation_name, duration, successors_json AS successors,
               resource_type, sp, required_units, consumption, sibt, sobt, stand_id, is_pushback
        FROM operations
        WHERE {' AND '.join(clauses)}
        ORDER BY op_id ASC
    """
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(sql, tuple(params))
            rows = cur.fetchall()
    return {"scenario_id": sid, "count": len(rows), "tasks": rows}


@app.get("/api/operations/scenarios/{scenario_id}/stands")
def list_stands(scenario_id: str):
    sid = _validate_uuid(scenario_id, "scenario_id")
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT stand_id,
                       COUNT(*)::int AS turnaround_count,
                       MIN(sibt) AS earliest_sibt,
                       MAX(sobt) AS latest_sobt
                FROM turnarounds
                WHERE scenario_id = %s
                GROUP BY stand_id
                ORDER BY stand_id ASC
                """,
                (sid,),
            )
            stands = cur.fetchall()
    if not stands:
        raise HTTPException(status_code=404, detail="Scenario or stands not found")
    return {"scenario_id": sid, "stand_count": len(stands), "stands": stands}


# ── Resource Configuration (What-If) ──────────────────────────────────────────

@app.get("/api/operations/scenarios/{scenario_id}/resource-config")
def get_resource_config(scenario_id: str):
    sid = _validate_uuid(scenario_id, "scenario_id")
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT config_json FROM scenarios WHERE id = %s", (sid,))
            row = cur.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Scenario not found")
    return {"scenario_id": sid, "config": row["config_json"]}


@app.put("/api/operations/scenarios/{scenario_id}/resource-config")
def update_resource_config(scenario_id: str, req: ResourceConfigUpdateRequest):
    sid = _validate_uuid(scenario_id, "scenario_id")
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT config_json FROM scenarios WHERE id = %s", (sid,))
            row = cur.fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="Scenario not found")
            task_dicts = _load_scenario_tasks_from_db(conn, sid)

        inst = instance_from_snapshot_tasks(task_dicts)
        try:
            cap = build_snapshot_capacity(inst, req.profile, req.capacity_overrides)
            overrides_parsed = parse_overrides_payload(req.capacity_overrides)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=f"Invalid resource config: {exc}")
        _validate_capacity_against_tasks(inst, cap)

        new_config = dict(row["config_json"])
        new_config["profile"] = req.profile
        new_config["capacity_overrides"] = {f"{sp}:{rt}": val for (sp, rt), val in overrides_parsed.items()}
        new_config["capacity"] = capacity_to_json(cap)
        new_config["target_buffer"] = req.target_buffer

        with conn.cursor() as cur:
            cur.execute(
                "UPDATE scenarios SET config_json = %s::jsonb WHERE id = %s",
                (json.dumps(new_config), sid),
            )
        conn.commit()
    return {"scenario_id": sid, "config": new_config}


# ── Disruptions ───────────────────────────────────────────────────────────────

@app.post("/api/operations/scenarios/{scenario_id}/disruptions", status_code=201)
def create_disruption(scenario_id: str, req: DisruptionCreateRequest):
    sid = _validate_uuid(scenario_id, "scenario_id")
    dis_id = str(uuid.uuid4())
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT id FROM scenarios WHERE id = %s", (sid,))
            if not cur.fetchone():
                raise HTTPException(status_code=404, detail="Scenario not found")
            task_dicts = _load_scenario_tasks_from_db(conn, sid)
        inst = instance_from_snapshot_tasks(task_dicts)
        _validate_disruption_against_tasks(inst, req.disruption_type, req.parameters)
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO disruptions (id, scenario_id, name, disruption_type, parameters_json)
                VALUES (%s, %s, %s, %s, %s::jsonb)
                """,
                (dis_id, sid, req.name, req.disruption_type, json.dumps(req.parameters)),
            )
        conn.commit()
    return {
        "disruption_id": dis_id,
        "scenario_id": sid,
        "name": req.name,
        "disruption_type": req.disruption_type,
        "parameters": req.parameters,
    }


@app.get("/api/operations/scenarios/{scenario_id}/disruptions")
def list_disruptions(scenario_id: str):
    sid = _validate_uuid(scenario_id, "scenario_id")
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id::text AS id, scenario_id::text AS scenario_id, name,
                       disruption_type, parameters_json AS parameters, created_at
                FROM disruptions
                WHERE scenario_id = %s
                ORDER BY created_at DESC
                """,
                (sid,),
            )
            rows = cur.fetchall()
    return {"scenario_id": sid, "disruptions": rows}


# ── Jobs ──────────────────────────────────────────────────────────────────────

@app.post("/api/operations/jobs", status_code=202)
def submit_job(req: JobSubmitRequest):
    sid = _validate_uuid(req.scenario_id, "scenario_id")

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id::text AS id, name, source_filename, version, config_json FROM scenarios WHERE id = %s",
                (sid,),
            )
            scenario = cur.fetchone()
            if not scenario:
                raise HTTPException(status_code=404, detail="Scenario not found")

            task_dicts = _load_scenario_tasks_from_db(conn, sid)

            disruption_payload = None
            if req.job_type == "recovery":
                if req.disruption_id:
                    did = _validate_uuid(req.disruption_id, "disruption_id")
                    cur.execute(
                        """
                        SELECT id::text AS id, name, disruption_type, parameters_json
                        FROM disruptions
                        WHERE id = %s AND scenario_id = %s
                        """,
                        (did, sid),
                    )
                    drow = cur.fetchone()
                    if not drow:
                        raise HTTPException(status_code=404, detail="Disruption not found for scenario")
                    disruption_payload = {
                        "disruption_id": drow["id"],
                        "name": drow["name"],
                        "disruption_type": drow["disruption_type"],
                        "parameters": drow["parameters_json"],
                    }
                elif req.disruption is not None:
                    disruption_payload = {
                        "name": req.disruption.name,
                        "disruption_type": req.disruption.disruption_type,
                        "parameters": req.disruption.parameters,
                    }
                else:
                    raise HTTPException(
                        status_code=400,
                        detail="Recovery job requires either disruption_id or inline disruption",
                    )

        inst = instance_from_snapshot_tasks(task_dicts)
        sc_cfg = scenario["config_json"]
        profile = req.profile or sc_cfg.get("profile", "default")
        if req.capacity_overrides is not None:
            effective_overrides = dict(req.capacity_overrides)
        elif req.profile is None:
            effective_overrides = dict(sc_cfg.get("capacity_overrides", {}))
        else:
            effective_overrides = {}

        try:
            cap = build_snapshot_capacity(inst, profile, effective_overrides)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=f"Invalid job capacity config: {exc}")
        _validate_capacity_against_tasks(inst, cap)
        if req.job_type == "recovery" and disruption_payload is not None:
            _validate_disruption_against_tasks(
                inst,
                disruption_payload["disruption_type"],
                disruption_payload.get("parameters") or {},
            )

        horizon = req.horizon if req.horizon is not None else int(
            sc_cfg.get("default_horizon", compute_default_horizon(inst))
        )
        if horizon <= 0:
            raise HTTPException(status_code=400, detail=f"Horizon must be positive, got {horizon}")

        target_buffer = (
            req.target_buffer if req.target_buffer is not None else int(sc_cfg.get("target_buffer", 0))
        )

        queue_name = QUEUE_RISK if req.job_type == "risk_simulation" else QUEUE_OPTIMIZATION
        job_id = str(uuid.uuid4())

        snapshot = {
            "scenario_id": sid,
            "scenario_name": scenario["name"],
            "scenario_version": scenario["version"],
            "source_filename": scenario["source_filename"],
            "job_type": req.job_type,
            "profile": profile,
            "capacity": capacity_to_json(cap),
            "target_buffer": target_buffer,
            "horizon": horizon,
            "time_limit_sec": req.time_limit_sec,
            "run_cpsat": req.run_cpsat,
            "disruption": disruption_payload,
            "risk": {
                "uncertainty_level": req.uncertainty_level,
                "n_runs": req.n_runs,
                "seed": req.seed,
                "batch_key": req.batch_key,
            } if req.job_type == "risk_simulation" else None,
            "tasks": task_dicts,
        }

        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO jobs (id, scenario_id, job_type, queue_name, input_snapshot_json, status)
                VALUES (%s, %s, %s, %s, %s::jsonb, 'queued')
                """,
                (job_id, sid, req.job_type, queue_name, json.dumps(snapshot)),
            )
        conn.commit()

    # Enqueue after durable job insertion; surface submission failure explicitly
    try:
        queue.enqueue(queue_name, job_id, {"job_id": job_id, "job_type": req.job_type})
    except Exception as exc:
        with get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE jobs
                    SET status = 'failed',
                        error_message = %s,
                        finished_at = NOW(),
                        updated_at = NOW()
                    WHERE id = %s
                    """,
                    (f"Queue submission failed: {exc}", job_id),
                )
            conn.commit()
        raise HTTPException(status_code=500, detail=f"Job {job_id} failed to enqueue: {exc}")

    log_json(
        "operations_api",
        "job_submitted",
        job_id=job_id,
        scenario_id=sid,
        job_type=req.job_type,
        queue=queue_name,
    )
    return {
        "job_id": job_id,
        "scenario_id": sid,
        "job_type": req.job_type,
        "queue_name": queue_name,
        "status": "queued",
    }


@app.post("/api/operations/scenarios/{scenario_id}/run-all", status_code=202)
def run_all_default_analyses(scenario_id: str):
    """
    Queue schedule, equipment check (bottleneck), and delay risk simulation (500 runs, medium, seed 42)
    in order, skipping any type that already has a succeeded job in this scenario.
    """
    sid = _validate_uuid(scenario_id, "scenario_id")
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT id FROM scenarios WHERE id = %s", (sid,))
            if not cur.fetchone():
                raise HTTPException(status_code=404, detail="Scenario not found")
            cur.execute(
                """
                SELECT id::text AS id, job_type
                FROM jobs
                WHERE scenario_id = %s AND status = 'succeeded'
                ORDER BY created_at DESC
                """,
                (sid,),
            )
            existing = {}
            for r in cur.fetchall():
                if r["job_type"] not in existing:
                    existing[r["job_type"]] = r["id"]

    queued = []
    skipped = []
    specs = [
        JobSubmitRequest(
            scenario_id=sid,
            job_type="schedule",
            profile="default",
            capacity_overrides={},
            target_buffer=0,
            time_limit_sec=15.0,
            run_cpsat=True,
        ),
        JobSubmitRequest(
            scenario_id=sid,
            job_type="bottleneck",
            profile="default",
            capacity_overrides={},
            target_buffer=0,
        ),
        JobSubmitRequest(
            scenario_id=sid,
            job_type="risk_simulation",
            profile="default",
            capacity_overrides={},
            target_buffer=0,
            uncertainty_level="medium",
            n_runs=500,
            seed=42,
            batch_key="medium_s42_500",
        ),
    ]
    for req in specs:
        if req.job_type in existing:
            skipped.append({"job_type": req.job_type, "existing_job_id": existing[req.job_type]})
        else:
            queued.append(submit_job(req))

    return {"scenario_id": sid, "queued": queued, "skipped": skipped}


@app.get("/api/operations/jobs")
def list_jobs(
    scenario_id: Optional[str] = None,
    job_type: Optional[str] = None,
    status: Optional[str] = None,
):
    clauses = []
    params: List[Any] = []
    if scenario_id:
        clauses.append("scenario_id = %s")
        params.append(_validate_uuid(scenario_id, "scenario_id"))
    if job_type:
        clauses.append("job_type = %s")
        params.append(job_type)
    if status:
        clauses.append("status = %s")
        params.append(status)

    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT id::text AS id, scenario_id::text AS scenario_id, job_type, queue_name,
                       status, attempts, max_attempts, worker_id, error_message,
                       created_at, started_at, finished_at, updated_at
                FROM jobs
                {where}
                ORDER BY created_at DESC
                """,
                tuple(params),
            )
            rows = cur.fetchall()
    return {"jobs": rows}


@app.get("/api/operations/jobs/{job_id}")
def get_job(job_id: str, include_tasks: bool = Query(default=False)):
    jid = _validate_uuid(job_id, "job_id")
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id::text AS id, scenario_id::text AS scenario_id, job_type, queue_name,
                       input_snapshot_json, status, attempts, max_attempts, worker_id,
                       error_message, created_at, started_at, finished_at, updated_at
                FROM jobs
                WHERE id = %s
                """,
                (jid,),
            )
            row = cur.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Job not found")
    snap = dict(row["input_snapshot_json"])
    if not include_tasks:
        snap["task_count"] = len(snap.get("tasks", []))
        snap.pop("tasks", None)
    row["input_snapshot"] = snap
    row.pop("input_snapshot_json", None)
    return row


@app.get("/api/operations/jobs/{job_id}/results")
def get_job_results(job_id: str, include_intervals: bool = Query(default=True)):
    jid = _validate_uuid(job_id, "job_id")
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT id::text AS id, status, job_type, error_message FROM jobs WHERE id = %s", (jid,))
            job = cur.fetchone()
            if not job:
                raise HTTPException(status_code=404, detail="Job not found")
            cur.execute(
                """
                SELECT id::text AS id, job_id::text AS job_id, method, batch_key,
                       solver_status, selected_algorithm, runtime_s, validation_passed,
                       intervals_json, metrics_json, created_at
                FROM results
                WHERE job_id = %s
                ORDER BY created_at ASC
                """,
                (jid,),
            )
            rows = cur.fetchall()
    for r in rows:
        if include_intervals:
            r["intervals"] = r.pop("intervals_json")
        else:
            r["interval_count"] = len(r.pop("intervals_json"))
        metrics = r.pop("metrics_json")
        if job["job_type"] in ("schedule", "recovery"):
            metrics = enrich_schedule_metrics(metrics, r.get("solver_status"), r.get("selected_algorithm"))
        elif job["job_type"] == "risk_simulation":
            metrics = enrich_risk_metrics(metrics)
        r["metrics"] = metrics
    return {
        "job_id": jid,
        "job_type": job["job_type"],
        "status": job["status"],
        "error_message": job["error_message"],
        "results": rows,
    }
