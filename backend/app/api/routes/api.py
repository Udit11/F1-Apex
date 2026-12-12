import json
import logging
import queue
import subprocess
import sys
import threading
import time
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
import numpy as np
import pandas as pd
from app.core import config
from app.services import fastf1_service as ff, circuit_service as cs, corner_analysis_service as ca
from app.services.sources.base import (
    SourceRequiresAuthError,
    SourceTemporarilyUnavailableError,
)
from app.services import schedule_service as schedule
from app.services import carry_forward_service as carry
from app.services import tyre_analysis_service as ta, race_strategy_service as rs, driver_evaluation_service as de, ai_engineering_service as ai
from app.repositories import store

router = APIRouter(prefix="/api")
log = logging.getLogger(__name__)

def _ctx(year, gp, session=None):
    event = _event(year, gp)
    if session is None:
        selected = schedule.last_completed_session(event, datetime.now(timezone.utc))["session"]
        if selected is None:
            raise HTTPException(422, "session in progress, data available after it ends")
        session = selected["name"]
    if session.casefold() == "race":
        finished, reason = _race_finished(year, gp, session, event)
        if finished is not True:
            raise HTTPException(422, f"Race not yet available: {reason or 'completion is unconfirmed'}")
    if store.has_ingested_laps(year, gp, session) and not store.has_ingested_session(year, gp, session):
        raise HTTPException(
            422,
            "Corner-level telemetry is unavailable from the configured public data sources. "
            "Lap timing, tyre stints, and strategy data may still be available.",
        )
    try: tels, meta = store.load_fastest_tel(year, gp, session)
    except FileNotFoundError as e:
        states = {item["name"]: item["state"] for item in schedule.session_states(event, datetime.now(timezone.utc))}
        if states.get(session) in ("running", "upcoming"):
            raise HTTPException(422, "session in progress, data available after it ends")
        with JOBS_LOCK:
            job_state = JOBS.get(_job_key(year, gp, session), {}).get("state")
        if job_state in ("queued", "ingesting"):
            raise HTTPException(422, "session data is downloading; analysis will be available when telemetry is ready")
        if job_state == "unavailable_without_login":
            raise HTTPException(422, "No configured public source has telemetry for this session.")
        raise HTTPException(404, str(e))
    grids = {d: cs.to_grid(t) for d, t in tels.items()}
    return grids, meta, cs.segment(grids[min(meta, key=lambda d: meta[d]["lap_time_s"])])


