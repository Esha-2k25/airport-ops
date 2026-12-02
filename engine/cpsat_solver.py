"""
CP-SAT scheduler and unified solve/validation orchestrator for airport ground operations.

Objective: minimize sum of push-back start tardiness (soft target).
Constraints:
  - nonpreemptive integer-minute intervals
  - start >= release
  - finish = start + duration (exact) and finish <= horizon
  - successor start >= predecessor finish
  - cumulative resource demand <= capacity (per provider/type)

Uses validated greedy solution as a warm-start hint without mutating it.
Time limit: 15 seconds (configurable).
"""

from __future__ import annotations
import time
from copy import deepcopy
from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple

from .checker import CheckResult, check_schedule, kpis_from_checked, serialize_task_intervals
from .config import validate_capacity
from .critical_path import compute_critical_path
from .greedy import Interval, Schedule, _infeasible_schedule, greedy_schedule
from .loader import Instance


@dataclass
class SolveOutcome:
    """Structured scheduling result suitable for CLI and backend services."""
    success: bool
    profile: str
    selected_algorithm: Optional[str]
    fallback_used: bool
    solver_status: str
    runtime_s: float
    objective: Optional[int]
    bound: Optional[int]
    validation: dict
    kpis: Optional[dict]
    task_intervals: List[dict]
    selected_schedule: Optional[Schedule]
    candidates: dict
    error: Optional[str] = None

    def to_dict(self, include_intervals: bool = True) -> dict:
        return {
            "success": self.success,
            "profile": self.profile,
            "selected_algorithm": self.selected_algorithm,
            "fallback_used": self.fallback_used,
            "solver_status": self.solver_status,
            "runtime_s": round(self.runtime_s, 4),
            "objective": self.objective,
            "bound": self.bound,
            "validation": self.validation,
            "kpis": self.kpis,
            "task_intervals": self.task_intervals if include_intervals else [],
            "candidates": self.candidates,
            "error": self.error,
        }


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
    allow_fallback: bool = False,
) -> Schedule:
    """
    Run CP-SAT. Returns CP-SAT's own Schedule result (validated by check_schedule).
    Never mutates `greedy_hint`.
    If CP-SAT fails or produces an invalid solution:
      - When allow_fallback=False (default): returns an infeasible Schedule with CP-SAT's status.
      - When allow_fallback=True: returns a clean copy of a validated greedy schedule
        without mutating `greedy_hint`.
    """
    t_start = time.perf_counter()
    validate_capacity(inst, capacity)
    if isinstance(horizon, bool) or not isinstance(horizon, int) or horizon <= 0:
        raise ValueError(f"Invalid scheduling horizon: {horizon!r}")

    tasks = inst.tasks

    # Pre-check zero/insufficient capacity or impossible release+duration > horizon
    for tid, task in tasks.items():
        if frozen and tid in frozen:
            continue
        if task.resource_type > 0 and task.required_units > 0:
            cap = capacity[(task.sp, task.resource_type)]
            if cap < task.required_units:
                return _infeasible_schedule(
                    profile_name=profile_name,
                    status="INFEASIBLE",
                    error=(
                        f"Insufficient capacity for task {tid} (SP{task.sp}/type{task.resource_type}): "
                        f"requires {task.required_units}, capacity={cap}"
                    ),
                    runtime_s=time.perf_counter() - t_start,
                    algorithm="cpsat",
                )
        lo = max(task.release, sim_time)
        if lo + task.duration > horizon:
            return _infeasible_schedule(
                profile_name=profile_name,
                status="HORIZON_EXHAUSTED",
                error=(
                    f"Horizon {horizon} exhausted for task {tid} "
                    f"(earliest={lo}, duration={task.duration})"
                ),
                runtime_s=time.perf_counter() - t_start,
                algorithm="cpsat",
            )

    try:
        from ortools.sat.python import cp_model
    except ImportError:
        if allow_fallback:
            return _validated_fallback(inst, capacity, horizon, greedy_hint, "UNAVAILABLE", profile_name, frozen, sim_time)
        return _infeasible_schedule(
            profile_name, "UNAVAILABLE", "ortools is not installed", time.perf_counter() - t_start, algorithm="cpsat"
        )

    model = cp_model.CpModel()

    # --- decision variables ---
    start_vars: Dict[int, cp_model.IntVar] = {}
    end_vars: Dict[int, cp_model.IntVar] = {}
    intervals_vars: Dict[int, cp_model.IntervalVar] = {}

    for tid, task in tasks.items():
        if frozen and tid in frozen:
            s = frozen[tid].start
            e = frozen[tid].finish
            if s < task.release or e != s + task.duration or e > horizon:
                return _infeasible_schedule(
                    profile_name,
                    "INFEASIBLE",
                    f"Frozen task {tid} interval [{s}, {e}) violates bounds",
                    time.perf_counter() - t_start,
                    algorithm="cpsat",
                )
            sv = model.NewConstant(s)
            ev = model.NewConstant(e)
            iv = model.NewFixedSizeIntervalVar(sv, task.duration, f"iv_{tid}")
        else:
            lo = max(task.release, sim_time)
            max_s = horizon - task.duration
            sv = model.NewIntVar(lo, max_s, f"s_{tid}")
            ev = model.NewIntVar(lo + task.duration, horizon, f"e_{tid}")
            iv = model.NewIntervalVar(sv, task.duration, ev, f"iv_{tid}")
        start_vars[tid] = sv
        end_vars[tid] = ev
        intervals_vars[tid] = iv

    # --- precedence constraints ---
    for tid, task in tasks.items():
        for s in task.successors:
            model.Add(start_vars[s] >= end_vars[tid])

    # --- cumulative resource constraints ---
    rg: Dict[Tuple[int, int], List[int]] = {}
    for tid, task in tasks.items():
        if task.resource_type > 0 and task.required_units > 0:
            key = (task.sp, task.resource_type)
            rg.setdefault(key, []).append(tid)

    for (sp, rt), tids in rg.items():
        cap = capacity[(sp, rt)]
        demands = [tasks[tid].required_units for tid in tids]
        ivs = [intervals_vars[tid] for tid in tids]
        model.AddCumulative(ivs, demands, cap)

    # --- objective: minimize sum of push-back tardiness ---
    tard_vars = []
    for pb_id in inst.pushback_ids:
        pb = tasks[pb_id]
        tard = model.NewIntVar(0, horizon, f"tard_{pb_id}")
        model.Add(tard >= start_vars[pb_id] - pb.target)
        tard_vars.append(tard)

    model.Minimize(sum(tard_vars))

    # --- warm-start hint from validated greedy (never mutates greedy_hint) ---
    if greedy_hint and greedy_hint.feasible:
        hint_check = check_schedule(inst, greedy_hint, capacity, frozen=frozen, horizon=horizon)
        if hint_check.passed:
            for tid, iv in greedy_hint.intervals.items():
                if tid in start_vars and not (frozen and tid in frozen):
                    model.AddHint(start_vars[tid], iv.start)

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
        if allow_fallback:
            return _validated_fallback(inst, capacity, horizon, greedy_hint, status_str, profile_name, frozen, sim_time)
        return _infeasible_schedule(
            profile_name=profile_name,
            status=status_str,
            error=f"CP-SAT finished with status {status_str} (no valid solution)",
            runtime_s=wall_time,
            algorithm="cpsat",
        )

    # Extract solution
    result_intervals: Dict[int, Interval] = {}
    for tid, task in tasks.items():
        s = solver.Value(start_vars[tid])
        e = s + task.duration
        result_intervals[tid] = Interval(task_id=tid, start=s, finish=e)

    total_tard = 0
    num_late = 0
    pb_details = []
    for pb_id in inst.pushback_ids:
        pb = tasks[pb_id]
        s = result_intervals[pb_id].start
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

    cand = Schedule(
        intervals=result_intervals,
        method=f"cpsat({status_str},t={wall_time:.1f}s,obj={obj},bound={bound})",
        profile=profile_name,
        total_tardiness=total_tard,
        num_late=num_late,
        pushback_details=pb_details,
        algorithm="cpsat",
        solver_status=status_str,
        feasible=True,
        runtime_s=wall_time,
        objective=obj,
        bound=bound,
        error=None,
    )

    chk = check_schedule(inst, cand, capacity, frozen=frozen, horizon=horizon)
    cand.validation = chk.to_dict()
    if not chk.passed:
        if allow_fallback:
            return _validated_fallback(
                inst, capacity, horizon, greedy_hint, f"{status_str}_INVALID", profile_name, frozen, sim_time
            )
        return Schedule(
            intervals=result_intervals,
            method=f"cpsat(INVALID_SOLUTION,status={status_str})",
            profile=profile_name,
            total_tardiness=total_tard,
            num_late=num_late,
            pushback_details=pb_details,
            algorithm="cpsat",
            solver_status="INVALID_SOLUTION",
            feasible=False,
            runtime_s=wall_time,
            objective=obj,
            bound=bound,
            error=f"CP-SAT solution failed checker: {chk.violations[:3]}",
            validation=chk.to_dict(),
        )

    return cand


