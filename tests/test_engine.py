"""
Unit and integration tests for AirportOps engine — Milestone 1 + regression suite.

Run with: .venv\Scripts\python tests\test_engine.py
"""

from __future__ import annotations
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from unittest.mock import patch
from engine.checker import check_schedule, kpis_from_checked
from engine.config import CAPACITY_PROFILES, build_capacity_from_overrides, validate_capacity
from engine.cpsat_solver import cpsat_schedule, solve_schedule
from engine.critical_path import compute_critical_path, pushback_cp_metrics
from engine.disruption import scenario_fuel_shortage
from engine.greedy import Interval, Schedule, greedy_schedule
from engine.loader import parse_instance
from engine.risk_sim import run_risk_simulation


# ── helpers ───────────────────────────────────────────────────────────────────

def _base_row(
    op_id=1, name="deboarding", dur=10, succs="", rt=0, sp=1,
    units=0, cons=0, ta=1, release=0, target=50, stand=1
):
    return {
        "idOperation": str(op_id),
        "operationName": name,
        "operationDuration": str(dur),
        "successors": succs,
        "resourceType": str(rt),
        "SP": str(sp),
        "requiredResourceUnits": str(units),
        "consumption": str(cons),
        "idTurnaround": str(ta),
        "SIBT/TIBT": str(release),
        "SOBT/TOBT": str(target),
        "idStand": str(stand),
    }


def _two_task_rows():
    """Two tasks: task 1 -> task 2 (push-back), same turnaround."""
    r1 = _base_row(1, "deboarding", 10, "2", 0, 1, 0, 0, 1, 0, 50, 1)
    r2 = _base_row(2, "push-back",   4,  "", 7, 1, 1, 0, 1, 0, 50, 1)
    return [r1, r2]


def _minimal_instance():
    return parse_instance(_two_task_rows())


# ── loader tests ──────────────────────────────────────────────────────────────

def test_valid_instance():
    inst = _minimal_instance()
    assert len(inst.tasks) == 2
    assert inst.pushback_ids == [2]
    assert 2 in inst.tasks[1].successors
    assert 1 in inst.tasks[2].predecessors


def test_duplicate_id_raises():
    rows = [_base_row(1), _base_row(1)]
    try:
        parse_instance(rows)
        assert False, "Should have raised ValueError"
    except ValueError as e:
        assert "Duplicate" in str(e)


def test_cycle_detection():
    rows = [
        _base_row(1, "a", 5, "2", 0, 1, 0, 0, 1, 0, 50, 1),
        _base_row(2, "b", 5, "1", 0, 1, 0, 0, 1, 0, 50, 1),
    ]
    try:
        parse_instance(rows)
        assert False, "Should have raised ValueError"
    except ValueError as e:
        assert "cycle" in str(e).lower() or "cross" in str(e).lower()


def test_bad_sp_raises():
    rows = [_base_row(1, sp=9)]
    try:
        parse_instance(rows)
        assert False
    except ValueError as e:
        assert "SP" in str(e)


def test_cross_turnaround_link_raises():
    rows = [
        _base_row(1, "a", 5, "2", 0, 1, 0, 0, ta=1, release=0, target=50, stand=1),
        _base_row(2, "b", 5, "",  0, 1, 0, 0, ta=2, release=0, target=50, stand=2),
    ]
    try:
        parse_instance(rows)
        assert False
    except ValueError as e:
        assert "cross-turnaround" in str(e).lower()


def test_zero_duration_raises():
    rows = [_base_row(1, dur=0)]
    try:
        parse_instance(rows)
        assert False
    except ValueError as e:
        assert "duration" in str(e).lower()


def test_turnaround_missing_pushback_raises():
    rows = [_base_row(1, "deboarding", 10, "", 0, 1, 0, 0, 1, 0, 50, 1)]
    try:
        parse_instance(rows)
        assert False
    except ValueError as e:
        assert "no push-back" in str(e).lower()


