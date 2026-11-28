"""
Deterministic greedy scheduler for airport ground operations.

Priority (ascending): (precedence_ready_time, target, task_id)
 - precedence_ready_time = max(release, max pred finish)
 - target = SOBT/TOBT (soft)
 - task_id = tiebreak

Resource model: cumulative per-interval demand check.
Uses capacity profile dict: (provider, resource_type) -> int.
Rejects missing or invalid resource capacity configurations.
Handles zero capacity, insufficient capacity, and exhausted horizons explicitly.
"""

from __future__ import annotations
import heapq
import time
from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple

from .config import validate_capacity
from .loader import Instance, Task


@dataclass
class Interval:
    task_id: int
    start: int
    finish: int   # start + duration


@dataclass
class Schedule:
    intervals: Dict[int, Interval]       # task_id -> Interval
    method: str
    profile: str
    total_tardiness: int                 # sum of push-back tardiness
    num_late: int
    pushback_details: List[dict]         # per push-back metrics
    algorithm: str = "greedy"
    solver_status: str = "FEASIBLE"
    feasible: bool = True
    runtime_s: float = 0.0
    objective: Optional[int] = None
    bound: Optional[int] = None
    error: Optional[str] = None
    validation: Optional[dict] = None


def _capacity_feasible(
    task: Task,
    start: int,
    usage: Dict[Tuple[int, int], Dict[int, int]],  # (sp, rt) -> {minute -> demand}
    capacity: Dict[Tuple[int, int], int],
) -> bool:
    """Check whether placing task at `start` violates any capacity constraint."""
    if task.resource_type == 0 or task.required_units == 0:
        return True
    key = (task.sp, task.resource_type)
    if key not in capacity:
        raise ValueError(f"Missing capacity configuration for SP{task.sp}/type{task.resource_type}")
    cap = capacity[key]
    if cap < task.required_units:
        return False
    slot_usage = usage.get(key, {})
    for t in range(start, start + task.duration):
        if slot_usage.get(t, 0) + task.required_units > cap:
            return False
    return True


def _apply_task(
    task: Task,
    start: int,
    usage: Dict[Tuple[int, int], Dict[int, int]],
) -> None:
    """Record task demand into usage map."""
    if task.resource_type == 0 or task.required_units == 0:
        return
    key = (task.sp, task.resource_type)
    slot_usage = usage.setdefault(key, {})
    for t in range(start, start + task.duration):
        slot_usage[t] = slot_usage.get(t, 0) + task.required_units


def _infeasible_schedule(
    profile_name: str,
    status: str,
    error: str,
    runtime_s: float,
    algorithm: str = "greedy",
) -> Schedule:
    return Schedule(
        intervals={},
        method=f"{algorithm}({status})",
        profile=profile_name,
        total_tardiness=0,
        num_late=0,
        pushback_details=[],
        algorithm=algorithm,
        solver_status=status,
        feasible=False,
        runtime_s=runtime_s,
        objective=None,
        bound=None,
        error=error,
    )


