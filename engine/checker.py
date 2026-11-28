"""
Independent schedule checker and KPI calculator.

Verifies:
1. Schedule is marked feasible and non-empty
2. All task IDs present exactly once
3. start >= release
4. finish == start + duration
5. finish <= horizon (when horizon is provided)
6. For every predecessor p of task t: finish(p) <= start(t)
7. Cumulative resource demand <= capacity at every minute (missing capacity rejected)
8. Frozen intervals unchanged (if provided)

Returns a CheckResult with pass/fail and list of violations.
"""

from __future__ import annotations
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple

from .config import validate_capacity
from .loader import Instance
from .greedy import Schedule, Interval


@dataclass
class CheckResult:
    passed: bool
    violations: List[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        return {
            "passed": self.passed,
            "violation_count": len(self.violations),
            "violations": list(self.violations),
        }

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
    horizon: Optional[int] = None,
) -> CheckResult:
    validate_capacity(inst, capacity)

    tasks = inst.tasks
    intervals = sched.intervals
    violations: List[str] = []

    if not sched.feasible:
        violations.append(
            f"Schedule is not feasible (status={sched.solver_status}): {sched.error or 'no detail'}"
        )

    # 1. All tasks present exactly once
    expected = set(tasks.keys())
    actual = set(intervals.keys())
    missing = expected - actual
    extra = actual - expected
    if missing:
        violations.append(f"Missing tasks: {sorted(missing)[:10]}{'...' if len(missing) > 10 else ''}")
    if extra:
        violations.append(f"Extra task IDs in schedule: {sorted(extra)[:10]}")

    # 2 & 3. Release, duration, horizon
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
        if horizon is not None and iv.finish > horizon:
            violations.append(f"Task {tid}: finish={iv.finish} > horizon={horizon}")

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
    if intervals:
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
            cap = capacity[key]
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


def kpis_from_checked(
    inst: Instance,
    sched: Schedule,
    cp_starts: Dict[int, int],
    target_buffer: int = 0,
) -> dict:
    """
    Compute KPIs from checker-verified schedule (not from solver claims).
    Preserves original target tardiness; also reports adjusted target KPIs
    if target_buffer != 0 (or zero buffer baseline).
    """
    if not sched.feasible or len(sched.intervals) != len(inst.tasks):
        raise ValueError(f"Cannot compute KPIs for incomplete/infeasible schedule ({sched.solver_status})")

    tasks = inst.tasks
    intervals = sched.intervals

    orig_tardiness = 0
    lb_tardiness = 0
    extra_sched = 0
    excess_tard = 0
    adj_tardiness = 0
    num_late = 0
    num_lb_late = 0
    num_adj_late = 0

    per_pb = []
    for pb_id in inst.pushback_ids:
        pb = tasks[pb_id]
        P = intervals[pb_id].start
        E = cp_starts[pb_id]
        T = pb.target
        T_adj = T + target_buffer

        orig_t = max(0, P - T)
        lb_t = max(0, E - T)
        ex_sched = P - E
        excess_t = orig_t - lb_t
        adj_t = max(0, P - T_adj)

        orig_tardiness += orig_t
        lb_tardiness += lb_t
        extra_sched += ex_sched
        excess_tard += excess_t
        adj_tardiness += adj_t

        if orig_t > 0:
            num_late += 1
        if lb_t > 0:
            num_lb_late += 1
        if adj_t > 0:
            num_adj_late += 1

        per_pb.append({
            "ta_id": pb.turnaround_id,
            "pb_task_id": pb_id,
            "stand_id": pb.stand_id,
            "release": pb.release,
            "P": P,
            "E": E,
            "T": T,
            "adjusted_target": T_adj,
            "orig_tardiness": orig_t,
            "adjusted_tardiness": adj_t,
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
        "target_buffer": target_buffer,
        "total_adjusted_tardiness": adj_tardiness,
        "num_adjusted_late": num_adj_late,
        "per_pushback": per_pb,
    }


def serialize_task_intervals(inst: Instance, sched: Schedule) -> List[dict]:
    """Serialize task intervals with full task metadata for backend persistence/API."""
    rows = []
    for tid in sorted(inst.tasks.keys()):
        task = inst.tasks[tid]
        iv = sched.intervals.get(tid)
        if iv is None:
            continue
        rows.append({
            "task_id": tid,
            "turnaround_id": task.turnaround_id,
            "stand_id": task.stand_id,
            "name": task.name,
            "sp": task.sp,
            "resource_type": task.resource_type,
            "required_units": task.required_units,
            "release": task.release,
            "target": task.target,
            "duration": task.duration,
            "start": iv.start,
            "finish": iv.finish,
            "is_pushback": task.is_pushback,
        })
    return rows
