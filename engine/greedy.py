"""
Deterministic greedy scheduler for airport ground operations.

Priority (ascending): (precedence_ready_time, target, task_id)
 - precedence_ready_time = max(release, max pred finish)
 - target = SOBT/TOBT (soft)
 - task_id = tiebreak

Resource model: cumulative per-interval demand check.
Uses capacity profile dict: (provider, resource_type) -> int.

Returns a Schedule dataclass.
"""

from __future__ import annotations
from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple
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
    cap = capacity.get(key, 10_000)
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
    tasks = inst.tasks
    intervals: Dict[int, Interval] = {}

    # (sp, rt) -> {minute -> cumulative demand}
    usage: Dict[Tuple[int, int], Dict[int, int]] = {}

    # Apply frozen intervals first
    if frozen:
        for tid, iv in frozen.items():
            intervals[tid] = iv
            _apply_task(tasks[tid], iv.start, usage)

    # Compute finish time of predecessors
    def pred_ready(tid: int) -> int:
        task = tasks[tid]
        t = task.release
        for p in task.predecessors:
            if p in intervals:
                t = max(t, intervals[p].finish)
            else:
                # predecessor not yet scheduled; shouldn't happen in topo order
                t = max(t, task.release)
        return t

    # Topological order (Kahn's)
    from collections import deque
    in_deg = {tid: len(t.predecessors) for tid, t in tasks.items()}
    # Adjust in_deg for frozen predecessors
    for tid in (frozen or {}):
        for s in tasks[tid].successors:
            in_deg[s] -= 1

    # priority queue: (ready_time, target, task_id)
    import heapq
    heap = []
    for tid, deg in in_deg.items():
        if deg == 0 and tid not in (frozen or {}):
            task = tasks[tid]
            heap.append((task.release, task.target, tid))
    heapq.heapify(heap)

    while heap:
        _, _, tid = heapq.heappop(heap)
        if tid in intervals:
            continue  # already placed (frozen)
        task = tasks[tid]

        # Earliest this task can start (precedence)
        earliest = pred_ready(tid)
        earliest = max(earliest, sim_time)

        # Find first feasible start
        start = earliest
        while start < horizon:
            if _capacity_feasible(task, start, usage, capacity):
                break
            start += 1
        else:
            # Place beyond horizon as infeasible marker (shouldn't happen with generous horizon)
            start = horizon

        finish = start + task.duration
        intervals[tid] = Interval(task_id=tid, start=start, finish=finish)
        _apply_task(task, start, usage)

        # Update successors
        for s in task.successors:
            in_deg[s] -= 1
            if in_deg[s] == 0 and s not in (frozen or {}):
                succ = tasks[s]
                ready = max(succ.release, intervals[tid].finish)
                heapq.heappush(heap, (ready, succ.target, s))

    # Compute KPIs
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
    )
