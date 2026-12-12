from __future__ import annotations

import logging
import re
from datetime import datetime, timezone
from typing import Any

import pandas as pd

from app.core.config import CACHE
from app.services.sources.base import SourceRequiresAuthError, SourceUnavailableError

log = logging.getLogger(__name__)


class FastF1Source:
    name = "fastf1"

    def __init__(self) -> None:
        self._sessions: dict[tuple[int, str, str], Any] = {}

    @staticmethod
    def _client() -> Any:
        import fastf1

        if hasattr(fastf1.Cache, "configure"):
            fastf1.Cache.configure(cache_dir=str(CACHE))
        else:
            fastf1.Cache.enable_cache(str(CACHE))
        return fastf1

    def schedule(self, year: int) -> list[dict[str, Any]]:
        fastf1 = self._client()
        try:
            frame = fastf1.get_event_schedule(
                year, include_testing=False, backend="fastf1"
            )
        except TypeError:
            frame = fastf1.get_event_schedule(year, include_testing=False)
        expected = {"RoundNumber", "EventName", "Country", "Location"}
        expected.update(f"Session{i}" for i in range(1, 6))
        expected.update(f"Session{i}DateUtc" for i in range(1, 6))
        missing = expected.difference(frame.columns)
        if missing:
            log.error(
                "FastF1 schedule missing columns %s; actual columns: %s",
                sorted(missing),
                list(frame.columns),
            )
        result = []
        for _, row in frame.iterrows():
            sessions = []
            for index in range(1, 6):
                name = row.get(f"Session{index}")
                date = row.get(f"Session{index}DateUtc")
                if name is None or pd.isna(name):
                    continue
                date_utc = None
                if date is not None and pd.notna(date):
                    stamp = pd.Timestamp(date)
                    stamp = stamp.tz_localize("UTC") if stamp.tzinfo is None else stamp.tz_convert("UTC")
                    date_utc = stamp.isoformat()
                sessions.append({"name": str(name), "date_utc": date_utc})
            dates = [entry["date_utc"] for entry in sessions if entry["date_utc"]]
            result.append({
                "round": int(row.get("RoundNumber", 0)),
                "name": str(row.get("EventName", "")),
                "country": str(row.get("Country", "")),
                "location": str(row.get("Location", "")),
                "date_utc": dates[-1] if dates else None,
                "sessions": [entry["name"] for entry in sessions],
                "session_schedule": sessions,
            })
        return result

    def _session(self, year: int, gp: str, session: str, *, load: bool = True) -> Any:
        key = (year, gp, session)
        if key not in self._sessions:
            self._sessions[key] = self._client().get_session(year, gp, session)
        value = self._sessions[key]
        if load:
            value.load(laps=True, telemetry=False, weather=False, messages=False)
        return value

    def results(self, year: int, gp: str, session: str) -> pd.DataFrame:
        return pd.DataFrame(self._session(year, gp, session).results)

    def laps(self, year: int, gp: str, session: str) -> pd.DataFrame:
        return pd.DataFrame(self._session(year, gp, session).laps)

    def telemetry_for_lap(
        self, year: int, gp: str, session: str, driver: str, lap: int
    ) -> pd.DataFrame:
        value = self._session(year, gp, session)
        row = value.laps[
            (value.laps["Driver"].astype(str) == driver)
            & (value.laps["LapNumber"] == lap)
        ]
        if row.empty:
            return pd.DataFrame()
        return pd.DataFrame(row.iloc[0].get_telemetry())

    def weather(self, year: int, gp: str, session: str) -> pd.DataFrame:
        return pd.DataFrame(self._session(year, gp, session).weather_data)

    def track_status(self, year: int, gp: str, session: str) -> pd.DataFrame:
        return pd.DataFrame(self._session(year, gp, session).track_status)

    @staticmethod
    def _requires_auth(version: str) -> bool:
        match = re.match(r"(\d+)\.(\d+)\.(\d+)", version)
        return bool(match and tuple(map(int, match.groups())) >= (3, 9, 0))

    def ingest_session(
        self, year: int, gp: str, session: str, progress: Any = None
    ) -> dict[str, Any]:
        fastf1 = self._client()
        if self._requires_auth(fastf1.__version__):
            raise SourceRequiresAuthError(
                "FastF1 timing endpoints now reject unauthenticated archive requests."
            )
        try:
            from app.services.fastf1_service import _ingest_fastf1_session

            return _ingest_fastf1_session(year, gp, session, progress=progress)
        except (SourceRequiresAuthError, SourceUnavailableError):
            raise
        except Exception as exc:
            if type(exc).__name__ in {"SessionNotAvailableError", "DataNotLoadedError"}:
                raise SourceUnavailableError(
                    f"FastF1 returned no timing data for {session}: {exc}"
                ) from exc
            raise
