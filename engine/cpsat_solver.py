"""
CP-SAT scheduler for airport ground operations.

Objective: minimize sum of push-back start tardiness (soft target).
Constraints:
  - nonpreemptive integer-minute intervals
  - start >= release
  - finish = start + duration (exact)
  - successor start >= predecessor finish
  - cumulative resource demand <= capacity (per provider/type)

Uses greedy solution as a warm-start hint.
Time limit: 15 seconds (configurable).
"""

from __future__ import annotations
import time
from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple

from .loader import Instance, Task
from .greedy import Schedule, Interval, greedy_schedule


def cpsat_schedule(
    inst: Instance,
    capacity: Dict[Tuple[int, int], int],
    horizon: int,
    greedy_hint: Optional[Schedule] = None,
    time_limit_sec: float = 15.0,
    num_workers: int = 4,
    profile_name: str = "default",
    frozen: Optional[Dict[int, Interval]] = None,
    sim_time: int = 0,
) -> Schedule:
    """
    Run CP-SAT. Returns the best schedule found within time_limit_sec.
    Falls back to greedy if no feasible solution found by solver.

    Solver status is embedded in the returned Schedule.method field.
    """
    try:
        from ortools.sat.python import cp_model
    except ImportError:
        return _fallback(greedy_hint, "cpsat_unavailable", profile_name)

    model = cp_model.CpModel()
    tasks = inst.tasks

    # --- decision variables ---
    start_vars: Dict[int, cp_model.IntVar] = {}
    end_vars: Dict[int, cp_model.IntVar] = {}
    intervals_vars: Dict[int, cp_model.IntervalVar] = {}

    for tid, task in tasks.items():
        if frozen and tid in frozen:
            # fixed interval
            s = frozen[tid].start
            e = frozen[tid].finish
            sv = model.NewConstant(s)
            ev = model.NewConstant(e)
            iv = model.NewFixedSizeIntervalVar(sv, task.duration, f"iv_{tid}")
        else:
            lo = max(task.release, sim_time)
            sv = model.NewIntVar(lo, horizon, f"s_{tid}")
            ev = model.NewIntVar(lo + task.duration, horizon + task.duration, f"e_{tid}")
            iv = model.NewIntervalVar(sv, task.duration, ev, f"iv_{tid}")
        start_vars[tid] = sv
        end_vars[tid] = ev
        intervals_vars[tid] = iv

    # --- precedence constraints ---
    for tid, task in tasks.items():
        for s in task.successors:
            model.Add(start_vars[s] >= end_vars[tid])

    # --- cumulative resource constraints ---
    # Group by (sp, resource_type)
    rg: Dict[Tuple[int, int], List[int]] = {}
    for tid, task in tasks.items():
        if task.resource_type > 0 and task.required_units > 0:
            key = (task.sp, task.resource_type)
            rg.setdefault(key, []).append(tid)

    for (sp, rt), tids in rg.items():
        cap = capacity.get((sp, rt), 10_000)
        demands = [tasks[tid].required_units for tid in tids]
        ivs = [intervals_vars[tid] for tid in tids]
        model.AddCumulative(ivs, demands, cap)

    # --- objective: minimize sum of push-back tardiness ---
    tard_vars = []
    for pb_id in inst.pushback_ids:
        pb = tasks[pb_id]
        # tardiness = max(0, start - target)
        tard = model.NewIntVar(0, horizon, f"tard_{pb_id}")
        # tard >= start - target
        model.Add(tard >= start_vars[pb_id] - pb.target)
        # tard >= 0 (implicit from domain)
        tard_vars.append(tard)

    model.Minimize(sum(tard_vars))

    # --- warm-start hint from greedy ---
    if greedy_hint:
        for tid, iv in greedy_hint.intervals.items():
            if tid in start_vars and not (frozen and tid in frozen):
                try:
                    model.AddHint(start_vars[tid], iv.start)
                except Exception:
                    pass

    # --- solve ---
    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = time_limit_sec
    solver.parameters.num_search_workers = num_workers
    solver.parameters.random_seed = 42
    solver.parameters.log_search_progress = False

    t0 = time.perf_counter()
    status_code = solver.Solve(model)
    wall_time = time.perf_counter() - t0

    status_map = {
        cp_model.OPTIMAL: "OPTIMAL",
        cp_model.FEASIBLE: "FEASIBLE",
        cp_model.INFEASIBLE: "INFEASIBLE",
        cp_model.UNKNOWN: "UNKNOWN",
        cp_model.MODEL_INVALID: "MODEL_INVALID",
    }
    status_str = status_map.get(status_code, f"CODE_{status_code}")

    if status_code not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        # No valid solution: fall back to greedy
        fallback = greedy_hint or greedy_schedule(
            inst, capacity, horizon, frozen=frozen, sim_time=sim_time, profile_name=profile_name
        )
        fallback.method = f"greedy_fallback(cpsat={status_str})"
        return fallback

    # Extract solution
    result_intervals: Dict[int, Interval] = {}
    for tid, task in tasks.items():
        s = solver.Value(start_vars[tid])
        e = s + task.duration
        result_intervals[tid] = Interval(task_id=tid, start=s, finish=e)

    # KPIs
    total_tard = 0
    num_late = 0
    pb_details = []
    for pb_id in inst.pushback_ids:
        pb = tasks[pb_id]
        s = solver.Value(start_vars[pb_id])
        tard = max(0, s - pb.target)
        total_tard += tard
        if tard > 0:
            num_late += 1
        pb_details.append({
            "ta_id": pb.turnaround_id,
            "pb_task_id": pb_id,
            "start": s,
            "finish": s + pb.duration,
            "target": pb.target,
            "tardiness": tard,
        })

    obj = int(solver.ObjectiveValue())
    bound = int(solver.BestObjectiveBound())

    return Schedule(
        intervals=result_intervals,
        method=f"cpsat({status_str},t={wall_time:.1f}s,obj={obj},bound={bound})",
        profile=profile_name,
        total_tardiness=total_tard,
        num_late=num_late,
        pushback_details=pb_details,
    )


def _fallback(hint: Optional[Schedule], reason: str, profile: str) -> Schedule:
    if hint:
        hint.method = f"greedy_fallback({reason})"
        return hint
    raise RuntimeError(f"No greedy hint available and cpsat failed: {reason}")
