"""
Bottleneck sensitivity analysis.

For each (provider, resource_type) pool, add one unit to the pool
and re-run the same scheduling algorithm as the baseline.
Report change in total tardiness and extra scheduling time vs baseline.
Rank pools by improvement.
"""

from __future__ import annotations
from copy import deepcopy
from typing import Dict, List, Tuple

from .loader import Instance
from .config import RESOURCE_TYPES, PROVIDER_IDS, CAPACITY_PROFILES
from .greedy import Schedule, greedy_schedule
from .checker import check_schedule, kpis_from_checked


def bottleneck_sweep(
    inst: Instance,
    baseline_schedule: Schedule,
    baseline_kpis: dict,
    base_capacity: Dict[Tuple[int, int], int],
    horizon: int,
    cp_starts: Dict[int, int],
    profile_name: str = "default",
) -> List[dict]:
    """
    Test adding one unit to each (SP, resource_type) pool independently.
    Returns sorted list of results (best improvement first).

    Uses greedy (same algorithm as baseline). Method is labelled.
    """
    results = []

    # Only sweep pools that actually have tasks
    active_pools = set(inst.resource_groups.keys())

    for sp in PROVIDER_IDS:
        for rt in RESOURCE_TYPES:
            key = (sp, rt)
            # Augment capacity by 1
            aug_cap = deepcopy(base_capacity)
            aug_cap[key] = aug_cap.get(key, 0) + 1

            new_sched = greedy_schedule(
                inst, aug_cap, horizon, profile_name=f"{profile_name}+1_SP{sp}_type{rt}"
            )
            check = check_schedule(inst, new_sched, aug_cap)
            new_kpis = kpis_from_checked(inst, new_sched, cp_starts)

            delta_tardiness = new_kpis["total_orig_tardiness"] - baseline_kpis["total_orig_tardiness"]
            delta_extra = new_kpis["total_extra_sched_time"] - baseline_kpis["total_extra_sched_time"]
            has_tasks = key in active_pools

            results.append({
                "sp": sp,
                "resource_type": rt,
                "augmented_cap": aug_cap[key],
                "has_active_tasks": has_tasks,
                "new_total_tardiness": new_kpis["total_orig_tardiness"],
                "delta_tardiness": delta_tardiness,          # negative = improvement
                "new_extra_sched_time": new_kpis["total_extra_sched_time"],
                "delta_extra_sched": delta_extra,
                "new_num_late": new_kpis["num_late"],
                "checker_passed": check.passed,
            })

    # Sort: best improvement (most negative delta_tardiness) first; ties by delta_extra_sched
    results.sort(key=lambda r: (r["delta_tardiness"], r["delta_extra_sched"]))
    return results
