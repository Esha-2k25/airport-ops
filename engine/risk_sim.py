"""
Risk simulation for airport ground operations.

Uncertainty rules (from dataset README and AirportOps_Final_Context.md):
  - Arrival: actual_sibt = SIBT + Gamma(shape=4.8, scale=1.4) - 5
             Sampled once per turnaround; applied to ALL tasks of that turnaround.
  - Duration: Triangular(d*(1-phi_l), mode=d, d*(1+phi_u))
              medium: phi_l=0.1, phi_u=0.3
              high:   phi_l=0.2, phi_u=0.6
              Sampled independently per operation.
  - Travel:   deterministic + Expo(travel*phi) — NOT simulated in pooled-resource
              model; documented as excluded.

Rounding policy: nearest integer minute for all sampled values; duration >= 1.
Signed arrival shift preserved (may give earlier arrivals).
Original targets are preserved; risk is P_sample > T_original.

Independently validates nominal and every simulation schedule via check_schedule.
Failed runs are counted and reported explicitly (never replaced by fake delays).
"""

from __future__ import annotations
import time
from copy import deepcopy
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple

import numpy as np

from .checker import check_schedule
from .config import validate_capacity
from .greedy import greedy_schedule
from .loader import Instance


UNCERTAINTY_PROFILES = {
    "medium": {"phi_l": 0.1, "phi_u": 0.3},
    "high":   {"phi_l": 0.2, "phi_u": 0.6},
}

GAMMA_SHAPE = 4.8
GAMMA_SCALE = 1.4
GAMMA_THRESH = -5  # shift (threshold in README)

EXCLUDED_UNCERTAINTY = (
    "Travel time uncertainty (expo model) is excluded from this pooled-resource simulation. "
    "Refilling/inventory uncertainty is also excluded. "
    "Task duration correlations across operations are not modelled (independent sampling). "
    "Sampling independence is an explicit assumption per README."
)


@dataclass
class RiskResult:
    profile: str           # medium / high
    n_runs: int            # requested runs
    elapsed_s: float
    seed: int
    per_aircraft: List[dict]   # per turnaround with push-back
    aggregate: dict
    valid_runs: int = 0
    failed_runs: int = 0
    failure_details: List[dict] = field(default_factory=list)
    all_runs_valid: bool = True
    excluded_uncertainty: str = EXCLUDED_UNCERTAINTY


def _perturb_instance(
    inst: Instance,
    rng: np.random.Generator,
    phi_l: float,
    phi_u: float,
) -> Instance:
    """
    Return a new Instance with perturbed releases (arrival shift per turnaround)
    and durations (triangular per task). Preserves original targets.
    """
    new_inst = deepcopy(inst)
    tasks = new_inst.tasks

    # Arrival: one shift per turnaround
    ta_shifts: Dict[int, int] = {}
    for ta_id in inst.turnaround_ids:
        raw_shift = rng.gamma(GAMMA_SHAPE, GAMMA_SCALE) + GAMMA_THRESH
        ta_shifts[ta_id] = int(round(raw_shift))  # signed integer minutes

    # Duration: triangular per task
    for tid, task in tasks.items():
        d = inst.tasks[tid].duration  # use original
        lo = d * (1 - phi_l)
        hi = d * (1 + phi_u)
        sampled = rng.triangular(lo, d, hi)
        task.duration = max(1, int(round(sampled)))

        # Apply arrival shift to this task's release
        shift = ta_shifts.get(task.turnaround_id, 0)
        task.release = max(0, inst.tasks[tid].release + shift)

        # Keep original target (not modified)
        task.target = inst.tasks[tid].target

    return new_inst


