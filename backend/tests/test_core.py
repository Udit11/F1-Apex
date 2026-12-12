"""All data in this file is SYNTHETIC test fixture data (stadium-shaped track). Never used by the app."""
import numpy as np, pandas as pd
import pytest
from app.services import circuit_service as cs, corner_analysis_service as ca, driver_evaluation_service as de, tyre_analysis_service as ta, race_strategy_service as rs

def synthetic_track(corner_speed=80.0):
    R, S = 100.0, 500.0; L = 2 * S + 2 * np.pi * R; s = np.arange(0, L, 5.0); x = np.zeros_like(s); y = np.zeros_like(s); v = np.full_like(s, 250.0)
    for i, d in enumerate(s):
        if d < S: x[i], y[i] = d, 0
        elif d < S + np.pi * R: a = (d - S) / R; x[i], y[i] = S + R * np.sin(a), R - R * np.cos(a); v[i] = corner_speed
        elif d < 2 * S + np.pi * R: x[i], y[i] = S - (d - S - np.pi * R), 2 * R
        else: a = (d - 2 * S - np.pi * R) / R; x[i], y[i] = -R * np.sin(a), 2 * R - R + R * np.cos(a); v[i] = corner_speed
    return pd.DataFrame({"Distance": s, "X": x * 10, "Y": y * 10, "Speed": v, "Throttle": 100.0, "Brake": 0.0, "nGear": 4.0})

def test_segmentation_finds_two_corners():
    secs = cs.segment(cs.to_grid(synthetic_track()))
    assert [s["kind"] for s in secs].count("corner") == 2 and [s["kind"] for s in secs].count("straight") >= 2

def test_slower_driver_loses_time_in_corner():
    fast, slow = synthetic_track(90), synthetic_track(80); secs = cs.segment(cs.to_grid(fast))
    an = ca.analyse_field({"FAST": cs.to_grid(fast), "SLOW": cs.to_grid(slow)}, secs, ["SLOW"], {})
    c = next(a for a in an if a["section"]["kind"] == "corner")
    assert c["best_driver"] == "FAST" and c["team"]["SLOW"]["status"] == "weakness" and c["team"]["SLOW"]["loss_to_best_s"] > 0.03

def test_field_analysis_excludes_traces_that_do_not_cover_a_section():
    section = {"start": 10.0, "end": 20.0, "kind": "corner", "apex": 15.0}
    complete = pd.DataFrame({
        "Distance": [0.0, 5.0, 10.0, 15.0, 20.0, 25.0],
        "Speed": [100.0, 105.0, 110.0, 115.0, 120.0, 125.0],
    })
    partial = complete[complete["Distance"] <= 15.0]

    analysis = ca.analyse_field(
        {"COMPLETE": complete, "PARTIAL": partial}, [section], ["PARTIAL"], {},
    )

    assert len(analysis) == 1
    assert analysis[0]["coverage"] == {
        "available_drivers": ["COMPLETE"],
        "excluded_drivers": ["PARTIAL"],
    }
    assert set(analysis[0]["metrics"]) == {"COMPLETE"}
    assert analysis[0]["team"] == {}
    assert ca.analyse_field({"PARTIAL": partial}, [section], [], {}) == []

def test_brake_point_is_reported_only_when_onset_precedes_corner_entry():
    distance = np.arange(0.0, 601.0, 5.0)
    trace = pd.DataFrame({
        "Distance": distance,
        "Speed": np.full_like(distance, 180.0),
        "Throttle": np.full_like(distance, 100.0),
        "Brake": (distance >= 220.0).astype(float),
        "nGear": np.full_like(distance, 4.0),
    })
    section = {"start": 300.0, "end": 500.0, "kind": "corner", "apex": 400.0}

    assert ca.section_metrics(trace, section)["brake_point_m_before_entry"] == 80.0

    late_braking = trace.copy()
    late_braking["Brake"] = (distance >= 320.0).astype(float)
    assert ca.section_metrics(late_braking, section)["brake_point_m_before_entry"] is None

