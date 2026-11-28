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
from typing import Dict, Tuple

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
    # Illustrative shortage: provider 2, type 4 (fuel) reduced from default 2 → 1
    "shortage": _build_pool_explicit({(2, 4): 1}),
}


def get_capacity(profile: str, provider: int, resource_type: int) -> int:
    """Return capacity for a given profile/provider/type. Type 0 → unlimited."""
    if resource_type == 0:
        return 10_000  # effectively unlimited
    return CAPACITY_PROFILES[profile][(provider, resource_type)]


def describe_profile(profile: str) -> str:
    caps = CAPACITY_PROFILES[profile]
    lines = []
    for sp in PROVIDER_IDS:
        vals = [str(caps[(sp, rt)]) for rt in RESOURCE_TYPES]
        lines.append(f"  SP{sp}: types 1-7 = [{', '.join(vals)}]")
    return "\n".join(lines)