def _scope_analysis(year: int, gp: str, sessions: list[str], team: list[str], compound: str | None = None) -> tuple[list[dict], list[str], list[dict]]:
    """Compare best valid laps only within session/compound/lap-type cohorts."""
    groups: dict[tuple[str, str, str], list[dict]] = {}
    lap_evidence: dict[str, list[dict]] = {}
    per_lap_results: dict[str, list[dict]] = {}
    expected_distance_by_session: dict[str, float] = {}
    incomplete_laps_by_session: dict[str, int] = {}
    included = []
    limitations = []
    for session in sessions:
        if not store.has_ingested_session(year, gp, session):
            continue
        included.append(session)
        try:
            records = store.load_lap_telemetry(year, gp, session)
        except (FileNotFoundError, ValueError) as exc:
            log.warning("Unable to load scoped laps for %s / %s / %s: %s", year, gp, session, exc)
            limitations.append(f"{session}: telemetry records unavailable ({exc})")
            continue
        session_distances = []
        for record in records:
            trace = record["trace"]
            if "Distance" not in trace or trace.empty:
                continue
            maximum = pd.to_numeric(trace["Distance"], errors="coerce").max()
            if pd.notna(maximum):
                session_distances.append(float(maximum))
        if session_distances:
            expected_distance_by_session[session] = max(session_distances)
        for record in records:
            meta, trace = record["metadata"], record["trace"]
            if meta.get("lap_validity") not in ("valid", "unknown"):
                continue
            distance = pd.to_numeric(trace.get("Distance", pd.Series(dtype=float)), errors="coerce").dropna()
            expected_distance = expected_distance_by_session.get(session, 0.0)
            if (
                expected_distance >= 1000
                and (distance.empty or float(distance.max()) < expected_distance * 0.95)
            ):
                continue
            driver = str(meta.get("driver", ""))
            compound_class = str(meta.get("compound_class", "unknown"))
            lap_type = str(meta.get("lap_type", "unknown"))
            if compound and compound_class.casefold() != compound.casefold():
                continue
            evidence = {
                "session": session,
                "lap": meta.get("lap"),
                "driver": driver,
                "compound": meta.get("compound"),
                "compound_class": compound_class,
                "tyre_age": meta.get("tyre_age"),
                "lap_type": lap_type,
                "lap_validity": meta.get("lap_validity", "unknown"),
            }
            lap_evidence.setdefault(driver, []).append(evidence)
            groups.setdefault((session, compound_class, lap_type), []).append(record)

    observations: dict[str, list[dict]] = {}
    reference_sections: dict[str, dict] = {}
    for (session, compound_class, lap_type), records in groups.items():
        best_by_driver: dict[str, dict] = {}
        for record in records:
            meta = record["metadata"]
            driver = str(meta.get("driver", ""))
            if meta.get("lap_time_s") is None:
                continue
            prior = best_by_driver.get(driver)
            if prior is None or meta["lap_time_s"] < prior["metadata"]["lap_time_s"]:
                best_by_driver[driver] = record
        if len(best_by_driver) < 2:
            limitations.append(
                f"{session} {compound_class} {lap_type}: fewer than two drivers in a fair comparison group."
            )
            continue
        grids = {}
        meta_by_driver_group = {}
        for driver, record in best_by_driver.items():
            trace = record["trace"]
            if not {"Distance", "X", "Y", "Speed"}.issubset(trace.columns):
                continue
            grids[driver] = cs.to_grid(trace)
            meta_by_driver_group[driver] = {
                **record["metadata"],
                "team": record["metadata"].get("team", ""),
            }
        if len(grids) < 2:
            continue
        reference_driver = min(meta_by_driver_group, key=lambda driver: meta_by_driver_group[driver]["lap_time_s"])
        sections = cs.segment(grids[reference_driver])
        first_section_start = min((section["start"] for section in sections), default=0.0)
        last_section_end = max((section["end"] for section in sections), default=0.0)
        lap_grids = {}
        incomplete_laps = 0
        for record in records:
            driver = str(record["metadata"].get("driver", ""))
            if driver not in grids:
                continue
            lap_grid = cs.to_grid(record["trace"])
            if (
                len(lap_grid) < 2
                or float(lap_grid["Distance"].iloc[0]) > first_section_start
                or float(lap_grid["Distance"].iloc[-1]) < last_section_end
            ):
                incomplete_laps += 1
                continue
            lap_grids[id(record)] = lap_grid
        if incomplete_laps:
            incomplete_laps_by_session[session] = (
                incomplete_laps_by_session.get(session, 0) + incomplete_laps
            )
        analysis = ca.analyse_field(grids, sections, team, meta_by_driver_group)
        for row in analysis:
            section_id = row["section"]["id"]
            target = observations.setdefault(section_id, [])
            target.append({
                "session": session,
                "comparison_group": {"compound_class": compound_class, "lap_type": lap_type},
                "lap_by_driver": {d: r["metadata"].get("lap") for d, r in best_by_driver.items()},
                "analysis": row,
            })
            reference_sections[section_id] = row["section"]
            for record in records:
                details = record["metadata"]
                driver = str(details.get("driver", ""))
                lap_grid = lap_grids.get(id(record))
                if lap_grid is None:
                    continue
                try:
                    lap_metrics = ca.section_metrics(lap_grid, row["section"])
                except (KeyError, IndexError, ValueError) as exc:
                    log.warning("Unable to calculate per-lap section metrics session=%s driver=%s lap=%s section=%s: %s",
                                session, driver, details.get("lap"), section_id, exc)
                    continue
                per_lap_results.setdefault(section_id, []).append({
                    "session": session,
                    "driver": driver,
                    "lap": details.get("lap"),
                    "compound": details.get("compound"),
                    "compound_class": compound_class,
                    "tyre_age": details.get("tyre_age"),
                    "lap_type": lap_type,
                    "lap_validity": details.get("lap_validity", "unknown"),
                    "selected_for_comparison": best_by_driver.get(driver) is record,
                    "metrics": lap_metrics,
                })

    for session, count in incomplete_laps_by_session.items():
        log.warning(
            "Excluded %s incomplete telemetry laps from section evidence session=%s",
            count, session,
        )
        limitations.append(
            f"{session}: excluded {count} telemetry laps with incomplete circuit coverage."
        )

    aggregated = []
    for section_id, cohort_rows in observations.items():
        group_counts: dict[tuple[str, str], int] = {}
        for row in cohort_rows:
            group = (
                row["comparison_group"]["compound_class"],
                row["comparison_group"]["lap_type"],
            )
            group_counts[group] = group_counts.get(group, 0) + 1
        primary_group = max(group_counts, key=group_counts.get)
        comparison_rows = [
            row for row in cohort_rows
            if (
                row["comparison_group"]["compound_class"],
                row["comparison_group"]["lap_type"],
            ) == primary_group
        ]
        drivers = sorted({driver for row in comparison_rows for driver in row["analysis"]["metrics"]})
        metrics = {}
        ranking = []
        for driver in drivers:
            values = [
                row["analysis"]["metrics"][driver]
                for row in comparison_rows if driver in row["analysis"]["metrics"]
            ]
            metric_names = {key for value in values for key in value}
            metrics[driver] = {}
            for key in metric_names:
                available = [value[key] for value in values if value.get(key) is not None]
                if key == "apex_gear":
                    gear_counts = Counter(int(gear) for gear in available)
                    most_common = gear_counts.most_common()
                    metrics[driver][key] = (
                        most_common[0][0]
                        if most_common and (len(most_common) == 1 or most_common[0][1] > most_common[1][1])
                        else None
                    )
                else:
                    metrics[driver][key] = (
                        float(sum(available) / len(available)) if available else None
                    )
        ranked = sorted(
            (driver for driver in drivers if metrics[driver].get("time_s") is not None),
            key=lambda driver: metrics[driver]["time_s"],
        )
        if not ranked:
            continue
        best = ranked[0]
        best_time = metrics[best]["time_s"]
        for position, driver in enumerate(ranked, start=1):
            ranking.append({
                "driver": driver,
                "time_s": metrics[driver]["time_s"],
                "delta_to_best_s": metrics[driver]["time_s"] - best_time,
            })
        team_rows = {}
        support = {}
        for driver in team:
            if driver not in metrics:
                continue
            loss = metrics[driver]["time_s"] - best_time
            position = ranked.index(driver) + 1
            status = "weakness" if loss > 0.03 else ("strength" if position <= 3 else "neutral")
            supporting_rows = [
                row for row in comparison_rows
                if driver in row["analysis"]["team"]
                and row["analysis"]["team"][driver]["loss_to_best_s"] > 0.03
            ]
            sessions_for_driver = {row["session"] for row in supporting_rows}
            laps_for_driver = [
                {"session": row["session"], "lap": row["lap_by_driver"].get(driver)}
                for row in supporting_rows
            ]
            support[driver] = {
                "sessions": len(sessions_for_driver),
                "laps": len(laps_for_driver),
                "confidence": "high" if len(sessions_for_driver) >= 2 and len(laps_for_driver) >= 3 else "medium" if len(laps_for_driver) >= 2 else "low",
            }
            team_rows[driver] = {
                "loss_to_best_s": loss,
                "field_position": position,
                "status": status,
                "cause_hint": next(
                    (row["analysis"]["team"][driver].get("cause_hint") for row in comparison_rows
                     if driver in row["analysis"]["team"] and row["analysis"]["team"][driver].get("cause_hint")),
                    None,
                ),
                "hint_note": "Multi-session average; vehicle, tyre age, fuel and traffic remain uncontrolled.",
            }
        aggregated.append({
            "section": reference_sections[section_id],
            "best_driver": best,
            "metrics": metrics,
            "team": team_rows,
            "ranking": ranking,
            "session_results": [
                {
                    "session": row["session"],
                    "comparison_group": row["comparison_group"],
                    "lap_by_driver": row["lap_by_driver"],
                    "best_driver": row["analysis"]["best_driver"],
                    "metrics": row["analysis"]["metrics"],
                }
                for row in cohort_rows
            ],
            "support": support,
            "comparison_group": {
                "compound_class": primary_group[0],
                "lap_type": primary_group[1],
            },
            "unfair_comparisons": [
                {"compound_class": group[0], "lap_type": group[1]}
                for group in group_counts if group != primary_group
            ],
            "lap_evidence": {
                driver: lap_evidence.get(driver, []) for driver in drivers
            },
            "per_lap_results": per_lap_results.get(section_id, []),
        })
    if not included:
        limitations.append("No ingested sessions were available in the requested analysis scope.")
    if compound:
        limitations.append(f"Compound filter applied: {compound}.")
    limitations.append(
        "Each session/compound/lap-type cohort uses each driver's best valid lap; comparisons across car, tyre age, fuel and traffic remain imperfect."
    )
    return aggregated, included, limitations


def _race_session(year: int, gp: str) -> str:
    event = _event(year, gp)
    race = next((item for item in schedule.session_states(event, datetime.now(timezone.utc))
                 if item["name"].casefold() == "race"), None)
    if race is None or race["state"] not in ("completed", "ingested", "degraded"):
        raise HTTPException(422, "Race not yet available")
    finished, reason = _race_finished(year, gp, race["name"])
    if finished is not True:
        raise HTTPException(422, f"Race not yet available: {reason or 'completion is unconfirmed'}")
    return race["name"]

@router.get("/events/{year}")
def events(year: int): return ff.list_events(year)

@router.get("/seasons")
def seasons(): return ff.available_seasons()

JOBS: dict = {}
JOBS_LOCK = threading.Lock()
INGEST_QUEUE: queue.Queue = queue.Queue()
INGEST_WORKER_LOCK = threading.Lock()
INGEST_WORKER: threading.Thread | None = None


def _job_key(year: int, gp: str, session: str) -> str:
    return f"{year}|{gp}|{session}"


_INGEST_CHILD = r"""
import json
import sys
from app.services.fastf1_service import SessionUnavailableYet, ingest_session
from app.services.sources.base import (
    SourceRequiresAuthError,
    SourceTemporarilyUnavailableError,
)
def progress(state):
    print("__APEX_PROGRESS__" + json.dumps(state), flush=True)
try:
    result = ingest_session(int(sys.argv[1]), sys.argv[2], sys.argv[3], progress=progress)
    print("__APEX_RESULT__" + json.dumps({
        "stage": result.get("stage"),
        "source": result.get("source"),
        "source_by_dataset": result.get("source_by_dataset", {}),
    }), flush=True)
except SessionUnavailableYet as exc:
    print("__APEX_UNAVAILABLE_YET__" + str(exc), file=sys.stderr, flush=True)
    raise SystemExit(75)
except SourceTemporarilyUnavailableError as exc:
    print("__APEX_TEMPORARILY_UNAVAILABLE__" + str(exc), file=sys.stderr, flush=True)
    raise SystemExit(77)
except SourceRequiresAuthError as exc:
    print("__APEX_REQUIRES_AUTH__" + str(exc), file=sys.stderr, flush=True)
    raise SystemExit(76)
"""