def test_section_metrics_interpolate_boundaries_and_integrate_distance():
    trace = pd.DataFrame({
        "Distance": [0.0, 10.0, 20.0],
        "Speed": [100.0, 200.0, 300.0],
        "Throttle": [0.0, 50.0, 100.0],
        "Brake": [0.0, 0.0, 0.0],
        "nGear": [3.0, 4.0, 5.0],
    })
    section = {"start": 5.0, "end": 15.0, "kind": "corner", "apex": 10.0}

    metrics = ca.section_metrics(trace, section)

    assert metrics["entry_kph"] == pytest.approx(150.0)
    assert metrics["exit_kph"] == pytest.approx(250.0)
    inverse_velocity = 1 / (np.array([150.0, 200.0, 250.0]) / 3.6)
    expected_time = np.sum((inverse_velocity[:-1] + inverse_velocity[1:]) * 0.5 * 5.0)
    assert metrics["time_s"] == pytest.approx(expected_time)
    assert metrics["throttle_pickup_m_after_apex"] == pytest.approx(8.0)

def test_incomplete_telemetry_does_not_extrapolate_or_index_empty_sections():
    partial = pd.DataFrame({
        "Distance": [0.0, 5.0],
        "X": [0.0, 1.0],
        "Y": [0.0, 1.0],
        "Speed": [100.0, 110.0],
    })
    grid = cs.to_grid(partial)

    assert grid["Distance"].tolist() == [0.0]
    with pytest.raises(ValueError, match="does not cover the section"):
        ca.section_metrics(grid, {
            "start": 10.0, "end": 20.0, "kind": "corner", "apex": 15.0,
        })

    empty = cs.to_grid(partial.iloc[:1])
    assert empty.empty

def test_tyre_degradation_recovers_slope():
    n = 15; laps = pd.DataFrame({"Driver": "X", "Stint": 1, "Compound": "MEDIUM", "TyreLife": np.arange(1, n + 1), "LapTimeS": 90 + 0.1 * np.arange(1, n + 1), "IsAccurate": True, "TrackStatus": "1"})
    d = ta.degradation(laps)[0]; assert abs(d["deg_s_per_lap"] - 0.1) < 1e-6

def test_openf1_tyre_fit_excludes_extreme_unflagged_lap():
    laps = pd.DataFrame({
        "Driver": ["X"] * 7,
        "Source": ["openf1"] * 7,
        "Stint": [1] * 7,
        "Compound": ["MEDIUM"] * 7,
        "TyreLife": np.arange(1, 8),
        "LapTimeS": [90, 91, 92, 93, 94, 95, 150],
        "IsPitOutLap": [False] * 7,
    })

    fit = ta.degradation(laps)[0]

    assert fit["laps"] == 6
    assert fit["deg_s_per_lap"] == pytest.approx(1.0)

def test_strategy_requires_two_compounds_and_sorted():
    r = rs.simulate({"SOFT": {"base_s": 90, "deg_s_per_lap": .15}, "HARD": {"base_s": 91, "deg_s_per_lap": .05}}, 58)
    assert all(len(set(x["compounds"])) > 1 for x in r) and r == sorted(r, key=lambda x: x["race_time_s"])

def test_driver_evaluation_handles_missing_section_ranks():
    analysis = [{
        "section": {"kind": "corner"},
        "metrics": {
            "NOR": {"min_kph": 100.0},
            "PIA": {"min_kph": 105.0},
            "GAS": {"min_kph": 110.0},
        },
        "ranking": [{"driver": "NOR", "delta_to_best_s": 0.0}],
    }]

    scores = de.scorecard(
        analysis,
        {"NOR": 83.2, "PIA": 83.3},
        [],
        ["NOR", "PIA", "GAS"],
        {"NOR": "McLaren", "PIA": "McLaren", "GAS": "Synthetic Team"},
    )

    assert scores["NOR"]["low_speed_corners"]["score"] == 1.0
    assert scores["PIA"]["low_speed_corners"] == {"score": None, "mean_loss_s": None}
    assert scores["GAS"]["low_speed_corners"] == {"score": None, "mean_loss_s": None}
