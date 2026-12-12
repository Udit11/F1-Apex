import { useEffect, useMemo, useState } from "react";
import type { StrategyRow, StrategyResponse } from "../types";
import { useStrategy } from "../hooks/useApexQueries";
import { estimateScenario, type ScenarioInput } from "../utils/strategyModel";
import { EmptyState, ErrorState, LoadingState, ScreenHeader } from "./ScreenStates";
import styles from "./Screens.module.css";

interface RaceStrategyProps {
  year: number;
  gp: string;
  sessions: string[];
  compound?: string;
}

interface SavedScenario {
  input: ScenarioInput;
  result: StrategyRow;
}

function compoundStyle(compound: string): string {
  const value = compound.toLowerCase();
  if (value.includes("soft")) return styles.tireSoft;
  if (value.includes("medium")) return styles.tireMedium;
  if (value.includes("hard")) return styles.tireHard;
  return styles.tireOther;
}

export default function RaceStrategy({
  year,
  gp,
  sessions,
  compound,
}: RaceStrategyProps) {
  const [totalLaps, setTotalLaps] = useState(58);
  const [pitLossSeconds, setPitLossSeconds] = useState(22);
  const [safetyCarFactor, setSafetyCarFactor] = useState(1);
  const [stops, setStops] = useState(1);
  const [firstPitLap, setFirstPitLap] = useState(29);
  const [secondPitLap, setSecondPitLap] = useState(44);
  const [sequence, setSequence] = useState<string[]>([]);
  const [savedScenarios, setSavedScenarios] = useState<SavedScenario[]>([]);
  const [scenarioError, setScenarioError] = useState("");
  const strategyQuery = useStrategy(
    year,
    gp,
    totalLaps,
    pitLossSeconds,
    safetyCarFactor,
    sessions,
    compound,
    sessions.length > 0,
  );
  const data = strategyQuery.data as StrategyResponse | undefined;
  const compounds = Object.keys(data?.compound_models ?? {}).sort();
  const includesRace = data?.sessions_used.some((session) => session.toLowerCase() === "race") ?? false;
  const sourceSummary = Object.entries(data?.sources_by_session ?? {})
    .map(([session, source]) => `${session}: ${source}`)
    .join(" · ");

  useEffect(() => {
    if (!compounds.length) return;
    setSequence((current) => Array.from({ length: stops + 1 }, (_value, index) => current[index] && compounds.includes(current[index]!) ? current[index]! : compounds[index % compounds.length]!));
  }, [compounds.join("|"), stops]);

  useEffect(() => {
    const minStop = 8;
    const latestOneStop = Math.max(minStop, totalLaps - minStop);
    setFirstPitLap((value) => Math.min(latestOneStop, Math.max(minStop, value)));
    setSecondPitLap((value) => Math.min(Math.max(minStop + minStop, totalLaps - minStop), Math.max(firstPitLap + minStop, value)));
  }, [totalLaps]);

  const draft: ScenarioInput = {
    label: `Scenario ${savedScenarios.length + 1}`,
    totalLaps,
    pitLossSeconds,
    safetyCarFactor,
    stops,
    compounds: sequence,
    pitWindows: stops === 1 ? [firstPitLap] : [firstPitLap, secondPitLap],
  };
  const draftResult = data ? estimateScenario(data.compound_models, draft) : null;
  const savedBest = Math.min(...savedScenarios.map((scenario) => scenario.result.race_time_s), Number.POSITIVE_INFINITY);
  const rankedScenarios = useMemo(() => savedScenarios.map((scenario) => ({
    ...scenario,
    delta: scenario.result.race_time_s - savedBest,
  })).sort((left, right) => left.result.race_time_s - right.result.race_time_s), [savedScenarios, savedBest]);

  function changeStopCount(count: number) {
    setStops(count);
    setSequence((current) => Array.from({ length: count + 1 }, (_value, index) => current[index] ?? compounds[index % Math.max(1, compounds.length)] ?? ""));
  }

  function updateCompound(index: number, compound: string) {
    setSequence((current) => current.map((value, i) => i === index ? compound : value));
  }

  function saveScenario() {
    if (!draftResult) {
      setScenarioError("Scenario needs at least two measured compounds and stints of eight laps or more.");
      return;
    }
    if (savedScenarios.length >= 3) {
      setScenarioError("Three scenarios are already saved; remove one before adding another.");
      return;
    }
    setScenarioError("");
    setSavedScenarios((current) => [...current, { input: { ...draft, compounds: [...draft.compounds], pitWindows: [...draft.pitWindows] }, result: draftResult }]);
  }

  return (
    <section className={styles.screen}>
      <ScreenHeader
        eyebrow="Race modelling / strategy"
        title="Race Strategy"
        subtitle="Measured compound coefficients · model estimates use explicit pit-loss, safety-car and stint-window assumptions"
      />
      {strategyQuery.isError ? <ErrorState error={strategyQuery.error} retry={() => void strategyQuery.refetch()} /> : null}
      {strategyQuery.isLoading && <LoadingState label="compound models from the selected completed sessions" />}
      {!sessions.length && !strategyQuery.isLoading && <EmptyState title="No completed sessions selected" description="Select at least one completed, ingested session in Race Weekend to build strategy scenarios." />}
      {data && data.sessions_used.length > 0 && (
        <div className={styles.screenStateRibbon} role="status">
          {includesRace ? "Race stints are included." : "Pre-race strategy estimate from completed practice and qualifying stints; Race data is not included."}
          {" "}Sessions: {data.sessions_used.join(", ")}.
          {sourceSummary ? ` Sources: ${sourceSummary}.` : ""}
        </div>
      )}
      {data && (
        <>
          <article className={styles.panel}>
            <div className={styles.panelHead}>
              <div><h2 className={styles.panelTitle}>Scenario builder</h2><span className={styles.panelMeta}>Use measured compound fits; no traffic or fuel correction is applied</span></div>
              <button type="button" className={styles.accentButton} onClick={saveScenario} disabled={!draftResult || savedScenarios.length >= 3}>Save comparison</button>
            </div>
            <div className={styles.panelBody}>
              {!compounds.length ? <EmptyState title="No compound models" description={`The selected completed sessions have no clean stints suitable for a tyre-age model. Sessions checked: ${data.sessions_used.join(", ") || "none"}.`} /> : (
                <>
                  <div className={styles.strategyControls}>
                    <label className={styles.controlField}>
                      <span className={styles.fieldLabel}>Race distance · assumption</span>
                      <input className={styles.fieldInput} type="number" min={16} max={100} value={totalLaps} onChange={(event) => setTotalLaps(Math.max(16, Math.min(100, Number(event.target.value) || 16)))} />
                    </label>
                    <label className={styles.controlField}>
                      <span className={styles.fieldLabel}>Pit loss · assumption (s)</span>
                      <input className={styles.fieldInput} type="number" min={0} max={90} value={pitLossSeconds} onChange={(event) => setPitLossSeconds(Math.max(0, Math.min(90, Number(event.target.value) || 0)))} />
                    </label>
                    <div className={styles.controlField}>
                      <span className={styles.fieldLabel}>Stops · scenario</span>
                      <div className={styles.segmented}>
                        {[1, 2].map((count) => <button className={styles.segButton} type="button" key={count} aria-pressed={stops === count} onClick={() => changeStopCount(count)}>{count} stop{count > 1 ? "s" : ""}</button>)}
                      </div>
                    </div>
                    <label className={styles.controlField}>
                      <span className={styles.fieldLabel}>Safety-car multiplier · assumption</span>
                      <input className={styles.rangeInput} type="range" min={1} max={1.5} step={0.05} value={safetyCarFactor} onChange={(event) => setSafetyCarFactor(Number(event.target.value))} aria-label="Safety car multiplier" />
                      <span className={styles.tableNumber}>{safetyCarFactor.toFixed(2)}×</span>
                    </label>
                  </div>
                  <div className={styles.pitWindows}>
                    <label className={styles.controlField}>
                      <span className={styles.fieldLabel}>Pit 1 window · lap {firstPitLap}</span>
                      <input className={styles.rangeInput} type="range" min={8} max={Math.max(8, totalLaps - (stops === 2 ? 16 : 8))} value={firstPitLap} onChange={(event) => {
                        const next = Number(event.target.value);
                        setFirstPitLap(next);
                        if (stops === 2 && secondPitLap < next + 8) setSecondPitLap(next + 8);
                      }} aria-label="First pit lap" />
                    </label>
                    {stops === 2 && <label className={styles.controlField}>
                      <span className={styles.fieldLabel}>Pit 2 window · lap {secondPitLap}</span>
                      <input className={styles.rangeInput} type="range" min={firstPitLap + 8} max={Math.max(firstPitLap + 8, totalLaps - 8)} value={secondPitLap} onChange={(event) => setSecondPitLap(Number(event.target.value))} aria-label="Second pit lap" />
                    </label>}
                  </div>
                  <div className={styles.compoundSequence}>
                    {sequence.map((compound, stintIndex) => <div className={styles.compoundChoice} key={`stint-${stintIndex}`}>
                      <span className={styles.fieldLabel}>Stint {stintIndex + 1} compound</span>
                      <div className={styles.driverChipRow} role="group" aria-label={`Compound for stint ${stintIndex + 1}`}>
                        {compounds.map((option) => <button
                          className={`${styles.compoundChoiceButton} ${compound === option ? styles.compoundChoiceSelected : ""}`}
                          type="button"
                          aria-pressed={compound === option}
                          key={option}
                          onClick={() => updateCompound(stintIndex, option)}
                        >
                          <i className={`${styles.compoundDot} ${compoundStyle(option)}`} />{option}
                        </button>)}
                      </div>
                    </div>)}
                  </div>
                  {scenarioError && <p className={styles.negative} role="alert">{scenarioError}</p>}
                  {draftResult && <div className={styles.modelPreview}>
                    <span><b>Model estimate</b> · {draftResult.race_time_s.toFixed(1)} s</span>
                    <span className={styles.panelMeta}>{draftResult.stint_laps.join(" / ")} laps · {draftResult.compounds.join(" → ")}</span>
                  </div>}
                </>
              )}
            </div>
          </article>
          <div className={styles.strategyResults}>
            <article className={styles.panel}>
              <div className={styles.panelHead}><h2 className={styles.panelTitle}>Scenario comparison</h2><span className={styles.panelMeta}>{rankedScenarios.length}/3 saved</span></div>
              <div className={styles.panelBody}>
                {rankedScenarios.length ? <div className={styles.strategyCards}>
                  {rankedScenarios.map((scenario, index) => <article className={styles.strategyCard} key={`${scenario.input.label}-${index}`}>
                    <div className={styles.driverHead}><strong>{scenario.input.label}</strong><button className={styles.textRemove} type="button" aria-label={`Remove ${scenario.input.label}`} onClick={() => setSavedScenarios((current) => current.filter((item) => item !== scenario))}>Remove</button></div>
                    <div className={styles.number}>{scenario.result.race_time_s.toFixed(1)} s</div>
                    <div className={index === 0 ? styles.positive : styles.panelMeta}>{index === 0 ? "Best saved estimate" : `+${scenario.delta.toFixed(1)} s vs best`}</div>
                    <StintBar row={scenario.result} />
                    <div className={styles.rowDetail}>{scenario.result.stops} stops · {scenario.result.compounds.join(" → ")}</div>
                    <div className={styles.tagModel}>Model estimate</div>
                  </article>)}
                </div> : <EmptyState title="No saved scenarios" description="Set a stop count, compound sequence, pit window, pit loss, and safety-car assumption, then save up to three comparisons." />}
              </div>
            </article>
            <article className={styles.panel}>
              <div className={styles.panelHead}><h2 className={styles.panelTitle}>API-ranked alternatives</h2><span className={styles.panelMeta}>measured models · backend output</span></div>
              <div className={styles.panelBody}>
                {data.strategies.length ? data.strategies.slice(0, 3).map((row, index) => <div className={styles.apiStrategyRow} key={`${row.compounds.join("-")}-${index}`}>
                  <span className={styles.rank}>{String(index + 1).padStart(2, "0")}</span>
                  <span>{row.stops} stops · {row.compounds.join(" → ")}</span>
                  <span className={styles.tableNumber}>{row.race_time_s.toFixed(1)}s</span>
                  <StintBar row={row} />
                </div>) : <p className={styles.summaryText}>No strategy candidates meet the available model constraints.</p>}
              </div>
            </article>
          </div>
          <div className={styles.screenActions}>
            <span className={styles.tagMeasured}>Measured · compound coefficients from ingested stints</span>
            <span className={styles.tagModel}>Model estimate · race-time sum</span>
            <span className={styles.tagAssumption}>Assumption · pit loss, safety car, pit windows, no traffic or fuel burn</span>
          </div>
          <div className={styles.summaryText}>{data.limitations.join(" ")}</div>
        </>
      )}
    </section>
  );
}

function StintBar({ row }: { row: StrategyRow }) {
  const total = Math.max(1, row.stint_laps.reduce((sum, laps) => sum + laps, 0));
  return (
    <div className={styles.stintBar} aria-label={`Stints: ${row.compounds.map((compound, index) => `${compound} ${row.stint_laps[index]} laps`).join(", ")}`}>
      {row.compounds.map((compound, index) => <svg key={`${compound}-${index}`} width={`${((row.stint_laps[index] ?? 0) / total) * 100}%`} height="13" aria-hidden="true">
        <rect className={compoundStyle(compound)} width="100%" height="13" />
      </svg>)}
    </div>
  );
}
