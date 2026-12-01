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

sys.path.insert(0, str(Path(__file__).parent))

from engine.loader import find_csv, load_csv, parse_instance, instance_summary
from engine.config import CAPACITY_PROFILES, compute_default_horizon, describe_profile
from engine.critical_path import compute_critical_path, pushback_cp_metrics, critical_path_summary
from engine.greedy import greedy_schedule
from engine.cpsat_solver import solve_schedule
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
    repeat: int = 1,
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
    horizon = compute_default_horizon(inst)

    sched_results = {}
    bench_profiles = {}
    import statistics

    for profile in profiles:
        cap = CAPACITY_PROFILES[profile]
        print(f"\n  Profile: {profile} (repeats={repeat})")
        print(describe_profile(profile))

        rep_cpsat_tards = []
        rep_bounds = []
        rep_times = []
        rep_greedy = None
        last_outcome = None

        for r_idx in range(1, repeat + 1):
            outcome = solve_schedule(
                inst=inst,
                capacity=cap,
                horizon=horizon,
                cp_starts=cp_starts,
                time_limit_sec=cpsat_time,
                profile_name=profile,
                run_cpsat=True,
            )
            last_outcome = outcome
            g_cand = outcome.candidates["greedy"]
            c_cand = outcome.candidates["cpsat"]
            rep_greedy = g_cand["total_tardiness"]

            c_tard = c_cand["total_tardiness"] if c_cand and c_cand.get("total_tardiness") is not None else outcome.kpis["total_orig_tardiness"]
            rep_cpsat_tards.append(c_tard)
            if c_cand and c_cand.get("bound") is not None:
                rep_bounds.append(int(c_cand["bound"]))
            rep_times.append(float(c_cand["runtime_s"] if c_cand else outcome.runtime_s))

            print(
                f"\n  [Run {r_idx}/{repeat} | GREEDY] time={g_cand['runtime_s']:.3f}s  tardiness={g_cand['total_tardiness']}  "
                f"late={g_cand['num_late']}  valid={g_cand['validation']['passed']}"
            )
            print(
                f"  [Run {r_idx}/{repeat} | CP-SAT] status={c_cand['solver_status']}  obj={c_cand['objective']}  bound={c_cand['bound']}  "
                f"time={c_cand['runtime_s']:.3f}s  tardiness={c_cand['total_tardiness']}  "
                f"late={c_cand['num_late']}  valid={c_cand['validation']['passed']}"
            )
            print(f"  -> Selected: {outcome.selected_algorithm} (success={outcome.success}, fallback={outcome.fallback_used})")

        best_val = min(rep_cpsat_tards)
        med_val = statistics.median(rep_cpsat_tards)
        worst_val = max(rep_cpsat_tards)
        proven_bound = max(rep_bounds) if rep_bounds else None
        med_time = round(statistics.median(rep_times), 3)
        pct_better = round(((rep_greedy - med_val) / rep_greedy) * 100.0, 2) if rep_greedy else 0.0

        bench_profiles[profile] = {
            "repeats": repeat,
            "greedy_total": rep_greedy,
            "cpsat_runs": rep_cpsat_tards,
            "cpsat_best": best_val,
            "cpsat_median": med_val,
            "cpsat_worst": worst_val,
            "proven_lower_bound": proven_bound,
            "unavoidable_minimum": cp_summary["sum_lb_tardiness_min"],
            "percent_better_median": pct_better,
            "median_runtime_s": med_time,
            "mean_runtime_s": round(statistics.mean(rep_times), 3),
        }
        sched_results[profile] = last_outcome.to_dict(include_intervals=False)

    all_results["scheduling"] = sched_results

    # ── 4. Bottleneck sweep (default profile) ──────────────────────────────
    print_separator("4. BOTTLENECK SENSITIVITY (default profile, greedy)")
    default_cap = CAPACITY_PROFILES["default"]
    g_default = greedy_schedule(inst, default_cap, horizon, profile_name="default")
    g_default_check = check_schedule(inst, g_default, default_cap, horizon=horizon)
    if not g_default_check.passed:
        raise RuntimeError(f"Default greedy failed validation: {g_default_check.summary()}")
    g_default_kpis = kpis_from_checked(inst, g_default, cp_starts)
    bn_results = bottleneck_sweep(
        inst, g_default, g_default_kpis, default_cap, horizon, cp_starts, "default"
    )

    print(f"\n  Baseline tardiness: {g_default_kpis['total_orig_tardiness']} min")
    improvements = [r for r in bn_results if r["delta_tardiness"] is not None and r["delta_tardiness"] < 0]
    print(f"  Pools with improvement: {len(improvements)} / {len(bn_results)}")
    for r in bn_results[:10]:
        print(f"  SP{r['sp']:>2} type{r['resource_type']:>2}  cap+1={r['augmented_cap']:>2}  "
              f"tard={r['new_total_tardiness']:>7}  dtard={r['delta_tardiness']:>+7}  "
              f"dextra={r['delta_extra_sched']:>+7}  "
              f"tasks={str(r['has_active_tasks']):>5}  ok={r['checker_passed']}")
    all_results["bottleneck"] = {
        "baseline_tardiness": g_default_kpis["total_orig_tardiness"],
        "pools_improved": len(improvements),
        "results": bn_results,
    }

    # ── 5. Disruption scenarios (default profile) ──────────────────────────
    print_separator("5. DISRUPTION SCENARIOS (pre-start replanning)")
    first_pb_id = inst.pushback_ids[0]
    disrupt_results = {}

    dr = scenario_fuel_shortage(inst, default_cap, horizon, cp_starts, cpsat_time)
    disrupt_results["fuel_shortage"] = _print_and_pack_disruption(dr)

    fuel_tasks = [tid for tid, t in inst.tasks.items() if t.name.lower() == "fuelling"]
    extend_tid = fuel_tasks[0] if fuel_tasks else first_pb_id
    dr2 = scenario_longer_task(inst, default_cap, horizon, cp_starts, extend_tid, 10, cpsat_time)
    disrupt_results["longer_task"] = _print_and_pack_disruption(dr2)

    last_ta_id = inst.turnaround_ids[-1]
    dr3 = scenario_delayed_arrival(inst, default_cap, horizon, cp_starts, last_ta_id, 20, cpsat_time)
    disrupt_results["delayed_arrival"] = _print_and_pack_disruption(dr3)

    all_results["disruption"] = disrupt_results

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
        print(f"  Completed: {rr.valid_runs}/{rr.n_runs} valid runs (failed={rr.failed_runs}) in {rr.elapsed_s:.2f}s")
        print(f"  Mean P(late):                        {agg['mean_prob_late']:.4f}")
        print(f"  Total mean tardiness:                {agg['total_mean_tardiness']:.1f} min")
        print(f"  Total mean add. tardiness vs nom:    {agg['total_mean_additional_tardiness_vs_nominal']:.1f} min")
        print(f"  Mean push-back shift vs nominal:     {agg['mean_pushback_shift_vs_nominal']:.2f} min")
        print(f"  Always late / always on-time:        {agg['num_always_late']} / {agg['num_always_ontime']}")
        risk_results[level] = {
            "requested_runs": rr.n_runs,
            "valid_runs": rr.valid_runs,
            "failed_runs": rr.failed_runs,
            "all_runs_valid": rr.all_runs_valid,
            "failure_details": rr.failure_details,
            "elapsed_s": rr.elapsed_s,
            "seed": rr.seed,
            "aggregate": agg,
            "per_aircraft": rr.per_aircraft,
            "excluded_uncertainty": rr.excluded_uncertainty,
        }

    all_results["risk_simulation"] = risk_results

    # ── Save results & benchmark summary ───────────────────────────────────
    out_path = os.path.join(results_dir, "m1_results.json")
    with open(out_path, "w") as f:
        json.dump(all_results, f, indent=2, default=str)
    print(f"\n\nResults saved to: {out_path}")

    summary_payload = {
        "csv": os.path.basename(csv_path),
        "cpsat_time_limit_s": cpsat_time,
        "repeat": repeat,
        "unavoidable_minimum": cp_summary["sum_lb_tardiness_min"],
        "unreachable_targets": cp_summary["unreachable_targets"],
        "total_turnarounds": cp_summary["total_turnarounds_with_pushback"],
        "profiles": bench_profiles,
        "risk_simulation": {
            lvl: {
                "requested_runs": rdata["requested_runs"],
                "valid_runs": rdata["valid_runs"],
                "failed_runs": rdata["failed_runs"],
                "seed": rdata["seed"],
                "elapsed_s": round(rdata["elapsed_s"], 3),
                "mean_prob_late": rdata["aggregate"]["mean_prob_late"],
                "nominal_total_tardiness": rdata["aggregate"]["nominal_total_tardiness"],
                "total_mean_tardiness": rdata["aggregate"]["total_mean_tardiness"],
                "total_mean_additional_tardiness_vs_nominal": rdata["aggregate"]["total_mean_additional_tardiness_vs_nominal"],
            }
            for lvl, rdata in risk_results.items()
        },
    }
    bench_path = os.path.join(results_dir, "benchmark_summary.json")
    with open(bench_path, "w") as f:
        json.dump(summary_payload, f, indent=2)

    md_lines = [
        "| Profile | Greedy total | CP-SAT best | CP-SAT median | CP-SAT worst | Proven lower bound | Unavoidable min | % better (median) | Median runtime (s) |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for prof, b in bench_profiles.items():
        md_lines.append(
            f"| {prof} | {b['greedy_total']} | {b['cpsat_best']} | {b['cpsat_median']} | "
            f"{b['cpsat_worst']} | {b['proven_lower_bound'] if b['proven_lower_bound'] is not None else '—'} | "
            f"{b['unavoidable_minimum']} | {b['percent_better_median']:.2f}% | {b['median_runtime_s']:.2f}s |"
        )
    print("\n" + "\n".join(md_lines))
    print(f"Benchmark summary saved to: {bench_path}")

    return all_results


def _print_and_pack_disruption(dr) -> dict:
    outcome = dr.outcome
    c_cand = outcome.candidates["cpsat"]
    print(f"\n  {dr.scenario}: {dr.description}")
    print(f"    Greedy:  tard={dr.greedy_tardiness}  late={dr.greedy_num_late}  "
          f"check={'PASS' if dr.greedy_check_passed else 'FAIL'}  t={dr.greedy_time_s:.3f}s")
    print(f"    CP-SAT:  tard={dr.cpsat_tardiness}  late={dr.cpsat_num_late}  "
          f"check={'PASS' if dr.cpsat_check_passed else 'FAIL'}  t={dr.cpsat_time_s:.3f}s  "
          f"status={c_cand['solver_status']}  selected={outcome.selected_algorithm}")
    return {
        "scenario": dr.scenario,
        "description": dr.description,
        "selected_algorithm": outcome.selected_algorithm,
        "fallback_used": outcome.fallback_used,
        "greedy_tardiness": dr.greedy_tardiness,
        "greedy_num_late": dr.greedy_num_late,
        "greedy_check_passed": dr.greedy_check_passed,
        "greedy_time_s": dr.greedy_time_s,
        "cpsat_tardiness": dr.cpsat_tardiness,
        "cpsat_num_late": dr.cpsat_num_late,
        "cpsat_check_passed": dr.cpsat_check_passed,
        "cpsat_time_s": dr.cpsat_time_s,
        "cpsat_status": c_cand["solver_status"],
        "cpsat_objective": c_cand["objective"],
        "cpsat_bound": c_cand["bound"],
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="AirportOps Milestone 1")
    parser.add_argument("--csv", default="FPE.csv", help="CSV filename to locate")
    parser.add_argument("--data-root", default="data/raw", help="Root dir for dataset search")
    parser.add_argument("--profiles", nargs="+", default=["default", "tight", "loose", "shortage"])
    parser.add_argument("--cpsat-time", type=float, default=15.0)
    parser.add_argument("--risk-runs", type=int, default=500)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--repeat", type=int, default=1)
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
        repeat=args.repeat,
    )


if __name__ == "__main__":
    main()
