"""Generate REPORT_NOTES.md strictly from measured results/benchmark_summary.json and results/m1_results.json."""

from __future__ import annotations
import json
from pathlib import Path


def main() -> None:
    bench = json.loads(Path("results/benchmark_summary.json").read_text(encoding="utf-8"))
    m1 = json.loads(Path("results/m1_results.json").read_text(encoding="utf-8"))

    table_rows = [
        "| Profile | Greedy total (min) | CP-SAT best (min) | CP-SAT median (min) | CP-SAT worst (min) | Proven lower bound (min) | Unavoidable minimum (min) | % better (median) | Median runtime (s) |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for prof, b in bench["profiles"].items():
        bound_str = str(b["proven_lower_bound"]) if b["proven_lower_bound"] is not None else "—"
        table_rows.append(
            f"| {prof} | {b['greedy_total']} | {b['cpsat_best']} | {b['cpsat_median']} | "
            f"{b['cpsat_worst']} | {bound_str} | {b['unavoidable_minimum']} | "
            f"{b['percent_better_median']:.2f}% | {b['median_runtime_s']:.2f} |"
        )

    risk_rows = [
        "| Uncertainty level | Valid / Requested runs | Runtime (s) | Nominal delay (min) | Mean simulated delay (min) | Expected extra late minutes | Mean slip chance |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for lvl, r in bench["risk_simulation"].items():
        risk_rows.append(
            f"| {lvl} | {r['valid_runs']} / {r['requested_runs']} | {r['elapsed_s']:.2f} | "
            f"{r['nominal_total_tardiness']} | {r['total_mean_tardiness']:.2f} | "
            f"+{r['total_mean_additional_tardiness_vs_nominal']:.2f} | "
            f"{r['mean_prob_late'] * 100:.1f}% |"
        )

    summary = m1["instance_summary"]
    bn = m1["bottleneck"]
    top_bn = bn["results"][0] if bn.get("results") else {}

    content = f"""# AirportOps Report Notes (Generated from Measured Runs)

Source files: `results/benchmark_summary.json` and `results/m1_results.json` (`{bench['csv']}`, {summary['turnarounds']} aircraft turnarounds, {summary['tasks']} tasks, {summary['stands']} stands, {bench['repeat']} repeats at {bench['cpsat_time_limit_s']}s solver limit).

## 1. Measured Scheduling Benchmark ({bench['repeat']} Repeats per Profile)

{chr(10).join(table_rows)}

## 2. Measured Risk Simulation Results ({next(iter(bench['risk_simulation'].values()))['requested_runs']} Runs per Level, Seed {next(iter(bench['risk_simulation'].values()))['seed']})

{chr(10).join(risk_rows)}

## 3. Measured Bottleneck Sensitivity (Default Profile)

- Baseline greedy combined late minutes: **{bn['baseline_tardiness']} min**
- Equipment pools improved by adding 1 unit: **{bn['pools_improved']} / {len(bn['results'])}**
- Top bottleneck: Provider {top_bn.get('sp')} resource type {top_bn.get('resource_type')} (expanded to {top_bn.get('augmented_cap')} units -> {top_bn.get('new_total_tardiness')} min, saving {abs(top_bn.get('delta_tardiness', 0))} min)

## 4. Method in Plain Words

AirportOps schedules ground-servicing tasks (passenger exit, baggage unloading/loading, cabin cleaning, catering, refuelling, potable water, toilet servicing, passenger boarding, and push-back) across parking stands and five independent service providers. It compares a simple first-come ordering rule against exact constraint optimization (OR-Tools CP-SAT) to reduce combined departure late minutes, tests adding single vehicles across every team to spot equipment bottlenecks, evaluates what happens under equipment shortages or delays, and runs seeded 500-trial simulations to highlight aircraft likely to slip when arrival times and step durations vary.

## 5. Limitations

- Each risk trial re-plans knowing the real durations for that trial.
- Some targets are unreachable (`{bench['unreachable_targets']}` of `{bench['total_turnarounds']}` aircraft need more servicing time than their scheduled arrival-to-target window, giving `{bench['unavoidable_minimum']} min` unavoidable delay even with unlimited equipment).
- Equipment counts are configurable working assumptions, not live airport inventory.
- Travel-time uncertainty between stands and vehicle refilling trips are excluded.
- Plans are made before work starts (no live mid-turnaround replanning of in-progress tasks).
- The Mendeley 20-stand turnaround dataset is separate reference context and never alters the 65-aircraft schedule.
"""
    Path("REPORT_NOTES.md").write_text(content, encoding="utf-8")
    print("Generated REPORT_NOTES.md cleanly.")


if __name__ == "__main__":
    main()
