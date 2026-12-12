"""Spatially aligned section comparison. Times are integral(ds/v) on a common distance grid."""
import numpy as np, pandas as pd

def section_time(g, a, b) -> float:
    if len(g) < 2:
        raise ValueError("telemetry trace has fewer than two distance samples")
    distance = g["Distance"].to_numpy(dtype=float)
    if distance[0] > a or distance[-1] < b:
        raise ValueError("telemetry trace does not cover the section")
    inside = distance[(distance > a) & (distance < b)]
    section_distance = np.concatenate(([a], inside, [b]))
    speed = np.interp(section_distance, distance, g["Speed"].to_numpy(dtype=float))
    velocity = np.maximum(speed / 3.6, 1.0)
    inverse_velocity = 1.0 / velocity
    return float(np.sum(
        (inverse_velocity[:-1] + inverse_velocity[1:])
        * 0.5
        * np.diff(section_distance)
    ))

def section_metrics(g, sec) -> dict:
    a, b = sec["start"], sec["end"]
    distance = g["Distance"].to_numpy(dtype=float)
    if len(g) < 2 or distance[0] > a or distance[-1] < b:
        raise ValueError("telemetry trace does not cover the section")
    inside = distance[(distance > a) & (distance < b)]
    section_distance = np.concatenate(([a], inside, [b]))
    section_speed = np.interp(section_distance, distance, g["Speed"].to_numpy(dtype=float))
    out = {
        "time_s": section_time(g, a, b),
        "entry_kph": float(section_speed[0]),
        "exit_kph": float(section_speed[-1]),
        "min_kph": float(section_speed.min()),
    }
    if sec["kind"] == "corner":
        brake_point = None
        if "Brake" in g:
            approach = g[(g["Distance"] >= a - 200) & (g["Distance"] < a)]
            baseline = g[g["Distance"] < a - 200].tail(1)
            if not approach.empty and not baseline.empty:
                active = approach["Brake"] > 0.5
                was_active = bool(baseline["Brake"].iloc[0] > 0.5)
                onset = approach.loc[active & ~active.shift(1, fill_value=was_active), "Distance"]
                if not onset.empty:
                    brake_point = float(a - onset.iloc[0])
        out["brake_point_m_before_entry"] = brake_point
        post = g[(g["Distance"] >= sec["apex"]) & (g["Distance"] <= b + 100)]
        th = post[post["Throttle"] >= 90] if "Throttle" in post else post.iloc[0:0]
        if len(th):
            pickup = float(th["Distance"].iloc[0])
            previous = g[g["Distance"] < pickup].tail(1)
            if not previous.empty and float(previous["Throttle"].iloc[0]) < 90:
                before_distance = float(previous["Distance"].iloc[0])
                before_throttle = float(previous["Throttle"].iloc[0])
                after_throttle = float(th["Throttle"].iloc[0])
                if after_throttle > before_throttle:
                    pickup = before_distance + (90 - before_throttle) / (after_throttle - before_throttle) * (pickup - before_distance)
            out["throttle_pickup_m_after_apex"] = max(0.0, pickup - sec["apex"])
        else:
            out["throttle_pickup_m_after_apex"] = None
        out["apex_gear"] = int(round(g.loc[(g["Distance"] - sec["apex"]).abs().idxmin(), "nGear"])) if "nGear" in g else None
    return out

def _covers_section(grid, section) -> bool:
    if len(grid) < 2:
        return False
    distance = grid["Distance"]
    return (
        distance.min() <= section["start"]
        and distance.max() >= section["end"]
        and bool(distance.between(section["start"], section["end"]).any())
    )

def analyse_field(grids, sections, team, meta, red=0.03, top_n=3) -> list:
    res = []
    for sec in sections:
        met = {}
        excluded_drivers = []
        for driver, grid in grids.items():
            if _covers_section(grid, sec):
                met[driver] = section_metrics(grid, sec)
            else:
                excluded_drivers.append(driver)
        if not met:
            continue
        rank = sorted(met, key=lambda d: met[d]["time_s"]); best = rank[0]
        entry = {"section": sec, "best_driver": best, "metrics": met, "team": {},
                 "coverage": {
                     "available_drivers": sorted(met),
                     "excluded_drivers": sorted(excluded_drivers),
                 },
                 "ranking": [{"driver": d, "time_s": met[d]["time_s"], "delta_to_best_s": met[d]["time_s"] - met[best]["time_s"]} for d in rank]}
        for d in team:
            if d not in met: continue
            loss = met[d]["time_s"] - met[best]["time_s"]; pos = rank.index(d) + 1
            status = "weakness" if loss > red else ("strength" if pos <= top_n else "neutral"); hint = None
            if status == "weakness" and sec["kind"] == "corner":
                dm, bm = met[d], met[best]
                if dm["min_kph"] < bm["min_kph"] - 2 and dm["entry_kph"] >= bm["entry_kph"] - 2: hint = "lower minimum speed after similar entry: possible over-slowing / turn-in technique"
                elif dm["exit_kph"] < bm["exit_kph"] - 2: hint = "lower exit speed: possible traction / throttle-pickup difference"
                elif dm["entry_kph"] < bm["entry_kph"] - 2: hint = "lower entry speed: possible earlier braking"
            entry["team"][d] = {"loss_to_best_s": loss, "field_position": pos, "status": status, "cause_hint": hint,
                                "hint_note": "inferred, not proof; car/tyre/fuel/traffic not controlled" if hint else None}
        res.append(entry)
    return res

def rank_opportunities(analysis, driver) -> list:
    rows = [{"section": a["section"]["name"], "id": a["section"]["id"], **a["team"][driver], "reference": a["best_driver"]} for a in analysis if driver in a["team"]]
    return sorted(rows, key=lambda r: -r["loss_to_best_s"])

def fairness_notes(meta, drivers) -> list:
    notes = ["Each driver's single fastest lap in the session is used: tyre compound/age, fuel load and traffic differ between laps."]
    comps = {meta[d].get("compound") for d in drivers if d in meta}
    if len(comps) > 1: notes.append(f"Mixed compounds: {sorted(map(str, comps))}")
    return notes
