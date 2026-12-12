import type { CircuitResponse, SectionAnalysis } from "../types";
import { pathExtent, pathRangeIndexes } from "../utils/trackPath";
import { EmptyState, ErrorState, LoadingState, ScreenHeader } from "./ScreenStates";
import styles from "./Screens.module.css";

interface OverviewProps {
  year: number | undefined;
  gp: string;
  session: string;
  teamName: string;
  teamDrivers: string[];
  circuit: CircuitResponse | undefined;
  analysis: SectionAnalysis[] | undefined;
  sessionReady: boolean;
  analysisReady: boolean;
  loading: boolean;
  error: unknown;
  analysisLoading: boolean;
  analysisError: unknown;
  retry: () => void;
  retryAnalysis: () => void;
  onNavigate: (page: "circuit" | "weekend") => void;
  onSelectSection: (section: string) => void;
}

function signed(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds)) return "—";
  return `${seconds > 0 ? "+" : ""}${seconds.toFixed(3)}s`;
}

export default function Overview({
  year,
  gp,
  session,
  teamName,
  teamDrivers,
  circuit,
  analysis,
  sessionReady,
  analysisReady,
  loading,
  error,
  analysisLoading,
  analysisError,
  retry,
  retryAnalysis,
  onNavigate,
  onSelectSection,
}: OverviewProps) {
  const firstDriver = teamDrivers[0];
  const teamMeta = circuit ? Object.entries(circuit.drivers)
    .filter(([, details]) => details.team === teamName)
    .sort((left, right) => left[1].lap_time_s - right[1].lap_time_s) : [];
  const teammateGap = teamMeta.length >= 2 ? teamMeta[1]![1].lap_time_s - teamMeta[0]![1].lap_time_s : undefined;
  const pole = circuit ? Math.min(...Object.values(circuit.drivers).map((driver) => driver.lap_time_s)) : undefined;
  const teamBest = teamMeta[0]?.[1].lap_time_s;
  const gapToPole = pole !== undefined && teamBest !== undefined ? teamBest - pole : undefined;
  const relevantRows = (analysis ?? []).filter((row) => firstDriver && row.team[firstDriver]);
  const biggestLoss = [...relevantRows].sort((a, b) =>
    (b.team[firstDriver!]?.loss_to_best_s ?? 0) - (a.team[firstDriver!]?.loss_to_best_s ?? 0))[0];
  const bestStrength = relevantRows
    .filter((row) => row.team[firstDriver!]?.status === "strength")
    .sort((a, b) => (a.team[firstDriver!]?.loss_to_best_s ?? 0) - (b.team[firstDriver!]?.loss_to_best_s ?? 0))[0];
  const topFive = [...relevantRows]
    .filter((row) => (row.team[firstDriver!]?.loss_to_best_s ?? 0) > 0)
    .sort((a, b) => (b.team[firstDriver!]?.loss_to_best_s ?? 0) - (a.team[firstDriver!]?.loss_to_best_s ?? 0))
    .slice(0, 5);
  const benchmark = circuit ? Object.keys(circuit.drivers).map((driver) => {
    const gaps = (analysis ?? []).flatMap((row) => {
      const gap = row.metrics[driver]?.time_s - row.metrics[row.best_driver]?.time_s;
      return Number.isFinite(gap) ? [gap] : [];
    });
    const average = gaps.length ? gaps.reduce((sum, value) => sum + value, 0) / gaps.length : undefined;
    return { driver, team: circuit.drivers[driver]?.team ?? "Unknown", average };
  }).filter((row) => row.average !== undefined).sort((a, b) => a.average! - b.average!).slice(0, 6) : [];
  const maxBenchmark = Math.max(0.001, ...benchmark.map((row) => row.average ?? 0));
  const path = circuit?.path;
  const xs = path?.X ?? [];
  const ys = path?.Y ?? [];
  const { min: xMin, max: xMax } = pathExtent(xs);
  const { min: yMin, max: yMax } = pathExtent(ys);
  const scale = (value: number, min: number, max: number, size: number) =>
    12 + ((value - min) / Math.max(1, max - min)) * (size - 24);
  const polyline = (indexes: number[]) => indexes
    .map((index) => `${scale(xs[index] ?? 0, xMin, xMax, 420)},${260 - scale(ys[index] ?? 0, yMin, yMax, 260)}`)
    .join(" ");
  const isPending = !analysisReady;

  return (
    <section className={styles.screen}>
      <ScreenHeader
        eyebrow="Race engineering / live workspace"
        title="Overview"
        subtitle={`${year ?? "—"} · ${gp || "No Grand Prix selected"} · ${session || "No session selected"}${teamName ? ` · ${teamName}` : ""}`}
        actions={<button type="button" className={styles.subtleButton} onClick={() => onNavigate("weekend")}>Weekend status →</button>}
      />
      {isPending && <div className={styles.screenStateRibbon} role="status">No ingested sessions are included in the analysis scope yet.</div>}
      {error ? <ErrorState error={error} retry={retry} /> : null}
      {analysisError ? <ErrorState error={analysisError} retry={retryAnalysis} /> : null}
      {loading && !circuit && <LoadingState label="overview telemetry" />}
      {analysisLoading && circuit && <div className={styles.screenStateRibbon} role="status">Telemetry is ready; multi-session section comparisons are still calculating.</div>}
      {!circuit && analysisReady && !loading && !error && <EmptyState title="Circuit analysis is not available" description="No measured telemetry was returned for the analysis scope. Check the evidence drawer for known limitations." />}
      {circuit && !loading && !error && (
        <>
          <div className={styles.kpiGrid}>
            <article className={styles.kpi}>
              <span className={styles.kpiLabel}>Qualifying gap · teammate</span>
              <strong className={styles.number}>{signed(teammateGap)}</strong>
              <span className={styles.kpiFooter}><span>{teamMeta.length >= 2 ? `${teamMeta[0]![0]} vs ${teamMeta[1]![0]}` : "Two team laps required"}</span><span className={styles.tagMeasured}>Measured</span></span>
            </article>
            <article className={styles.kpi}>
              <span className={styles.kpiLabel}>Gap to pole</span>
              <strong className={styles.number}>{signed(gapToPole)}</strong>
              <span className={styles.kpiFooter}><span>Selected fastest lap vs field best</span><span className={styles.tagMeasured}>Measured</span></span>
            </article>
            <button type="button" className={`${styles.kpi} ${styles.drillCard}`} onClick={() => biggestLoss && onSelectSection(biggestLoss.section.id)}>
              <span className={styles.kpiLabel}>Largest section loss</span>
              <strong className={`${styles.number} ${styles.negative}`}>{biggestLoss ? `${biggestLoss.team[firstDriver ?? ""]?.loss_to_best_s.toFixed(3)}s` : analysisLoading ? "…" : "—"}</strong>
              <span className={styles.kpiFooter}><span>{biggestLoss?.section.name ?? (analysisLoading ? "Calculating section losses" : "No section loss measured")}</span><span>{biggestLoss?.best_driver ?? "—"}</span></span>
            </button>
            <button type="button" className={`${styles.kpi} ${styles.drillCard}`} onClick={() => bestStrength && onSelectSection(bestStrength.section.id)}>
              <span className={styles.kpiLabel}>Best strength section</span>
              <strong className={`${styles.number} ${styles.positive}`}>{bestStrength ? signed(bestStrength.team[firstDriver ?? ""]?.loss_to_best_s) : "—"}</strong>
              <span className={styles.kpiFooter}><span>{bestStrength?.section.name ?? "No measured strength"}</span><span>{firstDriver ?? "Set team"}</span></span>
            </button>
          </div>
          <div className={styles.dashboardGrid}>
            <div className={styles.dashboardStack}>
              <article className={styles.panel}>
                <div className={styles.panelHead}>
                  <div><h2 className={styles.panelTitle}>Circuit section heatmap</h2><span className={styles.panelMeta}>Measured section loss · click to open circuit intelligence</span></div>
                  <button className={styles.hoverLink} type="button" onClick={() => onNavigate("circuit")}>Open full map →</button>
                </div>
                {path && xs.length > 1 ? (
                  <svg className={styles.miniCircuitSvg} viewBox="0 0 420 260" role="img" aria-label="Measured circuit path by section time loss">
                    {circuit.sections.map((section) => {
                      const indexes = pathRangeIndexes(path.Distance, section.start, section.end);
                      if (indexes.length === 0) return null;
                      const loss = analysis?.find((row) => row.section.id === section.id)?.team[firstDriver ?? ""]?.loss_to_best_s;
                      const stroke = loss === undefined ? "#66727d" : loss > 0.03 ? "#f05a62" : loss < -0.03 ? "#38c78a" : "#66727d";
                      return <polyline
                        key={section.id}
                        points={polyline(indexes)}
                        fill="none"
                        stroke={stroke}
                        strokeWidth="8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />;
                    })}
                    <circle cx={scale(xs[0] ?? 0, xMin, xMax, 420)} cy={260 - scale(ys[0] ?? 0, yMin, yMax, 260)} r="5" fill="#ef343a" />
                  </svg>
                ) : <div className={styles.panelBody}><p className={styles.summaryText}>Track coordinates were not returned for this session.</p></div>}
              </article>
              <article className={styles.panel}>
                <div className={styles.panelHead}><h2 className={styles.panelTitle}>Competitor benchmark · section delta</h2><span className={styles.panelMeta}>mean vs each section reference</span></div>
                <div className={styles.panelBody}>
                  {benchmark.length ? benchmark.map((row) => (
                    <div className={styles.benchmarkRow} key={row.driver} title={row.team}>
                      <strong>{row.driver}</strong>
                      <div className={styles.benchmarkTrack}><svg width="100%" height="5" aria-hidden="true"><rect width={`${Math.max(2, ((row.average ?? 0) / maxBenchmark) * 100)}%`} height="5" fill="#55a9e8" /></svg></div>
                      <span className={styles.tableNumber}>{(row.average ?? 0).toFixed(3)}s</span>
                    </div>
                  )                  ) : <p className={styles.summaryText}>{analysisLoading ? "Section benchmark is calculating." : "Section benchmark data is unavailable."}</p>}
                </div>
              </article>
            </div>
            <div className={styles.dashboardStack}>
              <article className={styles.panel}>
                <div className={styles.panelHead}><h2 className={styles.panelTitle}>Top opportunities</h2><span className={styles.panelMeta}>ranked by measured gap</span></div>
                <div className={styles.panelBody}>
                  {topFive.length ? <div className={styles.suggestionList}>
                    {topFive.map((row, index) => (
                      <button className={styles.suggestionButton} key={row.section.id} type="button" onClick={() => onSelectSection(row.section.id)}>
                        <span><span className={styles.rowTitle}>{String(index + 1).padStart(2, "0")} · {row.section.name}</span><span className={styles.rowDetail}>Reference {row.best_driver} · {row.team[firstDriver ?? ""]?.cause_hint ? "inferred hint" : "no cause isolated"}</span></span>
                        <span className={`${styles.tableNumber} ${styles.negative}`}>{row.team[firstDriver ?? ""]?.loss_to_best_s.toFixed(3)}s</span>
                      </button>
                    ))}
                  </div> : <p className={styles.summaryText}>{analysisLoading ? "Ranking section opportunities…" : "No positive team section gaps are measured in this session."}</p>}
                </div>
              </article>
              <article className={styles.panel}>
                <div className={styles.panelHead}><h2 className={styles.panelTitle}>Weekend pulse</h2><span className={styles.panelMeta}>session timeline above</span></div>
                <div className={styles.panelBody}>
                  <div className={styles.weekendSummary}>
                    <div className={styles.keyValue}><span>Event</span><span>{gp || "—"}</span></div>
                    <div className={styles.keyValue}><span>Selected</span><span>{session || "—"}</span></div>
                    <div className={styles.keyValue}><span>Data status</span><span>{sessionReady ? "BROWSE INGESTED" : analysisReady ? "SCOPE READY" : "WAITING"}</span></div>
                  </div>
                  <p className={styles.summaryText}>Session states and local start times are shown in the timeline strip.</p>
                  <button type="button" className={styles.hoverLink} onClick={() => onNavigate("weekend")}>Open weekend detail →</button>
                </div>
              </article>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
