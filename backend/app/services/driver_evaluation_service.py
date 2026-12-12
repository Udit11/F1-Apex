import numpy as np, pandas as pd

def _pct(series, d, lower_better=True):
    if d not in series.index: return None
    r = series.rank(pct=True, ascending=lower_better); return float(1 - r[d] + 1 / len(series))

def scorecard(analysis, best_laps, deg_rows, drivers, team_of) -> dict:
    """Within-session percentile (1=best in field) per dimension plus evidence. Teammate gap is the car-independent signal."""
    best = pd.Series(best_laps); out = {}
    corners = [a for a in analysis if a["section"]["kind"] == "corner"]
    low = [a for a in corners if np.median([m["min_kph"] for m in a["metrics"].values()]) < 120]; high = [a for a in corners if a not in low]
    def sec_score(group, d):
        if not group: return {"score": None, "mean_loss_s": None}
        losses_by_driver = {}
        for section in group:
            for ranking in section.get("ranking", []):
                driver = ranking.get("driver")
                delta = ranking.get("delta_to_best_s")
                if driver is not None and delta is not None and np.isfinite(delta):
                    losses_by_driver.setdefault(driver, []).append(float(delta))
        loss = pd.Series(
            {driver: float(np.mean(values)) for driver, values in losses_by_driver.items()},
            dtype=float,
        )
        return {"score": _pct(loss, d), "mean_loss_s": float(loss[d]) if d in loss else None}
    drvs = sorted({r["driver"] for r in deg_rows})
    cons = pd.Series({d: np.mean([r["consistency_std_s"] for r in deg_rows if r["driver"] == d]) for d in drvs}, dtype=float)
    degs = pd.Series({d: np.mean([r["deg_s_per_lap"] for r in deg_rows if r["driver"] == d]) for d in drvs}, dtype=float)
    for d in drivers:
        mates = [x for x in best.index if team_of.get(x) == team_of.get(d) and x != d]
        out[d] = {"qualifying_pace": {"score": _pct(best, d), "best_lap_s": float(best[d]) if d in best else None, "gap_to_teammate_s": float(best[d] - best[mates[0]]) if mates and d in best else None},
                  "low_speed_corners": sec_score(low, d), "high_speed_corners": sec_score(high, d),
                  "consistency": {"score": _pct(cons, d)}, "tyre_management": {"score": _pct(degs, d)},
                  "caveats": ["within-session and car-dependent; prefer gap_to_teammate", "race pace/adaptability/cross-circuit need multiple ingested weekends"]}
    return out