def _run_session_process(
    year: int,
    gp: str,
    session: str,
    timeout: int,
    progress=None,
) -> dict | None:
    proc = subprocess.Popen(
        [sys.executable, "-c", _INGEST_CHILD, str(year), gp, session],
        cwd=str(Path(__file__).resolve().parents[3]),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
    )
    output_lines = []
    result = None
    lines: queue.Queue[str | None] = queue.Queue()
    overall_deadline = time.monotonic() + timeout
    deadline = overall_deadline
    active_source = None

    def read_output() -> None:
        assert proc.stdout is not None
        for line in proc.stdout:
            lines.put(line.rstrip("\r\n"))
        lines.put(None)

    reader = threading.Thread(target=read_output, daemon=True)
    reader.start()
    stream_closed = False
    while not stream_closed:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            proc.kill()
            proc.wait()
            reader.join()
            output = "\n".join(output_lines)
            if active_source == "fastf1":
                raise SourceRequiresAuthError(
                    "FastF1 did not return data before its configured access timeout."
                )
            raise TimeoutError(
                f"Session ingestion exceeded {timeout}s for {session}; child output:\n{output}"
            )
        try:
            line = lines.get(timeout=min(0.25, remaining))
        except queue.Empty:
            if proc.poll() is not None and not reader.is_alive():
                break
            continue
        if line is None:
            stream_closed = True
            continue
        if line.startswith("__APEX_PROGRESS__"):
            try:
                state = json.loads(line.removeprefix("__APEX_PROGRESS__"))
            except json.JSONDecodeError:
                log.exception("Invalid ingestion progress payload for %s: %s", session, line)
            else:
                active_source = state.get("source", active_source)
                if active_source == "fastf1":
                    deadline = min(
                        overall_deadline,
                        time.monotonic() + config.FASTF1_AUTH_TIMEOUT_SECONDS,
                    )
                if progress is not None:
                    progress(state)
            continue
        if line.startswith("__APEX_RESULT__"):
            try:
                result = json.loads(line.removeprefix("__APEX_RESULT__"))
            except json.JSONDecodeError:
                log.exception("Invalid ingestion result payload for %s: %s", session, line)
            continue
        output_lines.append(line)
        log.debug("Ingest %s/%s/%s: %s", year, gp, session, line)
    try:
        proc.wait(timeout=max(0.1, deadline - time.monotonic()))
    except subprocess.TimeoutExpired as exc:
        proc.kill()
        proc.wait()
        reader.join()
        if active_source == "fastf1":
            raise SourceRequiresAuthError(
                "FastF1 did not return data before its configured access timeout."
            ) from exc
        raise TimeoutError(
            f"Session ingestion exceeded {timeout}s for {session}; child output:\n" +
            "\n".join(output_lines)
        ) from exc
    output = "\n".join(output_lines)
    unavailable = next(
        (line.removeprefix("__APEX_UNAVAILABLE_YET__") for line in output.splitlines()
         if line.startswith("__APEX_UNAVAILABLE_YET__")),
        None,
    )
    if unavailable is not None:
        upstream = next(
            (line.split("SessionNotAvailableError:", 1)[1].strip()
             for line in output.splitlines() if "SessionNotAvailableError:" in line),
            None,
        )
        raise ff.SessionUnavailableYet(upstream or unavailable)
    temporary_unavailability = next(
        (line.removeprefix("__APEX_TEMPORARILY_UNAVAILABLE__") for line in output.splitlines()
         if line.startswith("__APEX_TEMPORARILY_UNAVAILABLE__")),
        None,
    )
    if temporary_unavailability is not None:
        raise SourceTemporarilyUnavailableError(temporary_unavailability)
    requires_auth = next(
        (line.removeprefix("__APEX_REQUIRES_AUTH__") for line in output.splitlines()
         if line.startswith("__APEX_REQUIRES_AUTH__")),
        None,
    )
    if requires_auth is not None:
        raise SourceRequiresAuthError(requires_auth)
    if proc.returncode:
        raise RuntimeError(f"FastF1 ingestion exited {proc.returncode} for {session}:\n{output}")
    return result


def _update_job(job: dict, **values) -> None:
    with JOBS_LOCK:
        job.update(values)


def _ingest_session_job(year: int, gp: str, item: dict, job: dict) -> None:
    name = item["name"]
    start = item["date_utc"]
    end = schedule.session_completion_time(item).isoformat()
    backoff = config.SESSION_PUBLISH_RETRY_BACKOFF_SECONDS
    attempt = job.get("attempt", 1)
    began = time.perf_counter()
    _update_job(
        job,
        state="ingesting",
        step="loading_laps",
        started_at=datetime.now(timezone.utc).isoformat(),
        elapsed_s=0.0,
        worker_active=True,
    )

    def report_progress(state: dict) -> None:
        _update_job(
            job,
            step=state.get("step", job.get("step")),
            rows_loaded=int(state.get("rows_loaded", job.get("rows_loaded", 0))),
            bytes_loaded=int(state.get("bytes_loaded", job.get("bytes_loaded", 0))),
            elapsed_s=round(time.perf_counter() - began, 1),
        )

    try:
        log.info(
            "Starting session ingest name=%s start=%s estimated_end=%s attempt=%s timeout_s=%s",
            name, start, end, attempt, config.INGEST_SESSION_TIMEOUT_SECONDS,
        )
        ingest_result = _run_session_process(
            year, gp, name, config.INGEST_SESSION_TIMEOUT_SECONDS, report_progress,
        )
    except ff.SessionUnavailableYet as exc:
        duration = time.perf_counter() - began
        log.warning(
            "Session data unavailable name=%s start=%s estimated_end=%s duration_s=%.3f attempt=%s error=%s",
            name, start, end, duration, attempt, exc, exc_info=True,
        )
        delay = backoff[attempt - 1] if attempt <= len(backoff) else None
        _update_job(
            job,
            state="unavailable_yet",
            step="waiting_for_publication",
            last_error=str(exc),
            duration_s=round(duration, 3),
            elapsed_s=round(duration, 1),
            worker_active=False,
            next_retry_at=(
                (datetime.now(timezone.utc) + timedelta(seconds=delay)).isoformat()
                if delay is not None else None
            ),
            retry_delay_s=delay,
        )
        if delay is not None:
            timer = threading.Timer(delay, _enqueue_retry, args=(year, gp, item, job))
            timer.daemon = True
            timer.start()
        return
    except SourceTemporarilyUnavailableError as exc:
        duration = time.perf_counter() - began
        backoffs = config.LIVE_DATA_RETRY_BACKOFF_SECONDS
        delay = backoffs[min(attempt - 1, len(backoffs) - 1)]
        log.warning(
            "Historical data access temporarily restricted name=%s attempt=%s; retrying in %ss: %s",
            name, attempt, delay, exc,
        )
        _update_job(
            job,
            state="unavailable_yet",
            step="waiting_for_live_window",
            last_error=str(exc),
            duration_s=round(duration, 3),
            elapsed_s=round(duration, 1),
            worker_active=False,
            next_retry_at=(datetime.now(timezone.utc) + timedelta(seconds=delay)).isoformat(),
            retry_delay_s=delay,
        )
        timer = threading.Timer(delay, _enqueue_retry, args=(year, gp, item, job))
        timer.daemon = True
        timer.start()
        return
    except SourceRequiresAuthError as exc:
        duration = time.perf_counter() - began
        log.warning(
            "No configured public source could provide %s / %s; auth-gated source skipped "
            "duration_s=%.3f attempt=%s error=%s",
            gp, name, duration, attempt, exc,
        )
        delay = (
            config.AUTH_RETRY_BACKOFF_SECONDS[attempt - 1]
            if attempt <= len(config.AUTH_RETRY_BACKOFF_SECONDS)
            else None
        )
        _update_job(
            job,
            state="unavailable_without_login",
            step="public_source_unavailable",
            last_error=str(exc),
            duration_s=round(duration, 3),
            elapsed_s=round(duration, 1),
            worker_active=False,
            next_retry_at=(
                (datetime.now(timezone.utc) + timedelta(seconds=delay)).isoformat()
                if delay is not None else None
            ),
            retry_delay_s=delay,
        )
        if delay is not None:
            timer = threading.Timer(delay, _enqueue_retry, args=(year, gp, item, job))
            timer.daemon = True
            timer.start()
        return
    except Exception as exc:
        duration = time.perf_counter() - began
        log.exception(
            "Session ingest failed name=%s start=%s estimated_end=%s duration_s=%.3f attempt=%s",
            name, start, end, duration, attempt,
        )
        _update_job(
            job,
            state="failed",
            step="failed",
            last_error=str(exc),
            duration_s=round(duration, 3),
            elapsed_s=round(duration, 1),
            worker_active=False,
            next_retry_at=None,
        )
        return
    duration = time.perf_counter() - began
    source_metadata = ingest_result or {}
    telemetry_ready = (
        source_metadata.get("stage") != "laps_ready"
        if ingest_result is not None
        else True
    )
    final_state = "ingested" if telemetry_ready else "degraded"
    log.info(
        "Session ingest complete name=%s start=%s estimated_end=%s duration_s=%.3f attempt=%s source=%s stage=%s rows=%s bytes=%s",
        name, start, end, duration, attempt, source_metadata.get("source"),
        source_metadata.get("stage"), job.get("rows_loaded", 0), job.get("bytes_loaded", 0),
    )
    _update_job(
        job,
        state=final_state,
        step="telemetry_ready" if telemetry_ready else "degraded",
        source=source_metadata.get("source"),
        source_by_dataset=source_metadata.get("source_by_dataset", {}),
        last_error=None,
        duration_s=round(duration, 3),
        elapsed_s=round(duration, 1),
        worker_active=False,
        next_retry_at=None,
        retry_delay_s=None,
    )