def test_turnaround_inconsistent_stand_release_target_raises():
    # Inconsistent stand
    r1 = _base_row(1, "deboarding", 10, "2", 0, 1, 0, 0, 1, 0, 50, 1)
    r2 = _base_row(2, "push-back",   4, "",  7, 1, 1, 0, 1, 0, 50, 2)
    try:
        parse_instance([r1, r2])
        assert False
    except ValueError as e:
        assert "idstand" in str(e).lower()

    # Inconsistent release
    r2["idStand"] = "1"
    r2["SIBT/TIBT"] = "5"
    try:
        parse_instance([r1, r2])
        assert False
    except ValueError as e:
        assert "sibt" in str(e).lower()

    # Inconsistent target
    r2["SIBT/TIBT"] = "0"
    r2["SOBT/TOBT"] = "55"
    try:
        parse_instance([r1, r2])
        assert False
    except ValueError as e:
        assert "sobt" in str(e).lower()


def test_disconnected_task_not_leading_to_pushback_raises():
    rows = [
        _base_row(1, "deboarding", 10, "3", 0, 1, 0, 0, 1, 0, 50, 1),
        _base_row(2, "cleaning",    5, "",  2, 1, 1, 0, 1, 0, 50, 1),  # disconnected!
        _base_row(3, "push-back",   4, "",  7, 1, 1, 0, 1, 0, 50, 1),
    ]
    try:
        parse_instance(rows)
        assert False
    except ValueError as e:
        assert "lead to push-back" in str(e).lower()


# ── capacity validation & infeasibility regression tests ──────────────────────

def test_missing_or_invalid_capacity_rejected():
    inst = _minimal_instance()
    # Missing (1, 7) needed by push-back
    incomplete = {k: v for k, v in CAPACITY_PROFILES["default"].items() if k != (1, 7)}
    for fn in (
        lambda: greedy_schedule(inst, incomplete, 200),
        lambda: cpsat_schedule(inst, incomplete, 200),
        lambda: validate_capacity(inst, {(1, 7): -1}),
        lambda: validate_capacity(inst, {(1, 7): "2"}),
    ):
        try:
            fn()
            assert False, "Expected ValueError for missing/invalid capacity"
        except ValueError:
            pass


def test_zero_and_insufficient_capacity_explicit():
    rows = [
        _base_row(1, "fuelling",  10, "2", 4, 1, 2, 0, 1, 0, 50, 1),
        _base_row(2, "push-back",  4, "",  7, 1, 1, 0, 1, 0, 50, 1),
    ]
    inst = parse_instance(rows)

    # Zero capacity
    zero_cap = build_capacity_from_overrides("default", {(1, 4): 0})
    g_zero = greedy_schedule(inst, zero_cap, 200)
    assert not g_zero.feasible
    assert g_zero.solver_status == "INFEASIBLE"
    assert not check_schedule(inst, g_zero, zero_cap, horizon=200).passed

    # Insufficient capacity (needs 2, cap=1)
    low_cap = build_capacity_from_overrides("default", {(1, 4): 1})
    outcome = solve_schedule(inst, low_cap, 200, time_limit_sec=2.0)
    assert not outcome.success
    assert outcome.selected_algorithm is None
    assert not outcome.validation["passed"]


def test_exhausted_horizon_explicit():
    inst = _minimal_instance()
    cap = dict(CAPACITY_PROFILES["default"])
    # Chain needs 10 + 4 = 14 min, horizon = 12 is too small
    g = greedy_schedule(inst, cap, horizon=12)
    assert not g.feasible
    assert g.solver_status == "HORIZON_EXHAUSTED"
    assert not check_schedule(inst, g, cap, horizon=12).passed

    outcome = solve_schedule(inst, cap, horizon=12, time_limit_sec=2.0)
    assert not outcome.success
    assert outcome.selected_algorithm is None
    assert not outcome.validation["passed"]


# ── critical path ─────────────────────────────────────────────────────────────

def test_critical_path_chain():
    inst = _minimal_instance()
    inst.tasks[1].duration = 5
    inst.tasks[2].duration = 4
    inst.tasks[2].target = 10
    cp = compute_critical_path(inst)
    assert cp[1] == 0
    assert cp[2] == 5


def test_critical_path_impossible():
    inst = _minimal_instance()
    inst.tasks[1].duration = 15
    inst.tasks[2].target = 5
    cp = compute_critical_path(inst)
    metrics = pushback_cp_metrics(inst, cp)
    assert metrics[0]["nominal_lb_tardiness"] == max(0, cp[2] - 5)


