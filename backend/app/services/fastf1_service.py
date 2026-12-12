"""Session ingestion. Raw source records are kept separate from processed analysis."""
import json, logging, re
from datetime import datetime, timezone
from typing import Any, Callable
import pandas as pd
from app.core.config import CACHE, RAW, PUSH_LAP_MAX_TYRE_AGE

log = logging.getLogger(__name__)
TEL_COLS = ["Distance", "X", "Y", "Speed", "Throttle", "Brake", "nGear", "RPM", "DRS"]
ProgressCallback = Callable[[dict[str, Any]], None]

class SessionUnavailableYet(RuntimeError):
    """FastF1 has not published enough completed-session data to ingest it."""


def _is_not_published(exc: Exception) -> bool:
    return type(exc).__name__ in {"SessionNotAvailableError", "DataNotLoadedError"} or \
        "no data for this session" in str(exc).casefold()

def _ff1():
    import fastf1
    if hasattr(fastf1.Cache, "configure"):
        fastf1.Cache.configure(cache_dir=str(CACHE))
    else:
        fastf1.Cache.enable_cache(str(CACHE))
    return fastf1

def slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", s.lower()).strip("_")

def list_events(year: int) -> list[dict]:
    from app.services.sources.router import SourceRouter

    return SourceRouter().schedule(year)

def pick_latest_completed(events: list[dict], now: datetime | None = None) -> dict | None:
    """Most recent event whose race has finished (+3h margin). Pure function, no network."""
    now = now or datetime.now(timezone.utc)
    done = [e for e in events if e.get("date_utc") and pd.Timestamp(e["date_utc"]) + pd.Timedelta(hours=3) < pd.Timestamp(now)]
    return max(done, key=lambda e: e["date_utc"]) if done else None

def available_seasons(first: int = 2018, now: datetime | None = None) -> list[int]:
    return list(range((now or datetime.now(timezone.utc)).year, first - 1, -1))  # FastF1 telemetry exists from 2018

def _td_to_s(df: pd.DataFrame) -> pd.DataFrame:
    df = df.copy()
    for c in list(df.columns):
        if pd.api.types.is_timedelta64_dtype(df[c]): df[c + "S"] = df[c].dt.total_seconds(); df = df.drop(columns=c)
        elif pd.api.types.is_datetime64_any_dtype(df[c]): df[c] = pd.to_datetime(df[c], utc=True)
    return df

def _lap_validity(lap: pd.Series) -> tuple[bool, str]:
    reasons = []
    if pd.isna(lap.get("LapTime")):
        reasons.append("missing lap time")
    if "IsAccurate" in lap and not bool(lap.get("IsAccurate")):
        reasons.append("FastF1 marks lap inaccurate")
    if pd.notna(lap.get("PitInTime")) or pd.notna(lap.get("PitOutTime")):
        reasons.append("pit entry/exit lap")
    status = lap.get("TrackStatus")
    if pd.notna(status) and str(status) != "1":
        reasons.append(f"track status {status}")
    return not reasons, "; ".join(reasons) if reasons else "valid"


def _lap_metadata(lap: pd.Series, driver: str, valid: bool, validity_reason: str) -> dict:
    compound = lap.get("Compound")
    tyre_life = lap.get("TyreLife")
    lap_time = lap.get("LapTime")
    return {
        "driver": driver,
        "lap": int(lap["LapNumber"]),
        "lap_time_s": float(lap_time.total_seconds()) if pd.notna(lap_time) else None,
        "compound": None if pd.isna(compound) else str(compound),
        "compound_class": _compound_class(compound),
        "tyre_age": None if pd.isna(tyre_life) else float(tyre_life),
        "lap_type": (
            "unknown" if pd.isna(tyre_life)
            else "push" if float(tyre_life) <= PUSH_LAP_MAX_TYRE_AGE
            else "long_run"
        ),
        "lap_validity": "valid" if valid else "invalid",
        "validity_reason": validity_reason,
        "team": str(lap.get("Team", "")),
    }


def _compound_class(compound: Any) -> str:
    value = str(compound).casefold()
    for label in ("soft", "medium", "hard", "intermediate", "wet"):
        if label in value:
            return label
    return "unknown"


