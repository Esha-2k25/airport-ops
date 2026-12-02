"""
Disruption recovery module.

Pre-start replanning scenarios (baseline FPE instance):
  1. Fuel shortage: provider 2, type 4 capacity reduced by 1
  2. Longer task: specific task duration extended
  3. Delayed arrival: turnaround SIBT shifted forward

Compares greedy vs CP-SAT on identical disrupted inputs using independent validation.
Mid-run frozen-task recovery: marked pending (left for a later dedicated task).
"""

from __future__ import annotations
from copy import deepcopy
from dataclasses import dataclass
from typing import Dict, Optional, Tuple

from .config import validate_capacity
from .cpsat_solver import SolveOutcome, solve_schedule
from .critical_path import compute_critical_path
from .greedy import Schedule
from .loader import Instance


@dataclass
class DisruptionResult:
    scenario: str
    description: str
    greedy_sched: Optional[Schedule]
    cpsat_sched: Optional[Schedule]
    greedy_check_passed: bool
    cpsat_check_passed: bool
    greedy_tardiness: Optional[int]
    cpsat_tardiness: Optional[int]
    greedy_num_late: Optional[int]
    cpsat_num_late: Optional[int]
    greedy_time_s: float
    cpsat_time_s: float
    greedy_kpis: Optional[dict]
    cpsat_kpis: Optional[dict]
    outcome: Optional[SolveOutcome] = None


def _copy_instance_with_changes(
    inst: Instance,
    new_durations: Optional[Dict[int, int]] = None,
    release_shifts: Optional[Dict[int, int]] = None,
) -> Instance:
    """
    Return a modified deep copy of Instance with changed task durations/releases.
    Does NOT modify source records.
    """
    new_inst = deepcopy(inst)
    if new_durations:
        for tid, dur in new_durations.items():
            if tid in new_inst.tasks:
                new_inst.tasks[tid].duration = max(1, int(dur))
    if release_shifts:
        for tid, shift in release_shifts.items():
            if tid in new_inst.tasks:
                new_inst.tasks[tid].release = max(0, new_inst.tasks[tid].release + int(shift))
    return new_inst


# Keep alias for internal callers
_copy_instance_with_capacity_change = _copy_instance_with_changes


def run_disruption_scenario(
    scenario_name: str,
    description: str,
    inst: Instance,
    capacity: Dict[Tuple[int, int], int],
    horizon: int,
    cp_starts: Optional[Dict[int, int]] = None,
    time_limit_sec: float = 15.0,
    profile_name: str = "default",
    target_buffer: int = 0,
) -> DisruptionResult:
    """Run greedy and CP-SAT on the disrupted instance with independent validation."""
    validate_capacity(inst, capacity)
    if cp_starts is None:
        cp_starts = compute_critical_path(inst)

    outcome = solve_schedule(
        inst=inst,
        capacity=capacity,
        horizon=horizon,
        cp_starts=cp_starts,
        time_limit_sec=time_limit_sec,
        profile_name=profile_name,
        target_buffer=target_buffer,
        run_cpsat=True,
    )

    g_cand = outcome.candidates["greedy"]
    c_cand = outcome.candidates["cpsat"]

    # Re-attach candidate Schedule objects if needed by callers (or selected_schedule)
    # Note: SolveOutcome holds full validation and KPIs for both candidates
    g_kpis = None
    c_kpis = None
    if outcome.selected_algorithm == "greedy" and outcome.selected_schedule is not None:
        g_sched = outcome.selected_schedule
        g_kpis = outcome.kpis
        c_sched = None
    elif outcome.selected_algorithm == "cpsat" and outcome.selected_schedule is not None:
        c_sched = outcome.selected_schedule
        c_kpis = outcome.kpis
        g_sched = None
    else:
        g_sched = None
        c_sched = None

    return DisruptionResult(
        scenario=scenario_name,
        description=description,
        greedy_sched=g_sched,
        cpsat_sched=c_sched,
        greedy_check_passed=bool(g_cand["validation"]["passed"]),
        cpsat_check_passed=bool(c_cand["validation"]["passed"]) if c_cand else False,
        greedy_tardiness=g_cand["total_tardiness"],
        cpsat_tardiness=c_cand["total_tardiness"] if c_cand else None,
        greedy_num_late=g_cand["num_late"],
        cpsat_num_late=c_cand["num_late"] if c_cand else None,
        greedy_time_s=float(g_cand["runtime_s"]),
        cpsat_time_s=float(c_cand["runtime_s"]) if c_cand else 0.0,
        greedy_kpis=g_kpis,
        cpsat_kpis=c_kpis,
        outcome=outcome,
    )


