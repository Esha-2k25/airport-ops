"""
AirportOps Milestone 1 — CLI runner.

Usage:
  python run_m1.py [--csv FPE.csv] [--data-root data/raw]
                   [--profiles default tight loose shortage]
                   [--cpsat-time 15] [--risk-runs 500] [--seed 42]
                   [--results-dir results]

Outputs JSON results to --results-dir and prints a summary table.
"""

from __future__ import annotations
import argparse
import json
import os
import sys
import time
from pathlib import Path

# Ensure project root on path
sys.path.insert(0, str(Path(__file__).parent))

from engine.loader import find_csv, load_csv, parse_instance, instance_summary, REQUIRED_COLUMNS
from engine.config import CAPACITY_PROFILES, describe_profile
from engine.critical_path import compute_critical_path, pushback_cp_metrics, critical_path_summary
from engine.greedy import greedy_schedule
from engine.cpsat_solver import cpsat_schedule
from engine.checker import check_schedule, kpis_from_checked
from engine.bottleneck import bottleneck_sweep
from engine.disruption import (
    scenario_fuel_shortage, scenario_longer_task, scenario_delayed_arrival
)
from engine.risk_sim import run_risk_simulation


def print_separator(label: str = "") -> None:
    print("\n" + "=" * 70)
    if label:
        print(f"  {label}")
        print("=" * 70)


