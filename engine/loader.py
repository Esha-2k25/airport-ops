"""
Loader and validator for ground-handling dataset CSV files.

Expected columns (FPE.csv header confirmed):
  idOperation, operationName, operationDuration, successors,
  resourceType, SP, requiredResourceUnits, consumption,
  idTurnaround, SIBT/TIBT, SOBT/TOBT, idStand

Times are in minutes. Successors are comma-separated IDs or blank.
"""

from __future__ import annotations
import csv
import os
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Set, Tuple


REQUIRED_COLUMNS = [
    "idOperation", "operationName", "operationDuration", "successors",
    "resourceType", "SP", "requiredResourceUnits", "consumption",
    "idTurnaround", "SIBT/TIBT", "SOBT/TOBT", "idStand",
]

PUSHBACK_NAME = "push-back"


@dataclass
class Task:
    id: int
    name: str
    duration: int            # minutes, positive
    successors: List[int]    # direct successor IDs
    predecessors: List[int]  # filled during validation
    resource_type: int       # 0-7
    sp: int                  # service provider 1-5
    required_units: int
    consumption: float
    turnaround_id: int
    release: int             # SIBT/TIBT (earliest start)
    target: int              # SOBT/TOBT (soft push-back target)
    stand_id: int
    is_pushback: bool = False


@dataclass
class Instance:
    tasks: Dict[int, Task]           # id -> Task
    turnaround_ids: List[int]
    pushback_ids: List[int]          # task IDs that are push-back ops
    # (provider, resource_type) -> [task_ids]
    resource_groups: Dict[Tuple[int, int], List[int]] = field(default_factory=dict)


# ── helpers ──────────────────────────────────────────────────────────────────

def _parse_successors(raw: str) -> List[int]:
    raw = raw.strip()
    if not raw:
        return []
    return [int(x.strip()) for x in raw.split(",") if x.strip()]


def find_csv(data_root: str, filename: str) -> str:
    """Recursively find filename under data_root; raise FileNotFoundError if absent."""
    for dirpath, _dirs, files in os.walk(data_root):
        if filename in files:
            return os.path.join(dirpath, filename)
    raise FileNotFoundError(f"{filename} not found under {data_root}")


# ── loader ───────────────────────────────────────────────────────────────────

def load_csv(path: str, explicit_header: Optional[List[str]] = None) -> List[dict]:
    """
    Load a CSV. If explicit_header is provided, treat the first row as data
    (for files reportedly lacking headers: PFE, PFU, PPE).
    """
    rows = []
    with open(path, newline="", encoding="utf-8") as f:
        if explicit_header:
            reader = csv.DictReader(f, fieldnames=explicit_header)
        else:
            reader = csv.DictReader(f)
        for row in reader:
            rows.append(dict(row))
    return rows


