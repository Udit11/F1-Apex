import { useMemo, useState, type KeyboardEvent } from "react";
import type { Data, PlotMouseEvent } from "plotly.js";
import PlotView from "../components/Plot";
import { useUiStore } from "../state/uiStore";
import { driverDash, teamColorIndex } from "../utils/colors";
import { nearestDistanceIndex, pathExtent, pathRangeIndexes } from "../utils/trackPath";
import type { CircuitResponse, HeatMetric, SectionAnalysis } from "../types";
import { EmptyState, ErrorState, LoadingState, ScreenHeader } from "./ScreenStates";
import styles from "./Screens.module.css";

const metricChoices: Array<{ value: HeatMetric; label: string }> = [
  { value: "time", label: "Time loss" },
  { value: "entry", label: "Entry Δ" },
  { value: "minimum", label: "Minimum Δ" },
  { value: "exit", label: "Exit Δ" },
];
const barWidthClasses: Record<number, string> = {
  5: styles.barWidth5, 10: styles.barWidth10, 15: styles.barWidth15, 20: styles.barWidth20,
  25: styles.barWidth25, 30: styles.barWidth30, 35: styles.barWidth35, 40: styles.barWidth40,
  45: styles.barWidth45, 50: styles.barWidth50, 55: styles.barWidth55, 60: styles.barWidth60,
  65: styles.barWidth65, 70: styles.barWidth70, 75: styles.barWidth75, 80: styles.barWidth80,
  85: styles.barWidth85, 90: styles.barWidth90, 95: styles.barWidth95, 100: styles.barWidth100,
};
const driverToneClasses = [
  styles.driverTone0, styles.driverTone1, styles.driverTone2, styles.driverTone3,
  styles.driverTone4, styles.driverTone5, styles.driverTone6, styles.driverTone7,
  styles.driverTone8, styles.driverTone9, styles.driverTone10, styles.driverTone11,
];

function metricValue(row: SectionAnalysis, driver: string, metric: HeatMetric): number | undefined {
  const own = row.metrics[driver];
  if (!own) return undefined;
  if (metric === "time") return row.team[driver]?.loss_to_best_s;
  const reference = row.metrics[row.best_driver];
  if (!reference) return undefined;
  if (metric === "entry") return own.entry_kph - reference.entry_kph;
  if (metric === "minimum") return own.min_kph - reference.min_kph;
  return own.exit_kph - reference.exit_kph;
}

interface CircuitIntelligenceProps {
  circuit: CircuitResponse | undefined;
  analysis: SectionAnalysis[] | undefined;
  drivers: string[];
  isLoading: boolean;
  analysisLoading: boolean;
  error: unknown;
  analysisError: unknown;
  retry: () => void;
  retryAnalysis: () => void;
  onCompare: () => void;
}