def run_benchmark(
    csv_path: str,
    profiles: list,
    cpsat_time: float,
    risk_runs: int,
    seed: int,
    results_dir: str,
) -> dict:
    os.makedirs(results_dir, exist_ok=True)
    all_results = {}

    # ── 1. Load & validate ─────────────────────────────────────────────────
    print_separator("1. LOADING AND VALIDATING FPE.csv")
    rows = load_csv(csv_path)
    inst = parse_instance(rows)
    summary = instance_summary(inst)
    print(f"  Tasks:       {summary['tasks']}")
    print(f"  Turnarounds: {summary['turnarounds']}")
    print(f"  Edges:       {summary['edges']}")
    print(f"  Push-backs:  {summary['pushbacks']}")
    print(f"  Stands:      {summary['stands']}")
    print(f"  Providers:   {summary['providers']}")

    # Validate expected counts (report discrepancies, don't hardcode pass)
    expected = {"tasks": 592, "turnarounds": 65, "edges": 657, "pushbacks": 65}
    for k, v in expected.items():
        actual = summary[k]
        status = "OK" if actual == v else f"DISCREPANCY (expected {v}, got {actual})"
        print(f"  Check {k}: {status}")
    all_results["instance_summary"] = summary

    # ── 2. Critical path ───────────────────────────────────────────────────
    print_separator("2. CRITICAL PATH LOWER BOUND")
    cp_starts = compute_critical_path(inst)
    cp_metrics = pushback_cp_metrics(inst, cp_starts)
    cp_summary = critical_path_summary(cp_metrics)
    print(f"  Turnarounds with push-back:   {cp_summary['total_turnarounds_with_pushback']}")
    print(f"  Unreachable targets (E > T):  {cp_summary['unreachable_targets']}")
    print(f"  Sum lower-bound tardiness:    {cp_summary['sum_lb_tardiness_min']} min")
    # Reference check
    ref_unreachable, ref_lb = 23, 390
    for label, ref, actual in [
        ("unreachable", ref_unreachable, cp_summary["unreachable_targets"]),
        ("sum_lb_tardiness", ref_lb, cp_summary["sum_lb_tardiness_min"]),
    ]:
        status = "matches reference" if actual == ref else f"differs from reference ({ref})"
        print(f"  {label}: {actual} — {status}")
    all_results["critical_path"] = {**cp_summary, "per_pushback": cp_metrics}

    # ── 3. Scheduling: all profiles ────────────────────────────────────────
    print_separator("3. SCHEDULING — GREEDY + CP-SAT (all profiles)")
    # Choose horizon generously
    max_target = max(t.target for t in inst.tasks.values())
    max_dur = max(t.duration for t in inst.tasks.values())
    horizon = max_target + max_dur * 10 + 200   # generous buffer

    sched_results = {}
    for profile in profiles:
        cap = CAPACITY_PROFILES[profile]
        print(f"\n  Profile: {profile}")
        print(describe_profile(profile))

        # Greedy
        t0 = time.perf_counter()
        g_sched = greedy_schedule(inst, cap, horizon, profile_name=profile)
        g_time = time.perf_counter() - t0
        g_check = check_schedule(inst, g_sched, cap)
        g_kpis = kpis_from_checked(inst, g_sched, cp_starts)

        print(f"\n  [GREEDY] time={g_time:.3f}s  tardiness={g_kpis['total_orig_tardiness']}  "
              f"late={g_kpis['num_late']}  checker={g_check.summary()[:30]}")

        # CP-SAT (with greedy hint)
        t0 = time.perf_counter()
        c_sched = cpsat_schedule(
            inst, cap, horizon,
            greedy_hint=g_sched,
            time_limit_sec=cpsat_time,
            profile_name=profile,
        )
        c_time = time.perf_counter() - t0
        c_check = check_schedule(inst, c_sched, cap)
        c_kpis = kpis_from_checked(inst, c_sched, cp_starts)

        print(f"  [CP-SAT] method={c_sched.method}")
        print(f"           time={c_time:.3f}s  tardiness={c_kpis['total_orig_tardiness']}  "
              f"late={c_kpis['num_late']}  checker={c_check.summary()[:30]}")

        # Choose best (lower tardiness wins; tie retains greedy)
        if c_kpis["total_orig_tardiness"] < g_kpis["total_orig_tardiness"]:
            chosen = "cpsat"
        else:
            chosen = "greedy"
        print(f"  → Selected: {chosen}")

        sched_results[profile] = {
            "greedy": {
                "tardiness": g_kpis["total_orig_tardiness"],
                "num_late": g_kpis["num_late"],
                "extra_sched_time": g_kpis["total_extra_sched_time"],
                "excess_tardiness": g_kpis["total_excess_tardiness"],
                "lb_tardiness": g_kpis["total_lb_tardiness"],
                "time_s": g_time,
                "checker_passed": g_check.passed,
                "checker_violations": g_check.violations[:5],
            },
            "cpsat": {
                "method": c_sched.method,
                "tardiness": c_kpis["total_orig_tardiness"],
                "num_late": c_kpis["num_late"],
                "extra_sched_time": c_kpis["total_extra_sched_time"],
                "excess_tardiness": c_kpis["total_excess_tardiness"],
                "lb_tardiness": c_kpis["total_lb_tardiness"],
                "time_s": c_time,
                "checker_passed": c_check.passed,
                "checker_violations": c_check.violations[:5],
            },
            "chosen": chosen,
        }

    all_results["scheduling"] = sched_results

    # ── 4. Bottleneck sweep (default profile) ──────────────────────────────
    print_separator("4. BOTTLENECK SENSITIVITY (default profile, greedy)")
    default_cap = CAPACITY_PROFILES["default"]
    g_default = greedy_schedule(inst, default_cap, horizon, profile_name="default")
    g_default_kpis = kpis_from_checked(inst, g_default, cp_starts)
    bn_results = bottleneck_sweep(
        inst, g_default, g_default_kpis, default_cap, horizon, cp_starts, "default"
    )

    # Print top 10 improvements
    print(f"\n  Baseline tardiness: {g_default_kpis['total_orig_tardiness']} min")
    print(f"  {'SP':>4} {'Type':>5} {'AugCap':>6} {'NewTard':>8} {'ΔTard':>7} "
          f"{'HasTasks':>9} {'ChkOK':>6}")
    improvements = [r for r in bn_results if r["delta_tardiness"] < 0]
    no_effect = [r for r in bn_results if r["delta_tardiness"] == 0]
    print(f"  Pools with improvement: {len(improvements)} / {len(bn_results)}")
    for r in bn_results[:10]:
        print(f"  SP{r['sp']:>2} type{r['resource_type']:>2}  cap+1={r['augmented_cap']:>2}  "
              f"tard={r['new_total_tardiness']:>7}  Δtard={r['delta_tardiness']:>+7}  "
              f"Δextra={r['delta_extra_sched']:>+7}  "
              f"tasks={str(r['has_active_tasks']):>5}  ok={r['checker_passed']}")
    all_results["bottleneck"] = {
        "baseline_tardiness": g_default_kpis["total_orig_tardiness"],
        "pools_improved": len(improvements),
        "results": bn_results,
    }

    # ── 5. Disruption scenarios (default profile) ──────────────────────────
    print_separator("5. DISRUPTION SCENARIOS (pre-start replanning)")
    # Pick a push-back task and a turnaround for the scenarios
    first_pb_id = inst.pushback_ids[0]
    first_ta_id = inst.tasks[first_pb_id].turnaround_id

    disrupt_results = {}

    # 5a. Fuel shortage
    dr = scenario_fuel_shortage(inst, default_cap, horizon, cp_starts, cpsat_time)
    print(f"\n  {dr.scenario}: {dr.description}")
    print(f"    Greedy:  tard={dr.greedy_tardiness}  late={dr.greedy_num_late}  "
          f"check={'PASS' if dr.greedy_check_passed else 'FAIL'}  t={dr.greedy_time_s:.3f}s")
    print(f"    CP-SAT:  tard={dr.cpsat_tardiness}  late={dr.cpsat_num_late}  "
          f"check={'PASS' if dr.cpsat_check_passed else 'FAIL'}  t={dr.cpsat_time_s:.3f}s  "
          f"method={dr.cpsat_sched.method}")
    disrupt_results["fuel_shortage"] = _disruption_to_dict(dr)

    # 5b. Longer task (find a fuelling task to extend)
    fuel_tasks = [tid for tid, t in inst.tasks.items() if t.name.lower() == "fuelling"]
    extend_tid = fuel_tasks[0] if fuel_tasks else first_pb_id
    dr2 = scenario_longer_task(inst, default_cap, horizon, cp_starts, extend_tid, 10, cpsat_time)
    print(f"\n  {dr2.scenario}: {dr2.description}")
    print(f"    Greedy:  tard={dr2.greedy_tardiness}  late={dr2.greedy_num_late}  "
          f"check={'PASS' if dr2.greedy_check_passed else 'FAIL'}  t={dr2.greedy_time_s:.3f}s")
    print(f"    CP-SAT:  tard={dr2.cpsat_tardiness}  late={dr2.cpsat_num_late}  "
          f"check={'PASS' if dr2.cpsat_check_passed else 'FAIL'}  t={dr2.cpsat_time_s:.3f}s  "
          f"method={dr2.cpsat_sched.method}")
    disrupt_results["longer_task"] = _disruption_to_dict(dr2)

    # 5c. Delayed arrival (last turnaround for variety)
    last_ta_id = inst.turnaround_ids[-1]
    dr3 = scenario_delayed_arrival(inst, default_cap, horizon, cp_starts, last_ta_id, 20, cpsat_time)
    print(f"\n  {dr3.scenario}: {dr3.description}")
    print(f"    Greedy:  tard={dr3.greedy_tardiness}  late={dr3.greedy_num_late}  "
          f"check={'PASS' if dr3.greedy_check_passed else 'FAIL'}  t={dr3.greedy_time_s:.3f}s")
    print(f"    CP-SAT:  tard={dr3.cpsat_tardiness}  late={dr3.cpsat_num_late}  "
          f"check={'PASS' if dr3.cpsat_check_passed else 'FAIL'}  t={dr3.cpsat_time_s:.3f}s  "
          f"method={dr3.cpsat_sched.method}")
    disrupt_results["delayed_arrival"] = _disruption_to_dict(dr3)
    all_results["disruption"] = disrupt_results

    # NOTE: mid-run frozen-task recovery: pending (basic scenarios verified above)

    # ── 6. Risk simulation ─────────────────────────────────────────────────
    print_separator("6. RISK SIMULATION (greedy, default profile)")
    risk_results = {}
    for level in ["medium", "high"]:
        print(f"\n  Running {risk_runs} simulations at uncertainty level: {level} (seed={seed})")
        rr = run_risk_simulation(
            inst, default_cap, horizon,
            uncertainty_level=level,
            n_runs=risk_runs,
            seed=seed,
            profile_name="default",
        )
        agg = rr.aggregate
        print(f"  Completed: {rr.n_runs} runs in {rr.elapsed_s:.2f}s")
        print(f"  Mean P(late):        {agg['mean_prob_late']:.4f}")
        print(f"  Total mean tardiness:{agg['total_mean_tardiness']:.1f} min")
        print(f"  Always late:         {agg['num_always_late']}")
        print(f"  Always on-time:      {agg['num_always_ontime']}")
        print(f"  Excluded:            {rr.excluded_uncertainty[:60]}...")
        risk_results[level] = {
            "n_runs": rr.n_runs,
            "elapsed_s": rr.elapsed_s,
            "seed": rr.seed,
            "aggregate": agg,
            "per_aircraft": rr.per_aircraft,
        }

    all_results["risk_simulation"] = risk_results

    # ── Save results ───────────────────────────────────────────────────────
    out_path = os.path.join(results_dir, "m1_results.json")
    with open(out_path, "w") as f:
        json.dump(all_results, f, indent=2, default=str)
    print(f"\n\nResults saved to: {out_path}")

    return all_results


