"""
Focused unit tests for Phase B/C engine and fingerprint helpers:
- weather_sim stand congestion, departure holds, and synthetic extra arrivals
- shared.fingerprint semantic hashing invariants
- cpsat_solver candidate-level intervals & KPIs
- risk_sim percentile/histogram fields and seed=0 determinism
"""

from __future__ import annotations
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from engine.config import build_capacity_from_overrides
from engine.cpsat_solver import solve_schedule
from engine.loader import parse_instance
from engine.risk_sim import run_risk_simulation
from engine.weather_sim import run_weather_capacity_simulation
from shared.fingerprint import compute_job_fingerprint


def _sample_rows():
    rows = []
    op = 1
    for ta in range(1, 5):
        deb = op
        fuel = op + 1
        pb = op + 2
        rows.append(
            {
                "idOperation": str(deb),
                "operationName": "deboarding",
                "operationDuration": "10",
                "successors": str(fuel),
                "resourceType": "0",
                "SP": "1",
                "requiredResourceUnits": "0",
                "consumption": "0",
                "idTurnaround": str(ta),
                "SIBT/TIBT": str((ta - 1) * 5),
                "SOBT/TOBT": str((ta - 1) * 5 + 35),
                "idStand": str(ta),
            }
        )
        rows.append(
            {
                "idOperation": str(fuel),
                "operationName": "fuelling",
                "operationDuration": "12",
                "successors": str(pb),
                "resourceType": "4",
                "SP": "1",
                "requiredResourceUnits": "1",
                "consumption": "1",
                "idTurnaround": str(ta),
                "SIBT/TIBT": str((ta - 1) * 5),
                "SOBT/TOBT": str((ta - 1) * 5 + 35),
                "idStand": str(ta),
            }
        )
        rows.append(
            {
                "idOperation": str(pb),
                "operationName": "push-back",
                "operationDuration": "5",
                "successors": "",
                "resourceType": "7",
                "SP": "1",
                "requiredResourceUnits": "1",
                "consumption": "1",
                "idTurnaround": str(ta),
                "SIBT/TIBT": str((ta - 1) * 5),
                "SOBT/TOBT": str((ta - 1) * 5 + 35),
                "idStand": str(ta),
            }
        )
        op += 3
    return rows


class TestWeatherAndKpiExtensions(unittest.TestCase):
    def test_weather_sim_creates_queue_and_departure_hold(self):
        inst = parse_instance(_sample_rows())
        cap = build_capacity_from_overrides("default")
        res = run_weather_capacity_simulation(
            inst,
            cap,
            300,
            weather_type="dense_fog",
            hold_start=20,
            hold_duration=30,
            service_multiplier=1.25,
            usable_stands=2,
            overflow_stands=0,
            extra_arrivals=1,
            target_buffer=0,
        )
        self.assertTrue(res["success"])
        self.assertEqual(res["summary"]["total_aircraft"], 5)
        self.assertEqual(res["summary"]["synthetic_aircraft"], 1)
        self.assertGreaterEqual(res["summary"]["queued_for_stand_count"], 1)
        self.assertGreaterEqual(res["summary"]["held_departures_count"], 1)
        self.assertTrue(len(res["occupancy_series"]) >= 3)
        self.assertTrue(len(res["intervals"]) >= 12)

    def test_fingerprint_deterministic_and_sensitive(self):
        base = dict(
            scenario_id="s-1",
            scenario_version=1,
            job_type="risk_simulation",
            profile="default",
            capacity={"1:4": 2, "1:7": 2},
            horizon=300,
            target_buffer=0,
            risk={"uncertainty_level": "medium", "n_runs": 500, "seed": 0},
        )
        fp1 = compute_job_fingerprint(**base)
        fp2 = compute_job_fingerprint(**base)
        self.assertEqual(fp1, fp2)
        changed = dict(base, risk={"uncertainty_level": "medium", "n_runs": 500, "seed": 42})
        self.assertNotEqual(fp1, compute_job_fingerprint(**changed))

    def test_candidate_kpis_and_risk_histogram_seed_zero(self):
        inst = parse_instance(_sample_rows())
        cap = build_capacity_from_overrides("default")
        out = solve_schedule(inst, cap, 300, target_buffer=0, time_limit_sec=5.0, run_cpsat=True)
        self.assertIn("greedy", out.candidates)
        self.assertIn("cpsat", out.candidates)
        for cname in ("greedy", "cpsat"):
            cand = out.candidates[cname]
            self.assertIsNotNone(cand.get("kpis"))
            self.assertTrue(len(cand.get("intervals") or []) == len(inst.tasks))

        r0 = run_risk_simulation(inst, cap, 300, n_runs=25, seed=0, uncertainty_level="medium")
        r1 = run_risk_simulation(inst, cap, 300, n_runs=25, seed=0, uncertainty_level="medium")
        agg = r0.aggregate
        self.assertEqual(agg["total_mean_tardiness"], r1.aggregate["total_mean_tardiness"])
        self.assertIn("tardiness_histogram", agg)
        self.assertGreaterEqual(len(agg["tardiness_histogram"]), 1)
        self.assertEqual(sum(b["count"] for b in agg["tardiness_histogram"]), 25)
        self.assertIn("total_delay_p50", agg)
        for pa in r0.per_aircraft:
            self.assertIn("p10_tardiness", pa)
            self.assertIn("p90_tardiness", pa)


if __name__ == "__main__":
    unittest.main(verbosity=2)
