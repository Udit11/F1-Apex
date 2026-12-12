import json
import threading
from datetime import datetime, timedelta, timezone
import pandas as pd
import pytest
from app.services import fastf1_service as ff
from app.services import schedule_service as schedule
from app.services import carry_forward_service as carry
from app.repositories import store

def test_latest_completed_and_seasons():
    ev = [{"name": "A", "date_utc": "2025-11-30T14:00:00+00:00"}, {"name": "B", "date_utc": "2025-12-07T13:00:00+00:00"}, {"name": "C", "date_utc": "2026-03-01T04:00:00+00:00"}]
    now = datetime(2025, 12, 10, tzinfo=timezone.utc)
    assert ff.pick_latest_completed(ev, now)["name"] == "B" and ff.pick_latest_completed(ev, datetime(2025, 1, 1, tzinfo=timezone.utc)) is None
    assert ff.available_seasons(2018, now)[0] == 2025 and ff.available_seasons(2018, now)[-1] == 2018


def synthetic_event(name, sessions):
    """SYNTHETIC fixed schedule for schedule-helper tests; never production data."""
    return {"name": name, "session_schedule": [
        {"name": session_name, "date_utc": f"2025-06-{day:02d}T{hour:02d}:00:00+00:00"}
        for day, hour, session_name in sessions
    ]}


def test_current_weekend_and_last_session_after_fp2():
    event = synthetic_event("SYNTHETIC GP", [
        (13, 10, "Practice 1"), (13, 14, "Practice 2"),
        (14, 10, "Practice 3"), (14, 14, "Qualifying"), (15, 14, "Race"),
    ])
    now = datetime(2025, 6, 13, 15, 15, tzinfo=timezone.utc)
    assert schedule.current_weekend([event], now) == event
    assert [s["name"] for s in schedule.completed_sessions(event, now)] == ["Practice 1", "Practice 2"]
    assert schedule.last_completed_session(event, now)["session"]["name"] == "Practice 2"
    local_now = datetime(2025, 6, 13, 20, 45, tzinfo=timezone(timedelta(hours=5, minutes=30)))
    assert schedule.last_completed_session(event, local_now)["session"]["name"] == "Practice 2"


def test_qualifying_running_uses_fp3_as_last_completed():
    event = synthetic_event("SYNTHETIC GP", [
        (13, 10, "Practice 1"), (13, 14, "Practice 2"),
        (14, 8, "Practice 3"), (14, 10, "Qualifying"), (15, 14, "Race"),
    ])
    now = datetime(2025, 6, 14, 11, 0, tzinfo=timezone.utc)
    assert schedule.last_completed_session(event, now)["session"]["name"] == "Practice 3"
    assert next(s for s in schedule.session_states(event, now) if s["name"] == "Qualifying")["state"] == "running"


def test_qualifying_is_latest_after_completion_threshold():
    event = synthetic_event("SYNTHETIC GP", [
        (13, 10, "Practice 1"), (13, 14, "Practice 2"),
        (14, 8, "Practice 3"), (14, 14, "Qualifying"), (15, 14, "Race"),
    ])
    now = datetime(2025, 6, 14, 15, 15, tzinfo=timezone.utc)
    assert schedule.last_completed_session(event, now)["session"]["name"] == "Qualifying"


def test_race_completion_and_closed_weekend_fallback():
    event = synthetic_event("SYNTHETIC GP", [
        (13, 10, "Practice 1"), (13, 14, "Practice 2"), (14, 14, "Qualifying"), (15, 14, "Race"),
    ])
    now = datetime(2025, 6, 15, 17, 0, tzinfo=timezone.utc)
    assert schedule.last_completed_session(event, now)["session"]["name"] == "Race"
    closed = datetime(2025, 6, 17, 14, 0, tzinfo=timezone.utc)
    assert not schedule.weekend_is_open(event, closed)
    assert schedule.current_weekend([event], closed) == event


def test_monday_before_next_weekend_falls_back_to_previous():
    previous = synthetic_event("SYNTHETIC PREVIOUS GP", [
        (13, 10, "Practice 1"), (13, 14, "Practice 2"), (14, 10, "Qualifying"), (14, 14, "Race"),
    ])
    following = synthetic_event("SYNTHETIC NEXT GP", [
        (20, 10, "Practice 1"), (20, 14, "Practice 2"), (21, 14, "Qualifying"), (22, 14, "Race"),
    ])
    now = datetime(2025, 6, 16, 15, 0, tzinfo=timezone.utc)
    chosen = schedule.current_weekend([previous, following], now)
    assert chosen == previous
    assert not schedule.weekend_is_open(previous, now)
    selection = schedule.last_completed_session(following, now, previous)
    assert selection["session"]["name"] == "Race"
    assert selection["fallback"] is True and "Practice 1" in selection["fallback_reason"]


def test_sprint_schedule_uses_names_and_chronological_order():
    event = synthetic_event("SYNTHETIC SPRINT GP", [
        (13, 10, "Practice 1"), (13, 14, "Sprint Qualifying"), (14, 10, "Sprint"),
        (14, 14, "Qualifying"), (15, 14, "Race"),
    ])
    now = datetime(2025, 6, 13, 15, 0, tzinfo=timezone.utc)
    assert schedule.last_completed_session(event, now)["session"]["name"] == "Sprint Qualifying"
    assert [s["name"] for s in schedule.completed_sessions(event, now)] == ["Practice 1", "Sprint Qualifying"]