def _validated_fallback(
    inst: Instance,
    capacity: Dict[Tuple[int, int], int],
    horizon: int,
    greedy_hint: Optional[Schedule],
    cpsat_status: str,
    profile_name: str,
    frozen: Optional[Dict[int, Interval]],
    sim_time: int,
) -> Schedule:
    """Return a clean copy of a validated greedy schedule without mutating greedy_hint."""
    cand = deepcopy(greedy_hint) if greedy_hint is not None else greedy_schedule(
        inst, capacity, horizon, frozen=frozen, sim_time=sim_time, profile_name=profile_name
    )
    chk = check_schedule(inst, cand, capacity, frozen=frozen, horizon=horizon)
    cand.validation = chk.to_dict()
    if not cand.feasible or not chk.passed:
        return _infeasible_schedule(
            profile_name=profile_name,
            status=cand.solver_status if not cand.feasible else "INVALID_SOLUTION",
            error=f"CP-SAT failed ({cpsat_status}) and greedy fallback failed validation: {cand.error or chk.violations[:3]}",
            runtime_s=cand.runtime_s,
            algorithm="greedy",
        )
    # Preserve original greedy method metadata
    return cand


def _candidate_summary(
    inst: Instance,
    sched: Schedule,
    chk: CheckResult,
    cp_starts: Dict[int, int],
    target_buffer: int,
) -> Tuple[dict, Optional[dict]]:
    kpis = None
    if sched.feasible and chk.passed:
        kpis = kpis_from_checked(inst, sched, cp_starts, target_buffer=target_buffer)
    summary = {
        "algorithm": sched.algorithm,
        "method": sched.method,
        "solver_status": sched.solver_status,
        "feasible": sched.feasible,
        "runtime_s": round(sched.runtime_s, 4),
        "objective": sched.objective,
        "bound": sched.bound,
        "validation": chk.to_dict(),
        "total_tardiness": kpis["total_orig_tardiness"] if kpis else None,
        "num_late": kpis["num_late"] if kpis else None,
        "total_adjusted_tardiness": kpis["total_adjusted_tardiness"] if kpis else None,
        "kpis": kpis,
        "intervals": serialize_task_intervals(inst, sched) if (sched.feasible and chk.passed) else [],
        "error": sched.error,
    }
    return summary, kpis


