import type { Data } from "plotly.js";
import PlotView from "../components/Plot";
import type { TyreResponse } from "../types";
import { EmptyState, ErrorState, LoadingState, ScreenHeader } from "./ScreenStates";
import styles from "./Screens.module.css";

interface TyreIntelligenceProps {
  data: TyreResponse | undefined;
  loading: boolean;
  error: unknown;
  retry: () => void;
  sessions: string[];
}

const compoundClass = (compound: string): string => {
  const normalized = compound.toLowerCase();
  if (normalized.includes("soft")) return styles.tireSoft;
  if (normalized.includes("medium")) return styles.tireMedium;
  if (normalized.includes("hard")) return styles.tireHard;
  return styles.tireOther;
};

export default function TyreIntelligence({
  data,
  loading,
  error,
  retry,
  sessions,
}: TyreIntelligenceProps) {
  const compounds = Object.keys(data?.compound_models ?? {});
  const maximumStint = Math.max(1, ...(data?.stints.map((row) => row.laps) ?? []));
  const includesRace = data?.sessions_used.some((session) => session.toLowerCase() === "race") ?? false;
  const sourceSummary = Object.entries(data?.sources_by_session ?? {})
    .map(([session, source]) => `${session}: ${source}`)
    .join(" · ");
  const fitData: Data[] = [];
  compounds.forEach((compound) => {
    const rows = data?.stints.filter((row) => row.compound === compound) ?? [];
    const model = data?.compound_models[compound];
    if (!model || !rows.length) return;
    fitData.push({
      type: "scatter",
      mode: "markers",
      x: rows.map((row) => row.laps),
      y: rows.map((row) => row.deg_s_per_lap),
      name: `${compound} · measured stint fit`,
      marker: { color: colorForCompound(compound), size: 9, line: { color: "#090b0e", width: 1 } },
      customdata: rows.map((row) => [row.driver, row.session ?? "Session", row.stint, row.laps, row.source ?? "source unavailable"]),
      hovertemplate: "%{customdata[0]} · %{customdata[1]} · stint %{customdata[2]}<br>%{x} laps · %{y:.4f} s/lap<br>Source: %{customdata[4]}<extra></extra>",
    });
    fitData.push({
      type: "scatter",
      mode: "lines",
      x: [0, maximumStint],
      y: [model.deg_s_per_lap, model.deg_s_per_lap],
      name: `${compound} · compound median`,
      line: { color: colorForCompound(compound), dash: "dash", width: 2 },
      hovertemplate: `${compound} model median · %{y:.4f} s/lap<extra></extra>`,
    });
  });
  const driverRows = [...(data?.stints ?? [])].sort((a, b) =>
    (a.session ?? "").localeCompare(b.session ?? "") || a.driver.localeCompare(b.driver) || a.stint - b.stint,
  );

  return (
    <section className={styles.screen}>
      <ScreenHeader
        eyebrow="Tyre performance / degradation"
        title="Tyre Intelligence"
        subtitle="Cross-session stint fits · every rate is explicitly not fuel-corrected"
        actions={<span className={styles.tagAssumption}>Not fuel-corrected</span>}
      />
      {error ? <ErrorState error={error} retry={retry} /> : null}
      {loading && <LoadingState label="tyre stints from the selected completed sessions" />}
      {!sessions.length && !loading && <EmptyState title="No completed sessions selected" description="Select at least one completed, ingested session in Race Weekend to calculate tyre degradation." />}
      {data && data.sessions_used.length > 0 && (
        <div className={styles.screenStateRibbon} role="status">
          {includesRace ? "Race stints are included." : "Pre-race model from completed practice and qualifying stints; Race data is not included."}
          {" "}Sessions: {data.sessions_used.join(", ")}.
          {sourceSummary ? ` Sources: ${sourceSummary}.` : ""}
        </div>
      )}
      {data && (
        <>
          {!data.stints.length && <EmptyState
            title="No clean long-run fits"
            description={`No selected session contains a stint with at least five accurate laps and tyre-age observations. Sessions checked: ${data.sessions_used.join(", ") || "none"}.`}
          />}
          {data.stints.length > 0 && (
            <div className={styles.tyreGrid}>
              <article className={styles.panel}>
                <div className={styles.panelHead}>
                  <div><h2 className={styles.panelTitle}>Degradation fit cloud</h2><span className={styles.panelMeta}>x = observed stint laps · y = linear tyre-age lap-time slope</span></div>
                  <span className={styles.tagModel}>Fit line = compound median estimate</span>
                </div>
                <div className={styles.chartBox}>
                  <PlotView
                    className={styles.chartBox}
                    summary="Scatter of measured stint-specific degradation slopes and dashed compound median slope estimates."
                    data={fitData}
                    layout={{
                      height: 350,
                      xaxis: { title: { text: "Stint length (laps)" }, gridcolor: "#292f37" },
                      yaxis: { title: { text: "Degradation (s/lap)" }, gridcolor: "#292f37", zerolinecolor: "#66727d" },
                      hovermode: "closest",
                    }}
                  />
                </div>
              </article>
              <article className={styles.panel}>
                <div className={styles.panelHead}><h2 className={styles.panelTitle}>Compound pace model</h2><span className={styles.panelMeta}>measured fits</span></div>
                <div className={styles.dataTableWrap}>
                  <table className={styles.dataTable}>
                    <thead><tr><th>Compound</th><th>Base s/lap</th><th>Deg s/lap</th><th>Stints</th></tr></thead>
                    <tbody>{compounds.map((compound) => {
                      const model = data.compound_models[compound]!;
                      return <tr key={compound}>
                        <td><span className={`${styles.compoundDot} ${compoundClass(compound)}`} />{compound}</td>
                        <td className={styles.tableNumber}>{model.base_s.toFixed(3)}</td>
                        <td className={styles.tableNumber}>{model.deg_s_per_lap.toFixed(4)}</td>
                        <td className={styles.tableNumber}>{model.n_stints}</td>
                      </tr>;
                    })}</tbody>
                  </table>
                </div>
                <div className={styles.panelBody}><span className={styles.tagAssumption}>Raw slopes understate tyre wear; fuel is unknown</span></div>
              </article>
            </div>
          )}
          {data.stints.length > 0 && (
            <article className={`${styles.panel} ${styles.spacedPanel}`}>
              <div className={styles.panelHead}><div><h2 className={styles.panelTitle}>Observed stint lengths</h2><span className={styles.panelMeta}>Gantt-like count view · absolute race-lap start is not exposed by the API</span></div><span className={styles.tagMeasured}>Lap counts measured</span></div>
              <div className={styles.stintTimeline}>
                {driverRows.map((row) => (
                  <div className={styles.stintRow} key={`${row.driver}-${row.stint}`}>
                    <span className={styles.inlineCode}>{row.driver}</span>
                    <span className={styles.stintLabel}>{row.session ?? "Session"} · ST{row.stint} · {row.compound}</span>
                    <div className={styles.stintTrack} aria-label={`${row.driver} stint ${row.stint}, ${row.laps} laps`}>
                      <svg width="100%" height="12" aria-hidden="true">
                        <rect className={compoundClass(row.compound)} width={`${(row.laps / maximumStint) * 100}%`} height="12" rx="2" />
                      </svg>
                    </div>
                    <span className={styles.tableNumber}>{row.laps} laps</span>
                    <span className={styles.panelMeta}>{row.deg_s_per_lap.toFixed(4)} s/lap</span>
                  </div>
                ))}
              </div>
            </article>
          )}
          <div className={styles.summaryText}>{data.limitations.join(" ")}</div>
        </>
      )}
    </section>
  );
}

function colorForCompound(compound: string): string {
  const normalized = compound.toLowerCase();
  if (normalized.includes("soft")) return "#e85a64";
  if (normalized.includes("medium")) return "#e8c451";
  if (normalized.includes("hard")) return "#d7dce2";
  return "#6c8ca4";
}