def test_january_falls_back_to_previous_season_final_weekend():
    final = synthetic_event("SYNTHETIC FINAL GP", [
        (28, 10, "Practice 1"), (28, 14, "Qualifying"), (29, 14, "Race"),
    ])
    final["session_schedule"] = [
        {"name": row["name"], "date_utc": row["date_utc"].replace("2025-06-", "2025-11-")}
        for row in final["session_schedule"]
    ]
    now = datetime(2026, 1, 2, tzinfo=timezone.utc)
    assert schedule.current_weekend([final], now) == final


def test_schedule_rejects_naive_now():
    event = synthetic_event("SYNTHETIC GP", [(13, 10, "Practice 1")])
    try:
        schedule.completed_sessions(event, datetime(2025, 6, 13, 12))
    except ValueError as exc:
        assert "timezone-aware" in str(exc)
    else:
        raise AssertionError("naive now should be rejected")

def test_ingested_sessions_and_config(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "RAW", tmp_path / "raw"); monkeypatch.setattr(store, "_cfg_path", lambda: tmp_path / "c.json")
    for n in ("Race", "Practice 1", "Qualifying"):
        d = store.session_dir(2025, "Abu Dhabi Grand Prix", n)
        (d / "telemetry").mkdir(parents=True)
        (d / "metadata.json").write_text(json.dumps({"session": n}))
        (d / "laps.parquet").touch()
        (d / "telemetry" / "X_fastest.parquet").touch()
    assert store.ingested_sessions(2025, "Abu Dhabi Grand Prix") == ["Practice 1", "Qualifying", "Race"]
    assert store.get_config() == {"team": None, "prospects": []}
    assert store.set_config({"team": "X", "prospects": list("ABCD")})["prospects"] == ["A", "B", "C"]


def test_legacy_telemetry_distance_is_normalized_when_loaded(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "RAW", tmp_path)
    directory = store.session_dir(2025, "SYNTHETIC GP", "Qualifying") / "telemetry"
    directory.mkdir(parents=True)
    frame = pd.DataFrame({
        "Distance": [100.0, 110.0, 120.0],
        "X": [1.0, 2.0, 3.0],
        "Y": [4.0, 5.0, 6.0],
        "Speed": [100.0, 110.0, 120.0],
    })
    metadata = {"source": "openf1", "driver": "SYN", "lap": 1, "lap_time_s": 90.0}
    frame.to_parquet(directory / "SYN_fastest.parquet", index=False)
    (directory / "SYN_fastest.json").write_text(json.dumps(metadata))
    frame.to_parquet(directory / "SYN_lap_001.parquet", index=False)
    (directory / "SYN_lap_001.json").write_text(json.dumps(metadata))

    fastest, _ = store.load_fastest_tel(2025, "SYNTHETIC GP", "Qualifying")
    laps = store.load_lap_telemetry(2025, "SYNTHETIC GP", "Qualifying")

    assert fastest["SYN"]["Distance"].tolist() == [0.0, 1.0, 2.0]
    assert laps[0]["trace"]["Distance"].tolist() == [0.0, 1.0, 2.0]


def test_context_api_selects_latest_completed_session(monkeypatch):
    from fastapi.testclient import TestClient
    from app.api.routes import api as routes
    from app.main import app

    fixed_now = datetime(2025, 6, 13, 15, 15, tzinfo=timezone.utc)

    class FixedDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return fixed_now

    current = synthetic_event("SYNTHETIC GP", [
        (13, 10, "Practice 1"), (13, 14, "Practice 2"), (14, 14, "Qualifying"), (15, 14, "Race"),
    ])
    previous = synthetic_event("SYNTHETIC PREVIOUS GP", [
        (6, 10, "Practice 1"), (6, 14, "Practice 2"), (7, 14, "Qualifying"), (8, 14, "Race"),
    ])
    monkeypatch.setattr(routes, "datetime", FixedDateTime)
    monkeypatch.setattr(routes.ff, "list_events", lambda year: [current] if year == 2025 else [previous])
    monkeypatch.setattr(routes, "_queue_completed", lambda *args: None)
    monkeypatch.setattr(store, "has_ingested_session", lambda year, gp, name: name == "Practice 2")
    monkeypatch.setattr(store, "session_metadata", lambda *args: {})
    monkeypatch.setattr(store, "get_config", lambda: {"team": None, "prospects": []})
    response = TestClient(app).get("/api/context")
    assert response.status_code == 200
    payload = response.json()
    assert payload["event"]["name"] == "SYNTHETIC GP"
    assert payload["session"]["name"] == "Practice 2"
    assert payload["weekend_state"] == "in_progress"
    race_response = TestClient(app).get(
        "/api/strategy?year=2025&gp=SYNTHETIC%20GP&total_laps=50&sessions=Race"
    )
    assert race_response.status_code == 200
    assert race_response.json()["sessions_used"] == []
    assert race_response.json()["strategies"] == []