# ── greedy & solver tests ─────────────────────────────────────────────────────

def test_greedy_respects_precedence():
    inst = _minimal_instance()
    inst.tasks[1].duration = 10
    cap = dict(CAPACITY_PROFILES["default"])
    sched = greedy_schedule(inst, cap, 200)
    assert sched.feasible
    assert sched.intervals[2].start >= sched.intervals[1].finish


def test_greedy_resource_contention():
    """Two turnarounds needing same SP1/type4 resource at capacity=1 cannot overlap."""
    rows = [
        _base_row(1, "fuelling",  10, "3", 4, 1, 1, 0, 1, 0, 50, 1),
        _base_row(2, "fuelling",  10, "4", 4, 1, 1, 0, 2, 0, 50, 2),
        _base_row(3, "push-back",  4, "",  7, 1, 1, 0, 1, 0, 50, 1),
        _base_row(4, "push-back",  4, "",  7, 1, 1, 0, 2, 0, 50, 2),
    ]
    inst = parse_instance(rows)
    cap = build_capacity_from_overrides("default", {(1, 4): 1})
    sched = greedy_schedule(inst, cap, 200)
    assert sched.feasible
    s1, f1 = sched.intervals[1].start, sched.intervals[1].finish
    s2, f2 = sched.intervals[2].start, sched.intervals[2].finish
    overlap = not (f1 <= s2 or f2 <= s1)
    assert not overlap, f"Resource overlap: [{s1},{f1}) and [{s2},{f2})"


def test_greedy_impossible_target():
    inst = _minimal_instance()
    inst.tasks[1].duration = 100
    inst.tasks[2].target = 5
    cap = dict(CAPACITY_PROFILES["default"])
    sched = greedy_schedule(inst, cap, 500)
    check = check_schedule(inst, sched, cap, horizon=500)
    assert check.passed, check.summary()
    assert sched.intervals[2].start >= inst.tasks[2].release


def test_invalid_input_missing_column():
    rows = [{"idOperation": "1", "operationName": "x"}]
    try:
        parse_instance(rows)
        assert False
    except ValueError as e:
        assert "Missing columns" in str(e)


def test_fallback_preserves_greedy_metadata_and_structured_output():
    inst = _minimal_instance()
    cap = dict(CAPACITY_PROFILES["default"])
    g = greedy_schedule(inst, cap, 200)
    assert g.method == "greedy"

    # Simulate CP-SAT returning UNKNOWN -> fallback must NOT mutate g.method
    fb = cpsat_schedule(inst, cap, 200, greedy_hint=g, allow_fallback=True)
    assert g.method == "greedy"
    assert fb.feasible

    # Mock cpsat_schedule inside solve_schedule failing -> outcome uses greedy fallback cleanly
    failed_cpsat = Schedule(
        intervals={}, method="cpsat(UNKNOWN)", profile="default",
        total_tardiness=0, num_late=0, pushback_details=[],
        algorithm="cpsat", solver_status="UNKNOWN", feasible=False, runtime_s=0.1,
        error="simulated timeout",
    )
    with patch("engine.cpsat_solver.cpsat_schedule", return_value=failed_cpsat):
        outcome = solve_schedule(inst, cap, 200, target_buffer=5)
    assert outcome.success
    assert outcome.selected_algorithm == "greedy"
    assert outcome.fallback_used is True
    assert outcome.selected_schedule.method == "greedy"
    assert outcome.candidates["cpsat"]["solver_status"] == "UNKNOWN"
    assert outcome.validation["passed"] is True
    assert len(outcome.task_intervals) == 2
    assert outcome.kpis["target_buffer"] == 5
    assert len(outcome.kpis["per_pushback"]) == 1


# ── checker tests ─────────────────────────────────────────────────────────────

def test_checker_passes_valid():
    inst = _minimal_instance()
    cap = dict(CAPACITY_PROFILES["default"])
    sched = greedy_schedule(inst, cap, 200)
    result = check_schedule(inst, sched, cap, horizon=200)
    assert result.passed, result.summary()


