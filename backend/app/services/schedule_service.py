"""Pure helpers for interpreting the session dates in a FastF1 event schedule."""
from datetime import datetime, timedelta, timezone
from typing import Any

from app.core import config


def _aware_now(now: datetime | None) -> datetime:
    value = now or datetime.now(timezone.utc)
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError("now must be timezone-aware")
    return value.astimezone(timezone.utc)


def _date(value: Any) -> datetime | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        parsed = value
    else:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _sessions(event: dict) -> list[dict]:
    records = event.get("session_schedule")
    if records is not None:
        source = records
    else:
        source = []
        for i in range(1, 6):
            name = event.get(f"Session{i}")
            date = event.get(f"Session{i}DateUtc")
            if name:
                source.append({"name": name, "date_utc": date})
        if not source:
            names = event.get("sessions", [])
            dates = event.get("session_dates_utc", [])
            source = [
                {"name": name, "date_utc": dates[i] if i < len(dates) else None}
                for i, name in enumerate(names)
            ]
    result = []
    for entry in source:
        name = entry.get("name")
        start = _date(entry.get("date_utc", entry.get("start_utc")))
        if name and start:
            result.append({"name": str(name), "date_utc": start.isoformat()})
    return sorted(result, key=lambda item: item["date_utc"])


def _margin_minutes(name: str) -> int:
    normalized = name.casefold().replace(" ", "_")
    margins = config.SESSION_COMPLETION_MARGINS_MINUTES
    if "shootout" in normalized:
        return margins["sprint_shootout"]
    if "sprint_qualifying" in normalized:
        return margins["sprint_qualifying"]
    if "sprint" in normalized:
        return margins["sprint"]
    if "qualifying" in normalized:
        return margins["qualifying"]
    if "practice" in normalized:
        return margins["practice"]
    if "race" in normalized:
        return margins["race"]
    return margins["practice"]


def session_completion_time(session: dict) -> datetime:
    start = _date(session["date_utc"])
    if start is None:
        raise ValueError("session must have a UTC start time")
    minutes = _margin_minutes(session["name"]) + config.SESSION_PUBLISH_BUFFER_MINUTES
    return start + timedelta(minutes=minutes)


def completed_sessions(event: dict, now: datetime) -> list[dict]:
    """Return scheduled sessions whose completion threshold has passed."""
    current = _aware_now(now)
    return [
        session for session in _sessions(event)
        if session_completion_time(session) < current
    ]


def session_states(event: dict, now: datetime) -> list[dict]:
    """Return all scheduled sessions with their time-derived state."""
    current = _aware_now(now)
    states = []
    for session in _sessions(event):
        start = _date(session["date_utc"])
        end = session_completion_time(session)
        state = "completed" if end < current else ("running" if start <= current else "upcoming")
        states.append({**session, "state": state})
    return states


def weekend_is_open(event: dict, now: datetime) -> bool:
    current = _aware_now(now)
    sessions = _sessions(event)
    if not sessions:
        return False
    race = next((s for s in sessions if s["name"].casefold() == "race"), None)
    if race is None:
        return False
    first_start = _date(sessions[0]["date_utc"])
    race_start = _date(race["date_utc"])
    if first_start is None or race_start is None:
        return False
    closes = race_start + timedelta(hours=config.WEEKEND_CLOSE_HOURS)
    return first_start <= current < closes


def current_weekend(events: list[dict], now: datetime) -> dict | None:
    """Return the open weekend with completed data, else the latest completed weekend."""
    current = _aware_now(now)
    candidates = [
        event for event in events
        if completed_sessions(event, current) and weekend_is_open(event, current)
    ]
    if candidates:
        return max(candidates, key=lambda event: completed_sessions(event, current)[-1]["date_utc"])
    completed = [(event, completed_sessions(event, current)) for event in events]
    completed = [(event, sessions) for event, sessions in completed if sessions]
    if not completed:
        return None
    return max(completed, key=lambda pair: pair[1][-1]["date_utc"])[0]


def last_completed_session(
    event: dict, now: datetime, previous_event: dict | None = None
) -> dict:
    """Select the final completed session, using a prior event when this event has none."""
    done = completed_sessions(event, now)
    if done:
        return {"session": done[-1], "fallback": False, "fallback_reason": None}
    if previous_event:
        previous = completed_sessions(previous_event, now)
        if previous:
            return {
                "session": previous[-1],
                "fallback": True,
                "fallback_reason": f"{done_or_first_session(event)} has not finished; showing the previous weekend.",
            }
    return {
        "session": None,
        "fallback": True,
        "fallback_reason": "No session has finished yet; showing the latest available weekend.",
    }


def done_or_first_session(event: dict) -> str:
    sessions = _sessions(event)
    return sessions[0]["name"] if sessions else "The first session"
