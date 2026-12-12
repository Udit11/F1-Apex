import itertools
from app.services.tyre_analysis_service import clean_laps

def simulate(models, total_laps, pit_loss_s=22.0, max_stops=2, min_stint=8, sc_factor=1.0) -> list:
    """Model estimate from measured compound base/degradation + ASSUMPTIONS (pit loss, no traffic, no fuel burn, no SC laps)."""
    comps, results = list(models), []
    for stops in range(1, max_stops + 1):
        for seq in itertools.product(comps, repeat=stops + 1):
            if len(set(seq)) < 2: continue
            step = total_laps // (stops + 1); lens = [step] * stops + [total_laps - step * stops]
            if min(lens) < min_stint: continue
            t = sum(models[c]["base_s"] * n + models[c]["deg_s_per_lap"] * n * (n + 1) / 2 for c, n in zip(seq, lens)) + stops * pit_loss_s * sc_factor
            results.append({"stops": stops, "compounds": list(seq), "stint_laps": lens, "race_time_s": t})
    best = min((r["race_time_s"] for r in results), default=0)
    for r in results: r["delta_to_best_s"] = r["race_time_s"] - best
    return sorted(results, key=lambda r: r["race_time_s"])

def pace_gaps(race_laps, driver) -> list:
    c = clean_laps(race_laps); med = c.groupby("Driver")["LapTimeS"].median()
    if driver not in med: return []
    return [{"driver": d, "gap_to_driver_s_per_lap": float(v - med[driver]), "laps": int((c["Driver"] == d).sum())} for d, v in med.sort_values().items() if d != driver]