def test_tyre_and_strategy_api_use_all_completed_prerace_sessions(monkeypatch):
    from fastapi.testclient import TestClient
    from app.api.routes import api as routes
    from app.main import app

    event = synthetic_event("SYNTHETIC GP", [
        (13, 10, "Practice 1"),
        (13, 14, "Practice 2"),
        (14, 10, "Qualifying"),
        (15, 14, "Race"),
    ])
    scheduled_states = [
        {"name": "Practice 1", "state": "completed"},
        {"name": "Practice 2", "state": "completed"},
        {"name": "Qualifying", "state": "completed"},
        {"name": "Race", "state": "upcoming"},
    ]
    compound_by_session = {
        "Practice 1": "SOFT",
        "Practice 2": "MEDIUM",
        "Qualifying": "HARD",
        "Race": "SOFT",
    }
    loaded_sessions = []

    def load_laps(_year, _gp, session):
        loaded_sessions.append(session)
        compound = compound_by_session[session]
        return pd.DataFrame({
            "Driver": ["SYN"] * 5,
            "Stint": [1] * 5,
            "Compound": [compound] * 5,
            "TyreLife": [1, 2, 3, 4, 5],
            "LapTimeS": [90.0, 90.1, 90.2, 90.3, 90.4],
            "IsAccurate": [True] * 5,
            "PitInTimeS": [None] * 5,
            "PitOutTimeS": [None] * 5,
            "TrackStatus": ["1"] * 5,
        })

    monkeypatch.setattr(routes, "_event", lambda _year, _gp: event)
    monkeypatch.setattr(routes.schedule, "session_states", lambda _event, _now: scheduled_states)
    monkeypatch.setattr(
        store,
        "has_ingested_laps",
        lambda _year, _gp, session: session in compound_by_session and session != "Race",
    )
    monkeypatch.setattr(store, "load_laps", load_laps)
    monkeypatch.setattr(
        store,
        "session_metadata",
        lambda _year, _gp, session: {
            "source": "openf1",
            "source_by_dataset": {"laps": "openf1"},
        },
    )

    client = TestClient(app)
    tyre_response = client.get("/api/tyres?year=2025&gp=SYNTHETIC%20GP")
    strategy_response = client.get(
        "/api/strategy?year=2025&gp=SYNTHETIC%20GP&total_laps=30"
    )

    assert tyre_response.status_code == 200
    tyres = tyre_response.json()
    assert tyres["sessions_used"] == ["Practice 1", "Practice 2", "Qualifying"]
    assert {row["session"] for row in tyres["stints"]} == set(tyres["sessions_used"])
    assert {row["source"] for row in tyres["stints"]} == {"openf1"}
    assert set(tyres["compound_models"]) == {"SOFT", "MEDIUM", "HARD"}

    assert strategy_response.status_code == 200
    strategy = strategy_response.json()
    assert strategy["sessions_used"] == ["Practice 1", "Practice 2", "Qualifying"]
    assert strategy["sources_by_session"] == {
        "Practice 1": "openf1",
        "Practice 2": "openf1",
        "Qualifying": "openf1",
    }
    assert strategy["strategies"]
    assert "Race" not in loaded_sessions

    scoped = client.get(
        "/api/tyres?year=2025&gp=SYNTHETIC%20GP&sessions=Practice%202%2CRace"
    )
    assert scoped.status_code == 200
    assert scoped.json()["sessions_used"] == ["Practice 2"]
    assert {row["session"] for row in scoped.json()["stints"]} == {"Practice 2"}


def test_qualifying_is_analysable_while_race_is_running(monkeypatch):
    from fastapi.testclient import TestClient
    from app.api.routes import api as routes
    from app.main import app

    fixed_now = datetime(2025, 6, 14, 15, 0, tzinfo=timezone.utc)

    class FixedDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return fixed_now

    event = synthetic_event("SYNTHETIC GP", [
        (13, 10, "Practice 1"), (13, 14, "Qualifying"), (14, 14, "Race"),
    ])
    trace = pd.DataFrame({
        "Distance": [0.0, 5.0, 10.0],
        "X": [0.0, 1.0, 2.0],
        "Y": [0.0, 1.0, 0.0],
    })
    monkeypatch.setattr(routes, "datetime", FixedDateTime)
    monkeypatch.setattr(routes, "_event", lambda year, gp: event)
    monkeypatch.setattr(routes, "_queue_completed", lambda *args: None)
    monkeypatch.setattr(store, "has_ingested_session", lambda year, gp, name: name == "Qualifying")
    monkeypatch.setattr(store, "session_metadata", lambda *args: {})
    monkeypatch.setattr(store, "load_fastest_tel", lambda *args: (
        {"DRV": trace}, {"DRV": {"lap_time_s": 90.0, "team": "SYNTHETIC TEAM"}},
    ))
    monkeypatch.setattr(routes.cs, "to_grid", lambda frame: frame)
    monkeypatch.setattr(routes.cs, "segment", lambda frame: [])

    status = routes.weekend_status(2025, "SYNTHETIC GP")
    states = {item["name"]: item["state"] for item in status["sessions"]}
    assert states["Qualifying"] == "ingested"
    assert states["Race"] == "running"
    response = TestClient(app).get(
        "/api/circuit?year=2025&gp=SYNTHETIC%20GP&session=Qualifying"
    )
    assert response.status_code == 200


def test_context_defaults_to_latest_ingested_and_holds_unconfirmed_race(monkeypatch):
    from fastapi.testclient import TestClient
    from app.api.routes import api as routes
    from app.main import app

    fixed_now = datetime(2025, 6, 15, 15, 0, tzinfo=timezone.utc)

    class FixedDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return fixed_now

    event = synthetic_event("SYNTHETIC GP", [
        (13, 10, "Practice 1"), (14, 14, "Qualifying"), (15, 14, "Race"),
    ])
    monkeypatch.setattr(routes, "datetime", FixedDateTime)
    monkeypatch.setattr(routes.ff, "list_events", lambda year: [dict(event)])
    monkeypatch.setattr(store, "has_ingested_session", lambda year, gp, name: name != "Race")
    monkeypatch.setattr(store, "has_ingested_laps", lambda year, gp, name: name != "Race")
    monkeypatch.setattr(store, "session_metadata", lambda *args: {})
    monkeypatch.setattr(routes, "JOBS", {})
    monkeypatch.setattr(routes, "JOBS_LOCK", threading.Lock())
    response = TestClient(app).get("/api/context")
    assert response.status_code == 200
    payload = response.json()
    assert payload["session"]["name"] == "Qualifying"
    race = next(item for item in payload["upcoming_sessions"] if item["name"] == "Race")
    assert race["state"] == "running"
    assert race["last_error"] is None
    assert "2025|SYNTHETIC GP|Race" not in routes.JOBS