def _ingest_queue_worker() -> None:
    while True:
        task = INGEST_QUEUE.get()
        try:
            if task is None:
                return
            year, gp, item, job = task
            key = _job_key(year, gp, item["name"])
            with JOBS_LOCK:
                if JOBS.get(key) is not job or job.get("state") != "queued":
                    continue
                job.update(
                    state="ingesting",
                    step="starting",
                    attempt=job.get("attempt", 0) + 1,
                    started_at=datetime.now(timezone.utc).isoformat(),
                    worker_active=True,
                    next_retry_at=None,
                )
            _ingest_session_job(year, gp, item, job)
        finally:
            INGEST_QUEUE.task_done()


def _ensure_ingest_worker() -> None:
    global INGEST_WORKER
    with INGEST_WORKER_LOCK:
        if INGEST_WORKER is None or not INGEST_WORKER.is_alive():
            INGEST_WORKER = threading.Thread(target=_ingest_queue_worker, daemon=True)
            INGEST_WORKER.start()


def _enqueue_retry(year: int, gp: str, item: dict, job: dict) -> None:
    key = _job_key(year, gp, item["name"])
    with JOBS_LOCK:
        if JOBS.get(key) is not job or job.get("state") not in (
            "unavailable_yet", "unavailable_without_login",
        ):
            return
        job.update(
            state="queued",
            step="retry_queued",
            queued_at=datetime.now(timezone.utc).isoformat(),
            next_retry_at=None,
            worker_active=False,
        )
        INGEST_QUEUE.put((year, gp, item, job))
    _ensure_ingest_worker()


def _queue_session_ingest(year: int, gp: str, item: dict, force: bool = False) -> dict:
    key = _job_key(year, gp, item["name"])
    with JOBS_LOCK:
        existing = JOBS.get(key)
        if existing and (
            existing.get("worker_active") or existing.get("state") == "queued"
        ):
            return existing
        if not force and store.has_ingested_session(year, gp, item["name"]):
            return {"state": "ingested", "last_error": None}
        if not force and existing and existing["state"] in (
            "failed", "unavailable_yet", "unavailable_without_login",
        ):
            return existing
        job = {
            "state": "queued",
            "step": "queued",
            "attempt": 0,
            "last_error": None,
            "next_retry_at": None,
            "duration_s": None,
            "elapsed_s": 0.0,
            "rows_loaded": 0,
            "bytes_loaded": 0,
            "retry_delay_s": None,
            "worker_active": False,
            "queued_at": datetime.now(timezone.utc).isoformat(),
        }
        JOBS[key] = job
        INGEST_QUEUE.put((year, gp, item, job))
    _ensure_ingest_worker()
    return job

def _event(year: int, gp: str) -> dict:
    try:
        events = ff.list_events(year)
    except Exception as exc:
        log.exception("Schedule unavailable for %s", year)
        raise HTTPException(503, f"schedule unavailable: {exc}")
    event = next((item for item in events if item["name"] == gp), None)
    if event is None:
        raise HTTPException(404, f"event not found: {gp}")
    return event

def _queue_completed(year: int, event: dict, now: datetime) -> None:
    done = schedule.completed_sessions(event, now)
    for item in reversed(done):
        _queue_session_ingest(year, event["name"], item)


def _race_finished(
    year: int, gp: str, name: str, event: dict | None = None,
) -> tuple[bool | None, str | None]:
    if store.has_ingested_session(year, gp, name):
        return True, None
    event = event or _event(year, gp)
    done = schedule.completed_sessions(event, datetime.now(timezone.utc))
    if any(item["name"].casefold() == name.casefold() for item in done):
        return True, None
    return False, "the scheduled completion and publication buffer have not passed"


def _session_status(year: int, gp: str, event: dict, now: datetime) -> list[dict]:
    _queue_completed(year, event, now)
    result = []
    for item in schedule.session_states(event, now):
        state = item["state"]
        race_reason = None
        if item["name"].casefold() == "race" and state == "completed":
            finished, race_reason = _race_finished(year, gp, item["name"], event)
            if finished is not True:
                state = "running"
        with JOBS_LOCK:
            session_job = dict(JOBS.get(_job_key(year, gp, item["name"]), {}))
        if state == "completed":
            if store.has_ingested_session(year, gp, item["name"]):
                state = "ingested"
            elif session_job.get("state") in (
                "queued", "ingesting", "unavailable_yet", "unavailable_without_login", "failed",
            ):
                state = session_job["state"]
            elif store.has_ingested_laps(year, gp, item["name"]):
                state = "degraded"
            stored_metadata = (
                store.session_metadata(year, gp, item["name"])
                if state in ("ingested", "degraded")
                else {}
            )
        elapsed = session_job.get("elapsed_s")
        if session_job.get("state") == "ingesting" and session_job.get("started_at"):
            try:
                started = datetime.fromisoformat(session_job["started_at"])
                elapsed = round(max(0.0, (now - started).total_seconds()), 1)
            except ValueError:
                log.exception("Invalid ingestion started_at for %s / %s", gp, item["name"])
        result.append({
            **item,
            "state": state,
            "estimated_end_utc": schedule.session_completion_time(item).isoformat(),
            "last_error": session_job.get("last_error") or race_reason,
            "attempt": session_job.get("attempt", 0),
            "next_retry_at": session_job.get("next_retry_at"),
            "duration_s": session_job.get("duration_s"),
            "step": session_job.get("step"),
            "elapsed_s": elapsed,
            "bytes_loaded": session_job.get("bytes_loaded", 0),
            "rows_loaded": session_job.get("rows_loaded", 0),
            "retry_delay_s": session_job.get("retry_delay_s"),
            "source": session_job.get("source") or stored_metadata.get("source"),
            "source_by_dataset": (
                session_job.get("source_by_dataset")
                or stored_metadata.get("source_by_dataset", {})
            ),
        })
    return result