def parse_instance(rows: List[dict]) -> Instance:
    """Parse and validate rows into an Instance. Raises ValueError on bad data."""
    # --- column check ---
    if not rows:
        raise ValueError("Empty dataset")
    missing = [c for c in REQUIRED_COLUMNS if c not in rows[0]]
    if missing:
        raise ValueError(f"Missing columns: {missing}")

    tasks: Dict[int, Task] = {}
    seen_ids: Set[int] = set()

    for i, row in enumerate(rows):
        try:
            op_id = int(row["idOperation"])
        except ValueError:
            raise ValueError(f"Row {i}: non-integer idOperation={row['idOperation']!r}")

        if op_id in seen_ids:
            raise ValueError(f"Duplicate idOperation {op_id}")
        seen_ids.add(op_id)

        duration = int(row["operationDuration"])
        if duration <= 0:
            raise ValueError(f"Task {op_id}: non-positive duration {duration}")

        rt = int(row["resourceType"])
        sp = int(row["SP"])
        req_units = int(row["requiredResourceUnits"])
        consumption = float(row["consumption"])
        tid = int(row["idTurnaround"])
        release = int(row["SIBT/TIBT"])
        target = int(row["SOBT/TOBT"])
        stand = int(row["idStand"])
        name = row["operationName"].strip()

        # Basic sanity
        if rt < 0 or rt > 7:
            raise ValueError(f"Task {op_id}: unexpected resourceType {rt}")
        if sp < 1 or sp > 5:
            raise ValueError(f"Task {op_id}: SP {sp} out of 1-5")
        if req_units < 0:
            raise ValueError(f"Task {op_id}: negative requiredResourceUnits {req_units}")
        # Type 0 must have req_units == 0
        if rt == 0 and req_units != 0:
            raise ValueError(f"Task {op_id}: resourceType 0 but requiredResourceUnits={req_units}")

        succs = _parse_successors(row["successors"])

        task = Task(
            id=op_id, name=name, duration=duration,
            successors=succs, predecessors=[],
            resource_type=rt, sp=sp, required_units=req_units,
            consumption=consumption, turnaround_id=tid,
            release=release, target=target, stand_id=stand,
            is_pushback=(name.lower() == PUSHBACK_NAME),
        )
        tasks[op_id] = task

    # --- build predecessor lists ---
    for task in tasks.values():
        for s in task.successors:
            if s not in tasks:
                raise ValueError(f"Task {task.id}: successor {s} not in dataset")
            tasks[s].predecessors.append(task.id)

    # --- cross-turnaround link check ---
    for task in tasks.values():
        for s in task.successors:
            if tasks[s].turnaround_id != task.turnaround_id:
                raise ValueError(
                    f"Task {task.id} (TA {task.turnaround_id}) has cross-turnaround "
                    f"successor {s} (TA {tasks[s].turnaround_id})"
                )

    # --- acyclicity check via topological sort ---
    _check_acyclic(tasks)

    # --- unique push-back per turnaround ---
    pushback_ids: List[int] = []
    pb_per_ta: Dict[int, List[int]] = {}
    for task in tasks.values():
        if task.is_pushback:
            pushback_ids.append(task.id)
            pb_per_ta.setdefault(task.turnaround_id, []).append(task.id)
    for ta_id, pbs in pb_per_ta.items():
        if len(pbs) > 1:
            raise ValueError(f"Turnaround {ta_id} has multiple push-backs: {pbs}")

    # --- resource groups ---
    resource_groups: Dict[Tuple[int, int], List[int]] = {}
    for task in tasks.values():
        if task.resource_type > 0 and task.required_units > 0:
            key = (task.sp, task.resource_type)
            resource_groups.setdefault(key, []).append(task.id)

    turnaround_ids = sorted(set(t.turnaround_id for t in tasks.values()))

    return Instance(
        tasks=tasks,
        turnaround_ids=turnaround_ids,
        pushback_ids=sorted(pushback_ids),
        resource_groups=resource_groups,
    )


def _check_acyclic(tasks: Dict[int, Task]) -> None:
    """Topological sort to detect cycles (Kahn's algorithm)."""
    in_degree = {tid: 0 for tid in tasks}
    for task in tasks.values():
        for s in task.successors:
            in_degree[s] += 1

    queue = [tid for tid, deg in in_degree.items() if deg == 0]
    visited = 0
    while queue:
        node = queue.pop()
        visited += 1
        for s in tasks[node].successors:
            in_degree[s] -= 1
            if in_degree[s] == 0:
                queue.append(s)
    if visited != len(tasks):
        raise ValueError("Dependency graph contains a cycle")


# ── summary stats ─────────────────────────────────────────────────────────────

def instance_summary(inst: Instance) -> dict:
    n_tasks = len(inst.tasks)
    n_turnarounds = len(inst.turnaround_ids)
    n_edges = sum(len(t.successors) for t in inst.tasks.values())
    n_pushbacks = len(inst.pushback_ids)
    n_stands = len(set(t.stand_id for t in inst.tasks.values()))
    n_providers = len(set(t.sp for t in inst.tasks.values()))
    return {
        "tasks": n_tasks,
        "turnarounds": n_turnarounds,
        "edges": n_edges,
        "pushbacks": n_pushbacks,
        "stands": n_stands,
        "providers": n_providers,
    }
