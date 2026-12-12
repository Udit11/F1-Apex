"""Evidence-only qualifying and practice analysis for race carry-forward."""
from __future__ import annotations

from typing import Any

import numpy as np


WEAKNESS_THRESHOLD_S = 0.03
FINDINGS_PER_DRIVER_PER_SESSION = 3


def _section_match(source: dict, candidates: list[dict]) -> dict | None:
    section = source["section"]
    best, best_score = None, 0.0
    for candidate in candidates:
        other = candidate["section"]
        if section["kind"] != other["kind"]:
            continue
        overlap = max(0.0, min(section["end"], other["end"]) - max(section["start"], other["start"]))
        shorter = min(section["end"] - section["start"], other["end"] - other["start"])
        score = overlap / shorter if shorter > 0 else 0.0
        if score > best_score:
            best, best_score = candidate, score
    return best if best_score >= 0.5 else None


def _weak_rows(analysis: list[dict], driver: str) -> list[dict]:
    rows = [
        row for row in analysis
        if row.get("team", {}).get(driver, {}).get("status") == "weakness"
    ]
    return sorted(
        rows, key=lambda row: row["team"][driver]["loss_to_best_s"], reverse=True
    )[:FINDINGS_PER_DRIVER_PER_SESSION]


def _lap_evidence(session: str, driver: str, row: dict, metadata: dict) -> dict:
    return {
        "session": session,
        "lap": metadata.get("lap"),
        "driver": driver,
        "section": row["section"]["name"],
        "section_loss_s": row["team"][driver]["loss_to_best_s"],
    }


def _race_relevance(row: dict, driver: str) -> dict:
    section = row["section"]
    metrics = row.get("metrics", {}).get(driver, {})
    hint = row.get("team", {}).get(driver, {}).get("cause_hint") or ""
    if section["kind"] == "straight":
        return {
            "matters": True,
            "area_type": "straight-line speed",
            "reason": "The measured section is a straight; race traffic and DRS are not represented.",
        }
    if "exit speed" in hint or "traction" in hint:
        return {
            "matters": True,
            "area_type": "traction-sensitive corner",
            "reason": "Corner-exit performance can change with tyre state and fuel load; neither is controlled here.",
        }
    if metrics.get("brake_point_m_before_entry") is not None:
        return {
            "matters": True,
            "area_type": "braking zone",
            "reason": "Braking performance can change with tyre state and fuel load; neither is controlled here.",
        }
    return {
        "matters": None,
        "area_type": "corner",
        "reason": "Race-condition sensitivity cannot be determined from the available section telemetry.",
    }