class IngestReq(BaseModel):
    year: int
    gp: str
    session: str | None = None

@router.post("/ingest")
def ingest(r: IngestReq):
    """Explicitly refresh the requested completed session, or all completed sessions."""
    event = _event(r.year, r.gp)
    done = schedule.completed_sessions(event, datetime.now(timezone.utc))
    done_names = [item["name"] for item in done]
    selected = [r.session] if r.session else [item["name"] for item in done]
    if any(name not in done_names for name in selected):
        raise HTTPException(422, "only completed sessions can be ingested")
    skipped = []
    for name in selected:
        if name.casefold() == "race":
            finished, reason = _race_finished(r.year, r.gp, name)
            if finished is not True:
                if r.session:
                    raise HTTPException(422, f"Race not yet available: {reason or 'completion is unconfirmed'}")
                selected.remove(name)
                skipped.append({"session": name, "reason": reason or "completion is unconfirmed"})
    if not selected:
        if skipped:
            raise HTTPException(422, f"Race not yet available: {skipped[0]['reason']}")
        raise HTTPException(422, "no completed sessions are available")
    by_name = {item["name"]: item for item in done}
    jobs = [
        _queue_session_ingest(r.year, r.gp, by_name[name], force=True)
        for name in selected
    ]
    return {"state": "queued", "sessions": jobs, "skipped": skipped}

@router.get("/ingest/status")
def ingest_status(year: int, gp: str, session: str | None = None):
    with JOBS_LOCK:
        if session:
            return dict(JOBS.get(_job_key(year, gp, session), {"state": "idle", "last_error": None}))
        prefix = f"{year}|{gp}|"
        return {
            "sessions": {
                key[len(prefix):]: dict(value)
                for key, value in JOBS.items() if key.startswith(prefix)
            }
        }

@router.get("/context")
def context():
    """Choose the latest telemetry-ingested session in the active weekend."""
    now = datetime.now(timezone.utc)
    year = now.year
    try:
        current_events = ff.list_events(year)
        previous_events = ff.list_events(year - 1)
    except Exception as exc:
        log.exception("Schedule unavailable while creating default context")
        raise HTTPException(503, f"schedule unavailable: {exc}")
    for event in current_events:
        event["_year"] = year
    for event in previous_events:
        event["_year"] = year - 1
    events = current_events + previous_events
    event = schedule.current_weekend(events, now)
    if event is None:
        raise HTTPException(404, "no completed session found")
    event_year = event["_year"]
    done = schedule.completed_sessions(event, now)
    is_open = schedule.weekend_is_open(event, now) and bool(done)
    states = _session_status(event_year, event["name"], event, now)
    ingested = [item for item in states if item["state"] == "ingested"]
    selected = ingested[-1] if ingested else None
    all_complete = bool(states) and all(item["state"] not in ("upcoming", "running", "queued", "ingesting") for item in states)
    fallback = not is_open
    reason = None
    if selected is None:
        reason = "No completed session telemetry has been ingested for this weekend yet."
    elif fallback:
        reason = "No weekend is currently in progress; showing the most recent ingested session."
    response_event = {key: value for key, value in event.items() if key != "_year"}
    return {
        "year": event_year,
        "event": response_event,
        "session": {"name": selected["name"], "date_utc": selected["date_utc"]} if selected else None,
        "completed_sessions": done,
        "ingested_sessions": [{"name": s["name"], "date_utc": s["date_utc"]} for s in ingested],
        "upcoming_sessions": [s for s in states if s["state"] not in ("completed", "ingested")],
        "weekend_state": "fallback" if fallback else ("complete" if all_complete else "in_progress"),
        "fallback_reason": reason,
        "config": store.get_config(),
    }

@router.get("/weekend/status")
def weekend_status(year: int, gp: str):
    now = datetime.now(timezone.utc)
    event = _event(year, gp)
    result = _session_status(year, gp, event, now)
    all_complete = bool(result) and all(item["state"] not in ("upcoming", "running", "queued", "ingesting") for item in result)
    retry_pending = any(
        item["state"] in ("unavailable_yet", "unavailable_without_login")
        for item in result
    )
    queue_pending = any(item["state"] in ("queued", "ingesting") for item in result)
    return {
        "sessions": result,
        "weekend_state": "in_progress" if retry_pending or queue_pending or any(
            item["state"] == "running" for item in result
        ) or (
            schedule.weekend_is_open(event, now) and not all_complete
        ) else "complete",
    }

def _carry_session_data(
    year: int, gp: str, name: str, compound: str | None = None,
) -> tuple[dict | None, str | None]:
    try:
        telemetry, meta = store.load_fastest_tel(year, gp, name)
    except FileNotFoundError as exc:
        return None, str(exc)
    if compound:
        retained = {
            driver: details for driver, details in meta.items()
            if str(details.get("compound_class", details.get("compound", ""))).casefold() == compound.casefold()
        }
        telemetry = {driver: telemetry[driver] for driver in retained if driver in telemetry}
        meta = retained
    if not telemetry or not meta:
        return None, "No fastest-lap telemetry is available."
    grids = {}
    for driver, trace in telemetry.items():
        required = {"Distance", "X", "Y", "Speed"}
        if not required.issubset(trace.columns):
            return None, f"Fastest-lap telemetry for {driver} lacks required track fields."
        grids[driver] = cs.to_grid(trace)
    reference = min(meta, key=lambda driver: meta[driver]["lap_time_s"])
    sections = cs.segment(grids[reference])
    if not sections:
        return None, "No track sections could be segmented from the available telemetry."
    return {
        "grids": grids,
        "meta": meta,
        "sections": sections,
    }, None

