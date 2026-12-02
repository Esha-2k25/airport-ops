"""
Canonical semantic fingerprinting for AirportOps job snapshots.

Excludes timestamps and volatile UI request IDs (such as batch_key date suffixes)
so equivalent runs can safely reuse previously validated database results while
divergent inputs always produce distinct hashes.
"""

from __future__ import annotations
import hashlib
import json
from typing import Any, Dict, Optional

ENGINE_VERSION = "2026.12.02.v1"


def compute_job_fingerprint(
    *,
    scenario_id: str,
    scenario_version: int,
    job_type: str,
    profile: str,
    capacity: Dict[str, Any],
    horizon: int,
    target_buffer: int,
    time_limit_sec: float = 15.0,
    run_cpsat: bool = True,
    disruption: Optional[Dict[str, Any]] = None,
    risk: Optional[Dict[str, Any]] = None,
    weather_policy: Optional[Dict[str, Any]] = None,
    equipment_delta: Optional[Dict[str, Any]] = None,
    sim_time: int = 0,
    frozen_count: int = 0,
) -> str:
    """Return deterministic SHA-256 hex digest representing semantic solver inputs."""
    norm_cap = {str(k): int(v) for k, v in sorted((capacity or {}).items())}

    norm_dis = None
    if disruption:
        norm_dis = {
            "disruption_type": disruption.get("disruption_type"),
            "parameters": {
                str(k): v for k, v in sorted((disruption.get("parameters") or {}).items())
            },
        }

    norm_risk = None
    if risk:
        norm_risk = {
            "uncertainty_level": str(risk.get("uncertainty_level", "medium")),
            "n_runs": int(risk.get("n_runs", 500)),
            "seed": int(risk.get("seed", 42)),
            "baseline_mode": str(risk.get("baseline_mode", "greedy")),
        }

    canonical = {
        "engine_version": ENGINE_VERSION,
        "scenario_id": str(scenario_id),
        "scenario_version": int(scenario_version),
        "job_type": str(job_type),
        "profile": str(profile),
        "capacity": norm_cap,
        "horizon": int(horizon),
        "target_buffer": int(target_buffer),
        "time_limit_sec": round(float(time_limit_sec), 3) if job_type in ("schedule", "recovery", "equipment_change", "weather_capacity") else 0.0,
        "run_cpsat": bool(run_cpsat) if job_type in ("schedule", "recovery", "equipment_change", "weather_capacity") else False,
        "disruption": norm_dis,
        "risk": norm_risk,
        "weather_policy": weather_policy or None,
        "equipment_delta": equipment_delta or None,
        "sim_time": int(sim_time),
        "frozen_count": int(frozen_count),
    }
    blob = json.dumps(canonical, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(blob).hexdigest()
