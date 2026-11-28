"""
Serialization helpers between engine objects (Instance, capacity dicts)
and immutable PostgreSQL JSONB job input snapshots.
"""

from __future__ import annotations
from typing import Dict, List, Optional, Tuple

from engine.config import build_capacity_from_overrides, validate_capacity
from engine.loader import Instance, Task


def capacity_to_json(capacity: Dict[Tuple[int, int], int]) -> dict:
    """Convert {(sp, rt): cap} -> {'sp:rt': cap} for JSON storage."""
    return {f"{sp}:{rt}": cap for (sp, rt), cap in sorted(capacity.items())}


def capacity_from_json(raw: dict) -> Dict[Tuple[int, int], int]:
    """Convert {'sp:rt': cap} -> {(sp, rt): cap} and validate types."""
    out: Dict[Tuple[int, int], int] = {}
    for k, v in raw.items():
        if isinstance(k, str) and ":" in k:
            sp_s, rt_s = k.split(":", 1)
            sp, rt = int(sp_s), int(rt_s)
        elif isinstance(k, (tuple, list)) and len(k) == 2:
            sp, rt = int(k[0]), int(k[1])
        else:
            raise ValueError(f"Invalid serialized capacity key: {k!r}")
        if isinstance(v, bool) or not isinstance(v, int) or v < 0:
            raise ValueError(f"Invalid capacity value {v!r} for {(sp, rt)}")
        out[(sp, rt)] = v
    return out


def parse_overrides_payload(raw_overrides: Optional[dict]) -> Dict[Tuple[int, int], int]:
    """Parse API overrides like {'2:4': 1} or {'(2, 4)': 1} into {(sp, rt): cap}."""
    if not raw_overrides:
        return {}
    parsed: Dict[Tuple[int, int], int] = {}
    for k, v in raw_overrides.items():
        key_str = str(k).strip().strip("()")
        if ":" in key_str:
            parts = key_str.split(":", 1)
        elif "," in key_str:
            parts = key_str.split(",", 1)
        else:
            raise ValueError(f"Invalid override key {k!r}; expected 'sp:rt' e.g. '2:4'")
        sp, rt = int(parts[0].strip()), int(parts[1].strip())
        if isinstance(v, bool) or not isinstance(v, int) or v < 0:
            raise ValueError(f"Invalid capacity value {v!r} for override {k!r}; must be integer >= 0")
        parsed[(sp, rt)] = v
    return parsed


def instance_to_snapshot_tasks(inst: Instance) -> List[dict]:
    """Serialize validated Instance tasks into deterministic JSON-ready list."""
    out = []
    for tid in sorted(inst.tasks.keys()):
        t = inst.tasks[tid]
        out.append({
            "id": t.id,
            "name": t.name,
            "duration": t.duration,
            "successors": list(t.successors),
            "predecessors": list(t.predecessors),
            "resource_type": t.resource_type,
            "sp": t.sp,
            "required_units": t.required_units,
            "consumption": t.consumption,
            "turnaround_id": t.turnaround_id,
            "release": t.release,
            "target": t.target,
            "stand_id": t.stand_id,
            "is_pushback": t.is_pushback,
        })
    return out


def instance_from_snapshot_tasks(task_dicts: List[dict]) -> Instance:
    """Reconstruct an Instance from an immutable job input snapshot."""
    tasks: Dict[int, Task] = {}
    pushback_ids: List[int] = []
    resource_groups: Dict[Tuple[int, int], List[int]] = {}
    ta_set = set()

    for d in task_dicts:
        t = Task(
            id=int(d["id"]),
            name=str(d["name"]),
            duration=int(d["duration"]),
            successors=[int(x) for x in d["successors"]],
            predecessors=[int(x) for x in d["predecessors"]],
            resource_type=int(d["resource_type"]),
            sp=int(d["sp"]),
            required_units=int(d["required_units"]),
            consumption=float(d["consumption"]),
            turnaround_id=int(d["turnaround_id"]),
            release=int(d["release"]),
            target=int(d["target"]),
            stand_id=int(d["stand_id"]),
            is_pushback=bool(d["is_pushback"]),
        )
        tasks[t.id] = t
        ta_set.add(t.turnaround_id)
        if t.is_pushback:
            pushback_ids.append(t.id)
        if t.resource_type > 0 and t.required_units > 0:
            resource_groups.setdefault((t.sp, t.resource_type), []).append(t.id)

    return Instance(
        tasks=tasks,
        turnaround_ids=sorted(ta_set),
        pushback_ids=sorted(pushback_ids),
        resource_groups=resource_groups,
    )


def build_snapshot_capacity(inst: Instance, profile: str, overrides_raw: Optional[dict]) -> Dict[Tuple[int, int], int]:
    overrides = parse_overrides_payload(overrides_raw)
    cap = build_capacity_from_overrides(base_profile=profile, overrides=overrides)
    validate_capacity(inst, cap)
    return cap
