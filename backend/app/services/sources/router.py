from __future__ import annotations

import copy
import logging
import threading
import time
from typing import Any

from app.core.config import SOURCE_ORDER
from app.services.sources.base import (
    SourceRequiresAuthError,
    SourceTemporarilyUnavailableError,
    SourceUnavailableError,
    TelemetrySource,
)
from app.services.sources.fastf1_source import FastF1Source
from app.services.sources.openf1_source import OpenF1Source

log = logging.getLogger(__name__)

_SCHEDULE_CACHE_SECONDS = 300
_SCHEDULE_CACHE: dict[int, tuple[float, list[dict[str, Any]]]] = {}
_SCHEDULE_CACHE_LOCK = threading.Lock()
_SCHEDULE_FETCH_LOCKS: dict[int, Any] = {}


class SourceRouter:
    def __init__(self, sources: dict[str, TelemetrySource] | None = None) -> None:
        available: dict[str, TelemetrySource] = {
            "openf1": OpenF1Source(),
            "fastf1": FastF1Source(),
        }
        if sources is not None:
            available.update(sources)
        self.sources = available

    def _ordered(self) -> list[TelemetrySource]:
        return [
            self.sources[name]
            for name in SOURCE_ORDER
            if name in self.sources
        ]

    def schedule(self, year: int) -> list[dict[str, Any]]:
        with _SCHEDULE_CACHE_LOCK:
            cached = _SCHEDULE_CACHE.get(year)
            if cached and time.monotonic() - cached[0] < _SCHEDULE_CACHE_SECONDS:
                return copy.deepcopy(cached[1])
            fetch_lock = _SCHEDULE_FETCH_LOCKS.setdefault(year, threading.Lock())

        with fetch_lock:
            with _SCHEDULE_CACHE_LOCK:
                cached = _SCHEDULE_CACHE.get(year)
                if cached and time.monotonic() - cached[0] < _SCHEDULE_CACHE_SECONDS:
                    return copy.deepcopy(cached[1])

            return self._fetch_schedule(year)

    def _fetch_schedule(self, year: int) -> list[dict[str, Any]]:
        errors: list[str] = []
        for source in self._ordered():
            try:
                result = source.schedule(year)
                if result:
                    result_copy = copy.deepcopy(result)
                    with _SCHEDULE_CACHE_LOCK:
                        _SCHEDULE_CACHE[year] = (time.monotonic(), result_copy)
                    return copy.deepcopy(result_copy)
                errors.append(f"{source.name}: empty schedule")
            except SourceRequiresAuthError as exc:
                log.warning(
                    "Schedule source %s requires authentication for %s; trying next configured source",
                    source.name, year,
                )
                errors.append(f"{source.name}: {exc}")
            except SourceTemporarilyUnavailableError as exc:
                log.warning(
                    "Schedule source %s is temporarily restricted for %s; trying next configured source",
                    source.name, year,
                )
                errors.append(f"{source.name}: {exc}")
            except Exception as exc:
                log.warning(
                    "Schedule source %s failed for %s: %s",
                    source.name, year, exc, exc_info=True,
                )
                errors.append(f"{source.name}: {exc}")
        raise SourceUnavailableError(
            "No configured schedule source succeeded: " + "; ".join(errors)
        )

    def ingest_session(
        self, year: int, gp: str, session: str, progress: Any = None
    ) -> dict[str, Any]:
        errors: list[str] = []
        auth_failure: SourceRequiresAuthError | None = None
        temporary_failure: SourceTemporarilyUnavailableError | None = None
        for source in self._ordered():
            try:
                if progress is not None:
                    progress({"step": "source_selected", "source": source.name})
                result = source.ingest_session(year, gp, session, progress=progress)
                result.setdefault("source", source.name)
                return result
            except SourceTemporarilyUnavailableError as exc:
                temporary_failure = exc
                log.warning(
                    "Source %s temporarily restricts live-window access for %s / %s: %s",
                    source.name, gp, session, exc,
                )
                errors.append(f"{source.name}: {exc}")
            except SourceRequiresAuthError as exc:
                auth_failure = exc
                log.warning(
                    "Source %s cannot provide %s / %s: %s",
                    source.name, gp, session, exc,
                )
                errors.append(f"{source.name}: {exc}")
            except Exception as exc:
                log.warning(
                    "Source %s failed for %s / %s; trying next configured source: %s",
                    source.name, gp, session, exc, exc_info=True,
                )
                errors.append(f"{source.name}: {exc}")
        message = "; ".join(errors) or "No configured data source is available."
        if temporary_failure is not None:
            raise SourceTemporarilyUnavailableError(message) from temporary_failure
        if auth_failure is not None:
            raise SourceRequiresAuthError(message) from auth_failure
        raise SourceUnavailableError(message)
