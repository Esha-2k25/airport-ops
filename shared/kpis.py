"""Read-only KPI enrichment helpers shared across workers and FastAPI services."""

from __future__ import annotations
from typing import Any, Dict, List, Optional


def enrich_schedule_metrics(
    metrics: Dict[str, Any],
    solver_status: Optional[str] = None,
    selected_algorithm: Optional[str] = None,
) -> Dict[str, Any]:
    """Attach read-only solver_bound, gap_minutes, and gap_pct when available."""
    out = dict(metrics or {})
    kpis = dict(out.get("kpis") or {})
    bound = out.get("bound")
    total_late = kpis.get("total_orig_tardiness")

    solver_bound: Optional[int] = None
    gap_minutes: Optional[int] = None
    gap_pct: Optional[float] = None

    if bound is not None and total_late is not None and selected_algorithm == "cpsat":
        solver_bound = int(bound)
        gap_minutes = max(0, int(total_late) - solver_bound)
        if int(total_late) > 0:
            gap_pct = round((gap_minutes / int(total_late)) * 100.0, 2)
        else:
            gap_pct = 0.0

    out["solver_bound"] = solver_bound
    out["gap_minutes"] = gap_minutes
    out["gap_pct"] = gap_pct
    if kpis:
        kpis["solver_bound"] = solver_bound
        kpis["gap_minutes"] = gap_minutes
        kpis["gap_pct"] = gap_pct
        kpis["solver_status"] = solver_status
        out["kpis"] = kpis
    return out


def enrich_risk_metrics(metrics: Dict[str, Any]) -> Dict[str, Any]:
    """Attach already_late_count, at_risk_count, and ranking_by_extra_minutes."""
    out = dict(metrics or {})
    per_aircraft: List[dict] = list(out.get("per_aircraft") or [])
    agg = dict(out.get("aggregate") or {})

    already_late_count = sum(1 for a in per_aircraft if (a.get("nominal_tardiness") or 0) > 0)
    at_risk_count = sum(
        1
        for a in per_aircraft
        if (a.get("nominal_tardiness") or 0) == 0 and (a.get("prob_late") or 0.0) >= 0.5
    )

    ranked = sorted(
        per_aircraft,
        key=lambda a: (
            -(float(a.get("mean_additional_tardiness_vs_nominal") or -999999.0)),
            -(float(a.get("prob_late") or 0.0)),
            int(a.get("ta_id") or 0),
        ),
    )

    ranking_rows = [
        {
            "ta_id": a.get("ta_id"),
            "target": a.get("target"),
            "nominal_start": a.get("nominal_start"),
            "nominal_tardiness": a.get("nominal_tardiness"),
            "mean_tardiness": a.get("mean_tardiness"),
            "expected_extra_late_minutes": a.get("mean_additional_tardiness_vs_nominal"),
            "prob_late": a.get("prob_late"),
        }
        for a in ranked
    ]

    agg["already_late_count"] = already_late_count
    agg["at_risk_count"] = at_risk_count
    out["aggregate"] = agg
    out["already_late_count"] = already_late_count
    out["at_risk_count"] = at_risk_count
    out["ranking_by_extra_minutes"] = ranking_rows
    return out