def build_findings(
    qualifying_analysis: list[dict],
    practice_analysis: dict[str, list[dict]],
    team_drivers: list[str],
    lap_metadata: dict[str, dict[str, dict]],
    degradation_rows: list[dict] | None = None,
) -> list[dict]:
    candidates: list[dict] = []
    for driver in team_drivers:
        for row in _weak_rows(qualifying_analysis, driver):
            candidates.append({"driver": driver, "qualifying": row, "practice": {}})
        for session, analysis in practice_analysis.items():
            for row in _weak_rows(analysis, driver):
                matched = next(
                    (
                        item for item in candidates
                        if item["driver"] == driver
                        and _section_match(item.get("qualifying") or next(iter(item["practice"].values())), [row])
                    ),
                    None,
                )
                if matched is None:
                    matched = {"driver": driver, "qualifying": None, "practice": {}}
                    candidates.append(matched)
                matched["practice"][session] = row

    findings = []
    for candidate in candidates:
        driver = candidate["driver"]
        primary_session, primary_row = (
            ("Qualifying", candidate["qualifying"])
            if candidate["qualifying"] is not None
            else max(
                candidate["practice"].items(),
                key=lambda pair: pair[1]["team"][driver]["loss_to_best_s"],
            )
        )
        evidence = []
        if candidate["qualifying"] is not None:
            evidence.append(_lap_evidence(
                "Qualifying", driver, candidate["qualifying"],
                lap_metadata.get("Qualifying", {}).get(driver, {}),
            ))
        for session, row in candidate["practice"].items():
            evidence.append(_lap_evidence(
                session, driver, row, lap_metadata.get(session, {}).get(driver, {}),
            ))
        loss = primary_row["team"][driver]["loss_to_best_s"]
        cause = primary_row["team"][driver].get("cause_hint")
        supporting_sessions = {item["session"] for item in evidence}
        supporting_laps = {
            (item["session"], item["driver"], item["lap"])
            for item in evidence
            if item["lap"] is not None
        }
        session_count = len(supporting_sessions)
        lap_count = len(supporting_laps)
        if session_count >= 3 and lap_count >= 3:
            confidence = "high"
        elif session_count >= 2 and lap_count >= 2:
            confidence = "medium"
        else:
            confidence = "low"
        repeated_in_practice = len(candidate["practice"]) > 1 or (
            candidate["qualifying"] is not None and bool(candidate["practice"])
        )
        section_name = primary_row["section"]["name"]
        qual_compound = lap_metadata.get("Qualifying", {}).get(driver, {}).get("compound")
        observed_rates = [
            {
                "session": row["session"],
                "compound": row["compound"],
                "laps": row["laps"],
                "deg_s_per_lap": row["deg_s_per_lap"],
            }
            for row in (degradation_rows or [])
            if row["driver"] == driver
            and (qual_compound is None or row["compound"] == qual_compound)
        ]
        findings.append({
            "finding": (
                f"{driver} lost {loss:.3f}s in {section_name} during {primary_session}"
                + ("; the weakness also appeared in other sessions." if session_count > 1 else ".")
            ),
            "section": primary_row["section"],
            "evidence": evidence,
            "support": {"sessions": session_count, "laps": lap_count},
            "reference_driver": primary_row["best_driver"],
            "potential_impact": {
                "section_loss_s": loss,
                "note": "Measured session section-time gap; not a predicted race-time gain.",
            },
            "confidence": confidence,
            "cause_hint": f"Inferred: {cause}" if cause else "Inferred: no distinct cause was identified from telemetry.",
            "weakness_also_present_in_fp": repeated_in_practice,
            "race_relevance": _race_relevance(primary_row, driver),
            "over_stint_assessment": {
                "qualifying_compound": qual_compound,
                "practice_degradation": observed_rates,
                "interpretation": (
                    "Practice whole-lap degradation is context only; section-specific change over a race stint cannot be inferred."
                    if observed_rates else
                    "No same-driver practice degradation fit on the qualifying compound is available."
                ),
                "fuel_corrected": False,
            },
            "limitations": [
                "Section times use fastest-lap telemetry and are not controlled for traffic or tyre age.",
                "Fuel load is unknown; practice and qualifying conditions are not race conditions.",
            ],
        })
    return sorted(
        findings,
        key=lambda item: item["potential_impact"]["section_loss_s"],
        reverse=True,
    )


def _records(results: Any) -> list[dict]:
    if results is None:
        return []
    if hasattr(results, "to_dict"):
        return results.to_dict("records")
    return list(results)


def _value(record: dict, *names: str) -> Any:
    normalized = {str(key).casefold(): value for key, value in record.items()}
    return next((normalized[name.casefold()] for name in names if name.casefold() in normalized), None)


def _positive_position(value: Any) -> int | None:
    try:
        number = int(float(value))
        return number if number > 0 else None
    except (TypeError, ValueError):
        return None


def _positions(results: Any) -> tuple[dict[str, int], dict[str, str]]:
    positions, sources = {}, {}
    for row in _records(results):
        driver = _value(row, "Abbreviation", "Driver", "DriverCode")
        if driver is None:
            continue
        position = _positive_position(_value(row, "GridPosition"))
        source = "GridPosition"
        if position is None:
            position = _positive_position(_value(row, "Position"))
            source = "Position"
        if position is not None:
            positions[str(driver)] = position
            sources[str(driver)] = source
    return positions, sources