export default function CircuitIntelligence({
  circuit,
  analysis,
  drivers,
  isLoading,
  analysisLoading,
  error,
  analysisError,
  retry,
  retryAnalysis,
  onCompare,
}: CircuitIntelligenceProps) {
  const { selectedSection, selectedSections, setSelectedSection, setSelectedSections, heatMetric, setHeatMetric } = useUiStore();
  const [sortBy, setSortBy] = useState<"loss" | "section" | "position">("loss");
  const driver = drivers[0] ?? "";
  const rowsById = useMemo(() => new Map((analysis ?? []).map((row) => [row.section.id, row])), [analysis]);
  const sections = circuit?.sections ?? [];
  const activeSection = sections.find((section) => section.id === selectedSection);
  const activeRow = activeSection ? rowsById.get(activeSection.id) : undefined;

  function chooseSection(id: string, extend: boolean) {
    const currentIndex = sections.findIndex((section) => section.id === selectedSection);
    const nextIndex = sections.findIndex((section) => section.id === id);
    if (extend && currentIndex >= 0 && nextIndex >= 0) {
      const lower = Math.min(currentIndex, nextIndex);
      const upper = Math.max(currentIndex, nextIndex);
      setSelectedSections(sections.slice(lower, upper + 1).map((section) => section.id));
    } else {
      setSelectedSections([id]);
    }
    setSelectedSection(id);
  }

  function onMapClick(event: Readonly<PlotMouseEvent>) {
    const point = event.points[0];
    if (typeof point?.customdata === "string") chooseSection(point.customdata, event.event.shiftKey);
  }

  function onMapKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!sections.length) return;
    const current = sections.findIndex((section) => section.id === selectedSection);
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      chooseSection(sections[(current + 1 + sections.length) % sections.length]!.id, event.shiftKey);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      chooseSection(sections[(current - 1 + sections.length) % sections.length]!.id, event.shiftKey);
    }
  }

  const trackData: Data[] = [];
  if (circuit) {
    sections.forEach((section) => {
      const indexes = pathRangeIndexes(circuit.path.Distance, section.start, section.end, 96);
      if (!indexes.length) return;
      const row = rowsById.get(section.id);
      const value = row ? metricValue(row, driver, heatMetric) : undefined;
      const selected = selectedSections.includes(section.id) || section.id === selectedSection;
      const isLoss = heatMetric === "time";
      const color = value === undefined
        ? "#66727d"
        : isLoss
          ? value > 0.03 ? "#f05a62" : value < -0.03 ? "#38c78a" : "#66727d"
          : value > 0.5 ? "#38c78a" : value < -0.5 ? "#f05a62" : "#66727d";
      trackData.push({
        type: "scatter",
        mode: "lines",
        x: indexes.map((index) => circuit.path.X[index]),
        y: indexes.map((index) => circuit.path.Y[index]),
        customdata: indexes.map(() => section.id),
        name: section.name,
        hovertemplate: `${section.name}<br>${value === undefined ? "No selected metric" : `${value >= 0 ? "+" : ""}${value.toFixed(3)}${isLoss ? " s" : " km/h"}`}<extra></extra>`,
        line: { color, width: selected ? 18 : 13, shape: "spline", smoothing: 0.65 },
        showlegend: false,
      });
    });
    const xExtent = pathExtent(circuit.path.X);
    const yExtent = pathExtent(circuit.path.Y);
    const centerX = (xExtent.min + xExtent.max) / 2;
    const centerY = (yExtent.min + yExtent.max) / 2;
    const corners = sections.filter((section) => section.kind === "corner");
    const turnIndexes = corners.map((section) => {
      const target = section.apex ?? (section.start + section.end) / 2;
      const index = nearestDistanceIndex(circuit.path.Distance, target);
      const x = circuit.path.X[index] ?? 0;
      const y = circuit.path.Y[index] ?? 0;
      return {
        x: centerX + (x - centerX) * 1.08,
        y: centerY + (y - centerY) * 1.08,
        text: section.name.match(/\d+/)?.[0] ?? String(corners.indexOf(section) + 1),
      };
    });
    trackData.push({
      type: "scatter",
      mode: "text",
      x: turnIndexes.map((turn) => turn.x),
      y: turnIndexes.map((turn) => turn.y),
      text: turnIndexes.map((turn) => `T${turn.text}`),
      textfont: { color: "#b2bbc6", size: 9, family: "JetBrains Mono, monospace" },
      hoverinfo: "skip",
      showlegend: false,
    });
    trackData.push({
      type: "scatter",
      mode: "markers",
      x: [circuit.path.X[0]],
      y: [circuit.path.Y[0]],
      marker: { color: "#ef343a", size: 10, symbol: "diamond", line: { color: "#ffffff", width: 1 } },
      name: "Start / finish",
      hovertemplate: "Start / finish<extra></extra>",
      showlegend: false,
    });
    const directionIndexes = [0.2, 0.5, 0.8].map((fraction) => Math.floor(circuit.path.X.length * fraction));
    trackData.push({
      type: "scatter",
      mode: "markers",
      x: directionIndexes.map((index) => circuit.path.X[index]),
      y: directionIndexes.map((index) => circuit.path.Y[index]),
      marker: { color: "#b2bbc6", size: 7, symbol: "triangle-up", opacity: 0.8 },
      hoverinfo: "skip",
      showlegend: false,
    });
  }

  const opportunities = (analysis ?? [])
    .filter((row) => Boolean(row.team[driver]))
    .sort((left, right) => {
      if (sortBy === "section") return left.section.name.localeCompare(right.section.name);
      if (sortBy === "position") return left.team[driver]!.field_position - right.team[driver]!.field_position;
      return right.team[driver]!.loss_to_best_s - left.team[driver]!.loss_to_best_s;
    });
  const largestLoss = Math.max(0, ...opportunities.map((row) => row.team[driver]?.loss_to_best_s ?? 0));
  const validData = Boolean(circuit?.sections.length);

  return (
    <section className={styles.screen}>
      <ScreenHeader
        eyebrow="Telemetry / section analysis"
        title="Circuit Intelligence"
        subtitle="Section-level pace against the fastest reference lap · select a segment to inspect the evidence"
        actions={<span className={styles.heatLegend}><i className={styles.legendGradient} /> loss <span>→</span> gain</span>}
      />
      {error ? <ErrorState error={error} retry={retry} /> : null}
      {analysisError ? <ErrorState error={analysisError} retry={retryAnalysis} /> : null}
      {isLoading ? <LoadingState label="circuit telemetry" /> : null}
      {analysisLoading && circuit && <div className={styles.screenStateRibbon} role="status">Circuit telemetry is ready; multi-session section comparisons are still calculating.</div>}
      {!isLoading && !error && !validData ? (
        <EmptyState title="No circuit telemetry" description="No measured track path or section analysis exists for the selected session." />
      ) : null}
      {validData && circuit && (
        <div className={styles.trackHero}>
          <div className={`${styles.panel} ${styles.trackMapPanel}`}>
            <div className={styles.panelHead}>
              <div><h2 className={styles.panelTitle}>{circuit.reference_driver} · reference lap path</h2><span className={styles.panelMeta}>Track distance {pathExtent(circuit.path.Distance).max.toFixed(0)} m · ribbon colour by selected metric</span></div>
              <div className={styles.metricSwitch} role="group" aria-label="Circuit heatmap metric">
                {metricChoices.map((choice) => (
                  <button
                    className={styles.segButton}
                    type="button"
                    key={choice.value}
                    aria-pressed={heatMetric === choice.value}
                    onClick={() => setHeatMetric(choice.value)}
                  >{choice.label}</button>
                ))}
              </div>
            </div>
            <div
              className={styles.trackMap}
              role="application"
              aria-label="Circuit map; use arrow keys to move between track sections and hold Shift to extend selection"
              tabIndex={0}
              onKeyDown={onMapKeyDown}
            >
              <PlotView
                data={trackData}
                className={styles.trackMap}
                summary="Circuit path colored by measured section delta. Section labels and turn markers are available as focusable controls below."
                onClick={onMapClick}
                layout={{
                  margin: { t: 12, r: 12, b: 12, l: 12 },
                  showlegend: false,
                  xaxis: { visible: false, scaleanchor: "y", scaleratio: 1, fixedrange: true },
                  yaxis: { visible: false, fixedrange: true },
                  hovermode: "closest",
                }}
              />
            </div>
            <div className={styles.sectionMapButtons} role="listbox" aria-label="Track sections">
              {sections.map((section, index) => {
                const status = rowsById.get(section.id)?.team[driver]?.status ?? "neutral";
                return <button
                  type="button"
                  className={styles.sectionMapButton}
                  key={section.id}
                  role="option"
                  aria-selected={selectedSections.includes(section.id)}
                  aria-label={`${section.name}, ${status}`}
                  data-kind={status}
                  onClick={(event) => chooseSection(section.id, event.shiftKey)}
                  title={`${section.name} · ${status}`}
                >{index + 1}</button>;
              })}
            </div>
            {activeRow && activeSection && (
              <div className={styles.detailPanel} aria-live="polite">
                <div className={styles.pageHead}>
                  <div><span className={styles.eyebrow}>Selected section</span><h2 className={styles.panelTitle}>{activeSection.name} <span className={styles.panelMeta}>· {activeSection.kind}</span></h2></div>
                  <button type="button" className={styles.subtleButton} onClick={onCompare}>Compare corner →</button>
                </div>
                <div className={styles.detailGrid}>
                  <div className={styles.detailMetric}><span>Loss to reference</span><b className={styles.metricValue}>{activeRow.team[driver]?.loss_to_best_s.toFixed(3) ?? "—"} s</b></div>
                  <div className={styles.detailMetric}><span>Reference driver</span><b className={styles.metricValue}>{activeRow.best_driver}</b></div>
                  <div className={styles.detailMetric}><span>Field position</span><b className={styles.metricValue}>{activeRow.team[driver]?.field_position ?? "—"}</b></div>
                  <div className={styles.detailMetric}><span>Measured pace status</span><b className={styles.metricValue}>{activeRow.team[driver]?.status ?? "not measured"}</b></div>
                  <div className={styles.detailMetric}><span>Supporting evidence</span><b className={styles.metricValue}>
                    {activeRow.support?.[driver]?.sessions ?? 1} sessions · {activeRow.support?.[driver]?.laps ?? 1} laps · {activeRow.support?.[driver]?.confidence ?? "low"} confidence
                  </b></div>
                </div>
                {activeRow.team[driver]?.cause_hint && <div className={styles.causeHint}>Inferred cause: {activeRow.team[driver]?.cause_hint} · not proof</div>}
                {activeRow.unfair_comparisons?.length ? <div className={styles.causeHint}>
                  Primary comparison: {activeRow.comparison_group?.compound_class} · {activeRow.comparison_group?.lap_type}. Separate cohort(s) excluded from this aggregate: {activeRow.unfair_comparisons.map((group) => `${group.compound_class}/${group.lap_type}`).join(", ")}.
                </div> : null}
                <details className={styles.technicalDetails}>
                  <summary>Per-lap evidence · {activeRow.per_lap_results?.length ?? 0} valid telemetry laps</summary>
                  <div className={styles.evidenceChips}>
                    {(activeRow.per_lap_results ?? []).map((lap, index) => (
                      <span className={styles.sourceChip} key={`${lap.session}-${lap.driver}-${lap.lap}-${index}`}>
                        {lap.session} · {lap.driver} L{lap.lap} · {lap.compound ?? "compound unknown"} age {lap.tyre_age ?? "—"} ·
                        {" "}{lap.metrics.time_s.toFixed(3)}s · entry/min/exit {lap.metrics.entry_kph.toFixed(1)}/{lap.metrics.min_kph.toFixed(1)}/{lap.metrics.exit_kph.toFixed(1)} km/h
                        · {lap.selected_for_comparison ? "selected" : "not selected"} · {lap.lap_validity}
                      </span>
                    ))}
                  </div>
                </details>
              </div>
            )}
          </div>
          <aside className={styles.trackSide}>
            <div className={styles.panel}>
              <div className={styles.panelHead}>
                <h2 className={styles.panelTitle}>Section loss ranking</h2>
                <span className={styles.panelMeta}>{driver || "Team not set"} · turns + straights</span>
              </div>
              <div className={styles.panelBody}>
                <div className={styles.screenActions}>
                  {(["loss", "section", "position"] as const).map((sort) => (
                    <button className={styles.segButton} type="button" key={sort} aria-pressed={sortBy === sort} onClick={() => setSortBy(sort)}>
                      {sort === "loss" ? "Loss" : sort === "section" ? "Section" : "Field"}
                    </button>
                  ))}
                </div>
              </div>
              <div className={styles.opportunityList} role="list" aria-label="Ranked opportunities">
                {opportunities.slice(0, 30).map((row, index) => {
                  const loss = row.team[driver]?.loss_to_best_s ?? 0;
                  return <button
                    key={row.section.id}
                    type="button"
                    className={styles.opportunityRow}
                    role="listitem"
                    aria-pressed={selectedSection === row.section.id}
                    onClick={(event) => chooseSection(row.section.id, event.shiftKey)}
                  >
                    <span className={styles.rank}>{String(index + 1).padStart(2, "0")}</span>
                    <span>
                      <span className={styles.rowTitle}>{row.section.name}</span>
                      <span className={styles.rowDetail}>Ref {row.best_driver} · P{row.team[driver]?.field_position ?? "—"} · {row.support?.[driver]?.sessions ?? 1} sessions / {row.support?.[driver]?.laps ?? 1} laps · {row.support?.[driver]?.confidence ?? "low"} confidence</span>
                    </span>
                    <span className={styles.tableNumber}>{loss.toFixed(3)}s</span>
                    <span className={styles.lossBar} aria-hidden="true">
                      <i className={`${styles.lossBarFill} ${barWidthClasses[Math.min(100, Math.max(5, Math.ceil((loss / largestLoss) * 20) * 5))] ?? styles.barWidth5}`} />
                    </span>
                  </button>;
                })}
                {!opportunities.length && <div className={styles.commandEmpty}>
                  {analysisLoading
                    ? "Section loss is calculating for the selected session."
                    : driver
                      ? `No section comparisons are available for ${driver} in the selected session scope.`
                      : "Select a team in settings to rank opportunities."}
                </div>}
              </div>
            </div>
            <div className={styles.panel}>
              <div className={styles.panelHead}><h2 className={styles.panelTitle}>Measured field</h2><span className={styles.panelMeta}>{Object.keys(circuit.drivers).length} drivers</span></div>
              <div className={styles.panelBody}>
                <div className={styles.driverChipRow}>
                  {Object.entries(circuit.drivers).slice(0, 6).map(([code, details], index) => (
                    <span className={styles.driverToggle} key={code} title={details.team}>
                      <i className={`${styles.driverLine} ${driverToneClasses[teamColorIndex(details.team)] ?? styles.driverTone0}`} data-style={driverDash(index)} />
                      {code}
                    </span>
                  ))}
                </div>
                <p className={styles.summaryText}>Line patterns and driver labels accompany colour.</p>
              </div>
            </div>
          </aside>
        </div>
      )}
    </section>
  );
}
