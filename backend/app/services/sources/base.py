from __future__ import annotations

from typing import Any, Protocol

import pandas as pd


class SourceError(RuntimeError):
    pass


class SourceRequiresAuthError(SourceError):
    pass


class SourceTemporarilyUnavailableError(SourceError):
    pass


class SourceUnavailableError(SourceError):
    pass


class TelemetrySource(Protocol):
    name: str

    def schedule(self, year: int) -> list[dict[str, Any]]: ...

    def results(self, year: int, gp: str, session: str) -> pd.DataFrame: ...

    def laps(self, year: int, gp: str, session: str) -> pd.DataFrame: ...

    def telemetry_for_lap(
        self, year: int, gp: str, session: str, driver: str, lap: int
    ) -> pd.DataFrame: ...

    def weather(self, year: int, gp: str, session: str) -> pd.DataFrame: ...

    def track_status(self, year: int, gp: str, session: str) -> pd.DataFrame: ...

    def ingest_session(
        self, year: int, gp: str, session: str, progress: Any = None
    ) -> dict[str, Any]: ...