@router.get("/carry-forward")
def carry_forward(
    year: int,
    gp: str,
    sessions: str | None = None,
    compound: str | None = None,
):
    now = datetime.now(timezone.utc)
    event = _event(year, gp)
    states = _session_status(year, gp, event, now)
    eligible = [
        item["name"] for item in states
        if item["state"] == "ingested"
        and (item["name"].casefold().startswith("practice")
             or item["name"].casefold() == "qualifying")
        and (sessions is None or item["name"] in sessions.split(","))
    ]
    config_data = store.get_config()
    team = config_data.get("team")
    base = {
        "year": year,
        "event": gp,
        "team": team,
        "session_states": states,
        "sessions_used": [],
        "findings": [],
        "practice_degradation": carry.summarise_degradation([]),
        "qualifying_grid_comparisons": [],
        "predicted_vs_actual": None,
        "limitations": [],
    }
    if not team:
        return {
            **base,
            "status": "team_not_configured",
            "message": "Select your team to calculate race carry-forward from its two drivers.",
        }

    data_by_session, meta_by_session = {}, {}
    limitations = []
    for name in eligible:
        data, reason = _carry_session_data(year, gp, name, compound)
        if data is None:
            log.warning("Carry-forward skipped %s / %s / %s: %s", year, gp, name, reason)
            limitations.append(f"{name}: {reason}")
            continue
        data_by_session[name] = data
        meta_by_session[name] = data["meta"]

    team_drivers = sorted({
        driver
        for meta in meta_by_session.values()
        for driver, details in meta.items()
        if details.get("team") == team
    })
    if len(team_drivers) != 2:
        limitations.append(f"Expected two ingested drivers for {team}; found {len(team_drivers)}.")
        return {
            **base,
            "status": "team_data_incomplete",
            "team_drivers": team_drivers,
            "sessions_used": list(data_by_session),
            "limitations": limitations,
            "message": "Carry-forward needs telemetry for both configured team drivers.",
        }
    analysis_by_session = {}
    for name, data in data_by_session.items():
        analysis = ca.analyse_field(data["grids"], data["sections"], team_drivers, data["meta"])
        analysis_by_session[name] = analysis
        if any(row.get("coverage", {}).get("excluded_drivers") for row in analysis):
            limitations.append(
                f"{name}: drivers with incomplete telemetry were excluded from sections they did not fully cover."
            )

    qualifying_name = next(
        (name for name in data_by_session if name.casefold() == "qualifying"),
        None,
    )
    practice_names = [
        name for name in data_by_session if name.casefold().startswith("practice")
    ]
    qualifying_analysis = analysis_by_session.get(qualifying_name, []) if qualifying_name else []
    practice_analyses = {
        name: analysis_by_session[name] for name in practice_names
    }
    practice_laps = []
    for name in practice_names:
        try:
            laps = store.load_laps(year, gp, name)
            if compound and "Compound" in laps:
                laps = laps[laps["Compound"].astype(str).str.casefold() == compound.casefold()]
            rows = ta.degradation(laps)
        except FileNotFoundError as exc:
            limitations.append(f"{name} long-run laps unavailable: {exc}")
            continue
        practice_laps.extend({**row, "session": name} for row in rows)

    findings = carry.build_findings(
        qualifying_analysis, practice_analyses, team_drivers, meta_by_session,
        practice_laps,
    )
    grid_comparisons = []
    qualifying_results = None
    if qualifying_name:
        try:
            qualifying_results = store.load_results(year, gp, qualifying_name)
        except FileNotFoundError as exc:
            limitations.append(f"Qualifying results unavailable for grid comparison: {exc}")
        if qualifying_results is not None:
            grid_comparisons = carry.build_grid_comparisons(
                qualifying_analysis, qualifying_results, team_drivers,
            )
    race_result = None
    race_item = next((item for item in states if item["name"].casefold() == "race"), None)
    if race_item and race_item["state"] == "ingested":
        race_data, reason = _carry_session_data(year, gp, race_item["name"], compound)
        if race_data is not None:
            race_analysis = ca.analyse_field(
                race_data["grids"],
                cs.segment(
                    race_data["grids"][
                        min(race_data["meta"], key=lambda d: race_data["meta"][d]["lap_time_s"])
                    ]
                ),
                team_drivers,
                race_data["meta"],
            )
            try:
                race_results = store.load_results(year, gp, race_item["name"])
            except FileNotFoundError:
                race_results = None
                limitations.append("Race results are not available for predicted-vs-actual comparison.")
            race_result = carry.compare_to_race(
                findings, race_analysis, race_results, grid_comparisons,
            )
        else:
            limitations.append(f"Race comparison unavailable: {reason}")

    base.update({
        "status": "ready" if data_by_session else "waiting_for_session_data",
        "team_drivers": team_drivers,
        "sessions_used": list(data_by_session),
        "findings": findings,
        "practice_degradation": carry.summarise_degradation(practice_laps),
        "qualifying_grid_comparisons": grid_comparisons,
        "predicted_vs_actual": race_result,
        "limitations": limitations,
    })
    if not qualifying_name:
        base["limitations"].append("Qualifying has not been ingested; findings use completed practice only.")
    return base

@router.get("/weekend")
def weekend(year: int, gp: str, session: str | None = None):
    event = _event(year, gp)
    order = [item["name"] for item in schedule.session_states(event, datetime.now(timezone.utc))]
    sess = store.ingested_sessions(year, gp, order)
    chosen = session or (sess[-1] if sess else None)
    return {"sessions": sess, "session": chosen, "drivers": store.drivers_for(year, gp, chosen) if chosen else []}

@router.get("/config")
def get_config(): return store.get_config()
@router.put("/config")
def put_config(cfg: dict): return store.set_config(cfg)

@router.get("/circuit")
def circuit(year: int, gp: str, session: str | None = None):
    grids, meta, secs = _ctx(year, gp, session); ref = min(meta, key=lambda d: meta[d]["lap_time_s"]); g = grids[ref]
    return {"reference_driver": ref, "sections": secs, "drivers": meta, "path": {"X": g["X"].tolist(), "Y": g["Y"].tolist(), "Distance": g["Distance"].tolist()}}

@router.get("/analysis/sections")
def sections(
    year: int,
    gp: str,
    team: str,
    session: str | None = None,
    sessions: str | None = None,
    compound: str | None = None,
):
    if sessions:
        analysis, included, limitations = _scope_analysis(
            year, gp, [name for name in sessions.split(",") if name], team.split(","), compound,
        )
        return {
            "analysis": analysis,
            "opportunities": {
                driver: ca.rank_opportunities(analysis, driver) for driver in team.split(",")
            },
            "limitations": limitations,
            "scope_sessions": included,
            "compound_filter": compound,
        }
    grids, meta, secs = _ctx(year, gp, session); t = team.split(","); a = ca.analyse_field(grids, secs, t, meta)
    return {"analysis": a, "opportunities": {d: ca.rank_opportunities(a, d) for d in t}, "limitations": ca.fairness_notes(meta, t)}

@router.get("/analysis/trace")
def trace(
    year: int,
    gp: str,
    section_id: str,
    drivers: str,
    session: str | None = None,
    sessions: str | None = None,
    compound: str | None = None,
):
    if not sessions:
        grids, _, sections = _ctx(year, gp, session)
        section = next((item for item in sections if item["id"] == section_id), None)
        if not section:
            raise HTTPException(404, "section not found")
        out = {}
        for driver in drivers.split(","):
            if driver in grids:
                grid = grids[driver]
                window = grid[
                    (grid["Distance"] >= section["start"] - 100)
                    & (grid["Distance"] <= section["end"] + 100)
                ]
                out[driver] = {
                    column: window[column].tolist()
                    for column in ("Distance", "Speed", "Throttle", "Brake", "nGear", "X", "Y")
                    if column in window
                }
        return {"section": section, "traces": out, "scope_traces": []}

    scope_names = [name for name in sessions.split(",") if name]
    primary_name = scope_names[-1] if scope_names else session
    if not primary_name:
        raise HTTPException(422, "no ingested sessions in analysis scope")
    _, _, sections = _ctx(year, gp, primary_name)
    section = next((item for item in sections if item["id"] == section_id), None)
    if not section:
        raise HTTPException(404, "section not found in analysis scope")
    allowed_drivers = set(drivers.split(","))
    scope_traces = []
    primary_traces = {}
    for session_name in scope_names:
        if not store.has_ingested_session(year, gp, session_name):
            continue
        try:
            records = store.load_lap_telemetry(year, gp, session_name)
        except FileNotFoundError as exc:
            log.warning("Trace scope unavailable for %s / %s / %s: %s", year, gp, session_name, exc)
            continue
        best_by_driver = {}
        for record in records:
            meta = record["metadata"]
            driver = str(meta.get("driver", ""))
            if driver not in allowed_drivers or meta.get("lap_validity") not in ("valid", "unknown"):
                continue
            if compound and str(meta.get("compound_class", "")).casefold() != compound.casefold():
                continue
            previous = best_by_driver.get(driver)
            current_time = meta.get("lap_time_s")
            previous_time = previous["metadata"].get("lap_time_s") if previous else None
            if current_time is not None and (previous is None or previous_time is None or current_time < previous_time):
                best_by_driver[driver] = record
        for driver, record in best_by_driver.items():
            grid = cs.to_grid(record["trace"])
            window = grid[
                (grid["Distance"] >= section["start"] - 100)
                & (grid["Distance"] <= section["end"] + 100)
            ]
            trace_data = {
                column: window[column].tolist()
                for column in ("Distance", "Speed", "Throttle", "Brake", "nGear", "X", "Y")
                if column in window
            }
            scope_traces.append({
                "driver": driver,
                "session": session_name,
                "lap": record["metadata"].get("lap"),
                "compound": record["metadata"].get("compound"),
                "tyre_age": record["metadata"].get("tyre_age"),
                "trace": trace_data,
            })
            if session_name == primary_name:
                primary_traces[driver] = trace_data
    return {"section": section, "traces": primary_traces, "scope_traces": scope_traces}