def test_refresh_all_skips_unconfirmed_race_but_queues_completed_sessions(monkeypatch):
    from fastapi import HTTPException
    from app.api.routes import api as routes

    fixed_now = datetime(2025, 6, 15, 15, 0, tzinfo=timezone.utc)

    class FixedDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return fixed_now

    event = synthetic_event("SYNTHETIC GP", [
        (13, 10, "Practice 1"), (14, 14, "Qualifying"), (15, 14, "Race"),
    ])
    queued = []
    monkeypatch.setattr(routes, "datetime", FixedDateTime)
    monkeypatch.setattr(routes, "_event", lambda year, gp: event)
    monkeypatch.setattr(store, "has_ingested_session", lambda *args: False)
    monkeypatch.setattr(routes, "_queue_session_ingest", lambda year, gp, item, force=False: queued.append(item["name"]) or {"state": "queued"})
    result = routes.ingest(routes.IngestReq(year=2025, gp="SYNTHETIC GP"))
    assert queued == ["Practice 1", "Qualifying"]
    assert result["skipped"] == []
    with pytest.raises(HTTPException) as exc:
        routes.ingest(routes.IngestReq(year=2025, gp="SYNTHETIC GP", session="Race"))
    assert "only completed sessions" in exc.value.detail


def test_unavailable_session_exposes_reason_and_retries(monkeypatch):
    from app.api.routes import api as routes

    item = {"name": "Qualifying", "date_utc": "2025-06-13T14:00:00+00:00"}
    job = {"state": "ingesting", "worker_active": True}
    calls = []

    def fake_ingest(*args):
        calls.append(args[2])
        if len(calls) == 1:
            raise ff.SessionUnavailableYet("No data for this session; try again in a few minutes.")

    monkeypatch.setattr(routes, "_run_session_process", fake_ingest)
    monkeypatch.setattr(routes.config, "SESSION_PUBLISH_RETRY_BACKOFF_SECONDS", (60,))
    scheduled = {}
    class FakeTimer:
        def __init__(self, delay, function, args):
            scheduled.update(delay=delay, function=function, args=args)
        def start(self):
            return None
    monkeypatch.setattr(routes.threading, "Timer", FakeTimer)
    monkeypatch.setattr(routes, "_ensure_ingest_worker", lambda: None)
    routes._ingest_session_job(2025, "SYNTHETIC GP", item, job)
    assert calls == ["Qualifying"]
    assert job["state"] == "unavailable_yet"
    assert job["last_error"] == "No data for this session; try again in a few minutes."
    assert job["retry_delay_s"] == 60
    assert scheduled["delay"] == 60


def test_unavailable_reason_is_exposed_by_weekend_status(monkeypatch):
    from app.api.routes import api as routes

    fixed_now = datetime(2025, 6, 13, 16, 0, tzinfo=timezone.utc)

    class FixedDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return fixed_now

    event = synthetic_event("SYNTHETIC GP", [
        (13, 10, "Practice 1"), (13, 14, "Qualifying"), (14, 14, "Race"),
    ])
    reason = "No data for this session; try again in a few minutes."
    monkeypatch.setattr(routes, "datetime", FixedDateTime)
    monkeypatch.setattr(routes, "_event", lambda year, gp: event)
    monkeypatch.setattr(routes, "_queue_completed", lambda *args: None)
    monkeypatch.setattr(routes, "JOBS", {
        "2025|SYNTHETIC GP|Qualifying": {
            "state": "unavailable_yet", "last_error": reason, "attempt": 1,
            "next_retry_at": "2025-06-13T16:01:00+00:00", "duration_s": 0.3,
        },
    })
    monkeypatch.setattr(store, "has_ingested_session", lambda *args: False)
    status = routes.weekend_status(2025, "SYNTHETIC GP")
    qualifying = next(item for item in status["sessions"] if item["name"] == "Qualifying")
    assert qualifying["state"] == "unavailable_yet"
    assert qualifying["last_error"] == reason
    assert qualifying["next_retry_at"] is not None


def test_auth_block_uses_long_backoff_and_is_exposed(monkeypatch):
    from app.api.routes import api as routes
    from app.services.sources.base import SourceRequiresAuthError

    item = {"name": "Qualifying", "date_utc": "2025-06-13T14:00:00+00:00"}
    job = {"state": "ingesting", "worker_active": True, "attempt": 1}
    monkeypatch.setattr(
        routes,
        "_run_session_process",
        lambda *args: (_ for _ in ()).throw(
            SourceRequiresAuthError("SYNTHETIC source restriction")
        ),
    )
    monkeypatch.setattr(routes.config, "AUTH_RETRY_BACKOFF_SECONDS", (300, 900, 3600))
    scheduled = {}

    class FakeTimer:
        def __init__(self, delay, function, args):
            scheduled.update(delay=delay, function=function, args=args)

        def start(self):
            return None

    monkeypatch.setattr(routes.threading, "Timer", FakeTimer)
    monkeypatch.setattr(routes, "_ensure_ingest_worker", lambda: None)
    routes._ingest_session_job(2025, "SYNTHETIC GP", item, job)
    assert job["state"] == "unavailable_without_login"
    assert job["worker_active"] is False
    assert job["retry_delay_s"] == 300
    assert scheduled["delay"] == 300


