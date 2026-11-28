"""
Historical Turnaround Insights from the secondary Mendeley 20-stand CSV dataset.

Reads `final_model_ready_turnarounds_PROVISIONAL_20_STANDS.csv` directly via stdlib csv.
Does NOT load any pretrained .pkl files or run any machine learning models.
Explicitly separates this 20-stand context from the 65-stand FPE scheduling benchmark.
"""

from __future__ import annotations
import csv
import os
import statistics
from functools import lru_cache
from typing import Dict, List


DEFAULT_MENDELEY_FILENAME = "final_model_ready_turnarounds_PROVISIONAL_20_STANDS.csv"


def _find_mendeley_csv(data_root: str) -> str:
    explicit = os.environ.get("MENDELEY_CSV")
    if explicit and os.path.isfile(explicit):
        return explicit
    for dirpath, _dirs, files in os.walk(data_root):
        if DEFAULT_MENDELEY_FILENAME in files:
            return os.path.join(dirpath, DEFAULT_MENDELEY_FILENAME)
    raise FileNotFoundError(f"{DEFAULT_MENDELEY_FILENAME} not found under {data_root}")


@lru_cache(maxsize=2)
def compute_historical_insights(data_root: str = "data/raw") -> dict:
    """Compute descriptive turnaround duration statistics from the Mendeley CSV."""
    csv_path = _find_mendeley_csv(data_root)

    durations: List[float] = []
    stands = set()
    by_aircraft: Dict[str, List[float]] = {}
    by_body_class: Dict[str, List[float]] = {}
    buckets = {"<=30": 0, "31-45": 0, "46-60": 0, "61-90": 0, ">90": 0}

    with open(csv_path, newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        for row in reader:
            raw_dur = row.get("turnaround_minutes")
            if raw_dur is None or raw_dur == "":
                continue
            dur = float(raw_dur)
            durations.append(dur)
            stand = (row.get("stand") or "").strip()
            if stand:
                stands.add(stand)

            ac_type = (row.get("aircraft_type") or "UNKNOWN").strip()
            by_aircraft.setdefault(ac_type, []).append(dur)

            body = (row.get("body_class") or "UNKNOWN").strip()
            by_body_class.setdefault(body, []).append(dur)

            if dur <= 30:
                buckets["<=30"] += 1
            elif dur <= 45:
                buckets["31-45"] += 1
            elif dur <= 60:
                buckets["46-60"] += 1
            elif dur <= 90:
                buckets["61-90"] += 1
            else:
                buckets[">90"] += 1

    if not durations:
        raise ValueError(f"No turnaround_minutes records found in {csv_path}")

    sorted_d = sorted(durations)
    n = len(sorted_d)

    def _pct(p: float) -> float:
        idx = min(n - 1, max(0, int(round(p * (n - 1)))))
        return round(sorted_d[idx], 2)

    aircraft_summary = [
        {
            "aircraft_type": ac,
            "count": len(vals),
            "mean_minutes": round(statistics.mean(vals), 2),
            "median_minutes": round(statistics.median(vals), 2),
            "min_minutes": round(min(vals), 2),
            "max_minutes": round(max(vals), 2),
        }
        for ac, vals in sorted(by_aircraft.items(), key=lambda kv: -len(kv[1]))
    ]

    body_summary = [
        {
            "body_class": bc,
            "count": len(vals),
            "mean_minutes": round(statistics.mean(vals), 2),
            "median_minutes": round(statistics.median(vals), 2),
        }
        for bc, vals in sorted(by_body_class.items(), key=lambda kv: -len(kv[1]))
    ]

    return {
        "source_dataset": DEFAULT_MENDELEY_FILENAME,
        "attribution": "Mendeley Data (k627wh2ydg/1, reported CC BY 4.0); 20-stand historical context",
        "context_note": (
            "Separate 20-stand historical turnaround dataset with no compatible aircraft/stand IDs "
            "or task durations linking to the 65-stand FPE scheduling benchmark. "
            "Descriptive statistics only; no pretrained pickle models or ML predictions are loaded."
        ),
        "record_count": n,
        "stand_count": len(stands),
        "overall": {
            "mean_minutes": round(statistics.mean(durations), 2),
            "median_minutes": round(statistics.median(durations), 2),
            "p10_minutes": _pct(0.10),
            "p90_minutes": _pct(0.90),
            "min_minutes": round(sorted_d[0], 2),
            "max_minutes": round(sorted_d[-1], 2),
        },
        "duration_distribution_buckets": buckets,
        "by_aircraft_type": aircraft_summary,
        "by_body_class": body_summary,
    }
