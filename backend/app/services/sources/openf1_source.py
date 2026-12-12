from __future__ import annotations

import json
import logging
import threading
import time
from collections import deque
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import httpx
import numpy as np
import pandas as pd

from app.core.config import RAW
from app.services.fastf1_service import slug
from app.services.sources.base import (
    SourceRequiresAuthError,
    SourceTemporarilyUnavailableError,
    SourceUnavailableError,
)

log = logging.getLogger(__name__)


class OpenF1Source:
    name = "openf1"
    base_url = "https://api.openf1.org/v1"

    def __init__(self, client: Any = None) -> None:
        self._client = client or httpx.Client(
            timeout=30.0,
            headers={"User-Agent": "APEX/1.0"},
        )
        self._cache: dict[tuple[str, tuple[tuple[str, Any], ...]], list[dict]] = {}
        self._request_times: deque[float] = deque()
        self._last_request = 0.0
        self._limiter_lock = threading.Lock()
        self._session_cache: dict[tuple[int, str, str], dict[str, Any]] = {}
        self._laps_cache: dict[tuple[int, str, str], pd.DataFrame] = {}
        self._telemetry_cache: dict[tuple[int, str, str, str], pd.DataFrame] = {}

    def _limit_request_rate(self) -> None:
        while True:
            with self._limiter_lock:
                now = time.monotonic()
                while self._request_times and now - self._request_times[0] >= 60:
                    self._request_times.popleft()
                interval_wait = max(0.0, self._last_request + (1 / 3) - now)
                minute_wait = (
                    max(0.0, self._request_times[0] + 60 - now)
                    if len(self._request_times) >= 30
                    else 0.0
                )
                delay = max(interval_wait, minute_wait)
                if delay <= 0:
                    self._request_times.append(now)
                    self._last_request = now
                    return
            time.sleep(delay)

    def _get(self, endpoint: str, params: dict[str, Any]) -> list[dict]:
        key = (endpoint, tuple(sorted(params.items())))
        if key in self._cache:
            return self._cache[key]
        for attempt in range(3):
            self._limit_request_rate()
            try:
                response = self._client.get(
                    f"{self.base_url}/{endpoint}",
                    params=params,
                    timeout=30.0,
                )
            except httpx.HTTPError as exc:
                if attempt == 2:
                    raise SourceUnavailableError(
                        f"OpenF1 {endpoint} request failed: {exc}"
                    ) from exc
                delay = 2 ** attempt
                log.warning("OpenF1 %s request failed; retrying in %ss", endpoint, delay)
                time.sleep(delay)
                continue
            if response.status_code == 429:
                if attempt == 2:
                    raise SourceUnavailableError(
                        f"OpenF1 rate limit persisted for {endpoint} after three attempts."
                    )
                delay = response.headers.get("Retry-After")
                try:
                    delay_s = min(60.0, max(1.0, float(delay))) if delay else 2 ** attempt
                except ValueError:
                    delay_s = 2 ** attempt
                log.warning("OpenF1 rate limit for %s; retrying in %ss", endpoint, delay_s)
                time.sleep(delay_s)
                continue
            if response.status_code in (401, 403):
                try:
                    body = response.json()
                except ValueError:
                    body = None
                detail = (
                    body.get("detail")
                    if isinstance(body, dict) and isinstance(body.get("detail"), str)
                    else response.text[:300]
                )
                normalized_detail = detail.casefold()
                if (
                    response.status_code == 401
                    and "live f1 session" in normalized_detail
                    and "in progress" in normalized_detail
                ):
                    raise SourceTemporarilyUnavailableError(
                        f"OpenF1 historical access is temporarily restricted: {detail}"
                    )
                raise SourceRequiresAuthError(
                    f"OpenF1 denied access to {endpoint} (HTTP {response.status_code}): {detail}"
                )
            if response.status_code in (404, 422):
                raise SourceUnavailableError(
                    f"OpenF1 has no usable {endpoint} records for this request "
                    f"(HTTP {response.status_code}): {response.text[:300]}"
                )
            if response.is_error:
                raise SourceUnavailableError(
                    f"OpenF1 {endpoint} returned HTTP {response.status_code}: "
                    f"{response.text[:300]}"
                )
            try:
                result = response.json()
            except ValueError as exc:
                raise SourceUnavailableError(
                    f"OpenF1 {endpoint} returned invalid JSON."
                ) from exc
            if not isinstance(result, list):
                raise SourceUnavailableError(
                    f"OpenF1 {endpoint} returned an unexpected response shape."
                )
            self._cache[key] = result
            return result
        raise SourceUnavailableError(f"OpenF1 {endpoint} request failed after retries.")

    @staticmethod
    def _event_name(meeting: dict[str, Any]) -> str:
        return str(meeting.get("meeting_name") or meeting.get("meeting_official_name") or "")

    def schedule(self, year: int) -> list[dict[str, Any]]:
        meetings = self._get("meetings", {"year": year})
        scheduled_sessions = self._get("sessions", {"year": year})
        by_meeting: dict[int, list[dict[str, Any]]] = {}
        for session in scheduled_sessions:
            by_meeting.setdefault(int(session["meeting_key"]), []).append(session)
        result = []
        for round_number, meeting in enumerate(
            sorted(meetings, key=lambda row: row["date_start"]), start=1
        ):
            sessions = sorted(
                by_meeting.get(int(meeting["meeting_key"]), []),
                key=lambda row: row["date_start"],
            )
            session_schedule = [
                {"name": row["session_name"], "date_utc": row.get("date_start")}
                for row in sessions
            ]
            dates = [row["date_utc"] for row in session_schedule if row["date_utc"]]
            result.append({
                "round": round_number,
                "name": self._event_name(meeting),
                "country": meeting.get("country_name", ""),
                "location": meeting.get("location", ""),
                "date_utc": dates[-1] if dates else meeting.get("date_start"),
                "sessions": [row["name"] for row in session_schedule],
                "session_schedule": session_schedule,
            })
        return result

    def _meeting(self, year: int, gp: str) -> dict[str, Any]:
        matches = [
            row for row in self._get("meetings", {"year": year})
            if self._event_name(row).casefold() == gp.casefold()
            or str(row.get("location", "")).casefold() == gp.casefold()
        ]
        if not matches:
            raise SourceUnavailableError(f"OpenF1 has no meeting named {gp!r} in {year}.")
        return matches[0]

    def _session(self, year: int, gp: str, session: str) -> dict[str, Any]:
        key = (year, gp, session)
        if key in self._session_cache:
            return self._session_cache[key]
        meeting = self._meeting(year, gp)
        rows = self._get("sessions", {"meeting_key": meeting["meeting_key"]})
        found = next(
            (row for row in rows if row["session_name"].casefold() == session.casefold()),
            None,
        )
        if found is None:
            raise SourceUnavailableError(
                f"OpenF1 has no {session!r} session for {self._event_name(meeting)}."
            )
        value = {"meeting": meeting, "session": found}
        self._session_cache[key] = value
        return value

    def _records(
        self, endpoint: str, year: int, gp: str, session: str
    ) -> list[dict[str, Any]]:
        info = self._session(year, gp, session)["session"]
        return self._get(endpoint, {"session_key": info["session_key"]})

    def laps(self, year: int, gp: str, session: str) -> pd.DataFrame:
        cache_key = (year, gp, session)
        if cache_key in self._laps_cache:
            return self._laps_cache[cache_key].copy()
        rows = self._records("laps", year, gp, session)
        info = self._session(year, gp, session)["session"]
        drivers = self._records("drivers", year, gp, session)
        stints = self._records("stints", year, gp, session)
        driver_by_number = {int(row["driver_number"]): row for row in drivers}
        rows_out = []
        for row in rows:
            number = int(row["driver_number"])
            driver = driver_by_number.get(number, {})
            stint = next(
                (
                    item for item in stints
                    if int(item["driver_number"]) == number
                    and int(item["lap_start"]) <= int(row["lap_number"]) <= int(item["lap_end"])
                ),
                {},
            )
            duration = row.get("lap_duration")
            pit_out = bool(row.get("is_pit_out_lap"))
            lap_start = row.get("date_start")
            age_at_start = stint.get("tyre_age_at_start")
            tyre_age = (
                float(age_at_start) + int(row["lap_number"]) - int(stint["lap_start"])
                if age_at_start is not None and stint.get("lap_start") is not None
                else None
            )
            rows_out.append({
                "Driver": driver.get("name_acronym", str(number)),
                "DriverNumber": number,
                "Team": driver.get("team_name", ""),
                "Source": self.name,
                "LapNumber": int(row["lap_number"]),
                "LapTimeS": float(duration) if duration is not None else np.nan,
                "LapStartDate": lap_start,
                "Compound": stint.get("compound"),
                "TyreLife": tyre_age,
                "Stint": stint.get("stint_number"),
                "PitOutTimeS": 0.0 if pit_out else np.nan,
                "IsPitOutLap": pit_out,
                "SessionKey": info["session_key"],
            })
        result = pd.DataFrame(rows_out)
        self._laps_cache[cache_key] = result
        return result.copy()

    def results(self, year: int, gp: str, session: str) -> pd.DataFrame:
        info = self._session(year, gp, session)["session"]
        if session.casefold() == "race":
            positions = self._records("position", year, gp, session)
            drivers = self._records("drivers", year, gp, session)
            latest: dict[int, dict[str, Any]] = {}
            for row in positions:
                number = int(row["driver_number"])
                if number not in latest or row["date"] > latest[number]["date"]:
                    latest[number] = row
            by_number = {int(row["driver_number"]): row for row in drivers}
            return pd.DataFrame([
                {
                    "DriverNumber": number,
                    "Abbreviation": by_number.get(number, {}).get("name_acronym", str(number)),
                    "Position": int(row["position"]),
                    "GridPosition": int(row["position"]),
                    "Source": self.name,
                }
                for number, row in latest.items()
            ])
        laps = self.laps(year, gp, session)
        if laps.empty:
            return pd.DataFrame()
        best = (
            laps.dropna(subset=["LapTimeS"])
            .groupby(["Driver", "DriverNumber", "Team"], as_index=False)["LapTimeS"]
            .min()
            .sort_values("LapTimeS")
        )
        best["Position"] = range(1, len(best) + 1)
        best["GridPosition"] = best["Position"]
        best["Abbreviation"] = best["Driver"]
        best["SessionKey"] = info["session_key"]
        best["Source"] = self.name
        return best

    def weather(self, year: int, gp: str, session: str) -> pd.DataFrame:
        return pd.DataFrame(self._records("weather", year, gp, session))

    def track_status(self, year: int, gp: str, session: str) -> pd.DataFrame:
        return pd.DataFrame(self._records("race_control", year, gp, session))

    def _driver_telemetry(
        self, year: int, gp: str, session: str, driver_number: int
    ) -> pd.DataFrame:
        key = (year, gp, session, str(driver_number))
        if key in self._telemetry_cache:
            return self._telemetry_cache[key]
        info = self._session(year, gp, session)["session"]
        start = info.get("date_start")
        end = info.get("date_end")
        if not start or not end:
            raise SourceUnavailableError(
                f"OpenF1 omitted the time bounds for {session}."
            )
        params = {
            "session_key": info["session_key"],
            "driver_number": driver_number,
            "date>": start,
            "date<": end,
        }
        car = pd.DataFrame(self._get("car_data", params))
        location = pd.DataFrame(self._get("location", params))
        if car.empty or location.empty:
            self._telemetry_cache[key] = pd.DataFrame()
            return self._telemetry_cache[key]
        car["date"] = pd.to_datetime(car["date"], format="mixed", utc=True)
        location["date"] = pd.to_datetime(location["date"], format="mixed", utc=True)
        merged = pd.merge_asof(
            car.sort_values("date"),
            location.sort_values("date"),
            on="date",
            by=["driver_number", "session_key"],
            direction="nearest",
            tolerance=pd.Timedelta(milliseconds=600),
            suffixes=("", "_location"),
        )
        merged = merged.dropna(subset=["x", "y", "speed"])
        merged = merged[merged["speed"] > 0].copy()
        if merged.empty:
            self._telemetry_cache[key] = pd.DataFrame()
            return self._telemetry_cache[key]
        dx = merged["x"].diff().fillna(0.0)
        dy = merged["y"].diff().fillna(0.0)
        merged["Distance"] = np.sqrt(dx.pow(2) + dy.pow(2)).cumsum()
        merged = merged.rename(columns={
            "x": "X",
            "y": "Y",
            "speed": "Speed",
            "throttle": "Throttle",
            "brake": "Brake",
            "n_gear": "nGear",
            "rpm": "RPM",
            "drs": "DRS",
            "date": "Date",
        })
        columns = ["Date", "Distance", "X", "Y", "Speed", "Throttle", "Brake", "nGear", "RPM", "DRS"]
        telemetry = merged[[column for column in columns if column in merged]].reset_index(drop=True)
        self._telemetry_cache[key] = telemetry
        return telemetry

    def telemetry_for_lap(
        self, year: int, gp: str, session: str, driver: str, lap: int
    ) -> pd.DataFrame:
        rows = self.laps(year, gp, session)
        match = rows[(rows["Driver"] == driver) & (rows["LapNumber"] == lap)]
        if match.empty:
            return pd.DataFrame()
        row = match.iloc[0]
        if pd.isna(row["LapStartDate"]) or pd.isna(row["LapTimeS"]):
            return pd.DataFrame()
        start = pd.Timestamp(row["LapStartDate"])
        start = start.tz_localize("UTC") if start.tzinfo is None else start.tz_convert("UTC")
        end = start + pd.Timedelta(seconds=float(row["LapTimeS"]))
        driver_number = int(row["DriverNumber"])
        data = self._driver_telemetry(year, gp, session, driver_number)
        if data.empty:
            return data
        lap_data = data[
            (data["Date"] >= start - pd.Timedelta(seconds=1))
            & (data["Date"] <= end + pd.Timedelta(seconds=1))
        ].reset_index(drop=True)
        if not lap_data.empty:
            lap_data["Distance"] = (
                lap_data["Distance"] - lap_data["Distance"].iloc[0]
            ) / 10.0
        return lap_data

    def ingest_session(
        self, year: int, gp: str, session: str, progress: Any = None
    ) -> dict[str, Any]:
        def report(step: str, **values: Any) -> None:
            if progress is not None:
                progress({"step": step, **values})

        event = self._meeting(year, gp)
        out = RAW / str(year) / slug(self._event_name(event)) / slug(session)
        out.mkdir(parents=True, exist_ok=True)
        report("loading_laps", rows_loaded=0, bytes_loaded=0, source=self.name)
        laps = self.laps(year, gp, session)
        if laps.empty:
            raise SourceUnavailableError(f"OpenF1 returned no laps for {session}.")
        laps.to_parquet(out / "laps.parquet", index=False)
        bytes_loaded = (out / "laps.parquet").stat().st_size
        result_error = None
        try:
            results = self.results(year, gp, session)
        except SourceUnavailableError as exc:
            log.warning("OpenF1 results unavailable for %s / %s: %s", gp, session, exc)
            results = pd.DataFrame()
            result_error = str(exc)
        if not results.empty:
            results.to_parquet(out / "results.parquet", index=False)
            bytes_loaded += (out / "results.parquet").stat().st_size
        metadata: dict[str, Any] = {
            "source": self.name,
            "source_by_dataset": {
                "schedule": self.name,
                "results": self.name if not results.empty else None,
                "laps": self.name,
                "telemetry": None,
                "weather": None,
                "track_status": None,
            },
            "year": year,
            "event": self._event_name(event),
            "session": session,
            "ingested_utc": datetime.now(timezone.utc).isoformat(),
            "stage": "laps_ready",
            "lap_count": len(laps),
            "valid_lap_count": int((laps["LapTimeS"].notna() & ~laps["IsPitOutLap"]).sum()),
            "missing": [f"results: {result_error}"] if result_error else [],
            "telemetry_notes": [
                "OpenF1 GPS coordinate deltas are converted from decimeters to meters for lap distance.",
                "OpenF1 location has no lateral placement; this does not establish racing-line position.",
            ],
        }
        (out / "metadata.json").write_text(json.dumps(metadata, indent=2))
        report("laps_ready", rows_loaded=len(laps), bytes_loaded=bytes_loaded, source=self.name)

        try:
            weather = self.weather(year, gp, session)
            if not weather.empty:
                weather.to_parquet(out / "weather.parquet", index=False)
                bytes_loaded += (out / "weather.parquet").stat().st_size
                metadata["source_by_dataset"]["weather"] = self.name
        except SourceUnavailableError as exc:
            log.warning("OpenF1 weather unavailable for %s / %s: %s", gp, session, exc)
            metadata["missing"].append(f"weather: {exc}")
        try:
            track_status = self.track_status(year, gp, session)
            if not track_status.empty:
                track_status.to_parquet(out / "track_status.parquet", index=False)
                bytes_loaded += (out / "track_status.parquet").stat().st_size
                metadata["source_by_dataset"]["track_status"] = self.name
        except SourceUnavailableError as exc:
            log.warning("OpenF1 race-control data unavailable for %s / %s: %s", gp, session, exc)
            metadata["missing"].append(f"track_status: {exc}")

        telemetry_dir = out / "telemetry"
        telemetry_dir.mkdir(exist_ok=True)
        fastest: dict[str, tuple[float, pd.DataFrame, dict[str, Any]]] = {}
        telemetry_rows = 0
        telemetry_written = 0
        valid_laps = laps[laps["LapTimeS"].notna() & ~laps["IsPitOutLap"]]
        for _, lap_row in valid_laps.iterrows():
            driver = str(lap_row["Driver"])
            lap_number = int(lap_row["LapNumber"])
            try:
                telemetry = self.telemetry_for_lap(
                    year, gp, session, driver, lap_number
                )
                required = {"Distance", "X", "Y", "Speed"}
                if telemetry.empty or not required.issubset(telemetry.columns):
                    metadata["missing"].append(
                        f"telemetry:{driver}:lap:{lap_number}: no aligned GPS and car data"
                    )
                    continue
                telemetry = telemetry.drop(columns=["Date"], errors="ignore")
                lap_meta = {
                    "source": self.name,
                    "source_by_dataset": {"telemetry": self.name, "laps": self.name},
                    "distance_unit": "m",
                    "driver": driver,
                    "driver_number": int(lap_row["DriverNumber"]),
                    "team": str(lap_row["Team"]),
                    "lap": lap_number,
                    "lap_time_s": float(lap_row["LapTimeS"]),
                    "compound": None if pd.isna(lap_row["Compound"]) else str(lap_row["Compound"]),
                    "compound_class": _compound_class(lap_row["Compound"]),
                    "tyre_age": None if pd.isna(lap_row["TyreLife"]) else float(lap_row["TyreLife"]),
                    "lap_type": (
                        "unknown" if pd.isna(lap_row["TyreLife"])
                        else "push" if float(lap_row["TyreLife"]) <= 2
                        else "long_run"
                    ),
                    "lap_validity": "valid",
                    "validity_reason": "OpenF1 lap timing; accuracy/track status flags are not provided.",
                }
                stem = f"{driver}_lap_{lap_number:03d}"
                telemetry.to_parquet(telemetry_dir / f"{stem}.parquet", index=False)
                (telemetry_dir / f"{stem}.json").write_text(json.dumps(lap_meta))
                telemetry_rows += len(telemetry)
                telemetry_written += 1
                bytes_loaded += (telemetry_dir / f"{stem}.parquet").stat().st_size
                prior = fastest.get(driver)
                if prior is None or lap_meta["lap_time_s"] < prior[0]:
                    fastest[driver] = (lap_meta["lap_time_s"], telemetry, lap_meta)
            except SourceUnavailableError as exc:
                log.warning(
                    "OpenF1 telemetry unavailable for %s lap %s: %s",
                    driver, lap_number, exc,
                )
                metadata["missing"].append(
                    f"telemetry:{driver}:lap:{lap_number}: {exc}"
                )
            report(
                "loading_telemetry",
                rows_loaded=len(laps) + telemetry_rows,
                bytes_loaded=bytes_loaded,
                source=self.name,
            )
        for driver, (_, trace, lap_meta) in fastest.items():
            trace.to_parquet(telemetry_dir / f"{driver}_fastest.parquet", index=False)
            (telemetry_dir / f"{driver}_fastest.json").write_text(json.dumps(lap_meta))
            bytes_loaded += (telemetry_dir / f"{driver}_fastest.parquet").stat().st_size

        metadata.update({
            "stage": "telemetry_ready" if telemetry_written else "laps_ready",
            "telemetry_ready": bool(telemetry_written),
            "source_by_dataset": {
                **metadata["source_by_dataset"],
                "telemetry": self.name if telemetry_written else None,
            },
            "telemetry_lap_count": telemetry_written,
            "telemetry_rows": telemetry_rows,
            "drivers": {driver: details[2] for driver, details in fastest.items()},
            "compounds": sorted({
                str(row) for row in laps["Compound"].dropna().unique()
            }),
            "telemetry_ready_utc": (
                datetime.now(timezone.utc).isoformat() if telemetry_written else None
            ),
        })
        (out / "metadata.json").write_text(json.dumps(metadata, indent=2))
        report(
            "telemetry_ready" if telemetry_written else "degraded",
            rows_loaded=len(laps) + telemetry_rows,
            bytes_loaded=bytes_loaded,
            source=self.name,
        )
        return metadata


def _compound_class(value: Any) -> str:
    text = "" if pd.isna(value) else str(value).casefold()
    for label in ("soft", "medium", "hard", "intermediate", "wet"):
        if label in text:
            return label
    return "unknown"
