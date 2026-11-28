"""
Critical-path earliest-start computation (ignoring resource contention).

E(task) = max(release(task), max over predecessors p: E(p) + duration(p))

Returns:
  cp_starts: dict[task_id -> earliest_start_ignoring_resources]
  pushback_metrics: list of dicts per turnaround with push-back task
"""

from __future__ import annotations
from typing import Dict, List
from .loader import Instance, Task


def compute_critical_path(inst: Instance) -> Dict[int, int]:
    """
    Topological-order DAG traversal to compute critical-path earliest start
    for every task, ignoring resource contention.
    Returns {task_id: cp_earliest_start}.
    """
    tasks = inst.tasks
    # Kahn's topo sort
    from collections import deque
    in_deg = {tid: len(t.predecessors) for tid, t in tasks.items()}
    queue: deque = deque(tid for tid, d in in_deg.items() if d == 0)
    cp: Dict[int, int] = {}

    while queue:
        tid = queue.popleft()
        task = tasks[tid]
        # earliest start = max(release, max pred finish)
        est = task.release
        for p in task.predecessors:
            est = max(est, cp[p] + tasks[p].duration)
        cp[tid] = est
        for s in task.successors:
            in_deg[s] -= 1
            if in_deg[s] == 0:
                queue.append(s)

    return cp


def pushback_cp_metrics(inst: Instance, cp: Dict[int, int]) -> List[dict]:
    """
    For each turnaround with a push-back, compute:
      ta_id, pb_task_id, cp_start (E), target (T),
      nominal_lb_tardiness = max(0, E - T)
    """
    tasks = inst.tasks
    results = []
    for pb_id in inst.pushback_ids:
        pb = tasks[pb_id]
        E = cp[pb_id]
        T = pb.target
        results.append({
            "ta_id": pb.turnaround_id,
            "pb_task_id": pb_id,
            "cp_start": E,
            "target": T,
            "nominal_lb_tardiness": max(0, E - T),
        })
    return results


def critical_path_summary(metrics: List[dict]) -> dict:
    """Aggregate CP metrics."""
    unreachable = sum(1 for m in metrics if m["nominal_lb_tardiness"] > 0)
    total_lb_tardiness = sum(m["nominal_lb_tardiness"] for m in metrics)
    return {
        "total_turnarounds_with_pushback": len(metrics),
        "unreachable_targets": unreachable,
        "sum_lb_tardiness_min": total_lb_tardiness,
    }
