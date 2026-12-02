"""
Lightweight deterministic weather, departure-hold, and stand-capacity simulator.

Assumptions (explicitly labeled in outputs):
  - Simplified discrete-event model reusing real scenario task DAGs and capacities.
  - Stand pool has `usable_stands` primary stands + `overflow_stands` overflow parking.
  - Arrivals beyond current stand inventory wait in a simulated stand admission queue
    until a stand is vacated by push-back completion (`pushback.finish`).
  - Active departure hold `[hold_start, hold_start + hold_duration)` prevents any
    push-back from starting during that window (held aircraft remain occupying stands).
  - Adverse weather multiplier stretches servicing step durations (`round(d * mult)`).
"""

from __future__ import annotations
import math
from copy import deepcopy
from typing import Dict, List, Optional, Tuple

from .config import validate_capacity
from .greedy import greedy_schedule
from .loader import Instance, Task


WEATHER_PRESETS = {
    "normal": {
        "label": "Normal weather",
        "hold_start": 0,
        "hold_duration": 0,
        "service_multiplier": 1.0,
        "usable_stands": 65,
        "overflow_stands": 0,
        "extra_arrivals": 0,
    },
    "heavy_rain": {
        "label": "Heavy rainfall (25% slower servicing + 15m departure hold)",
        "hold_start": 60,
        "hold_duration": 15,
        "service_multiplier": 1.25,
        "usable_stands": 60,
        "overflow_stands": 5,
        "extra_arrivals": 0,
    },
    "dense_fog": {
        "label": "Dense fog (60m departure suspension, reduced stands)",
        "hold_start": 45,
        "hold_duration": 60,
        "service_multiplier": 1.15,
        "usable_stands": 52,
        "overflow_stands": 6,
        "extra_arrivals": 3,
    },
}


def _augment_instance(
    inst: Instance,
    service_multiplier: float,
    extra_arrivals: int,
) -> Tuple[Instance, List[int]]:
    """
    Copy instance, scale non-pushback service durations, and deterministically clone up to
    20 additional synthetic arrival turnarounds if requested. Returns (new_inst, synthetic_ta_ids).
    """
    sim_inst = deepcopy(inst)
    mult = max(0.8, min(2.5, float(service_multiplier)))
    if abs(mult - 1.0) > 1e-6:
        for t in sim_inst.tasks.values():
            if not t.is_pushback:
                t.duration = max(1, int(round(t.duration * mult)))

    synthetic_ta_ids: List[int] = []
    k_extra = max(0, min(20, int(extra_arrivals)))
    if k_extra > 0 and inst.turnaround_ids:
        max_op = max(sim_inst.tasks.keys()) + 1
        max_ta = max(sim_inst.turnaround_ids) + 1
        base_tas = sorted(inst.turnaround_ids)
        for idx in range(k_extra):
            src_ta = base_tas[idx % len(base_tas)]
            src_tasks = sorted(
                [t for t in inst.tasks.values() if t.turnaround_id == src_ta],
                key=lambda x: x.id,
            )
            new_ta = max_ta + idx
            synthetic_ta_ids.append(new_ta)
            id_map: Dict[int, int] = {}
            for src_t in src_tasks:
                id_map[src_t.id] = max_op
                max_op += 1
            release_shift = 20 + idx * 10
            for src_t in src_tasks:
                new_id = id_map[src_t.id]
                new_dur = src_t.duration if src_t.is_pushback else max(1, int(round(src_t.duration * mult)))
                new_succ = [id_map[s] for s in src_t.successors if s in id_map]
                new_pred = [id_map[p] for p in src_t.predecessors if p in id_map]
                nt = Task(
                    id=new_id,
                    name=src_t.name,
                    duration=new_dur,
                    successors=new_succ,
                    predecessors=new_pred,
                    resource_type=src_t.resource_type,
                    sp=src_t.sp,
                    required_units=src_t.required_units,
                    consumption=src_t.consumption,
                    turnaround_id=new_ta,
                    release=src_t.release + release_shift,
                    target=src_t.target + release_shift,
                    stand_id=src_t.stand_id,
                    is_pushback=src_t.is_pushback,
                )
                sim_inst.tasks[new_id] = nt
                if nt.resource_type > 0:
                    sim_inst.resource_groups.setdefault((nt.sp, nt.resource_type), []).append(new_id)
                if nt.is_pushback:
                    sim_inst.pushback_ids.append(new_id)
            sim_inst.turnaround_ids.append(new_ta)
    return sim_inst, synthetic_ta_ids


