import numpy as np
import pandas as pd
import pytest
from fastapi import HTTPException

from app.api.routes import api as routes
from app.repositories import store


SECTION = {
    "id": "T1",
    "name": "Turn 1",
    "kind": "corner",
    "start": 40.0,
    "end": 120.0,
    "apex": 80.0,
}


def _record(driver, lap, speed, validity="valid"):
    distance = np.arange(0.0, 201.0, 5.0)
    trace = pd.DataFrame({
        "Distance": distance,
        "X": distance,
        "Y": np.zeros_like(distance),
        "Speed": np.full_like(distance, speed),
        "Throttle": np.full_like(distance, 80.0),
        "Brake": np.zeros_like(distance),
        "nGear": np.full_like(distance, 4.0),
    })
    return {
        "metadata": {
            "driver": driver,
            "lap": lap,
            "lap_time_s": 90.0 + lap,
            "compound": "SYNTHETIC_SOFT",
            "tyre_age": 1.0,
            "lap_validity": validity,
        },
        "trace": trace,
    }


@pytest.fixture
def telemetry_records(monkeypatch):
    records = [
        _record("SYN_A", 4, 100.0),
        _record("SYN_A", 5, 120.0, "invalid"),
        _record("SYN_B", 8, 110.0),
    ]
    monkeypatch.setattr(routes, "_ctx", lambda *_args: ({}, {}, [SECTION]))
    monkeypatch.setattr(routes.store, "load_lap_telemetry", lambda *_args: records)
    return records


def test_telemetry_lap_options_only_include_valid_section_covering_laps(telemetry_records):
    response = routes.telemetry_laps(
        year=2025,
        gp="SYNTHETIC GP",
        session="SYNTHETIC Qualifying",
        section_id="T1",
        drivers="SYN_A,SYN_B",
    )

    assert response["laps"]["SYN_A"] == [{
        "lap": 4,
        "lap_time_s": 94.0,
        "compound": "SYNTHETIC_SOFT",
        "tyre_age": 1.0,
        "lap_validity": "valid",
    }]
    assert response["laps"]["SYN_B"][0]["lap"] == 8


def test_comparison_returns_metrics_and_trace_from_the_selected_laps(telemetry_records):
    response = routes.telemetry_comparison(
        year=2025,
        gp="SYNTHETIC GP",
        session="SYNTHETIC Qualifying",
        section_id="T1",
        driver="SYN_A",
        lap=4,
        reference_driver="SYN_B",
        reference_lap=8,
    )

    assert response["driver"]["metadata"]["lap"] == 4
    assert response["reference"]["metadata"]["lap"] == 8
    assert response["driver"]["metrics"]["min_kph"] == pytest.approx(100.0)
    assert response["reference"]["metrics"]["min_kph"] == pytest.approx(110.0)
    assert response["driver"]["trace"]["Distance"][0] == 0.0
    assert response["driver"]["trace"]["Distance"] == response["reference"]["trace"]["Distance"]
    np.testing.assert_allclose(np.diff(response["driver"]["trace"]["Distance"]), 5.0)
    assert response["driver"]["trace"]["Speed"]

def test_openf1_brake_percentage_is_normalized_to_the_common_signal_range():
    frame = pd.DataFrame({"Distance": [0.0, 5.0, 10.0], "Brake": [0.0, 50.0, 100.0]})

    normalized = store._lap_relative_distance(
        frame,
        {"source": "openf1", "distance_unit": "m"},
    )

    assert normalized["Brake"].tolist() == [0.0, 0.5, 1.0]
    assert frame["Brake"].tolist() == [0.0, 50.0, 100.0]


def test_comparison_endpoint_serializes_selected_lap_traces(telemetry_records):
    from fastapi.testclient import TestClient

    from app.main import app

    response = TestClient(app).get(
        "/api/analysis/telemetry-comparison",
        params={
            "year": 2025,
            "gp": "SYNTHETIC GP",
            "session": "SYNTHETIC Qualifying",
            "section_id": "T1",
            "driver": "SYN_A",
            "lap": 4,
            "reference_driver": "SYN_B",
            "reference_lap": 8,
        },
    )

    assert response.status_code == 200
    assert response.json()["driver"]["metadata"]["lap"] == 4
    assert response.json()["reference"]["trace"]["Speed"][0] == 110.0


def test_coach_uses_backend_computed_selected_lap_evidence(telemetry_records, monkeypatch):
    captured = {}

    def fake_ask(question, evidence, model=None):
        captured.update(question=question, evidence=evidence, model=model)
        return {"llm": True, "answer": "SYNTHETIC coaching"}

    monkeypatch.setattr(routes.ai, "ask", fake_ask)
    response = routes.telemetry_coach(routes.TelemetryCoachReq(
        year=2025,
        gp="SYNTHETIC GP",
        session="SYNTHETIC Qualifying",
        section_id="T1",
        driver="SYN_A",
        lap=4,
        reference_driver="SYN_B",
        reference_lap=8,
        model="gemini-synthetic-flash",
    ))

    assert response == {"llm": True, "answer": "SYNTHETIC coaching"}
    assert captured["model"] == "gemini-synthetic-flash"
    assert captured["evidence"]["target_driver"]["measured_metrics"]["min_kph"] == pytest.approx(100.0)
    assert captured["evidence"]["reference_driver"]["measured_metrics"]["min_kph"] == pytest.approx(110.0)
    assert "relative to the reference driver" in captured["question"]


def test_comparison_rejects_identical_drivers():
    with pytest.raises(HTTPException) as error:
        routes._telemetry_comparison(
            2025, "SYNTHETIC GP", "SYNTHETIC Qualifying", "T1",
            "SYN_A", 4, "SYN_A", 8,
        )
    assert error.value.detail == "select two different drivers"