def _telemetry_section(year: int, gp: str, session: str, section_id: str) -> dict:
    _, _, sections = _ctx(year, gp, session)
    section = next((item for item in sections if item["id"] == section_id), None)
    if section is None:
        raise HTTPException(404, "corner not found in session telemetry")
    if section["kind"] != "corner":
        raise HTTPException(422, "telemetry comparison requires a corner")
    return section


def _lap_record(records: list[dict], driver: str, lap: int, section: dict) -> dict:
    record = next(
        (
            item for item in records
            if str(item["metadata"].get("driver", "")) == driver
            and item["metadata"].get("lap") == lap
            and item["metadata"].get("lap_validity") in ("valid", "unknown")
        ),
        None,
    )
    if record is None:
        raise HTTPException(404, f"valid telemetry not found for {driver} lap {lap}")
    grid = cs.to_grid(record["trace"])
    if (
        grid.empty
        or grid["Distance"].min() > section["start"]
        or grid["Distance"].max() < section["end"]
    ):
        raise HTTPException(422, f"{driver} lap {lap} does not cover {section['name']}")
    metrics = ca.section_metrics(grid, section)
    window = grid[
        (grid["Distance"] >= section["start"] - 100)
        & (grid["Distance"] <= section["end"] + 100)
    ]
    if "nGear" in window:
        window = window.copy()
        window["nGear"] = np.rint(window["nGear"]).astype(int)
    trace_data = {
        column: window[column].tolist()
        for column in ("Distance", "Speed", "Throttle", "Brake", "nGear", "X", "Y")
        if column in window
    }
    return {
        "metadata": record["metadata"],
        "metrics": metrics,
        "trace": trace_data,
    }


def _telemetry_comparison(
    year: int,
    gp: str,
    session: str,
    section_id: str,
    driver: str,
    lap: int,
    reference_driver: str,
    reference_lap: int,
) -> dict:
    if driver == reference_driver:
        raise HTTPException(422, "select two different drivers")
    section = _telemetry_section(year, gp, session, section_id)
    try:
        records = store.load_lap_telemetry(year, gp, session)
    except FileNotFoundError as exc:
        raise HTTPException(404, str(exc)) from exc
    return {
        "session": session,
        "section": section,
        "driver": _lap_record(records, driver, lap, section),
        "reference": _lap_record(records, reference_driver, reference_lap, section),
    }


@router.get("/analysis/telemetry-laps")
def telemetry_laps(
    year: int,
    gp: str,
    session: str,
    section_id: str,
    drivers: str,
):
    section = _telemetry_section(year, gp, session, section_id)
    try:
        records = store.load_lap_telemetry(year, gp, session)
    except FileNotFoundError as exc:
        raise HTTPException(404, str(exc)) from exc
    requested_drivers = {driver for driver in drivers.split(",") if driver}
    laps_by_driver: dict[str, list[dict]] = {driver: [] for driver in requested_drivers}
    for record in records:
        metadata = record["metadata"]
        driver = str(metadata.get("driver", ""))
        lap = metadata.get("lap")
        if (
            driver not in requested_drivers
            or not isinstance(lap, int)
            or metadata.get("lap_validity") not in ("valid", "unknown")
        ):
            continue
        grid = cs.to_grid(record["trace"])
        if (
            grid.empty
            or grid["Distance"].min() > section["start"]
            or grid["Distance"].max() < section["end"]
        ):
            continue
        laps_by_driver[driver].append({
            "lap": lap,
            "lap_time_s": metadata.get("lap_time_s"),
            "compound": metadata.get("compound"),
            "tyre_age": metadata.get("tyre_age"),
            "lap_validity": metadata.get("lap_validity", "unknown"),
        })
    for choices in laps_by_driver.values():
        choices.sort(key=lambda item: item["lap"])
    return {"laps": laps_by_driver}


@router.get("/analysis/telemetry-comparison")
def telemetry_comparison(
    year: int,
    gp: str,
    session: str,
    section_id: str,
    driver: str,
    lap: int,
    reference_driver: str,
    reference_lap: int,
):
    return _telemetry_comparison(
        year, gp, session, section_id, driver, lap, reference_driver, reference_lap,
    )


class TelemetryCoachReq(BaseModel):
    year: int
    gp: str
    session: str
    section_id: str
    driver: str
    lap: int
    reference_driver: str
    reference_lap: int
    model: str | None = None


@router.post("/ai/telemetry-coach")
def telemetry_coach(request: TelemetryCoachReq):
    comparison = _telemetry_comparison(
        request.year,
        request.gp,
        request.session,
        request.section_id,
        request.driver,
        request.lap,
        request.reference_driver,
        request.reference_lap,
    )
    evidence = {
        "session": comparison["session"],
        "corner": comparison["section"],
        "target_driver": {
            "driver": request.driver,
            "lap": comparison["driver"]["metadata"],
            "measured_metrics": comparison["driver"]["metrics"],
        },
        "reference_driver": {
            "driver": request.reference_driver,
            "lap": comparison["reference"]["metadata"],
            "measured_metrics": comparison["reference"]["metrics"],
        },
        "limitations": [
            "Telemetry is measured from the selected laps; tyre age, fuel, traffic, setup, and track evolution are not controlled.",
            "Metric differences describe observed performance and do not prove their cause.",
        ],
    }
    question = (
        f"Compare {request.driver}'s selected lap with {request.reference_driver}'s selected lap "
        f"through {comparison['section']['name']}. Give evidence-based, practical areas for "
        "the target driver to improve relative to the reference driver. Do not prescribe a "
        "specific setup change or claim causation unsupported by the telemetry."
    )
    try:
        return ai.ask(question, evidence, model=request.model)
    except ai.LLMError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.as_dict()) from exc