def _disruption_to_dict(dr) -> dict:
    return {
        "scenario": dr.scenario,
        "description": dr.description,
        "greedy_tardiness": dr.greedy_tardiness,
        "greedy_num_late": dr.greedy_num_late,
        "greedy_check_passed": dr.greedy_check_passed,
        "greedy_time_s": dr.greedy_time_s,
        "cpsat_tardiness": dr.cpsat_tardiness,
        "cpsat_num_late": dr.cpsat_num_late,
        "cpsat_check_passed": dr.cpsat_check_passed,
        "cpsat_time_s": dr.cpsat_time_s,
        "cpsat_method": dr.cpsat_sched.method,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="AirportOps Milestone 1")
    parser.add_argument("--csv", default="FPE.csv", help="CSV filename to locate")
    parser.add_argument("--data-root", default="data/raw", help="Root dir for dataset search")
    parser.add_argument("--profiles", nargs="+", default=["default", "tight", "loose", "shortage"])
    parser.add_argument("--cpsat-time", type=float, default=15.0)
    parser.add_argument("--risk-runs", type=int, default=500)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--results-dir", default="results")
    args = parser.parse_args()

    csv_path = find_csv(args.data_root, args.csv)
    print(f"Dataset: {csv_path}")

    run_benchmark(
        csv_path=csv_path,
        profiles=args.profiles,
        cpsat_time=args.cpsat_time,
        risk_runs=args.risk_runs,
        seed=args.seed,
        results_dir=args.results_dir,
    )


if __name__ == "__main__":
    main()
