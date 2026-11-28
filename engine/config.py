"""
Resource capacity configuration for AirportOps engine.

Resource types 1-7: baggage(1), cleaning(2), catering(3), fuel(4),
                    water(5), toilet(6), push-back(7)
Type 0: no equipment demand — no capacity constraint.

Providers: 1-5 (5 SPs as per dataset).

Default capacity: per provider, types 1..7: [3, 2, 2, 2, 1, 1, 2]
Tight:  max(1, default - 1)
Loose:  default + 1
"""

from __future__ import annotations
from typing import Any, Dict, Iterable, Optional, Tuple

# (provider, resource_type) -> capacity
# provider: 1-5, resource_type: 1-7

_DEFAULT_POOL = [3, 2, 2, 2, 1, 1, 2]  # for types 1..7

PROVIDER_IDS = [1, 2, 3, 4, 5]
RESOURCE_TYPES = list(range(1, 8))  # 1..7


def _build_pool(deltas: Dict[int, int]) -> Dict[Tuple[int, int], int]:
    """Build capacity dict with optional per-type delta from default."""
    caps = {}
    for sp in PROVIDER_IDS:
        for i, rt in enumerate(RESOURCE_TYPES):
            d = deltas.get(rt, 0)
            caps[(sp, rt)] = max(1, _DEFAULT_POOL[i] + d)
    return caps


def _build_pool_explicit(overrides: Dict[Tuple[int, int], int]) -> Dict[Tuple[int, int], int]:
    """Build default pool then apply (provider, rt) overrides."""
    caps = _build_pool({})
    for key, val in overrides.items():
        caps[key] = max(1, val)
    return caps


CAPACITY_PROFILES: Dict[str, Dict[Tuple[int, int], int]] = {
    "default": _build_pool({}),
    "tight":   _build_pool({rt: -1 for rt in RESOURCE_TYPES}),
    "loose":   _build_pool({rt: +1 for rt in RESOURCE_TYPES}),
    # Illustrative shortage: provider 2, type 4 (fuel) reduced from default 2 -> 1
    "shortage": _build_pool_explicit({(2, 4): 1}),
}


def build_capacity_from_overrides(
    base_profile: str = "default",
    overrides: Optional[Dict[Tuple[int, int], int]] = None,
) -> Dict[Tuple[int, int], int]:
    """Build a capacity mapping from a named profile and explicit (sp, rt) overrides."""
    if base_profile not in CAPACITY_PROFILES:
        raise ValueError(f"Unknown capacity profile: {base_profile!r}")
    caps = dict(CAPACITY_PROFILES[base_profile])
    if overrides:
        for key, val in overrides.items():
            if not (isinstance(key, tuple) and len(key) == 2):
                raise ValueError(f"Invalid capacity key {key!r}; expected (sp, resource_type)")
            sp, rt = key
            if sp not in PROVIDER_IDS or rt not in RESOURCE_TYPES:
                raise ValueError(f"Invalid provider/resource_type key {(sp, rt)!r}")
            if isinstance(val, bool) or not isinstance(val, int) or val < 0:
                raise ValueError(f"Invalid capacity value {val!r} for {(sp, rt)}; must be integer >= 0")
            caps[(sp, rt)] = val
    return caps


def validate_capacity(inst: Any, capacity: Any) -> None:
    """
    Validate that capacity is a complete, well-typed mapping for all active
    resource pools in `inst`. Raises ValueError on missing or invalid entries.
    """
    if not isinstance(capacity, dict):
        raise ValueError(f"Capacity configuration must be a dict, got {type(capacity).__name__}")

    for key, val in capacity.items():
        if not (isinstance(key, tuple) and len(key) == 2):
            raise ValueError(f"Invalid capacity key {key!r}; expected (provider, resource_type)")
        sp, rt = key
        if isinstance(sp, bool) or not isinstance(sp, int) or isinstance(rt, bool) or not isinstance(rt, int):
            raise ValueError(f"Invalid capacity key types in {key!r}; expected (int, int)")
        if sp < 1 or rt < 1 or rt > 7:
            raise ValueError(f"Invalid capacity key {key!r}; provider must be >= 1 and resource_type in 1..7")
        if isinstance(val, bool) or not isinstance(val, int) or val < 0:
            raise ValueError(f"Invalid capacity {val!r} for SP{sp}/type{rt}; must be integer >= 0")

    required_keys: Iterable[Tuple[int, int]] = getattr(inst, "resource_groups", {}).keys()
    missing = [key for key in sorted(required_keys) if key not in capacity]
    if missing:
        formatted = ", ".join(f"(SP{sp}, type{rt})" for sp, rt in missing[:10])
        raise ValueError(f"Missing resource capacity configuration for active pool(s): {formatted}")


def compute_default_horizon(inst: Any) -> int:
    """Compute a generous integer-minute horizon for scheduling `inst`."""
    max_target = max(t.target for t in inst.tasks.values())
    max_release = max(t.release for t in inst.tasks.values())
    max_dur = max(t.duration for t in inst.tasks.values())
    return max(max_target, max_release) + max_dur * 10 + 200


def get_capacity(profile: str, provider: int, resource_type: int) -> int:
    """Return capacity for a given profile/provider/type. Type 0 -> unlimited."""
    if profile not in CAPACITY_PROFILES:
        raise ValueError(f"Unknown capacity profile: {profile!r}")
    if resource_type == 0:
        return 10_000  # effectively unlimited
    key = (provider, resource_type)
    if key not in CAPACITY_PROFILES[profile]:
        raise ValueError(f"Missing capacity entry for {key}")
    return CAPACITY_PROFILES[profile][key]


def describe_profile(profile: str) -> str:
    if profile not in CAPACITY_PROFILES:
        raise ValueError(f"Unknown capacity profile: {profile!r}")
    caps = CAPACITY_PROFILES[profile]
    lines = []
    for sp in PROVIDER_IDS:
        vals = [str(caps[(sp, rt)]) for rt in RESOURCE_TYPES]
        lines.append(f"  SP{sp}: types 1-7 = [{', '.join(vals)}]")
    return "\n".join(lines)
