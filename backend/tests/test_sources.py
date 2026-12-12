import json
import sys
import types

import pandas as pd
import pytest

from app.services.sources import router as source_router
from app.services.sources.base import (
    SourceRequiresAuthError,
    SourceTemporarilyUnavailableError,
    SourceUnavailableError,
)
from app.services.sources.fastf1_source import FastF1Source
from app.services.sources.openf1_source import OpenF1Source


class SyntheticOpenF1Source(OpenF1Source):
    """SYNTHETIC source records; test-only and never imported by application code."""

    def _meeting(self, year, gp):
        return {
            "meeting_name": "SYNTHETIC GP",
            "meeting_key": 123,
        }

    def laps(self, year, gp, session):
        return pd.DataFrame([{
            "Driver": "SYN",
            "DriverNumber": 1,
            "Team": "SYNTHETIC TEAM",
            "LapNumber": 4,
            "LapTimeS": 91.25,
            "LapStartDate": "2025-06-13T14:00:00+00:00",
            "Compound": "SOFT",
            "TyreLife": 2.0,
            "Stint": 1,
            "IsPitOutLap": False,
            "SessionKey": 123,
        }])

    def results(self, year, gp, session):
        return pd.DataFrame([{"Driver": "SYN", "Position": 1}])

    def weather(self, year, gp, session):
        return pd.DataFrame()

    def track_status(self, year, gp, session):
        return pd.DataFrame()

    def telemetry_for_lap(self, year, gp, session, driver, lap):
        return pd.DataFrame({
            "Distance": [0.0, 5.0, 10.0],
            "X": [0.0, 5.0, 10.0],
            "Y": [0.0, 1.0, 0.0],
            "Speed": [100.0, 120.0, 110.0],
            "Throttle": [50.0, 100.0, 75.0],
            "Brake": [0, 0, 1],
            "nGear": [3, 4, 3],
            "RPM": [8000, 9000, 8500],
            "DRS": [0, 10, 0],
        })


def test_router_falls_back_to_next_configured_source(monkeypatch):
    class FailedSource:
        name = "first"

        def ingest_session(self, *args, **kwargs):
            raise SourceUnavailableError("SYNTHETIC unavailable")

    class WorkingSource:
        name = "second"

        def ingest_session(self, *args, **kwargs):
            return {"stage": "telemetry_ready", "source": self.name}

    monkeypatch.setattr(source_router, "SOURCE_ORDER", ("first", "second"))
    router = source_router.SourceRouter({
        "first": FailedSource(),
        "second": WorkingSource(),
    })
    result = router.ingest_session(2025, "SYNTHETIC GP", "Qualifying")
    assert result["source"] == "second"


def test_router_preserves_temporary_openf1_restriction_over_auth_fallback(monkeypatch):
    class TemporarilyRestrictedSource:
        name = "openf1"

        def ingest_session(self, *args, **kwargs):
            raise SourceTemporarilyUnavailableError("SYNTHETIC live-session restriction")

    class AuthRequiredSource:
        name = "fastf1"

        def ingest_session(self, *args, **kwargs):
            raise SourceRequiresAuthError("SYNTHETIC login required")

    monkeypatch.setattr(source_router, "SOURCE_ORDER", ("openf1", "fastf1"))
    router = source_router.SourceRouter({
        "openf1": TemporarilyRestrictedSource(),
        "fastf1": AuthRequiredSource(),
    })

    with pytest.raises(SourceTemporarilyUnavailableError, match="live-session restriction"):
        router.ingest_session(2026, "SYNTHETIC GP", "Practice 1")


def test_openf1_live_session_401_is_temporary_and_preserves_detail():
    detail = (
        "Global API access, including past sessions, is restricted to authenticated "
        "users while a live F1 session is in progress."
    )

    class SyntheticResponse:
        status_code = 401
        headers = {}
        text = detail

        @staticmethod
        def json():
            return {"detail": detail}

    class SyntheticClient:
        @staticmethod
        def get(*args, **kwargs):
            return SyntheticResponse()

    with pytest.raises(SourceTemporarilyUnavailableError, match=detail):
        OpenF1Source(client=SyntheticClient())._get("meetings", {"year": 2026})


def test_router_caches_fallback_schedule_and_logs_auth_without_traceback(
    monkeypatch, caplog
):
    calls = {"auth": 0, "fallback": 0}

    class AuthRequiredSchedule:
        name = "openf1"

        def schedule(self, year):
            calls["auth"] += 1
            raise SourceRequiresAuthError(f"SYNTHETIC auth required for {year}")

    class WorkingSchedule:
        name = "fastf1"

        def schedule(self, year):
            calls["fallback"] += 1
            return [{"name": "SYNTHETIC GP", "session_schedule": []}]

    monkeypatch.setattr(source_router, "SOURCE_ORDER", ("openf1", "fastf1"))
    monkeypatch.setattr(source_router, "_SCHEDULE_CACHE", {})
    router = source_router.SourceRouter({
        "openf1": AuthRequiredSchedule(),
        "fastf1": WorkingSchedule(),
    })

    with caplog.at_level("WARNING", logger=source_router.log.name):
        first = router.schedule(2099)
        first[0]["name"] = "MUTATED"
        second = source_router.SourceRouter(router.sources).schedule(2099)

    assert calls == {"auth": 1, "fallback": 1}
    assert second[0]["name"] == "SYNTHETIC GP"
    assert "requires authentication" in caplog.text
    assert "Traceback" not in caplog.text


def test_fastf1_auth_gated_release_is_skipped_before_network(monkeypatch):
    class SyntheticFastF1:
        __version__ = "3.9.2"

    monkeypatch.setattr(FastF1Source, "_client", staticmethod(lambda: SyntheticFastF1()))
    with pytest.raises(SourceRequiresAuthError, match="reject unauthenticated"):
        FastF1Source().ingest_session(2026, "SYNTHETIC GP", "Qualifying")


