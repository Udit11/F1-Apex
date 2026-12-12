"""Diagnose real FastF1 timing and telemetry availability for one session."""

from __future__ import annotations

import argparse
import logging
import sys
import time
import traceback
from pathlib import Path
from typing import Any


BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))


def _run_pass(
    fastf1: Any,
    year: int,
    gp: str,
    session_name: str,
    label: str,
    *,
    telemetry: bool,
    weather: bool,
    messages: bool,
) -> bool:
    session = fastf1.get_session(year, gp, session_name)
    began = time.perf_counter()
    print(
        f"DIAG pass={label} year={year} gp={gp!r} session={session_name!r} "
        f"telemetry={telemetry} weather={weather} messages={messages}",
        flush=True,
    )
    try:
        session.load(
            laps=True,
            telemetry=telemetry,
            weather=weather,
            messages=messages,
        )
        load_seconds = time.perf_counter() - began
        laps = session.laps
        print(
            f"DIAG result={label} load_seconds={load_seconds:.3f} "
            f"lap_rows={len(laps)} drivers={laps['Driver'].nunique() if not laps.empty else 0}",
            flush=True,
        )
        if telemetry and not laps.empty:
            fastest = laps.pick_fastest()
            if fastest is None:
                raise RuntimeError("FastF1 returned laps but no fastest lap.")
            telemetry_frame = fastest.get_telemetry()
            print(
                f"DIAG telemetry_rows={len(telemetry_frame)} "
                f"telemetry_columns={list(telemetry_frame.columns)}",
                flush=True,
            )
        return True
    except Exception as exc:
        print(
            f"DIAG failure={label} elapsed_seconds={time.perf_counter() - began:.3f} "
            f"exception={type(exc).__name__}: {exc}",
            flush=True,
        )
        traceback.print_exc()
        return False


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--year", type=int, default=2026)
    parser.add_argument("--gp", default="Las Vegas Grand Prix")
    parser.add_argument("--session", default="Qualifying")
    args = parser.parse_args()

    logging.basicConfig(
        level=logging.DEBUG,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
        force=True,
    )
    try:
        import fastf1
    except Exception:
        traceback.print_exc()
        return 2

    from app.core.config import CACHE

    print(f"DIAG fastf1_version={fastf1.__version__}", flush=True)
    fastf1.Cache.configure(cache_dir=str(CACHE))
    laps_only_ok = _run_pass(
        fastf1,
        args.year,
        args.gp,
        args.session,
        "laps_only",
        telemetry=False,
        weather=False,
        messages=False,
    )
    full_ok = _run_pass(
        fastf1,
        args.year,
        args.gp,
        args.session,
        "full_telemetry",
        telemetry=True,
        weather=True,
        messages=True,
    )
    print(
        f"DIAG summary laps_only={'ok' if laps_only_ok else 'failed'} "
        f"full_telemetry={'ok' if full_ok else 'failed'}",
        flush=True,
    )
    return 0 if laps_only_ok and full_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
