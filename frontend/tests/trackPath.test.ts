import { describe, expect, it } from "vitest";
import { nearestDistanceIndex, pathExtent, pathRangeIndexes } from "../src/utils/trackPath";

describe("track path helpers", () => {
  it("handles high-resolution telemetry without spreading it onto the call stack", () => {
    const distances = Array.from({ length: 209_870 }, (_value, index) => index * 5);

    expect(pathExtent(distances)).toEqual({ min: 0, max: 1_049_345 });
    expect(pathRangeIndexes(distances, 1_000, 2_000, 4)).toEqual([200, 267, 333, 400]);
    expect(nearestDistanceIndex(distances, 900_000)).toBe(180_000);
  });

  it("returns an empty extent and range for missing track data", () => {
    expect(pathExtent([])).toEqual({ min: 0, max: 0 });
    expect(pathRangeIndexes([], 0, 100)).toEqual([]);
    expect(nearestDistanceIndex([], 0)).toBe(-1);
  });
});