def build_grid_comparisons(
    qualifying_analysis: list[dict],
    qualifying_results: Any,
    team_drivers: list[str],
) -> list[dict]:
    positions, position_sources = _positions(qualifying_results)
    comparisons = []
    for team_driver in team_drivers:
        team_position = positions.get(team_driver)
        if team_position is None:
            continue
        for opponent, opponent_position in positions.items():
            distance = opponent_position - team_position
            if opponent in team_drivers or not 0 < abs(distance) <= 2:
                continue
            section_edges = []
            for row in qualifying_analysis:
                metrics = row.get("metrics", {})
                if team_driver not in metrics or opponent not in metrics:
                    continue
                own, other = metrics[team_driver], metrics[opponent]
                section_edges.append({
                    "section": row["section"]["name"],
                    "kind": row["section"]["kind"],
                    "team_gap_s": own["time_s"] - other["time_s"],
                    "exit_speed_gap_kph": own.get("exit_kph", 0) - other.get("exit_kph", 0),
                })
            if not section_edges:
                continue
            if distance < 0:
                kind = "potential_target"
                edge = min(section_edges, key=lambda row: row["team_gap_s"])
            else:
                kind = "defensive_threat"
                edge = max(section_edges, key=lambda row: row["team_gap_s"])
            comparisons.append({
                "kind": kind,
                "team_driver": team_driver,
                "team_position": team_position,
                "other_driver": opponent,
                "other_position": opponent_position,
                "position_source": position_sources.get(team_driver),
                "section_evidence": edge,
                "limitation": "Qualifying gaps and speeds suggest an area to watch; they do not guarantee an overtake or defence.",
            })
    return sorted(
        comparisons,
        key=lambda row: (
            abs(row["other_position"] - row["team_position"]),
            row["section_evidence"]["team_gap_s"],
        ),
    )


def compare_to_race(
    findings: list[dict],
    race_analysis: list[dict],
    race_results: Any,
    grid_comparisons: list[dict] | None = None,
) -> dict:
    positions, _ = _positions(race_results)
    section_outcomes = []
    for finding in findings:
        evidence = finding["evidence"]
        primary = next(
            (item for item in evidence if item["session"] == "Qualifying"),
            evidence[0] if evidence else None,
        )
        if primary is None:
            continue
        source_row = _section_match(finding, race_analysis)
        if source_row is None or primary["driver"] not in source_row.get("team", {}):
            section_outcomes.append({
                "finding": finding["finding"],
                "race_section_loss_s": None,
                "prediction_correct": None,
                "result": "No matching ingested race telemetry for this section.",
            })
            continue
        race_loss = source_row["team"][primary["driver"]]["loss_to_best_s"]
        correct = race_loss > WEAKNESS_THRESHOLD_S
        section_outcomes.append({
            "finding": finding["finding"],
            "qualifying_section_loss_s": primary["section_loss_s"],
            "race_section_loss_s": race_loss,
            "prediction_correct": correct,
            "result": "Weakness also measured in the race." if correct else "Qualifying weakness was not reproduced in race fastest-lap telemetry.",
        })
    target_outcomes = []
    for comparison in grid_comparisons or []:
        team_position = positions.get(comparison["team_driver"])
        other_position = positions.get(comparison["other_driver"])
        if team_position is None or other_position is None:
            continue
        target_outcomes.append({
            "kind": comparison["kind"],
            "team_driver": comparison["team_driver"],
            "other_driver": comparison["other_driver"],
            "team_race_position": team_position,
            "other_race_position": other_position,
            "team_finished_ahead": team_position < other_position,
            "limitation": "Race finishing order does not establish whether the qualifying section advantage caused the result.",
        })
    return {
        "section_predictions": section_outcomes,
        "grid_comparison_outcomes": target_outcomes,
        "race_positions": positions,
        "limitations": [
            "Race comparison uses fastest-lap section telemetry, not stint averages.",
            "A difference between qualifying and race does not establish its cause.",
        ],
    }


def summarise_degradation(rows: list[dict]) -> dict:
    compounds: dict[str, list[float]] = {}
    for row in rows:
        compounds.setdefault(str(row["compound"]), []).append(float(row["deg_s_per_lap"]))
    return {
        "stints": rows,
        "compounds": {
            name: {
                "median_s_per_lap": float(np.median(values)),
                "stints": len(values),
            }
            for name, values in compounds.items()
        },
        "fuel_corrected": False,
        "limitations": [
            "Linear lap-time versus tyre-age fit from available practice stints; not fuel-corrected.",
            "Traffic, track evolution and weather are not independently controlled.",
        ],
    }