def run_risk_simulation(
    inst: Instance,
    capacity: Dict[Tuple[int, int], int],
    horizon: int,
    uncertainty_level: str = "medium",
    n_runs: int = 500,
    seed: int = 42,
    profile_name: str = "default",
    target_buffer: int = 0,
) -> RiskResult:
    """
    Run n_runs greedy simulations with perturbed inputs.
    Validates nominal and each simulation schedule independently.
    Reports failed runs explicitly instead of inserting artificial delays.
    """
    if uncertainty_level not in UNCERTAINTY_PROFILES:
        raise ValueError(f"Unknown uncertainty_level: {uncertainty_level!r}")
    if isinstance(n_runs, bool) or not isinstance(n_runs, int) or n_runs <= 0:
        raise ValueError(f"n_runs must be a positive integer, got {n_runs!r}")

    validate_capacity(inst, capacity)
    params = UNCERTAINTY_PROFILES[uncertainty_level]
    phi_l, phi_u = params["phi_l"], params["phi_u"]
    rng = np.random.default_rng(seed)

    # Nominal schedule (same capacity, same algorithm) — must be valid
    nominal = greedy_schedule(inst, capacity, horizon, profile_name=profile_name)
    nominal_check = check_schedule(inst, nominal, capacity, horizon=horizon)
    if not nominal.feasible or not nominal_check.passed:
        raise ValueError(
            f"Nominal schedule is invalid/infeasible ({nominal.solver_status}): "
            f"{nominal.error or nominal_check.violations[:3]}"
        )

    pb_ids = inst.pushback_ids
    targets = {pb_id: inst.tasks[pb_id].target for pb_id in pb_ids}
    nominal_starts = {pb_id: nominal.intervals[pb_id].start for pb_id in pb_ids}

    start_samples: Dict[int, List[int]] = {pb_id: [] for pb_id in pb_ids}
    trial_total_tardiness: List[int] = []
    trial_num_late: List[int] = []
    valid_runs = 0
    failed_runs = 0
    failure_details: List[dict] = []

    t0 = time.perf_counter()
    for run_i in range(n_runs):
        p_inst = _perturb_instance(inst, rng, phi_l, phi_u)
        sched = greedy_schedule(p_inst, capacity, horizon, profile_name=profile_name)
        chk = check_schedule(p_inst, sched, capacity, horizon=horizon)

        if sched.feasible and chk.passed:
            run_tard = 0
            run_late = 0
            for pb_id in pb_ids:
                st = sched.intervals[pb_id].start
                start_samples[pb_id].append(st)
                late_m = max(0, st - targets[pb_id])
                run_tard += late_m
                if st > targets[pb_id]:
                    run_late += 1
            trial_total_tardiness.append(run_tard)
            trial_num_late.append(run_late)
            valid_runs += 1
        else:
            failed_runs += 1
            if len(failure_details) < 20:
                failure_details.append({
                    "run_index": run_i,
                    "solver_status": sched.solver_status,
                    "error": sched.error,
                    "violations": chk.violations[:3],
                })
    elapsed = time.perf_counter() - t0

    per_aircraft = []
    total_risk_count = 0.0
    total_risk_weighted = 0.0
    total_add_tard_vs_nom = 0.0
    total_pb_shift_vs_nom = 0.0

    for pb_id in pb_ids:
        T = targets[pb_id]
        T_adj = T + target_buffer
        P_nom = nominal_starts[pb_id]
        nom_tard = max(0, P_nom - T)

        if valid_runs > 0:
            samples = np.array(start_samples[pb_id], dtype=float)
            sample_tards = np.maximum(0.0, samples - T)
            prob_late = float(np.mean(samples > T))
            mean_tard = float(np.mean(sample_tards))
            mean_start = float(np.mean(samples))
            mean_pb_shift = float(np.mean(samples - P_nom))
            mean_add_tard = float(np.mean(sample_tards - nom_tard))
            prob_worse = float(np.mean(samples > P_nom))
            prob_late_adj = float(np.mean(samples > T_adj))
            p10_tard, p50_tard, p90_tard = [float(x) for x in np.percentile(sample_tards, [10, 50, 90])]

            total_risk_count += prob_late
            total_risk_weighted += mean_tard
            total_add_tard_vs_nom += mean_add_tard
            total_pb_shift_vs_nom += mean_pb_shift

            per_aircraft.append({
                "ta_id": inst.tasks[pb_id].turnaround_id,
                "pb_task_id": pb_id,
                "target": T,
                "adjusted_target": T_adj,
                "nominal_start": P_nom,
                "nominal_tardiness": nom_tard,
                "mean_sample_start": round(mean_start, 2),
                "prob_late": round(prob_late, 4),
                "prob_late_adjusted": round(prob_late_adj, 4),
                "mean_tardiness": round(mean_tard, 2),
                "p10_tardiness": round(p10_tard, 1),
                "p50_tardiness": round(p50_tard, 1),
                "p90_tardiness": round(p90_tard, 1),
                "mean_pushback_shift_vs_nominal": round(mean_pb_shift, 2),
                "mean_additional_tardiness_vs_nominal": round(mean_add_tard, 2),
                "mean_extra_vs_nominal": round(mean_pb_shift, 2),  # backward-compatible alias
                "prob_worse_than_nominal": round(prob_worse, 4),
            })
        else:
            per_aircraft.append({
                "ta_id": inst.tasks[pb_id].turnaround_id,
                "pb_task_id": pb_id,
                "target": T,
                "adjusted_target": T_adj,
                "nominal_start": P_nom,
                "nominal_tardiness": nom_tard,
                "mean_sample_start": None,
                "prob_late": None,
                "prob_late_adjusted": None,
                "mean_tardiness": None,
                "mean_pushback_shift_vs_nominal": None,
                "mean_additional_tardiness_vs_nominal": None,
                "mean_extra_vs_nominal": None,
                "prob_worse_than_nominal": None,
            })

    if valid_runs > 0 and pb_ids:
        arr_tot = np.array(trial_total_tardiness, dtype=float)
        counts, edges = np.histogram(arr_tot, bins=min(8, max(3, len(set(trial_total_tardiness)))))
        histogram = [
            {"bin_min": round(float(edges[i]), 0), "bin_max": round(float(edges[i + 1]), 0), "count": int(counts[i])}
            for i in range(len(counts))
        ]
        p10_tot, p50_tot, p90_tot = [round(float(x), 1) for x in np.percentile(arr_tot, [10, 50, 90])]
        agg = {
            "requested_runs": n_runs,
            "valid_runs": valid_runs,
            "failed_runs": failed_runs,
            "all_runs_valid": (failed_runs == 0),
            "mean_prob_late": round(total_risk_count / len(pb_ids), 4),
            "total_mean_tardiness": round(total_risk_weighted, 2),
            "total_mean_additional_tardiness_vs_nominal": round(total_add_tard_vs_nom, 2),
            "mean_pushback_shift_vs_nominal": round(total_pb_shift_vs_nom / len(pb_ids), 2),
            "num_always_late": int(sum(1 for a in per_aircraft if a["prob_late"] == 1.0)),
            "num_always_ontime": int(sum(1 for a in per_aircraft if a["prob_late"] == 0.0)),
            "nominal_total_tardiness": nominal.total_tardiness,
            "nominal_num_late": nominal.num_late,
            "target_buffer": target_buffer,
            "total_delay_p10": p10_tot,
            "total_delay_p50": p50_tot,
            "total_delay_p90": p90_tot,
            "tardiness_histogram": histogram,
        }
    else:
        agg = {
            "requested_runs": n_runs,
            "valid_runs": valid_runs,
            "failed_runs": failed_runs,
            "all_runs_valid": False,
            "mean_prob_late": None,
            "total_mean_tardiness": None,
            "total_mean_additional_tardiness_vs_nominal": None,
            "mean_pushback_shift_vs_nominal": None,
            "num_always_late": None,
            "num_always_ontime": None,
            "nominal_total_tardiness": nominal.total_tardiness,
            "nominal_num_late": nominal.num_late,
            "target_buffer": target_buffer,
        }

    return RiskResult(
        profile=uncertainty_level,
        n_runs=n_runs,
        elapsed_s=elapsed,
        seed=seed,
        per_aircraft=per_aircraft,
        aggregate=agg,
        valid_runs=valid_runs,
        failed_runs=failed_runs,
        failure_details=failure_details,
        all_runs_valid=(failed_runs == 0 and valid_runs == n_runs),
    )