def test_checker_detects_precedence_violation():
    inst = _minimal_instance()
    bad_intervals = {
        1: Interval(task_id=1, start=0, finish=10),
        2: Interval(task_id=2, start=5, finish=9),
    }
    cap = dict(CAPACITY_PROFILES["default"])
    bad_sched = Schedule(
        intervals=bad_intervals, method="test", profile="default",
        total_tardiness=0, num_late=0, pushback_details=[]
    )
    result = check_schedule(inst, bad_sched, cap)
    assert not result.passed
    assert any("recedence" in v for v in result.violations)


# ── disruption test ───────────────────────────────────────────────────────────

def test_fuel_shortage_reduces_capacity():
    inst = _minimal_instance()
    cap = dict(CAPACITY_PROFILES["default"])
    cp = compute_critical_path(inst)
    result = scenario_fuel_shortage(inst, cap, 200, cp, time_limit_sec=5.0)
    assert result.greedy_check_passed
    assert result.cpsat_check_passed
    assert result.outcome.success


# ── risk sim reproducibility & validation ─────────────────────────────────────

def test_risk_sim_reproducibility_and_metrics():
    inst = _minimal_instance()
    # Set tight target so tardiness vs shift difference is clearly exercised
    inst.tasks[1].target = 5
    inst.tasks[2].target = 5
    cap = dict(CAPACITY_PROFILES["default"])
    r1 = run_risk_simulation(inst, cap, 200, uncertainty_level="medium", n_runs=15, seed=99)
    r2 = run_risk_simulation(inst, cap, 200, uncertainty_level="medium", n_runs=15, seed=99)
    assert r1.all_runs_valid and r1.valid_runs == 15 and r1.failed_runs == 0
    assert r1.aggregate == r2.aggregate
    pa = r1.per_aircraft[0]
    assert "mean_additional_tardiness_vs_nominal" in pa
    assert "mean_pushback_shift_vs_nominal" in pa
    assert "total_mean_additional_tardiness_vs_nominal" in r1.aggregate


def test_risk_sim_reports_failed_runs_without_fake_delays():
    inst = _minimal_instance()
    # Nominal chain finishes at 14; horizon=15 allows nominal,
    # but positive Gamma arrival shifts / duration growth can exceed horizon=15!
    cap = dict(CAPACITY_PROFILES["default"])
    rr = run_risk_simulation(inst, cap, horizon=15, uncertainty_level="high", n_runs=25, seed=42)
    assert rr.valid_runs + rr.failed_runs == 25
    assert rr.failed_runs > 0
    assert rr.all_runs_valid is False
    assert len(rr.failure_details) > 0
    if rr.valid_runs > 0:
        # Must never contain sentinel like horizon + 999
        assert rr.per_aircraft[0]["mean_sample_start"] <= 15


# ── runner ────────────────────────────────────────────────────────────────────

def run_all_tests():
    tests = [
        test_valid_instance,
        test_duplicate_id_raises,
        test_cycle_detection,
        test_bad_sp_raises,
        test_cross_turnaround_link_raises,
        test_zero_duration_raises,
        test_turnaround_missing_pushback_raises,
        test_turnaround_inconsistent_stand_release_target_raises,
        test_disconnected_task_not_leading_to_pushback_raises,
        test_missing_or_invalid_capacity_rejected,
        test_zero_and_insufficient_capacity_explicit,
        test_exhausted_horizon_explicit,
        test_critical_path_chain,
        test_critical_path_impossible,
        test_greedy_respects_precedence,
        test_greedy_resource_contention,
        test_greedy_impossible_target,
        test_invalid_input_missing_column,
        test_fallback_preserves_greedy_metadata_and_structured_output,
        test_checker_passes_valid,
        test_checker_detects_precedence_violation,
        test_fuel_shortage_reduces_capacity,
        test_risk_sim_reproducibility_and_metrics,
        test_risk_sim_reports_failed_runs_without_fake_delays,
    ]
    passed = 0
    failed = 0
    for t in tests:
        try:
            t()
            print(f"  PASS  {t.__name__}")
            passed += 1
        except Exception as e:
            print(f"  FAIL  {t.__name__}: {e}")
            failed += 1
    print(f"\n{passed + failed} tests: {passed} passed, {failed} failed")
    return failed == 0


if __name__ == "__main__":
    ok = run_all_tests()
    sys.exit(0 if ok else 1)