def test_live_window_restriction_retries_indefinitely_as_temporary(monkeypatch):
    from app.api.routes import api as routes
    from app.services.sources.base import SourceTemporarilyUnavailableError

    item = {"name": "Practice 1", "date_utc": "2026-11-27T13:30:00+00:00"}
    job = {"state": "ingesting", "worker_active": True, "attempt": 4}
    monkeypatch.setattr(
        routes,
        "_run_session_process",
        lambda *args: (_ for _ in ()).throw(
            SourceTemporarilyUnavailableError("SYNTHETIC live-session restriction")
        ),
    )
    monkeypatch.setattr(routes.config, "LIVE_DATA_RETRY_BACKOFF_SECONDS", (300, 900, 900))
    scheduled = {}

    class FakeTimer:
        def __init__(self, delay, function, args):
            scheduled.update(delay=delay, function=function, args=args)

        def start(self):
            return None

    monkeypatch.setattr(routes.threading, "Timer", FakeTimer)
    monkeypatch.setattr(routes, "_ensure_ingest_worker", lambda: None)
    routes._ingest_session_job(2026, "SYNTHETIC GP", item, job)

    assert job["state"] == "unavailable_yet"
    assert job["step"] == "waiting_for_live_window"
    assert job["last_error"] == "SYNTHETIC live-session restriction"
    assert job["retry_delay_s"] == 900
    assert job["next_retry_at"] is not None
    assert scheduled["delay"] == 900


def test_child_process_temporary_restriction_is_preserved(monkeypatch):
    from app.api.routes import api as routes
    from app.services.sources.base import SourceTemporarilyUnavailableError

    class FinishedProcess:
        stdout = iter([
            "__APEX_TEMPORARILY_UNAVAILABLE__SYNTHETIC live-session restriction\n"
        ])
        returncode = 77

        @staticmethod
        def poll():
            return 77

        @staticmethod
        def wait(timeout=None):
            return 77

    monkeypatch.setattr(routes.subprocess, "Popen", lambda *args, **kwargs: FinishedProcess())

    with pytest.raises(SourceTemporarilyUnavailableError, match="live-session restriction"):
        routes._run_session_process(2026, "SYNTHETIC GP", "Practice 1", timeout=10)


def test_fastf1_source_timeout_is_classified_as_source_restriction(monkeypatch):
    import subprocess
    from app.api.routes import api as routes
    from app.services.sources.base import SourceRequiresAuthError

    class TimedOutProcess:
        stdout = iter([
            '__APEX_PROGRESS__{"step":"source_selected","source":"fastf1"}\n'
        ])
        returncode = -9

        def __init__(self):
            self.killed = False

        def poll(self):
            return None

        def wait(self, timeout=None):
            if not self.killed:
                raise subprocess.TimeoutExpired("synthetic-fastf1", timeout)
            return self.returncode

        def kill(self):
            self.killed = True

    monkeypatch.setattr(routes.subprocess, "Popen", lambda *args, **kwargs: TimedOutProcess())
    monkeypatch.setattr(routes.config, "FASTF1_AUTH_TIMEOUT_SECONDS", 1)
    with pytest.raises(SourceRequiresAuthError, match="configured access timeout"):
        routes._run_session_process(2026, "SYNTHETIC GP", "Qualifying", timeout=10)


def test_degraded_session_keeps_lap_data_but_disables_corner_endpoint(monkeypatch):
    from fastapi import HTTPException
    from app.api.routes import api as routes

    event = synthetic_event("SYNTHETIC GP", [(13, 10, "Practice 1")])
    monkeypatch.setattr(routes, "_event", lambda year, gp: event)
    monkeypatch.setattr(store, "has_ingested_laps", lambda *args: True)
    monkeypatch.setattr(store, "has_ingested_session", lambda *args: False)
    with pytest.raises(HTTPException) as exc:
        routes._ctx(2025, "SYNTHETIC GP", "Practice 1")
    assert exc.value.status_code == 422
    assert "Corner-level telemetry is unavailable" in exc.value.detail


def test_failed_session_does_not_block_other_completed_session(monkeypatch):
    from app.api.routes import api as routes
    from app.services.sources.base import SourceRequiresAuthError

    event = synthetic_event("SYNTHETIC GP", [
        (13, 10, "Practice 1"), (13, 14, "Qualifying"), (14, 14, "Race"),
    ])
    now = datetime(2025, 6, 13, 16, 0, tzinfo=timezone.utc)
    monkeypatch.setattr(routes, "JOBS", {})
    monkeypatch.setattr(routes, "JOBS_LOCK", threading.Lock())
    monkeypatch.setattr(routes.config, "SESSION_PUBLISH_RETRY_BACKOFF_SECONDS", ())
    monkeypatch.setattr(routes.config, "AUTH_RETRY_BACKOFF_SECONDS", ())
    monkeypatch.setattr(store, "has_ingested_session", lambda *args: False)
    completed = threading.Event()
    processed = []
    processed_lock = threading.Lock()

    def fake_ingest(year, gp, name, timeout, progress=None):
        with processed_lock:
            processed.append(name)
            if len(processed) == 2:
                completed.set()
        if name == "Qualifying":
            raise SourceRequiresAuthError("SYNTHETIC source restriction")

    monkeypatch.setattr(routes, "_run_session_process", fake_ingest)
    ingest_finished = threading.Event()
    ingest_session_job = routes._ingest_session_job

    def track_final_job(year, gp, item, job):
        ingest_session_job(year, gp, item, job)
        if item["name"] == "Qualifying":
            ingest_finished.set()

    monkeypatch.setattr(routes, "_ingest_session_job", track_final_job)
    routes._queue_completed(2025, event, now)
    assert completed.wait(5)
    assert ingest_finished.wait(5)
    assert set(processed) == {"Practice 1", "Qualifying"}
    assert processed[0] == "Qualifying"
    assert routes.JOBS["2025|SYNTHETIC GP|Qualifying"]["state"] == "unavailable_without_login"
    assert routes.JOBS["2025|SYNTHETIC GP|Practice 1"]["state"] == "ingested"
    assert "2025|SYNTHETIC GP|Race" not in routes.JOBS


