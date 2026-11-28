"""
Disruption recovery module.

Pre-start replanning scenarios (baseline FPE instance):
  1. Fuel shortage: provider 2, type 4 capacity reduced by 1
  2. Longer task: specific task duration extended
  3. Delayed arrival: turnaround SIBT shifted forward

Compares greedy vs CP-SAT on identical disrupted inputs.
Mid-run frozen-task recovery: marked pending (basic scenarios must pass first).
"""

from __future__ import annotations
import time
from copy import deepcopy
from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple

from .loader import Instance, Task
from .greedy import Schedule, Interval, greedy_schedule
from .cpsat_solver import cpsat_schedule
from .checker import check_schedule, kpis_from_checked


@dataclass
class DisruptionResult:
    scenario: str
    description: str
    greedy_sched: Schedule
    cpsat_sched: Schedule
    greedy_check_passed: bool
    cpsat_check_passed: bool
    greedy_tardiness: int
    cpsat_tardiness: int
    greedy_num_late: int
    cpsat_num_late: int
    greedy_time_s: float
    cpsat_time_s: float
    greedy_kpis: dict
    cpsat_kpis: dict


def _copy_instance_with_capacity_change(
    inst: Instance,
    new_durations: Optional[Dict[int, int]] = None,
    release_shifts: Optional[Dict[int, int]] = None,
) -> Instance:
    """
    Return a modified deep copy of Instance with changed task durations/releases.
    Does NOT modify source records.
    """
    from copy import deepcopy
    new_inst = deepcopy(inst)
    if new_durations:
        for tid, dur in new_durations.items():
            if tid in new_inst.tasks:
                new_inst.tasks[tid].duration = max(1, dur)
    if release_shifts:
        for tid, shift in release_shifts.items():
            if tid in new_inst.tasks:
                new_inst.tasks[tid].release = max(0, new_inst.tasks[tid].release + shift)
    return new_inst


def run_disruption_scenario(
    scenario_name: str,
    description: str,
    inst: Instance,
    capacity: Dict[Tuple[int, int], int],
    horizon: int,
    cp_starts: Dict[int, int],
    time_limit_sec: float = 15.0,
    profile_name: str = "default",
) -> DisruptionResult:
    """Run greedy and CP-SAT on the disrupted instance with the disrupted capacity."""

    # --- greedy ---
    t0 = time.perf_counter()
    g_sched = greedy_schedule(inst, capacity, horizon, profile_name=profile_name)
    greedy_time = time.perf_counter() - t0

    # --- CP-SAT ---
    t0 = time.perf_counter()
    c_sched = cpsat_schedule(
        inst, capacity, horizon,
        greedy_hint=g_sched,
        time_limit_sec=time_limit_sec,
        profile_name=profile_name,
    )
    cpsat_time = time.perf_counter() - t0

    g_check = check_schedule(inst, g_sched, capacity)
    c_check = check_schedule(inst, c_sched, capacity)

    g_kpis = kpis_from_checked(inst, g_sched, cp_starts)
    c_kpis = kpis_from_checked(inst, c_sched, cp_starts)

    return DisruptionResult(
        scenario=scenario_name,
        description=description,
        greedy_sched=g_sched,
        cpsat_sched=c_sched,
        greedy_check_passed=g_check.passed,
        cpsat_check_passed=c_check.passed,
        greedy_tardiness=g_kpis["total_orig_tardiness"],
        cpsat_tardiness=c_kpis["total_orig_tardiness"],
        greedy_num_late=g_kpis["num_late"],
        cpsat_num_late=c_kpis["num_late"],
        greedy_time_s=greedy_time,
        cpsat_time_s=cpsat_time,
        greedy_kpis=g_kpis,
        cpsat_kpis=c_kpis,
    )


def scenario_fuel_shortage(
    inst: Instance,
    base_capacity: Dict[Tuple[int, int], int],
    horizon: int,
    cp_starts: Dict[int, int],
    time_limit_sec: float = 15.0,
) -> DisruptionResult:
    """
    Provider 2, type 4 (fuel) capacity reduced by 1 from base.
    If base capacity is already 1, it stays at 1 (minimum).
    """
    cap = deepcopy(base_capacity)
    key = (2, 4)
    cap[key] = max(1, cap.get(key, 2) - 1)
    desc = f"Fuel shortage: SP2/fuel cap reduced to {cap[key]}"
    return run_disruption_scenario(
        "fuel_shortage", desc, inst, cap, horizon, cp_starts, time_limit_sec
    )


def scenario_longer_task(
    inst: Instance,
    base_capacity: Dict[Tuple[int, int], int],
    horizon: int,
    cp_starts: Dict[int, int],
    task_id: int,
    extra_duration: int = 10,
    time_limit_sec: float = 15.0,
) -> DisruptionResult:
    """
    Specific task has duration extended by extra_duration minutes.
    """
    orig_dur = inst.tasks[task_id].duration
    new_dur = orig_dur + extra_duration
    new_inst = _copy_instance_with_capacity_change(inst, new_durations={task_id: new_dur})
    # Recompute cp_starts for modified instance (required for KPIs)
    from .critical_path import compute_critical_path
    new_cp = compute_critical_path(new_inst)
    desc = f"Longer task: task {task_id} duration {orig_dur}→{new_dur} min"
    return run_disruption_scenario(
        "longer_task", desc, new_inst, base_capacity, horizon, new_cp, time_limit_sec
    )


def scenario_delayed_arrival(
    inst: Instance,
    base_capacity: Dict[Tuple[int, int], int],
    horizon: int,
    cp_starts: Dict[int, int],
    turnaround_id: int,
    delay_minutes: int = 20,
    time_limit_sec: float = 15.0,
) -> DisruptionResult:
    """
    All tasks of a turnaround have their release shifted forward by delay_minutes.
    """
    tasks_in_ta = [tid for tid, t in inst.tasks.items() if t.turnaround_id == turnaround_id]
    shifts = {tid: delay_minutes for tid in tasks_in_ta}
    new_inst = _copy_instance_with_capacity_change(inst, release_shifts=shifts)
    from .critical_path import compute_critical_path
    new_cp = compute_critical_path(new_inst)
    desc = f"Delayed arrival: turnaround {turnaround_id} releases shifted +{delay_minutes} min"
    return run_disruption_scenario(
        "delayed_arrival", desc, new_inst, base_capacity, horizon, new_cp, time_limit_sec
    )