def scenario_fuel_shortage(
    inst: Instance,
    base_capacity: Dict[Tuple[int, int], int],
    horizon: int,
    cp_starts: Optional[Dict[int, int]] = None,
    time_limit_sec: float = 15.0,
    provider: int = 2,
    new_capacity: Optional[int] = None,
    target_buffer: int = 0,
    resource_type: int = 4,
) -> DisruptionResult:
    """
    Provider equipment capacity reduced (default: provider 2 fuel type 4 reduced by 1, min 1 unless explicit).
    """
    validate_capacity(inst, base_capacity)
    cap = deepcopy(base_capacity)
    key = (provider, resource_type)
    if new_capacity is not None:
        if new_capacity < 0:
            raise ValueError(f"Equipment capacity cannot be negative: {new_capacity}")
        cap[key] = new_capacity
    else:
        cap[key] = max(1, cap.get(key, 2) - 1)
    desc = f"Equipment shortage: SP{provider}/type{resource_type} cap set to {cap[key]}"
    return run_disruption_scenario(
        "fuel_shortage", desc, inst, cap, horizon, cp_starts, time_limit_sec, target_buffer=target_buffer
    )


def scenario_longer_task(
    inst: Instance,
    base_capacity: Dict[Tuple[int, int], int],
    horizon: int,
    cp_starts: Optional[Dict[int, int]] = None,
    task_id: int = 5,
    extra_duration: int = 10,
    time_limit_sec: float = 15.0,
    target_buffer: int = 0,
) -> DisruptionResult:
    """Specific task has duration extended by extra_duration minutes."""
    if task_id not in inst.tasks:
        raise ValueError(f"Task {task_id} not found in instance")
    orig_dur = inst.tasks[task_id].duration
    new_dur = orig_dur + extra_duration
    if new_dur <= 0:
        raise ValueError(f"Resulting task duration must be positive, got {new_dur}")
    new_inst = _copy_instance_with_changes(inst, new_durations={task_id: new_dur})
    new_cp = compute_critical_path(new_inst)
    desc = f"Longer task: task {task_id} duration {orig_dur}->{new_dur} min"
    return run_disruption_scenario(
        "longer_task", desc, new_inst, base_capacity, horizon, new_cp, time_limit_sec, target_buffer=target_buffer
    )


def scenario_delayed_arrival(
    inst: Instance,
    base_capacity: Dict[Tuple[int, int], int],
    horizon: int,
    cp_starts: Optional[Dict[int, int]] = None,
    turnaround_id: int = 65,
    delay_minutes: int = 20,
    time_limit_sec: float = 15.0,
    target_buffer: int = 0,
) -> DisruptionResult:
    """All tasks of a turnaround have their release shifted forward by delay_minutes."""
    tasks_in_ta = [tid for tid, t in inst.tasks.items() if t.turnaround_id == turnaround_id]
    if not tasks_in_ta:
        raise ValueError(f"Turnaround {turnaround_id} not found in instance")
    shifts = {tid: delay_minutes for tid in tasks_in_ta}
    new_inst = _copy_instance_with_changes(inst, release_shifts=shifts)
    new_cp = compute_critical_path(new_inst)
    desc = f"Delayed arrival: turnaround {turnaround_id} releases shifted +{delay_minutes} min"
    return run_disruption_scenario(
        "delayed_arrival", desc, new_inst, base_capacity, horizon, new_cp, time_limit_sec, target_buffer=target_buffer
    )