def test_openf1_lap_telemetry_distance_is_relative_to_lap():
    source = OpenF1Source()
    source.laps = lambda *_args: pd.DataFrame([{
        "Driver": "SYN",
        "DriverNumber": 1,
        "LapNumber": 4,
        "LapStartDate": "2025-06-13T14:00:00+00:00",
        "LapTimeS": 2.0,
    }])
    source._driver_telemetry = lambda *_args: pd.DataFrame({
        "Date": pd.to_datetime([
            "2025-06-13T13:59:59+00:00",
            "2025-06-13T14:00:00+00:00",
            "2025-06-13T14:00:01+00:00",
            "2025-06-13T14:00:04+00:00",
        ], utc=True),
        "Distance": [90.0, 100.0, 110.0, 120.0],
        "X": [0.0, 1.0, 2.0, 3.0],
        "Y": [0.0, 1.0, 2.0, 3.0],
        "Speed": [100.0, 100.0, 100.0, 100.0],
    })

    lap = source.telemetry_for_lap(2025, "SYNTHETIC GP", "Qualifying", "SYN", 4)

    assert lap["Distance"].tolist() == [0.0, 1.0, 2.0]


def test_openf1_telemetry_parses_mixed_timestamp_precision():
    source = OpenF1Source()
    source._session = lambda *_args: {"session": {
        "date_start": "2025-06-13T14:00:00+00:00",
        "date_end": "2025-06-13T14:01:00+00:00",
        "session_key": 123,
    }}
    telemetry_rows = [
        {
            "date": "2025-06-13T14:00:00.123+00:00",
            "driver_number": 1,
            "session_key": 123,
            "speed": 100,
            "throttle": 50,
            "brake": 0,
            "n_gear": 3,
            "rpm": 8000,
            "drs": 0,
            "x": 0,
            "y": 0,
        },
        {
            "date": "2025-06-13T14:00:01+00:00",
            "driver_number": 1,
            "session_key": 123,
            "speed": 110,
            "throttle": 100,
            "brake": 0,
            "n_gear": 4,
            "rpm": 9000,
            "drs": 0,
            "x": 10,
            "y": 5,
        },
    ]
    source._get = lambda endpoint, _params: telemetry_rows if endpoint in {"car_data", "location"} else []

    telemetry = source._driver_telemetry(2025, "SYNTHETIC GP", "Practice 1", 1)

    assert len(telemetry) == 2
    assert telemetry["Date"].dt.tz is not None
    assert telemetry["Speed"].tolist() == [100, 110]


def test_legacy_fastf1_cache_setup_uses_enable_cache(monkeypatch):
    calls = []
    legacy = types.SimpleNamespace(
        Cache=types.SimpleNamespace(enable_cache=lambda path: calls.append(path))
    )
    monkeypatch.setitem(sys.modules, "fastf1", legacy)

    from app.services.fastf1_service import _ff1

    assert _ff1() is legacy
    assert calls


def test_fastf1_schedule_uses_timed_backend_and_preserves_utc(monkeypatch):
    calls = []

    class SyntheticFastF1:
        class Cache:
            @staticmethod
            def configure(**_kwargs):
                return None

        @staticmethod
        def get_event_schedule(year, include_testing, backend):
            calls.append((year, include_testing, backend))
            return pd.DataFrame([{
                "RoundNumber": 24,
                "EventName": "SYNTHETIC GP",
                "Country": "Synthetic",
                "Location": "Synthetic",
                "Session1": "Practice 1",
                "Session1DateUtc": "2026-11-27 13:30:00",
            }])

    monkeypatch.setitem(sys.modules, "fastf1", SyntheticFastF1)

    event = FastF1Source().schedule(2026)[0]

    assert calls == [(2026, False, "fastf1")]
    assert event["session_schedule"] == [{
        "name": "Practice 1",
        "date_utc": "2026-11-27T13:30:00+00:00",
    }]


@pytest.mark.parametrize(
    ("version", "required"),
    [("3.7.0", False), ("3.8.3", False), ("3.9.0", True), ("3.9.2", True)],
)
def test_fastf1_auth_requirement_version_boundary(version, required):
    assert FastF1Source._requires_auth(version) is required


@pytest.mark.parametrize("with_telemetry", [True, False])
def test_openf1_ingest_records_source_and_degraded_mode(
    tmp_path, monkeypatch, with_telemetry
):
    source = SyntheticOpenF1Source()
    monkeypatch.setattr("app.services.sources.openf1_source.RAW", tmp_path)
    if not with_telemetry:
        monkeypatch.setattr(
            source,
            "telemetry_for_lap",
            lambda *args: pd.DataFrame(),
        )
    progress = []
    result = source.ingest_session(
        2025,
        "SYNTHETIC GP",
        "Qualifying",
        progress=progress.append,
    )
    directory = tmp_path / "2025" / "synthetic_gp" / "qualifying"
    metadata = json.loads((directory / "metadata.json").read_text())

    assert metadata["source"] == "openf1"
    assert metadata["source_by_dataset"]["laps"] == "openf1"
    assert (directory / "laps.parquet").is_file()
    if with_telemetry:
        assert result["stage"] == "telemetry_ready"
        assert metadata["source_by_dataset"]["telemetry"] == "openf1"
        assert (directory / "telemetry" / "SYN_fastest.parquet").is_file()
    else:
        assert result["stage"] == "laps_ready"
        assert result["telemetry_ready"] is False
        assert not list((directory / "telemetry").glob("*_fastest.parquet"))
        assert progress[-1]["step"] == "degraded"
