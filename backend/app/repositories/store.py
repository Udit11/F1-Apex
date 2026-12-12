import json
import pandas as pd
from app.core.config import RAW
from app.services.fastf1_service import slug

def session_dir(year, gp, session): return RAW / str(year) / slug(gp) / slug(session)

def _lap_relative_distance(frame: pd.DataFrame, metadata: dict | None = None) -> pd.DataFrame:
    if frame.empty or "Distance" not in frame.columns:
        return frame
    result = frame.copy()
    if metadata and metadata.get("source") == "openf1" and "Brake" in result.columns:
        brake = pd.to_numeric(result["Brake"], errors="coerce")
        if brake.notna().any() and float(brake.max()) > 1.0:
            result["Brake"] = brake / 100.0
    distance = pd.to_numeric(result["Distance"], errors="coerce")
    valid = distance.dropna()
    if not valid.empty:
        scale = (
            0.1
            if metadata
            and metadata.get("source") == "openf1"
            and metadata.get("distance_unit") != "m"
            else 1.0
        )
        result["Distance"] = (distance - float(valid.iloc[0])) * scale
    return result

def load_laps(year, gp, session) -> pd.DataFrame:
    p = session_dir(year, gp, session) / "laps.parquet"
    if not p.exists(): raise FileNotFoundError(f"{p} not ingested; POST /api/ingest first")
    return pd.read_parquet(p)

def load_results(year, gp, session) -> pd.DataFrame:
    p = session_dir(year, gp, session) / "results.parquet"
    if not p.exists(): raise FileNotFoundError(f"{p} not available")
    return pd.read_parquet(p)

def load_fastest_tel(year, gp, session):
    d = session_dir(year, gp, session) / "telemetry"
    if not d.exists(): raise FileNotFoundError(f"{d} not ingested")
    tels, meta = {}, {}
    for f in d.glob("*_fastest.parquet"):
        drv = f.name.split("_")[0]
        meta[drv] = json.loads(f.with_suffix(".json").read_text())
        tels[drv] = _lap_relative_distance(pd.read_parquet(f), meta[drv])
    return tels, meta

def load_lap_telemetry(year, gp, session) -> list[dict]:
    directory = session_dir(year, gp, session) / "telemetry"
    if not directory.exists():
        raise FileNotFoundError(f"{directory} not ingested")
    records = []
    for path in directory.glob("*_lap_*.parquet"):
        metadata_path = path.with_suffix(".json")
        if not metadata_path.is_file():
            raise FileNotFoundError(f"{metadata_path} metadata missing for stored lap telemetry")
        metadata = json.loads(metadata_path.read_text())
        records.append({
            "metadata": metadata,
            "trace": _lap_relative_distance(pd.read_parquet(path), metadata),
        })
    if records:
        return sorted(
            records,
            key=lambda row: (row["metadata"]["driver"], row["metadata"]["lap"]),
        )

    fastest, metadata = load_fastest_tel(year, gp, session)
    return [
        {
            "metadata": {
                **details,
                "driver": driver,
                "lap_validity": "unknown",
                "validity_reason": "Legacy single-fastest-lap artifact; validity was not recorded.",
                "lap_type": "unknown",
                "compound_class": "unknown",
            },
            "trace": trace,
        }
        for driver, trace in fastest.items()
        for details in [metadata[driver]]
    ]

def session_metadata(year, gp, session) -> dict:
    path = session_dir(year, gp, session) / "metadata.json"
    if not path.is_file():
        raise FileNotFoundError(f"{path} not ingested")
    return json.loads(path.read_text())

def has_ingested_session(year: int, gp: str, session: str) -> bool:
    base = session_dir(year, gp, session)
    return (
        (base / "metadata.json").is_file()
        and (base / "laps.parquet").is_file()
        and any((base / "telemetry").glob("*_fastest.parquet"))
    )

def has_ingested_laps(year: int, gp: str, session: str) -> bool:
    base = session_dir(year, gp, session)
    return (base / "metadata.json").is_file() and (base / "laps.parquet").is_file()

def ingested_sessions(year, gp, scheduled_names: list[str] | None = None) -> list[str]:
    """Session names that have been ingested for this event (read from metadata, order: FP1..Race)."""
    base = RAW / str(year) / slug(gp)
    if not base.exists(): return []
    names = []
    for metadata in base.glob("*/metadata.json"):
        session_name = json.loads(metadata.read_text())["session"]
        if has_ingested_session(year, gp, session_name):
            names.append(session_name)
    if scheduled_names is not None:
        scheduled = {name: index for index, name in enumerate(scheduled_names)}
        return sorted(names, key=lambda name: scheduled.get(name, len(scheduled)))
    order = ["Practice 1", "Practice 2", "Practice 3", "Sprint Qualifying", "Sprint Shootout", "Sprint", "Qualifying", "Race"]
    return sorted(names, key=lambda n: order.index(n) if n in order else 99)

def drivers_for(year, gp, session) -> list[dict]:
    try: _, meta = load_fastest_tel(year, gp, session)
    except FileNotFoundError:
        try:
            laps = load_laps(year, gp, session)
        except FileNotFoundError:
            return []
        if laps.empty or not {"Driver", "Team"}.issubset(laps.columns):
            return []
        result = []
        for driver, rows in laps.groupby("Driver"):
            lap_times = rows.get("LapTimeS")
            result.append({
                "driver": str(driver),
                "team": str(rows["Team"].iloc[0]),
                "lap_time_s": (
                    float(lap_times.min()) if lap_times is not None and lap_times.notna().any()
                    else None
                ),
                "compound": (
                    str(rows["Compound"].dropna().iloc[0])
                    if "Compound" in rows and rows["Compound"].notna().any()
                    else None
                ),
            })
        return sorted(result, key=lambda row: (row["team"], row["driver"]))
    return sorted(({"driver": d, "team": m["team"], "lap_time_s": m["lap_time_s"], "compound": m["compound"]} for d, m in meta.items()), key=lambda r: (r["team"], r["lap_time_s"]))

def _cfg_path():
    from app.core.config import DATA
    return DATA / "config.json"

def get_config() -> dict:
    p = _cfg_path(); return json.loads(p.read_text()) if p.exists() else {"team": None, "prospects": []}

def set_config(cfg: dict) -> dict:
    cfg = {"team": cfg.get("team"), "prospects": list(cfg.get("prospects", []))[:3]}
    _cfg_path().write_text(json.dumps(cfg)); return cfg