def run_weather_capacity_simulation(
    inst: Instance,
    capacity: Dict[Tuple[int, int], int],
    base_horizon: int,
    *,
    weather_type: str = "dense_fog",
    hold_start: int = 45,
    hold_duration: int = 60,
    service_multiplier: float = 1.15,
    usable_stands: int = 52,
    overflow_stands: int = 6,
    extra_arrivals: int = 3,
    target_buffer: int = 0,
) -> dict:
    """
    Simulate weather slowdowns, departure suspension, and finite stand + overflow inventory.
    Returns genuine calculated schedule KPIs, occupancy timeline, and per-aircraft stand outcomes.
    """
    validate_capacity(inst, capacity)
    total_stands = max(1, int(usable_stands) + max(0, int(overflow_stands)))
    hold_end = max(0, int(hold_start)) + max(0, int(hold_duration))

    # Build augmented tasks first, then enforce finite stand capacity via admission releases
    sim_inst, synthetic_tas = _augment_instance(inst, service_multiplier, extra_arrivals)
    sim_horizon = max(int(base_horizon) + int(hold_duration) + 240, 960)

    # First-pass resource-constrained greedy schedule to obtain baseline service timing
    sched = greedy_schedule(sim_inst, capacity, sim_horizon, profile_name="weather_sim")
    if not sched.feasible:
        return {
            "success": False,
            "error": sched.error or "Weather schedule infeasible within horizon",
            "weather_type": weather_type,
        }

    # Deterministic stand allocation & departure hold simulation in arrival order
    ta_tasks: Dict[int, List[Task]] = {}
    for t in sim_inst.tasks.values():
        ta_tasks.setdefault(t.turnaround_id, []).append(t)

    ordered_tas = sorted(
        ta_tasks.keys(),
        key=lambda tid: (min(x.release for x in ta_tasks[tid]), tid),
    )

    stand_free_at: List[int] = [0] * total_stands
    stand_outcomes: List[dict] = []
    held_departures = 0
    queued_count = 0
    intervals_out: List[dict] = []

    for tid in ordered_tas:
        tlist = ta_tasks[tid]
        arr_release = min(x.release for x in tlist)
        pb = next((x for x in tlist if x.is_pushback), None)
        earliest_free_idx = min(range(total_stands), key=lambda i: stand_free_at[i])
        free_t = stand_free_at[earliest_free_idx]
        admission = max(arr_release, free_t)
        stand_wait = admission - arr_release
        if stand_wait > 0:
            queued_count += 1

        shift = admission - arr_release
        # Check pushback start against departure hold window [hold_start, hold_end)
        pb_sched_start = (sched.intervals[pb.id].start if pb else arr_release) + shift
        if hold_duration > 0 and int(hold_start) <= pb_sched_start < hold_end:
            held_departures += 1
            pb_actual_start = hold_end
        else:
            pb_actual_start = pb_sched_start

        pb_dur = pb.duration if pb else 4
        pb_finish = pb_actual_start + pb_dur
        stand_free_at[earliest_free_idx] = pb_finish

        target_t = pb.target if pb else admission
        late_min = max(0, pb_actual_start - target_t)
        stand_outcomes.append({
            "ta_id": tid,
            "is_synthetic": tid in synthetic_tas,
            "preferred_stand": pb.stand_id if pb else 0,
            "assigned_slot": earliest_free_idx + 1,
            "is_overflow": earliest_free_idx >= int(usable_stands),
            "scheduled_arrival": arr_release,
            "admission_time": admission,
            "stand_wait_minutes": stand_wait,
            "target_departure": target_t,
            "simulated_pushback_start": pb_actual_start,
            "simulated_pushback_finish": pb_finish,
            "late_minutes": late_min,
            "held_by_weather": hold_duration > 0 and int(hold_start) <= pb_sched_start < hold_end,
        })

        # Emit adjusted intervals for UI / inspection
        for x in tlist:
            iv = sched.intervals[x.id]
            s = pb_actual_start if x.is_pushback else iv.start + shift
            e = s + x.duration
            intervals_out.append({
                "task_id": x.id,
                "turnaround_id": tid,
                "stand_id": earliest_free_idx + 1,
                "name": x.name,
                "sp": x.sp,
                "resource_type": x.resource_type,
                "required_units": x.required_units,
                "release": admission,
                "target": x.target,
                "duration": x.duration,
                "start": s,
                "finish": e,
                "is_pushback": x.is_pushback,
            })

    # Occupancy & queue time-series at 10-minute resolution
    max_t = max((o["simulated_pushback_finish"] for o in stand_outcomes), default=240)
    series: List[dict] = []
    peak_occ = 0
    max_wait_q = 0
    for t_tick in range(0, int(math.ceil(max_t / 10.0) * 10) + 10, 10):
        occ = sum(1 for o in stand_outcomes if o["admission_time"] <= t_tick < o["simulated_pushback_finish"])
        wq = sum(1 for o in stand_outcomes if o["scheduled_arrival"] <= t_tick < o["admission_time"])
        hd = sum(1 for o in stand_outcomes if o["held_by_weather"] and o["admission_time"] <= t_tick < o["simulated_pushback_start"])
        peak_occ = max(peak_occ, occ)
        max_wait_q = max(max_wait_q, wq)
        series.append({
            "t": t_tick,
            "occupied_stands": occ,
            "waiting_queue": wq,
            "held_departures": hd,
            "in_hold": bool(hold_duration > 0 and hold_start <= t_tick < hold_end),
        })

    # Clearance time: first tick >= hold_end where waiting_queue == 0 and occupied <= usable_stands
    clearance_t = hold_end
    for pt in series:
        if pt["t"] >= hold_end and pt["waiting_queue"] == 0 and pt["occupied_stands"] <= int(usable_stands):
            clearance_t = pt["t"]
            break

    total_delay = sum(o["late_minutes"] for o in stand_outcomes)
    late_count = sum(1 for o in stand_outcomes if o["late_minutes"] > 0)
    return {
        "success": True,
        "weather_type": weather_type,
        "policy": {
            "hold_start": int(hold_start),
            "hold_duration": int(hold_duration),
            "hold_end": hold_end,
            "service_multiplier": round(float(service_multiplier), 2),
            "usable_stands": int(usable_stands),
            "overflow_stands": int(overflow_stands),
            "total_modeled_stands": total_stands,
            "extra_arrivals": k_extra if (k_extra := len(synthetic_tas)) else 0,
        },
        "assumptions": (
            f"Simplified discrete-event model: servicing tasks stretched by {service_multiplier:.2f}x, "
            f"departure push-backs held during [{hold_start}m, {hold_end}m), {total_stands} total stands "
            f"({usable_stands} primary + {overflow_stands} overflow), {len(synthetic_tas)} synthetic arrival clones."
        ),
        "summary": {
            "total_aircraft": len(stand_outcomes),
            "synthetic_aircraft": len(synthetic_tas),
            "late_aircraft": late_count,
            "total_delay_minutes": total_delay,
            "peak_occupancy": peak_occ,
            "max_waiting_queue": max_wait_q,
            "queued_for_stand_count": queued_count,
            "held_departures_count": held_departures,
            "backlog_clearance_minute": clearance_t,
            "target_buffer": target_buffer,
        },
        "occupancy_series": series,
        "stand_outcomes": stand_outcomes,
        "intervals": intervals_out,
    }