def solve_schedule(
    inst: Instance,
    capacity: Dict[Tuple[int, int], int],
    horizon: int,
    cp_starts: Optional[Dict[int, int]] = None,
    time_limit_sec: float = 15.0,
    num_workers: int = 4,
    profile_name: str = "default",
    frozen: Optional[Dict[int, Interval]] = None,
    sim_time: int = 0,
    target_buffer: int = 0,
    run_cpsat: bool = True,
) -> SolveOutcome:
    """
    Run greedy and (optionally) CP-SAT, validate each candidate independently,
    preserve greedy metadata on fallback, and return a structured SolveOutcome.
    """
    validate_capacity(inst, capacity)
    if cp_starts is None:
        cp_starts = compute_critical_path(inst)

    # 1. Greedy candidate
    t_g0 = time.perf_counter()
    g_sched = greedy_schedule(
        inst, capacity, horizon, frozen=frozen, sim_time=sim_time, profile_name=profile_name
    )
    g_elapsed = time.perf_counter() - t_g0
    if g_sched.runtime_s <= 0:
        g_sched.runtime_s = g_elapsed
    g_check = check_schedule(inst, g_sched, capacity, frozen=frozen, horizon=horizon)
    g_sched.validation = g_check.to_dict()
    g_summary, g_kpis = _candidate_summary(inst, g_sched, g_check, cp_starts, target_buffer)
    g_valid = g_sched.feasible and g_check.passed

    # 2. CP-SAT candidate (optional)
    c_sched: Optional[Schedule] = None
    c_check: Optional[CheckResult] = None
    c_summary: Optional[dict] = None
    c_kpis: Optional[dict] = None
    c_valid = False

    if run_cpsat:
        t_c0 = time.perf_counter()
        c_sched = cpsat_schedule(
            inst, capacity, horizon,
            greedy_hint=g_sched if g_valid else None,
            time_limit_sec=time_limit_sec,
            num_workers=num_workers,
            profile_name=profile_name,
            frozen=frozen,
            sim_time=sim_time,
            allow_fallback=False,
        )
        c_elapsed = time.perf_counter() - t_c0
        if c_sched.runtime_s <= 0:
            c_sched.runtime_s = c_elapsed
        c_check = check_schedule(inst, c_sched, capacity, frozen=frozen, horizon=horizon)
        c_sched.validation = c_check.to_dict()
        c_summary, c_kpis = _candidate_summary(inst, c_sched, c_check, cp_starts, target_buffer)
        c_valid = c_sched.feasible and c_check.passed

    # 3. Independent selection (never return invalid schedule as success)
    candidates = {"greedy": g_summary, "cpsat": c_summary}
    total_runtime = g_sched.runtime_s + (c_sched.runtime_s if c_sched else 0.0)

    if c_valid and g_valid:
        assert c_kpis is not None and g_kpis is not None and c_sched is not None
        if c_kpis["total_orig_tardiness"] < g_kpis["total_orig_tardiness"]:
            return SolveOutcome(
                success=True,
                profile=profile_name,
                selected_algorithm="cpsat",
                fallback_used=False,
                solver_status=c_sched.solver_status,
                runtime_s=c_sched.runtime_s,
                objective=c_sched.objective,
                bound=c_sched.bound,
                validation=c_check.to_dict(),
                kpis=c_kpis,
                task_intervals=serialize_task_intervals(inst, c_sched),
                selected_schedule=c_sched,
                candidates=candidates,
                error=None,
            )
        # Tie or CP-SAT worse -> preserve original greedy schedule & metadata
        return SolveOutcome(
            success=True,
            profile=profile_name,
            selected_algorithm="greedy",
            fallback_used=False,
            solver_status=g_sched.solver_status,
            runtime_s=g_sched.runtime_s,
            objective=g_kpis["total_orig_tardiness"],
            bound=c_sched.bound if c_sched else None,
            validation=g_check.to_dict(),
            kpis=g_kpis,
            task_intervals=serialize_task_intervals(inst, g_sched),
            selected_schedule=g_sched,
            candidates=candidates,
            error=None,
        )

    if c_valid and not g_valid:
        assert c_sched is not None and c_kpis is not None and c_check is not None
        return SolveOutcome(
            success=True,
            profile=profile_name,
            selected_algorithm="cpsat",
            fallback_used=False,
            solver_status=c_sched.solver_status,
            runtime_s=c_sched.runtime_s,
            objective=c_sched.objective,
            bound=c_sched.bound,
            validation=c_check.to_dict(),
            kpis=c_kpis,
            task_intervals=serialize_task_intervals(inst, c_sched),
            selected_schedule=c_sched,
            candidates=candidates,
            error=None,
        )

    if g_valid:
        assert g_kpis is not None
        # Fallback to greedy when CP-SAT was requested but failed/invalid
        fallback_used = bool(run_cpsat)
        return SolveOutcome(
            success=True,
            profile=profile_name,
            selected_algorithm="greedy",
            fallback_used=fallback_used,
            solver_status=g_sched.solver_status,
            runtime_s=g_sched.runtime_s,
            objective=g_kpis["total_orig_tardiness"],
            bound=c_sched.bound if c_sched else None,
            validation=g_check.to_dict(),
            kpis=g_kpis,
            task_intervals=serialize_task_intervals(inst, g_sched),
            selected_schedule=g_sched,
            candidates=candidates,
            error=None,
        )

    # Neither candidate is valid -> explicit failure
    err_parts = [f"greedy={g_sched.solver_status}: {g_sched.error or g_check.violations[:2]}"]
    if c_sched is not None and c_check is not None:
        err_parts.append(f"cpsat={c_sched.solver_status}: {c_sched.error or c_check.violations[:2]}")
    combined_validation = c_check.to_dict() if c_check is not None else g_check.to_dict()
    return SolveOutcome(
        success=False,
        profile=profile_name,
        selected_algorithm=None,
        fallback_used=False,
        solver_status=c_sched.solver_status if c_sched else g_sched.solver_status,
        runtime_s=total_runtime,
        objective=None,
        bound=c_sched.bound if c_sched else None,
        validation=combined_validation,
        kpis=None,
        task_intervals=[],
        selected_schedule=None,
        candidates=candidates,
        error=" | ".join(err_parts),
    )
