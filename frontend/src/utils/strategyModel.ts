import type { StrategyRow, TyreResponse } from "../types";

export interface ScenarioInput {
  label: string;
  totalLaps: number;
  pitLossSeconds: number;
  safetyCarFactor: number;
  stops: number;
  compounds: string[];
  pitWindows: number[];
}

export function estimateScenario(
  models: TyreResponse["compound_models"],
  input: ScenarioInput,
): StrategyRow | null {
  const stintCount = input.stops + 1;
  if (input.compounds.length !== stintCount || input.pitWindows.length !== input.stops) return null;
  const boundaries = [0, ...input.pitWindows, input.totalLaps];
  const stintLaps = boundaries.slice(1).map((end, index) => end - (boundaries[index] ?? 0));
  if (stintLaps.some((laps) => laps < 8) || input.compounds.some((compound) => !models[compound])) return null;
  if (new Set(input.compounds).size < 2) return null;
  const raceTime = input.compounds.reduce((sum, compound, index) => {
    const model = models[compound];
    const laps = stintLaps[index] ?? 0;
    if (!model) return sum;
    return sum + model.base_s * laps + model.deg_s_per_lap * laps * (laps + 1) / 2;
  }, 0) + input.stops * input.pitLossSeconds * input.safetyCarFactor;
  return {
    stops: input.stops,
    compounds: input.compounds,
    stint_laps: stintLaps,
    race_time_s: raceTime,
    delta_to_best_s: 0,
  };
}
