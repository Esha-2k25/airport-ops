"""
Independent schedule checker.

Verifies:
1. All task IDs present exactly once
2. start >= release
3. finish == start + duration
4. For every predecessor p of task t: finish(p) <= start(t)
5. Cumulative resource demand <= capacity at every minute
6. Frozen intervals unchanged (if provided)

Returns a CheckResult with pass/fail and list of violations.
"""

from __future__ import annotations
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple

from .loader import Instance
from .greedy import Schedule, Interval


@dataclass
class CheckResult:
    passed: bool
    violations: List[str] = field(default_factory=list)

    def summary(self) -> str:
        if self.passed:
            return "PASSED — no violations detected"
        return f"FAILED — {len(self.violations)} violation(s):\n" + "\n".join(
            f"  [{i+1}] {v}" for i, v in enumerate(self.violations[:20])
        )


def check_schedule(
    inst: Instance,
    sched: Schedule,
    capacity: Dict[Tuple[int, int], int],
    frozen: Optional[Dict[int, Interval]] = None,
) -> CheckResult:
    tasks = inst.tasks
    intervals = sched.intervals
    violations: List[str] = []

    # 1. All tasks present exactly once
    expected = set(tasks.keys())
    actual = set(intervals.keys())
    missing = expected - actual
    extra = actual - expected
    if missing:
        violations.append(f"Missing tasks: {sorted(missing)[:10]}{'...' if len(missing) > 10 else ''}")
    if extra:
        violations.append(f"Extra task IDs in schedule: {sorted(extra)[:10]}")

    # 2 & 3. Release and duration
    for tid, iv in intervals.items():
        if tid not in tasks:
            continue
        task = tasks[tid]
        if iv.start < task.release:
            violations.append(f"Task {tid}: start={iv.start} < release={task.release}")
        if iv.finish != iv.start + task.duration:
            violations.append(
                f"Task {tid}: finish={iv.finish} != start({iv.start})+duration({task.duration})"
            )

    # 4. Precedence
    for tid, task in tasks.items():
        if tid not in intervals:
            continue
        for s in task.successors:
            if s not in intervals:
                continue
            pred_finish = intervals[tid].finish
            succ_start = intervals[s].start
            if pred_finish > succ_start:
                violations.append(
                    f"Precedence violated: task {tid} finish={pred_finish} > "
                    f"succ {s} start={succ_start}"
                )

    # 5. Cumulative capacity
    # Build usage per (sp, rt) per minute
    if intervals:
        max_finish = max(iv.finish for iv in intervals.values())
        usage: Dict[Tuple[int, int], Dict[int, int]] = {}
        for tid, iv in intervals.items():
            if tid not in tasks:
                continue
            task = tasks[tid]
            if task.resource_type == 0 or task.required_units == 0:
                continue
            key = (task.sp, task.resource_type)
            slot = usage.setdefault(key, {})
            for t in range(iv.start, iv.finish):
                slot[t] = slot.get(t, 0) + task.required_units

        for key, slot in usage.items():
            cap = capacity.get(key, 10_000)
            over = [(t, d) for t, d in slot.items() if d > cap]
            if over:
                over.sort()
                sp, rt = key
                violations.append(
                    f"Capacity exceeded SP{sp}/type{rt} (cap={cap}): "
                    f"{len(over)} minutes over, e.g. t={over[0][0]} demand={over[0][1]}"
                )

    # 6. Frozen intervals unchanged
    if frozen:
        for tid, frozen_iv in frozen.items():
            if tid in intervals:
                actual_iv = intervals[tid]
                if actual_iv.start != frozen_iv.start or actual_iv.finish != frozen_iv.finish:
                    violations.append(
                        f"Frozen task {tid} moved: was [{frozen_iv.start},{frozen_iv.finish}), "
                        f"got [{actual_iv.start},{actual_iv.finish})"
                    )

    return CheckResult(passed=len(violations) == 0, violations=violations)


def kpis_from_checked(inst: Instance, sched: Schedule, cp_starts: Dict[int, int]) -> dict:
    """
    Compute KPIs from checker-verified schedule (not from solver claims).
    Returns per-pushback and aggregate metrics.
    """
    tasks = inst.tasks
    intervals = sched.intervals

    orig_tardiness = 0   # sum max(0, P - T)
    lb_tardiness = 0     # sum max(0, E - T)   (critical path lower bound)
    extra_sched = 0      # sum (P - E)
    excess_tard = 0      # sum max(0, P-T) - max(0, E-T)
    num_late = 0
    num_lb_late = 0

    per_pb = []
    for pb_id in inst.pushback_ids:
        pb = tasks[pb_id]
        P = intervals[pb_id].start
        E = cp_starts[pb_id]
        T = pb.target
        orig_t = max(0, P - T)
        lb_t = max(0, E - T)
        ex_sched = P - E        # may be negative if greedy starts earlier? No: E<=P always
        excess_t = orig_t - lb_t
        orig_tardiness += orig_t
        lb_tardiness += lb_t
        extra_sched += ex_sched
        excess_tard += excess_t
        if orig_t > 0:
            num_late += 1
        if lb_t > 0:
            num_lb_late += 1
        per_pb.append({
            "ta_id": pb.turnaround_id,
            "pb_task_id": pb_id,
            "P": P, "E": E, "T": T,
            "orig_tardiness": orig_t,
            "lb_tardiness": lb_t,
            "extra_sched_time": ex_sched,
            "excess_tardiness": excess_t,
        })

    return {
        "total_orig_tardiness": orig_tardiness,
        "total_lb_tardiness": lb_tardiness,
        "total_extra_sched_time": extra_sched,
        "total_excess_tardiness": excess_tard,
        "num_late": num_late,
        "num_lb_late": num_lb_late,
        "per_pushback": per_pb,
    }