def test_lap_only_completed_session_is_queued_for_telemetry_retry(monkeypatch):
    import queue
    from app.api.routes import api as routes

    event = synthetic_event("SYNTHETIC GP", [(13, 10, "Practice 1")])
    now = datetime(2025, 6, 13, 13, 30, tzinfo=timezone.utc)
    monkeypatch.setattr(routes, "JOBS", {})
    monkeypatch.setattr(routes, "JOBS_LOCK", threading.Lock())
    monkeypatch.setattr(routes, "INGEST_QUEUE", queue.Queue())
    monkeypatch.setattr(routes, "_ensure_ingest_worker", lambda: None)
    monkeypatch.setattr(store, "has_ingested_session", lambda *args: False)
    monkeypatch.setattr(store, "has_ingested_laps", lambda *args: True)

    routes._queue_completed(2025, event, now)

    job = routes.JOBS["2025|SYNTHETIC GP|Practice 1"]
    assert job["state"] == "queued"
    assert routes.INGEST_QUEUE.qsize() == 1


def test_active_telemetry_retry_is_not_reported_as_degraded(monkeypatch):
    from app.api.routes import api as routes

    event = synthetic_event("SYNTHETIC GP", [(13, 10, "Practice 1")])
    now = datetime(2025, 6, 13, 13, 30, tzinfo=timezone.utc)
    job = {
        "state": "ingesting",
        "step": "loading_telemetry",
        "attempt": 1,
        "worker_active": True,
    }
    monkeypatch.setattr(routes, "JOBS", {"2025|SYNTHETIC GP|Practice 1": job})
    monkeypatch.setattr(routes, "JOBS_LOCK", threading.Lock())
    monkeypatch.setattr(routes, "_ensure_ingest_worker", lambda: None)
    monkeypatch.setattr(store, "has_ingested_session", lambda *args: False)
    monkeypatch.setattr(store, "has_ingested_laps", lambda *args: True)

    status = routes._session_status(2025, "SYNTHETIC GP", event, now)

    assert status[0]["state"] == "ingesting"
    assert status[0]["step"] == "loading_telemetry"


def test_weekend_status_includes_metadata_for_newly_resolved_ingested_state(monkeypatch):
    from app.api.routes import api as routes

    event = synthetic_event("SYNTHETIC GP", [(13, 10, "Practice 1")])
    now = datetime(2025, 6, 13, 13, 30, tzinfo=timezone.utc)
    monkeypatch.setattr(routes, "JOBS", {})
    monkeypatch.setattr(routes, "JOBS_LOCK", threading.Lock())
    monkeypatch.setattr(routes, "_ensure_ingest_worker", lambda: None)
    monkeypatch.setattr(store, "has_ingested_session", lambda *args: True)
    monkeypatch.setattr(store, "has_ingested_laps", lambda *args: True)
    monkeypatch.setattr(
        store, "session_metadata", lambda *args: {"source": "SYNTHETIC source"}
    )

    status = routes._session_status(2025, "SYNTHETIC GP", event, now)

    assert status[0]["state"] == "ingested"
    assert status[0]["source"] == "SYNTHETIC source"


def test_carry_forward_uses_completed_sessions_only_while_race_runs(monkeypatch):
    from app.api.routes import api as routes

    fixed_now = datetime(2025, 6, 14, 15, 0, tzinfo=timezone.utc)

    class FixedDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return fixed_now

    event = synthetic_event("SYNTHETIC GP", [
        (13, 10, "Practice 1"), (13, 14, "Qualifying"), (14, 14, "Race"),
    ])
    used = []
    session_data = {
        "grids": {},
        "meta": {"A": {"team": "SYNTHETIC TEAM"}, "B": {"team": "SYNTHETIC TEAM"}},
        "sections": [],
    }
    def missing_results(*args):
        raise FileNotFoundError("SYNTHETIC no results")

    monkeypatch.setattr(routes, "datetime", FixedDateTime)
    monkeypatch.setattr(routes, "_event", lambda year, gp: event)
    monkeypatch.setattr(routes, "_queue_completed", lambda *args: None)
    monkeypatch.setattr(routes, "_carry_session_data", lambda year, gp, name, compound=None: (used.append(name) or session_data, None))
    monkeypatch.setattr(routes.store, "get_config", lambda: {"team": "SYNTHETIC TEAM"})
    monkeypatch.setattr(routes.store, "has_ingested_session", lambda year, gp, name: name != "Race")
    monkeypatch.setattr(routes.store, "session_metadata", lambda *args: {})
    monkeypatch.setattr(routes.store, "load_laps", lambda *args: pd.DataFrame())
    monkeypatch.setattr(routes.store, "load_results", missing_results)
    monkeypatch.setattr(routes.ta, "degradation", lambda laps: [])
    report = routes.carry_forward(2025, "SYNTHETIC GP")
    assert set(used) == {"Practice 1", "Qualifying"}
    assert "Race" not in report["sessions_used"]
    assert report["predicted_vs_actual"] is None


