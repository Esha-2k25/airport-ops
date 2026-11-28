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

Uses greedy for the repeated simulations (not CP-SAT solves).
"""

from __future__ import annotations
import time
from copy import deepcopy
from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple

import numpy as np

from .loader import Instance
from .greedy import greedy_schedule, Schedule
from .checker import check_schedule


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
    n_runs: int            # actual completed runs
    elapsed_s: float
    seed: int
    per_aircraft: List[dict]   # per turnaround with push-back
    aggregate: dict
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
        # Triangular: mode = d, low = lo, high = hi
        sampled = rng.triangular(lo, d, hi)
        task.duration = max(1, int(round(sampled)))

        # Apply arrival shift to this task's release
        shift = ta_shifts.get(task.turnaround_id, 0)
        # Preserve horizon offset; allow early arrivals (signed)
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
) -> RiskResult:
    """
    Run n_runs greedy simulations with perturbed inputs.
    Collect per-aircraft push-back start times and compute risk metrics.
    """
    params = UNCERTAINTY_PROFILES[uncertainty_level]
    phi_l, phi_u = params["phi_l"], params["phi_u"]
    rng = np.random.default_rng(seed)

    # Nominal schedule (same capacity, same algorithm)
    nominal = greedy_schedule(inst, capacity, horizon, profile_name=profile_name)

    # Collect samples per push-back
    pb_ids = inst.pushback_ids
    targets = {pb_id: inst.tasks[pb_id].target for pb_id in pb_ids}
    nominal_starts = {pb_id: nominal.intervals[pb_id].start for pb_id in pb_ids}

    # Accumulators
    start_samples: Dict[int, List[int]] = {pb_id: [] for pb_id in pb_ids}

    t0 = time.perf_counter()
    completed = 0
    for run_i in range(n_runs):
        p_inst = _perturb_instance(inst, rng, phi_l, phi_u)
        sched = greedy_schedule(p_inst, capacity, horizon, profile_name=profile_name)
        for pb_id in pb_ids:
            if pb_id in sched.intervals:
                start_samples[pb_id].append(sched.intervals[pb_id].start)
            else:
                start_samples[pb_id].append(horizon + 999)  # sentinel
        completed += 1
    elapsed = time.perf_counter() - t0

    # Aggregate per aircraft
    per_aircraft = []
    total_risk_count = 0
    total_risk_weighted = 0.0
    for pb_id in pb_ids:
        samples = np.array(start_samples[pb_id])
        T = targets[pb_id]
        P_nom = nominal_starts[pb_id]
        prob_late = float(np.mean(samples > T))
        mean_tard = float(np.mean(np.maximum(0, samples - T)))
        mean_start = float(np.mean(samples))
        mean_extra_vs_nom = float(np.mean(samples - P_nom))
        prob_worse = float(np.mean(samples > P_nom))
        nom_tard = max(0, P_nom - T)

        per_aircraft.append({
            "ta_id": inst.tasks[pb_id].turnaround_id,
            "pb_task_id": pb_id,
            "target": T,
            "nominal_start": P_nom,
            "nominal_tardiness": nom_tard,
            "mean_sample_start": round(mean_start, 2),
            "prob_late": round(prob_late, 4),
            "mean_tardiness": round(mean_tard, 2),
            "mean_extra_vs_nominal": round(mean_extra_vs_nom, 2),
            "prob_worse_than_nominal": round(prob_worse, 4),
        })
        total_risk_count += prob_late
        total_risk_weighted += mean_tard

    agg = {
        "mean_prob_late": round(total_risk_count / len(pb_ids), 4) if pb_ids else 0,
        "total_mean_tardiness": round(total_risk_weighted, 2),
        "num_always_late": int(np.sum([1 for a in per_aircraft if a["prob_late"] == 1.0])),
        "num_always_ontime": int(np.sum([1 for a in per_aircraft if a["prob_late"] == 0.0])),
        "nominal_total_tardiness": nominal.total_tardiness,
        "nominal_num_late": nominal.num_late,
    }

    return RiskResult(
        profile=uncertainty_level,
        n_runs=completed,
        elapsed_s=elapsed,
        seed=seed,
        per_aircraft=per_aircraft,
        aggregate=agg,
    )