def _ingest_fastf1_session(
    year: int,
    gp: str,
    session_name: str,
    progress: ProgressCallback | None = None,
) -> dict:
    def report(step: str, **values: Any) -> None:
        if progress is not None:
            progress({"step": step, **values})

    ff1 = _ff1()
    ev = ff1.get_event(year, gp)
    out = RAW / str(year) / slug(ev.EventName) / slug(session_name)
    out.mkdir(parents=True, exist_ok=True)
    s = ff1.get_session(year, gp, session_name)
    report("loading_laps", rows_loaded=0, bytes_loaded=0)
    try:
        s.load(laps=True, telemetry=False, weather=False, messages=False)
    except Exception as exc:
        if _is_not_published(exc):
            raise SessionUnavailableYet(f"FastF1 has not published {session_name} data: {exc}") from exc
        raise
    try:
        laps = s.laps
    except Exception as exc:
        if _is_not_published(exc):
            raise SessionUnavailableYet(f"FastF1 has not published {session_name} lap data: {exc}") from exc
        raise
    if laps is None or laps.empty:
        raise SessionUnavailableYet(f"FastF1 returned no laps for completed session {session_name}")
    laps_frame = pd.DataFrame(laps).copy()
    validity = [_lap_validity(row) for _, row in laps.iterrows()]
    laps_frame["LapValidity"] = ["valid" if valid else "invalid" for valid, _ in validity]
    laps_frame["LapValidityReason"] = [reason for _, reason in validity]
    _td_to_s(laps_frame).to_parquet(out / "laps.parquet")
    bytes_loaded = (out / "laps.parquet").stat().st_size
    meta = {
        "source": "fastf1",
        "source_by_dataset": {
            "schedule": "fastf1",
            "results": "fastf1",
            "laps": "fastf1",
            "telemetry": "fastf1",
            "weather": "fastf1",
            "track_status": "fastf1",
        },
        "fastf1_version": ff1.__version__,
        "year": year,
        "event": ev.EventName,
        "session": s.name,
        "ingested_utc": datetime.now(timezone.utc).isoformat(),
        "stage": "laps_ready",
        "lap_count": len(laps),
        "valid_lap_count": sum(valid for valid, _ in validity),
        "missing": [],
    }
    try:
        results = pd.DataFrame(s.results)
        if not results.empty:
            _td_to_s(results).to_parquet(out / "results.parquet")
            bytes_loaded += (out / "results.parquet").stat().st_size
    except Exception as exc:
        log.warning("results unavailable for %s: %s", session_name, exc)
        meta["missing"].append(f"results: {exc}")
    (out / "metadata.json").write_text(json.dumps(meta, indent=2))
    report("laps_ready", rows_loaded=len(laps), bytes_loaded=bytes_loaded)

    report("loading_telemetry", rows_loaded=len(laps), bytes_loaded=bytes_loaded)
    try:
        s.load(laps=False, telemetry=True, weather=True, messages=True)
    except Exception as exc:
        if _is_not_published(exc):
            raise SessionUnavailableYet(f"FastF1 has not published {session_name} telemetry: {exc}") from exc
        raise
    for name, getter in {
        "weather": lambda: s.weather_data,
        "track_status": lambda: s.track_status,
        "race_control": lambda: s.race_control_messages,
    }.items():
        try:
            frame = _td_to_s(pd.DataFrame(getter()))
            if not frame.empty:
                frame.to_parquet(out / f"{name}.parquet")
                bytes_loaded += (out / f"{name}.parquet").stat().st_size
        except Exception as exc:
            log.warning("%s/%s unavailable: %s", session_name, name, exc)
            meta["missing"].append(f"{name}: {exc}")

    tel_dir = out / "telemetry"; tel_dir.mkdir(exist_ok=True)
    telemetry_written = 0
    telemetry_rows = 0
    fastest_by_driver = {}
    for _, lap in laps.iterlaps():
        drv = str(lap["Driver"])
        valid, reason = _lap_validity(lap)
        if not valid:
            continue
        try:
            tel = lap.get_telemetry()
            t = tel[[c for c in TEL_COLS if c in tel.columns]].copy()
            if "Brake" in t: t["Brake"] = t["Brake"].astype(int)
            lap_number = int(lap["LapNumber"])
            lap_meta = _lap_metadata(lap, drv, valid, reason)
            stem = f"{drv}_lap_{lap_number:03d}"
            t.to_parquet(tel_dir / f"{stem}.parquet")
            (tel_dir / f"{stem}.json").write_text(json.dumps(lap_meta))
            telemetry_rows += len(t)
            bytes_loaded += (tel_dir / f"{stem}.parquet").stat().st_size
            telemetry_written += 1
            prior = fastest_by_driver.get(drv)
            if prior is None or lap["LapTime"] < prior[0]["LapTime"]:
                fastest_by_driver[drv] = (lap, t, lap_meta)
            report(
                "loading_telemetry",
                rows_loaded=len(laps) + telemetry_rows,
                bytes_loaded=bytes_loaded,
            )
        except Exception as exc:
            log.warning("telemetry %s/%s lap=%s failed: %s", session_name, drv, lap.get("LapNumber"), exc)
            meta["missing"].append(f"telemetry:{drv}:lap:{lap.get('LapNumber')}: {exc}")

    if telemetry_written == 0:
        raise SessionUnavailableYet(f"FastF1 returned laps but no fastest-lap telemetry for {session_name}")

    fastest_metadata = {}
    for drv, (lap, trace, lap_meta) in fastest_by_driver.items():
        trace.to_parquet(tel_dir / f"{drv}_fastest.parquet")
        (tel_dir / f"{drv}_fastest.json").write_text(json.dumps(lap_meta))
        fastest_metadata[drv] = lap_meta
        bytes_loaded += (tel_dir / f"{drv}_fastest.parquet").stat().st_size
    meta.update({
        "stage": "telemetry_ready",
        "telemetry_lap_count": telemetry_written,
        "telemetry_rows": telemetry_rows,
        "drivers": fastest_metadata,
        "compounds": sorted({
            lap_meta["compound"] for _, _, lap_meta in fastest_by_driver.values()
            if lap_meta["compound"] is not None
        }),
        "telemetry_ready_utc": datetime.now(timezone.utc).isoformat(),
    })
    (out / "metadata.json").write_text(json.dumps(meta, indent=2))
    report(
        "telemetry_ready",
        rows_loaded=len(laps) + telemetry_rows,
        bytes_loaded=bytes_loaded,
    )
    return meta


def ingest_session(
    year: int,
    gp: str,
    session_name: str,
    progress: ProgressCallback | None = None,
) -> dict:
    from app.services.sources.router import SourceRouter

    return SourceRouter().ingest_session(year, gp, session_name, progress=progress)