def greedy_schedule(
    inst: Instance,
    capacity: Dict[Tuple[int, int], int],
    horizon: int,
    frozen: Optional[Dict[int, Interval]] = None,
    sim_time: int = 0,
    profile_name: str = "default",
) -> Schedule:
    """
    Deterministic greedy schedule.

    frozen: pre-fixed intervals (for disruption/mid-run recovery).
            Tasks in frozen are placed as-is; their resource usage is committed.
    sim_time: tasks with start < sim_time are fixed; new tasks start >= sim_time.
    """
    t0 = time.perf_counter()
    validate_capacity(inst, capacity)
    if isinstance(horizon, bool) or not isinstance(horizon, int) or horizon <= 0:
        raise ValueError(f"Invalid scheduling horizon: {horizon!r}")

    tasks = inst.tasks
    intervals: Dict[int, Interval] = {}
    usage: Dict[Tuple[int, int], Dict[int, int]] = {}

    # Pre-check zero or insufficient capacity for non-frozen tasks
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
                    runtime_s=time.perf_counter() - t0,
                )

    # Apply frozen intervals first
    if frozen:
        for tid, iv in frozen.items():
            if tid not in tasks:
                return _infeasible_schedule(
                    profile_name, "INFEASIBLE", f"Unknown frozen task {tid}", time.perf_counter() - t0
                )
            intervals[tid] = iv
            _apply_task(tasks[tid], iv.start, usage)

    def pred_ready(tid: int) -> int:
        task = tasks[tid]
        t = task.release
        for p in task.predecessors:
            if p not in intervals:
                raise RuntimeError(f"Predecessor {p} of task {tid} not yet scheduled")
            t = max(t, intervals[p].finish)
        return t

    in_deg = {tid: len(t.predecessors) for tid, t in tasks.items()}
    for tid in (frozen or {}):
        for s in tasks[tid].successors:
            in_deg[s] -= 1

    heap = []
    for tid, deg in in_deg.items():
        if deg == 0 and tid not in (frozen or {}):
            task = tasks[tid]
            heap.append((task.release, task.target, tid))
    heapq.heapify(heap)

    while heap:
        _, _, tid = heapq.heappop(heap)
        if tid in intervals:
            continue
        task = tasks[tid]

        earliest = max(pred_ready(tid), sim_time)
        max_start = horizon - task.duration
        if earliest > max_start:
            return _infeasible_schedule(
                profile_name=profile_name,
                status="HORIZON_EXHAUSTED",
                error=(
                    f"Horizon {horizon} exhausted before task {tid} could start "
                    f"(earliest={earliest}, duration={task.duration})"
                ),
                runtime_s=time.perf_counter() - t0,
            )

        start = earliest
        found = False
        while start <= max_start:
            if _capacity_feasible(task, start, usage, capacity):
                found = True
                break
            start += 1

        if not found:
            return _infeasible_schedule(
                profile_name=profile_name,
                status="HORIZON_EXHAUSTED",
                error=(
                    f"Horizon {horizon} exhausted searching slot for task {tid} "
                    f"(earliest={earliest}, duration={task.duration}, SP{task.sp}/type{task.resource_type})"
                ),
                runtime_s=time.perf_counter() - t0,
            )

        finish = start + task.duration
        intervals[tid] = Interval(task_id=tid, start=start, finish=finish)
        _apply_task(task, start, usage)

        for s in task.successors:
            in_deg[s] -= 1
            if in_deg[s] == 0 and s not in (frozen or {}):
                succ = tasks[s]
                ready = max(succ.release, intervals[tid].finish)
                heapq.heappush(heap, (ready, succ.target, s))

    if len(intervals) != len(tasks):
        return _infeasible_schedule(
            profile_name=profile_name,
            status="INFEASIBLE",
            error=f"Only {len(intervals)} of {len(tasks)} tasks scheduled",
            runtime_s=time.perf_counter() - t0,
        )

    pushback_details = []
    total_tard = 0
    num_late = 0
    for pb_id in inst.pushback_ids:
        pb = tasks[pb_id]
        iv = intervals[pb_id]
        tard = max(0, iv.start - pb.target)
        total_tard += tard
        if tard > 0:
            num_late += 1
        pushback_details.append({
            "ta_id": pb.turnaround_id,
            "pb_task_id": pb_id,
            "start": iv.start,
            "finish": iv.finish,
            "target": pb.target,
            "tardiness": tard,
        })

    return Schedule(
        intervals=intervals,
        method="greedy",
        profile=profile_name,
        total_tardiness=total_tard,
        num_late=num_late,
        pushback_details=pushback_details,
        algorithm="greedy",
        solver_status="FEASIBLE",
        feasible=True,
        runtime_s=time.perf_counter() - t0,
        objective=total_tard,
        bound=None,
        error=None,
    )
