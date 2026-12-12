"""Circuit segmentation from GPS: curvature-based corner detection on a distance grid. No hardcoded corners."""
import numpy as np, pandas as pd
from scipy.signal import savgol_filter
from app.core.config import GRID_STEP_M

def to_grid(tel: pd.DataFrame, step: float = GRID_STEP_M) -> pd.DataFrame:
    t = tel.dropna(subset=["Distance"]).drop_duplicates("Distance").sort_values("Distance")
    if len(t) < 2:
        return pd.DataFrame(columns=["Distance", *[column for column in t.columns if column != "Distance"]])
    d = np.arange(t["Distance"].min(), t["Distance"].max(), step); out = {"Distance": d}
    for c in t.columns:
        if c != "Distance": out[c] = np.interp(d, t["Distance"], t[c].astype(float))
    return pd.DataFrame(out)

def curvature(grid: pd.DataFrame) -> np.ndarray:
    s = grid["Distance"].to_numpy(); w = min(11, len(s) // 2 * 2 - 1)
    x = savgol_filter(grid["X"] / 10.0, w, 3); y = savgol_filter(grid["Y"] / 10.0, w, 3)  # FastF1 X/Y are 1/10 m
    dx, dy = np.gradient(x, s), np.gradient(y, s); ddx, ddy = np.gradient(dx, s), np.gradient(dy, s)
    return (dx * ddy - dy * ddx) / np.maximum((dx**2 + dy**2) ** 1.5, 1e-9)

def segment(ref: pd.DataFrame, k_thresh=0.0020, min_len=30, merge_gap=40) -> list[dict]:
    s = ref["Distance"].to_numpy(); step = s[1] - s[0]; k = curvature(ref); mask = np.abs(k) > k_thresh; sp = ref["Speed"].to_numpy()
    runs, i = [], 0
    while i < len(mask):
        if mask[i]:
            j = i
            while j < len(mask) and mask[j]: j += 1
            runs.append([s[i], s[j - 1]]); i = j
        else: i += 1
    merged = []
    for r in runs:
        if merged and r[0] - merged[-1][1] <= merge_gap: merged[-1][1] = r[1]
        else: merged.append(r)
    merged = [r for r in merged if r[1] - r[0] >= min_len]
    L = float(s[-1]); secs, pos, n, sn = [], 0.0, 0, 0
    for a, b in merged:
        if a - pos > 2 * step: sn += 1; secs.append({"kind": "straight", "start": float(pos), "end": float(a), "id": f"S{sn}", "name": f"Straight {sn}"})
        n += 1; m = (s >= a) & (s <= b)
        secs.append({"kind": "corner", "start": float(a), "end": float(b), "apex": float(s[m][np.argmin(sp[m])]), "corner_no": n,
                     "direction": "right" if np.median(k[m]) < 0 else "left", "id": f"T{n}", "name": f"Turn {n}"}); pos = b
    if L - pos > 2 * step: sn += 1; secs.append({"kind": "straight", "start": float(pos), "end": L, "id": f"S{sn}", "name": f"Straight {sn}"})
    return secs
