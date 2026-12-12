import numpy as np, pandas as pd

OPENF1_LAP_OUTLIER_FRACTION = 0.08
OPENF1_LAP_OUTLIER_MIN_SECONDS = 8.0

def clean_laps(laps):
    l = laps.dropna(subset=["LapTimeS"]).copy()
    if "IsAccurate" in l: l = l[l["IsAccurate"].fillna(False).astype(bool)]
    for c in ("PitInTimeS", "PitOutTimeS"):
        if c in l: l = l[l[c].isna()]
    if "TrackStatus" in l: l = l[l["TrackStatus"].astype(str) == "1"]
    if "IsPitOutLap" in l: l = l[~l["IsPitOutLap"].fillna(False).astype(bool)]
    if {"Driver", "Source", "LapTimeS"}.issubset(l.columns):
        openf1 = l[l["Source"].astype(str).str.casefold() == "openf1"]
        keep = pd.Series(True, index=l.index)
        for _, group in openf1.groupby("Driver"):
            median = group["LapTimeS"].median()
            threshold = max(OPENF1_LAP_OUTLIER_MIN_SECONDS, abs(median) * OPENF1_LAP_OUTLIER_FRACTION)
            keep.loc[group.index] = (group["LapTimeS"] - median).abs() <= threshold
        l = l[keep]
    return l

def degradation(laps, min_laps=5) -> list:
    """Linear lap-time vs tyre-age fit per stint. NOT fuel-corrected (fuel loads unknown)."""
    out = []
    for (drv, stint), g in clean_laps(laps).groupby(["Driver", "Stint"]):
        g = g.dropna(subset=["TyreLife"])
        if len(g) < min_laps: continue
        slope, icpt = np.polyfit(g["TyreLife"], g["LapTimeS"], 1)
        out.append({"driver": drv, "stint": int(stint), "compound": g["Compound"].iloc[0], "laps": len(g), "deg_s_per_lap": float(slope),
                    "base_s": float(icpt), "consistency_std_s": float(g["LapTimeS"].std()), "caveat": "not fuel-corrected; raw slope understates tyre wear"})
    return out

def compound_models(deg) -> dict:
    m = {}
    for c in {d["compound"] for d in deg}:
        r = [d for d in deg if d["compound"] == c]
        m[c] = {"base_s": float(np.median([x["base_s"] for x in r])), "deg_s_per_lap": float(np.median([x["deg_s_per_lap"] for x in r])), "n_stints": len(r)}
    return m