def _tyre_stint_evidence(
    year: int,
    gp: str,
    sessions: str | None,
    session: str | None,
    compound: str | None,
) -> tuple[list[dict], list[str], dict[str, str], list[str]]:
    requested = sessions if sessions is not None else session
    requested_names = (
        {name.strip() for name in requested.split(",") if name.strip()}
        if requested is not None else None
    )
    event = _event(year, gp)
    now = datetime.now(timezone.utc)
    eligible = []
    for item in schedule.session_states(event, now):
        name = item["name"]
        if item["state"] != "completed":
            continue
        if requested_names is not None and name not in requested_names:
            continue
        if name.casefold() == "race":
            finished, reason = _race_finished(year, gp, name, event)
            if finished is not True:
                log.info("Excluding Race tyre data for %s / %s: %s", year, gp, reason)
                continue
        if store.has_ingested_laps(year, gp, name):
            eligible.append(name)

    stints: list[dict] = []
    sessions_used: list[str] = []
    sources_by_session: dict[str, str] = {}
    limitations = [
        "Only completed sessions with ingested lap data are included; running and upcoming sessions are excluded.",
        "Degradation fits are not fuel-corrected and do not control for traffic, weather, or track evolution.",
    ]
    if compound:
        limitations.append(f"Compound filter applied: {compound}.")
    for name in eligible:
        try:
            laps = store.load_laps(year, gp, name)
        except FileNotFoundError as exc:
            log.warning("Lap data disappeared for tyre analysis %s / %s / %s: %s", year, gp, name, exc)
            limitations.append(f"{name}: lap data could not be loaded.")
            continue
        if compound:
            if "Compound" not in laps.columns:
                log.warning("Compound filter requested but %s has no Compound column", name)
                limitations.append(f"{name}: compound data is unavailable for the selected filter.")
                continue
            laps = laps[laps["Compound"].astype(str).str.casefold() == compound.casefold()]
        if laps.empty:
            continue
        sessions_used.append(name)
        metadata = store.session_metadata(year, gp, name)
        dataset_sources = metadata.get("source_by_dataset", {})
        source = (
            dataset_sources.get("laps")
            if isinstance(dataset_sources, dict)
            else None
        ) or metadata.get("source")
        if source:
            sources_by_session[name] = str(source)
            if str(source).casefold() == "openf1":
                limitation = (
                    "OpenF1 does not provide per-lap accuracy or track-status flags; tyre fits exclude "
                    "laps more than 8% (minimum 8 s) from that driver's session median as a heuristic."
                )
                if limitation not in limitations:
                    limitations.append(limitation)
        required_columns = {"Driver", "Stint", "Compound", "TyreLife", "LapTimeS"}
        missing_columns = sorted(required_columns - set(laps.columns))
        if missing_columns:
            log.warning(
                "Tyre fit skipped for %s / %s / %s; missing columns: %s",
                year, gp, name, ", ".join(missing_columns),
            )
            limitations.append(f"{name}: tyre fit unavailable; missing lap fields {', '.join(missing_columns)}.")
            continue
        stints.extend(
            {
                **row,
                "session": name,
                "source": str(source) if source else None,
            }
            for row in ta.degradation(laps)
        )
    if not eligible:
        limitations.append("No completed sessions with ingested lap data matched the requested analysis scope.")
    if not stints:
        limitations.append("No stint had at least five accurate laps with tyre-age observations.")
    return stints, sessions_used, sources_by_session, limitations


@router.get("/tyres")
def tyres(
    year: int,
    gp: str,
    sessions: str | None = None,
    session: str | None = None,
    compound: str | None = None,
):
    stints, sessions_used, sources, limitations = _tyre_stint_evidence(
        year, gp, sessions, session, compound,
    )
    return {
        "stints": stints,
        "compound_models": ta.compound_models(stints),
        "sessions_used": sessions_used,
        "sources_by_session": sources,
        "limitations": limitations,
    }


@router.get("/strategy")
def strategy(
    year: int,
    gp: str,
    total_laps: int,
    pit_loss_s: float = 22.0,
    sessions: str | None = None,
    session: str | None = None,
    compound: str | None = None,
    sc_factor: float = 1.0,
):
    stints, sessions_used, sources, limitations = _tyre_stint_evidence(
        year, gp, sessions, session, compound,
    )
    models = ta.compound_models(stints)
    strategies = rs.simulate(models, total_laps, pit_loss_s, sc_factor=sc_factor)[:15] if models else []
    if not models:
        limitations.append("Strategy scenarios need clean stint data for at least two compounds.")
    return {
        "compound_models": models,
        "strategies": strategies,
        "sessions_used": sessions_used,
        "sources_by_session": sources,
        "limitations": limitations,
        "assumptions": {
            "pit_loss_s": pit_loss_s,
            "sc_factor": sc_factor,
            "fuel_correction": False,
            "traffic_modelled": False,
        },
    }

@router.get("/drivers/evaluation")
def evaluation(
    year: int,
    gp: str,
    drivers: str,
    session: str | None = None,
    race_session: str | None = None,
    sessions: str | None = None,
    compound: str | None = None,
):
    if sessions:
        a, included, _ = _scope_analysis(
            year, gp, [name for name in sessions.split(",") if name], [], compound,
        )
        best_laps = {}
        teams = {}
        for name in included:
            try:
                for record in store.load_lap_telemetry(year, gp, name):
                    meta = record["metadata"]
                    if compound and str(meta.get("compound_class", "")).casefold() != compound.casefold():
                        continue
                    driver = str(meta.get("driver", ""))
                    lap_time = meta.get("lap_time_s")
                    if lap_time is not None and meta.get("lap_validity") in ("valid", "unknown"):
                        prior = best_laps.get(driver)
                        if prior is None or lap_time < prior:
                            best_laps[driver] = lap_time
                            teams[driver] = str(meta.get("team", ""))
            except FileNotFoundError:
                log.info("No per-lap metadata for scoped evaluation %s / %s / %s", year, gp, name)
        deg = []
        for name in included:
            try:
                laps = store.load_laps(year, gp, name)
                if compound and "Compound" in laps:
                    laps = laps[laps["Compound"].astype(str).str.casefold() == compound.casefold()]
                deg.extend({**row, "session": name} for row in ta.degradation(laps))
            except FileNotFoundError:
                continue
        return de.scorecard(a, best_laps, deg, drivers.split(","), teams)
    grids, meta, secs = _ctx(year, gp, session); a = ca.analyse_field(grids, secs, [], meta)
    if race_session is None:
        try: race_session = _race_session(year, gp)
        except HTTPException as exc:
            if exc.status_code != 422:
                raise
            race_session = None
    try: deg = ta.degradation(store.load_laps(year, gp, race_session)) if race_session else []
    except FileNotFoundError: deg = []
    return de.scorecard(a, {d: m["lap_time_s"] for d, m in meta.items()}, deg, drivers.split(","), {d: m["team"] for d, m in meta.items()})

class AskReq(BaseModel):
    year: int
    gp: str
    team: str
    question: str
    session: str | None = None
    model: str | None = None


@router.get("/ai/models")
def ai_models():
    try:
        return ai.models()
    except ai.LLMError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.as_dict()) from exc


@router.post("/ai/ask")
def ask(r: AskReq):
    grids, meta, secs = _ctx(r.year, r.gp, r.session); t = r.team.split(","); an = ca.analyse_field(grids, secs, t, meta)
    evidence = {
        "session": r.session or schedule.last_completed_session(
            _event(r.year, r.gp), datetime.now(timezone.utc)
        )["session"]["name"],
        "team_drivers": t,
        "opportunities": {d: ca.rank_opportunities(an, d)[:3] for d in t},
        "limitations": ca.fairness_notes(meta, t),
        "lap_meta": meta,
    }
    try:
        return ai.ask(r.question, evidence, model=r.model)
    except ai.LLMError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.as_dict()) from exc