def _synthetic_weakness(driver, loss, start=100.0):
    return {
        "section": {"id": "T1", "name": "Turn 1", "kind": "corner", "start": start, "end": start + 50, "apex": start + 25},
        "best_driver": "REF",
        "metrics": {
            driver: {"time_s": 10.0 + loss, "exit_kph": 150.0, "throttle_pickup_m_after_apex": 5.0},
            "REF": {"time_s": 10.0, "exit_kph": 155.0, "throttle_pickup_m_after_apex": 2.0},
        },
        "team": {
            driver: {
                "status": "weakness", "loss_to_best_s": loss,
                "cause_hint": "lower exit speed: possible traction / throttle-pickup difference",
            },
        },
    }


def test_carry_forward_marks_repeated_weakness_and_uses_measured_values():
    qualifying = [_synthetic_weakness("A", 0.12)]
    practice = {"Practice 2": [_synthetic_weakness("A", 0.08, start=102.0)]}
    meta = {
        "Qualifying": {"A": {"lap": 8, "compound": "SOFT"}},
        "Practice 2": {"A": {"lap": 12}},
    }
    findings = carry.build_findings(
        qualifying, practice, ["A"], meta, [
            {"driver": "A", "compound": "SOFT", "laps": 8, "deg_s_per_lap": 0.21, "session": "Practice 2"},
            {"driver": "A", "compound": "MEDIUM", "laps": 6, "deg_s_per_lap": 0.15, "session": "Practice 2"},
        ],
    )
    assert findings[0]["weakness_also_present_in_fp"] is True
    assert findings[0]["confidence"] == "medium"
    assert findings[0]["support"] == {"sessions": 2, "laps": 2}
    assert findings[0]["potential_impact"]["section_loss_s"] == 0.12
    assert {item["session"] for item in findings[0]["evidence"]} == {"Qualifying", "Practice 2"}
    assert findings[0]["cause_hint"].startswith("Inferred:")
    stint = findings[0]["over_stint_assessment"]
    assert stint["fuel_corrected"] is False
    assert stint["practice_degradation"] == [
        {"session": "Practice 2", "compound": "SOFT", "laps": 8, "deg_s_per_lap": 0.21},
    ]


def test_practice_only_confidence_uses_distinct_session_and_lap_support():
    practice = {
        "Practice 1": [_synthetic_weakness("A", 0.08)],
        "Practice 2": [_synthetic_weakness("A", 0.10, start=102.0)],
        "Practice 3": [_synthetic_weakness("A", 0.12, start=104.0)],
    }
    metadata = {
        "Practice 1": {"A": {"lap": 5}},
        "Practice 2": {"A": {"lap": 8}},
        "Practice 3": {"A": {"lap": 11}},
    }

    finding = carry.build_findings([], practice, ["A"], metadata)[0]

    assert finding["confidence"] == "high"
    assert finding["support"] == {"sessions": 3, "laps": 3}
    assert finding["weakness_also_present_in_fp"] is True


def test_single_lap_carry_forward_evidence_remains_low_confidence():
    finding = carry.build_findings(
        [], {"Practice 1": [_synthetic_weakness("A", 0.08)]},
        ["A"], {"Practice 1": {"A": {"lap": 5}}},
    )[0]

    assert finding["confidence"] == "low"
    assert finding["support"] == {"sessions": 1, "laps": 1}
    assert finding["weakness_also_present_in_fp"] is False


def test_qualifying_grid_comparison_uses_positions_and_section_gaps():
    analysis = [{
        "section": {"name": "Straight 1", "kind": "straight"},
        "metrics": {
            "A": {"time_s": 10.0, "exit_kph": 250.0},
            "T": {"time_s": 10.4, "exit_kph": 245.0},
        },
    }]
    results = pd.DataFrame([
        {"Abbreviation": "A", "GridPosition": 5},
        {"Abbreviation": "T", "GridPosition": 4},
    ])
    comparisons = carry.build_grid_comparisons(analysis, results, ["A"])
    assert comparisons[0]["kind"] == "potential_target"
    assert comparisons[0]["section_evidence"]["section"] == "Straight 1"
    assert comparisons[0]["section_evidence"]["team_gap_s"] < 0


def test_predicted_section_weakness_is_compared_to_race_evidence():
    qualifying = [_synthetic_weakness("A", 0.12)]
    finding = carry.build_findings(
        qualifying, {}, ["A"], {"Qualifying": {"A": {"lap": 8, "compound": "SOFT"} }},
    )[0]
    race_row = _synthetic_weakness("A", 0.01)
    outcome = carry.compare_to_race([finding], [race_row], pd.DataFrame([
        {"Abbreviation": "A", "Position": 5},
    ]))
    assert outcome["section_predictions"][0]["prediction_correct"] is False
    assert outcome["section_predictions"][0]["race_section_loss_s"] == 0.01


def test_session_ingestion_timeout_terminates_child(monkeypatch):
    from app.api.routes import api as routes

    class TimedOutProcess:
        returncode = None
        killed = False
        stdout = iter(())

        def poll(self):
            return self.returncode

        def kill(self):
            self.killed = True
        def wait(self, timeout=None):
            if timeout is not None:
                raise routes.subprocess.TimeoutExpired("fake", timeout, output="SYNTHETIC output")
            self.returncode = -9

    process = TimedOutProcess()
    monkeypatch.setattr(routes.subprocess, "Popen", lambda *args, **kwargs: process)
    with pytest.raises(TimeoutError, match="exceeded 0s"):
        routes._run_session_process(2025, "SYNTHETIC GP", "Qualifying", 0)
    assert process.killed is True


def test_analysis_scope_combines_qualifying_and_practice_only_when_selected(monkeypatch):
    from app.api.routes import api as routes

    trace = pd.DataFrame({
        "Distance": [0.0, 5.0, 10.0],
        "X": [0.0, 1.0, 2.0],
        "Y": [0.0, 1.0, 0.0],
        "Speed": [100.0, 120.0, 110.0],
        "Throttle": [50.0, 80.0, 100.0],
        "Brake": [1, 0, 0],
        "nGear": [3, 4, 5],
    })
    records = {}
    gear_by_session = {"Practice 1": 3, "Practice 2": 4, "Qualifying": 4}
    for session in ("Practice 1", "Practice 2", "Qualifying"):
        records[session] = []
        for driver, lap_time in (("A", 90.0), ("B", 90.2)):
            records[session].append({
                "metadata": {
                    "driver": driver, "lap": 5, "lap_time_s": lap_time,
                    "compound": "SOFT", "compound_class": "soft",
                    "tyre_age": 1.0, "lap_type": "push", "lap_validity": "valid",
                    "team": "SYNTHETIC TEAM",
                    "apex_gear": gear_by_session[session],
                },
                "trace": trace,
            })
        records[session].append({
            "metadata": {
                "driver": "A", "lap": 6, "lap_time_s": 120.0,
                "compound": "SOFT", "compound_class": "soft",
                "tyre_age": 2.0, "lap_type": "push", "lap_validity": "valid",
                "team": "SYNTHETIC TEAM",
            },
            "trace": trace.iloc[:2],
        })

    monkeypatch.setattr(store, "has_ingested_session", lambda year, gp, name: name in records)
    monkeypatch.setattr(store, "load_lap_telemetry", lambda year, gp, name: records[name])
    monkeypatch.setattr(routes.cs, "to_grid", lambda frame: frame)
    section = {"id": "T1", "name": "Turn 1", "kind": "corner", "start": 0.0, "end": 10.0, "apex": 5.0}
    monkeypatch.setattr(routes.cs, "segment", lambda frame: [section])

    def fake_analyse(grids, sections, team, metadata):
        ranked = sorted(grids, key=lambda driver: metadata[driver]["lap_time_s"])
        fastest = metadata[ranked[0]]["lap_time_s"]
        metrics = {
            driver: {
                "time_s": metadata[driver]["lap_time_s"],
                "entry_kph": 100.0,
                "min_kph": 80.0,
                "exit_kph": 120.0,
                "apex_gear": metadata[driver]["apex_gear"],
            }
            for driver in ranked
        }
        ranking = [
            {"driver": driver, "time_s": metrics[driver]["time_s"], "delta_to_best_s": metrics[driver]["time_s"] - fastest}
            for driver in ranked
        ]
        return [{
            "section": section,
            "best_driver": ranked[0],
            "metrics": metrics,
            "ranking": ranking,
            "team": {
                driver: {
                    "loss_to_best_s": metrics[driver]["time_s"] - fastest,
                    "field_position": index + 1,
                    "status": "weakness" if index else "strength",
                    "cause_hint": None,
                    "hint_note": None,
                }
                for index, driver in enumerate(ranked) if driver in team
            },
        }]

    monkeypatch.setattr(routes.ca, "analyse_field", fake_analyse)
    quali_only, included, _ = routes._scope_analysis(
        2025, "SYNTHETIC GP", ["Qualifying"], ["B"],
    )
    practice_and_quali, combined, limitations = routes._scope_analysis(
        2025, "SYNTHETIC GP", ["Practice 1", "Practice 2", "Qualifying"], ["B"], "soft",
    )
    assert included == ["Qualifying"]
    assert combined == ["Practice 1", "Practice 2", "Qualifying"]
    assert [row["session"] for row in quali_only[0]["session_results"]] == ["Qualifying"]
    assert {row["session"] for row in practice_and_quali[0]["session_results"]} == {"Practice 1", "Practice 2", "Qualifying"}
    assert len(practice_and_quali[0]["per_lap_results"]) == 6
    assert all("metrics" in row for row in practice_and_quali[0]["per_lap_results"])
    assert any("excluded 1 telemetry laps" in item for item in limitations)
    assert practice_and_quali[0]["support"]["B"]["sessions"] == 3
    assert practice_and_quali[0]["support"]["B"]["confidence"] == "high"
    assert practice_and_quali[0]["metrics"]["B"]["apex_gear"] == 4


def test_corner_trace_endpoint_returns_every_selected_scope_session(monkeypatch):
    from app.api.routes import api as routes

    section = {"id": "T1", "name": "Turn 1", "kind": "corner", "start": 10.0, "end": 20.0, "apex": 15.0}
    trace = pd.DataFrame({
        "Distance": [0.0, 10.0, 20.0, 30.0],
        "X": [0.0, 1.0, 2.0, 3.0],
        "Y": [0.0, 1.0, 0.0, -1.0],
        "Speed": [100.0, 110.0, 120.0, 130.0],
    })
    def records(session):
        return [{
            "metadata": {
                "driver": "A", "lap": 7, "lap_time_s": 90.0,
                "compound": "SOFT", "compound_class": "soft",
                "tyre_age": 2.0, "lap_validity": "valid",
            },
            "trace": trace,
        }]

    monkeypatch.setattr(routes, "_ctx", lambda *args: ({}, {}, [section]))
    monkeypatch.setattr(store, "has_ingested_session", lambda *args: True)
    monkeypatch.setattr(store, "load_lap_telemetry", lambda year, gp, session: records(session))
    monkeypatch.setattr(routes.cs, "to_grid", lambda frame: frame)
    result = routes.trace(
        2025, "SYNTHETIC GP", "T1", "A", sessions="Practice 1,Qualifying", compound="soft",
    )
    assert result["section"] == section
    assert [item["session"] for item in result["scope_traces"]] == ["Practice 1", "Qualifying"]
    assert result["traces"]["A"]["Distance"] == [0.0, 10.0, 20.0, 30.0]
