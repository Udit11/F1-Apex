import { useMemo, useState } from "react";
import type { Data, Layout } from "plotly.js";
import PlotView from "../components/Plot";
import { useUiStore } from "../state/uiStore";
import { driverDash, teamColor } from "../utils/colors";
import type { CircuitResponse, DriverMetric, SectionAnalysis, TraceResponse } from "../types";
import { EmptyState, ErrorState, LoadingState, ScreenHeader } from "./ScreenStates";
import styles from "./Screens.module.css";

interface CornerComparisonProps {
  circuit: CircuitResponse | undefined;
  analysis: SectionAnalysis[] | undefined;
  traces: TraceResponse | undefined;
  drivers: string[];
  teamDrivers: string[];
  prospects: string[];
  reference: string | undefined;
  selectedSection: string | null;
  traceLoading: boolean;
  error: unknown;
  retry: () => void;
  onSelectSection: () => void;
  onToggleDriver: (driver: string) => void;
}

const channelDefinitions = [
  { channel: "Speed", label: "SPEED", unit: "km/h", axis: "y", range: undefined as [number, number] | undefined },
  { channel: "Throttle", label: "THROTTLE", unit: "%", axis: "y2", range: [0, 100] as [number, number] },
  { channel: "Brake", label: "BRAKE", unit: "input", axis: "y3", range: [0, 1] as [number, number] },
  { channel: "nGear", label: "GEAR", unit: "gear", axis: "y4", range: [0, 9] as [number, number] },
  { channel: "Delta", label: "DELTA TIME", unit: "s · speed-integrated", axis: "y5", range: undefined as [number, number] | undefined },
] as const;
const metricSortColumns = [
  { key: "driver", label: "Driver" },
  { key: "brake_point_m_before_entry", label: "Brake point" },
  { key: "entry_kph", label: "Entry km/h" },
  { key: "min_kph", label: "Min km/h" },
  { key: "exit_kph", label: "Exit km/h" },
  { key: "throttle_pickup_m_after_apex", label: "Throttle pickup" },
  { key: "apex_gear", label: "Apex gear" },
  { key: "time_s", label: "Section time" },
] as const;
type MetricSortColumn = typeof metricSortColumns[number]["key"];
type SortDirection = "asc" | "desc";

function deltaFromSpeed(distance: number[], speed: number[], referenceDistance: number[], referenceSpeed: number[]): number[] {
  const count = Math.min(distance.length, speed.length, referenceDistance.length, referenceSpeed.length);
  const result = [0];
  for (let index = 1; index < count; index += 1) {
    const ownDistance = (distance[index] ?? 0) - (distance[index - 1] ?? 0);
    const referenceStep = (referenceDistance[index] ?? 0) - (referenceDistance[index - 1] ?? 0);
    const ownVelocity = Math.max(1, (speed[index] ?? 0) / 3.6);
    const referenceVelocity = Math.max(1, (referenceSpeed[index] ?? 0) / 3.6);
    const ownTime = ownDistance / ownVelocity;
    const referenceTime = referenceStep / referenceVelocity;
    result.push((result[index - 1] ?? 0) + ownTime - referenceTime);
  }
  return result;
}

function lineDashStyle(index: number): "solid" | "dash" | "dot" | "longdash" {
  return driverDash(index);
}

function sortValue(driver: string, metric: DriverMetric | undefined, column: MetricSortColumn): number | string | null {
  if (column === "driver") return driver;
  if (!metric) return null;
  const value = metric[column];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export default function CornerComparison({
  circuit,
  analysis,
  traces,
  drivers,
  teamDrivers,
  prospects,
  reference,
  selectedSection,
  traceLoading,
  error,
  retry,
  onSelectSection,
  onToggleDriver,
}: CornerComparisonProps) {
  const selectedDriverCodes = useUiStore((state) => state.selectedDrivers);
  const setSelectedSection = useUiStore((state) => state.setSelectedSection);
  const setSelectedSections = useUiStore((state) => state.setSelectedSections);
  const [requestedSession, setRequestedSession] = useState<string | null>(null);
  const [sortColumn, setSortColumn] = useState<MetricSortColumn>("time_s");
  const [sortDirection, setSortDirection] = useState<SortDirection>("desc");
  const selected = useMemo(() => [...new Set([...(reference ? [reference] : []), ...selectedDriverCodes])], [reference, selectedDriverCodes]);
  const section = circuit?.sections.find((item) => item.id === selectedSection);
  const isCorner = section?.kind === "corner";
  const corners = circuit?.sections.filter((item) => item.kind === "corner") ?? [];
  const row = analysis?.find((item) => item.section.id === selectedSection);
  const metricEntries: Array<[string, DriverMetric | undefined]> = row
    ? [...new Set([...Object.keys(row.metrics), ...drivers, ...teamDrivers, ...prospects, ...(reference ? [reference] : [])])]
      .map((driver) => [driver, row.metrics[driver]])
    : [];
  const sortedMetrics = metricEntries.sort(([leftDriver, leftMetric], [rightDriver, rightMetric]) => {
    const leftValue = sortValue(leftDriver, leftMetric, sortColumn);
    const rightValue = sortValue(rightDriver, rightMetric, sortColumn);
    if (leftValue === null) return rightValue === null ? leftDriver.localeCompare(rightDriver) : 1;
    if (rightValue === null) return -1;
    const comparison = typeof leftValue === "string" && typeof rightValue === "string"
      ? leftValue.localeCompare(rightValue)
      : Number(leftValue) - Number(rightValue);
    return comparison * (sortDirection === "asc" ? 1 : -1) || leftDriver.localeCompare(rightDriver);
  });
  const tracesBySession = traces?.scope_traces.length
    ? traces.scope_traces
    : Object.entries(traces?.traces ?? {}).map(([driver, trace]) => ({
      driver, session: "Browse", lap: null, compound: null, tyre_age: null, trace,
    }));
  const availableSessions = [...new Set(tracesBySession.map((item) => item.session))];
  const activeSession = requestedSession && availableSessions.includes(requestedSession)
    ? requestedSession
    : availableSessions[availableSessions.length - 1] ?? null;
  const selectedTraces = tracesBySession.filter((item) =>
    selected.includes(item.driver) && item.session === activeSession
  );
  const chartData: Data[] = [];
  selectedTraces.forEach(({ driver, session, trace }, driverIndex) => {
    const referenceTrace = reference
      ? selectedTraces.find((item) => item.session === session && item.driver === reference)?.trace
      : undefined;
    channelDefinitions.forEach((definition) => {
      let values = trace[definition.channel as keyof typeof trace];
      if (definition.channel === "Delta" && referenceTrace?.Speed && trace.Speed) {
        values = driver === reference
          ? trace.Distance.map(() => 0)
          : deltaFromSpeed(trace.Distance, trace.Speed, referenceTrace.Distance, referenceTrace.Speed);
      }
      if (!values || definition.channel === "Delta" && !referenceTrace?.Speed) return;
      const distances = trace.Distance.slice(0, values.length);
      if (section) {
        const indexes = distances.map((distance, index) => distance >= section.start && distance <= section.end ? index : -1).filter((index) => index >= 0);
        distances.splice(0, distances.length, ...indexes.map((index) => distances[index] ?? 0));
        values = indexes.map((index) => values?.[index] ?? 0);
      }
      chartData.push({
        type: "scatter",
        mode: "lines",
        x: distances,
        y: values,
        yaxis: definition.axis,
        name: driver,
        legendgroup: driver,
        showlegend: definition.channel === "Speed",
        line: {
          color: teamColor(circuit?.drivers[driver]?.team ?? driver),
          dash: lineDashStyle(driverIndex),
          width: driver === reference ? 2.8 : 1.8,
        },
        hovertemplate: `%{x:.0f} m · %{y:.2f} ${definition.unit}<extra>${driver} · ${session}</extra>`,
      });
    });
  });

  const sectionShapes: NonNullable<Layout["shapes"]> = section ? [
    { type: "line", x0: section.start, x1: section.start, y0: 0, y1: 1, yref: "paper", line: { color: "#e6b450", dash: "dash", width: 1 } },
    ...(section.apex !== undefined ? [{ type: "line" as const, x0: section.apex, x1: section.apex, y0: 0, y1: 1, yref: "paper" as const, line: { color: "#55a9e8", dash: "dot" as const, width: 1 } }] : []),
    { type: "line", x0: section.end, x1: section.end, y0: 0, y1: 1, yref: "paper", line: { color: "#e6b450", dash: "dash", width: 1 } },
  ] : [];
  const chartLayout: Partial<Layout> = {
    height: 490,
    margin: { t: 12, r: 12, b: 38, l: 54 },
    grid: { rows: 5, columns: 1, pattern: "independent" },
    hovermode: "x unified",
    shapes: sectionShapes,
    xaxis: { domain: [0, 1], anchor: "y5", title: { text: "Distance (m)" }, gridcolor: "#292f37", showticklabels: true },
    yaxis: { domain: [0.82, 1], title: { text: "km/h" }, gridcolor: "#292f37" },
    yaxis2: { domain: [0.62, 0.79], title: { text: "%" }, gridcolor: "#292f37", range: [0, 100] },
    yaxis3: { domain: [0.42, 0.59], title: { text: "brake" }, gridcolor: "#292f37", range: [0, 1] },
    yaxis4: { domain: [0.22, 0.39], title: { text: "gear" }, gridcolor: "#292f37", range: [0, 9], dtick: 2 },
    yaxis5: { domain: [0, 0.19], title: { text: "Δ s" }, gridcolor: "#292f37", zerolinecolor: "#66727d" },
    showlegend: true,
    legend: { orientation: "h", y: 1.16, x: 0 },
  };
  const missingChannels = selectedTraces.map(({ driver, session, trace }) => ({
    driver: `${driver} (${session})`,
    missing: ["Speed", "Throttle", "Brake", "nGear"].filter((channel) => !trace[channel as keyof typeof trace]),
  })).filter((item) => item.missing.length);

  return (
    <section className={styles.screen}>
      <ScreenHeader
        eyebrow="Telemetry / synchronized comparison"
        title="Corner Comparison"
        subtitle={section ? `${section.name} · ${section.kind} · ${section.start.toFixed(0)}–${section.end.toFixed(0)} m` : "Select a section from Circuit Intelligence"}
        actions={<button className={styles.subtleButton} type="button" onClick={onSelectSection}>Choose section →</button>}
      />
      {error ? <ErrorState error={error} retry={retry} /> : null}
      {!section && <EmptyState title="No corner selected" description="Select a circuit section first. The comparison will use only telemetry returned for that section." action={<button className={styles.stateButton} type="button" onClick={onSelectSection}>Open circuit map</button>} />}
      {section && traceLoading && <LoadingState label={`${section.name} telemetry channels`} />}
      {section && !traceLoading && !traces && !error && <EmptyState title="Section traces unavailable" description="The selected section does not have trace data for the current drivers." />}
      {section && !traceLoading && traces && selectedTraces.length === 0 && !error && <EmptyState title="No traces in analysis scope" description="No selected driver has a valid lap in the chosen sessions and compound filter." />}
      {section && traces && (
        <>
          <div className={styles.compareLayout}>
            <article className={styles.panel}>
              <div className={styles.panelHead}>
                <div>
                  <h2 className={styles.panelTitle}>Linked telemetry channels</h2>
                  <span className={styles.panelMeta}>Charts show one session at a time; metrics use the selected session scope</span>
                </div>
                <div className={styles.chartHeaderControls}>
                  {availableSessions.length > 1 && (
                    <div className={styles.chartSessionControls} role="group" aria-label="Telemetry chart session">
                      {availableSessions.map((sessionName) => (
                        <button
                          className={styles.chartSessionButton}
                          type="button"
                          key={sessionName}
                          aria-pressed={sessionName === activeSession}
                          onClick={() => setRequestedSession(sessionName)}
                        >
                          {sessionName}
                        </button>
                      ))}
                    </div>
                  )}
                  <span className={styles.tagMeasured}>Δ from speed</span>
                </div>
              </div>
              <div className={styles.multiChart}>
                <PlotView data={chartData} layout={chartLayout} className={styles.multiChart} summary="Synchronized speed, throttle, brake, gear, and speed-integrated delta-time charts across the selected corner." />
              </div>
              <div className={styles.panelBody}>
                {activeSession && <p className={styles.summaryText}>Showing {selectedTraces.length} driver {selectedTraces.length === 1 ? "lap" : "laps"} · {activeSession} only</p>}
                <div className={styles.driverChipRow} role="group" aria-label="Toggle drivers in chart">
                  {reference && <span className={`${styles.driverToggle} ${styles.driverPinned}`} aria-label={`${reference} pinned reference`}>
                    <i className={`${styles.driverLine} ${styles[`driverTone${driverDashIndex(reference)}`]}`} />{reference} · reference
                  </span>}
                  {drivers.filter((driver) => driver !== reference).map((driver) => (
                    <button className={styles.driverToggle} type="button" key={driver} aria-pressed={selectedDriverCodes.includes(driver)} onClick={() => onToggleDriver(driver)}>
                      <i className={`${styles.driverLine} ${styles[`driverTone${driverDashIndex(driver)}`]}`} data-style={lineDashStyle(drivers.indexOf(driver))} />
                      {driver}
                    </button>
                  ))}
                </div>
                {missingChannels.length > 0 && <p className={styles.summaryText}>Partial channels: {missingChannels.map((item) => `${item.driver} missing ${item.missing.join(", ")}`).join(" · ")}</p>}
              </div>
            </article>
            <div className={styles.dashboardStack}>
              <article className={styles.panel}>
                <div className={styles.panelHead}><h2 className={styles.panelTitle}>Trajectory overlay</h2><span className={styles.panelMeta}>GPS telemetry</span></div>
                <div className={styles.trajectoryChart}>
                  <PlotView
                    className={styles.trajectoryChart}
                    summary="Selected drivers' GPS trajectories through the selected corner."
                    data={selectedTraces.flatMap(({ driver, session, trace }, index) => trace.X && trace.Y ? [{
                      type: "scatter" as const,
                      mode: "lines" as const,
                      x: trace.X,
                      y: trace.Y,
                      name: `${driver} · ${session}`,
                      line: { color: teamColor(circuit?.drivers[driver]?.team ?? driver), dash: lineDashStyle(index), width: 2 },
                    }] : [])}
                    layout={{
                      margin: { t: 5, r: 5, b: 5, l: 5 },
                      xaxis: { visible: false, scaleanchor: "y", scaleratio: 1 },
                      yaxis: { visible: false },
                      showlegend: false,
                      hovermode: "closest",
                    }}
                  />
                </div>
              </article>
              <article className={styles.panel}>
                <div className={styles.panelHead}><h2 className={styles.panelTitle}>Section markers</h2><span className={styles.panelMeta}>Distance from lap start</span></div>
                <div className={styles.panelBody}>
                  <div className={styles.keyValue}><span>Entry</span><span>{section.start.toFixed(0)} m</span></div>
                  <div className={styles.keyValue}><span>Apex</span><span>{section.apex?.toFixed(0) ?? "—"} m</span></div>
                  <div className={styles.keyValue}><span>Exit</span><span>{section.end.toFixed(0)} m</span></div>
                  <p className={styles.summaryText}>Chart hover is unified; zoom and pan operate on the shared x-axis.</p>
                </div>
              </article>
            </div>
          </div>
          <article className={styles.panel}>
            <div className={styles.panelHead}>
              <h2 className={styles.panelTitle}>{isCorner ? "Measured corner metrics" : "Measured section metrics"}</h2>
              <span className={styles.panelMeta}>Field values from the section-analysis response</span>
            </div>
            <div className={styles.cornerMetricControls}>
              <p className={styles.summaryText}>
                {isCorner
                  ? "Brake distance is before detected turn entry; apex gear is the most common across selected sessions. — means unavailable or no single gear was common."
                  : `Selected section: ${section?.name ?? "Unknown"} (${section?.kind ?? "section"}). Section ranking includes straights and turns; brake point, throttle pickup, and apex gear are corner-only. This circuit has ${corners.length} detected turn${corners.length === 1 ? "" : "s"}—choose one below.`}
              </p>
              <label className={styles.cornerPicker}>
                <span className={styles.fieldLabel}>Corner</span>
                <select
                  className={styles.textInput}
                  aria-label="Corner"
                  value={isCorner ? section?.id ?? "" : ""}
                  onChange={(event) => {
                    if (!event.currentTarget.value) return;
                    setSelectedSections([event.currentTarget.value]);
                    setSelectedSection(event.currentTarget.value);
                  }}
                >
                  <option value="" disabled>Choose a turn…</option>
                  {corners.map((corner) => <option key={corner.id} value={corner.id}>{corner.name}</option>)}
                </select>
              </label>
            </div>
            <div className={styles.dataTableWrap}>
              <table className={`${styles.dataTable} ${styles.cornerMetricTable}`}>
                <thead><tr>{metricSortColumns.map(({ key, label }) => (
                  <th
                    key={key}
                    aria-sort={sortColumn === key ? sortDirection === "asc" ? "ascending" : "descending" : "none"}
                    title={key === "apex_gear" ? "Most common measured gear at the apex across selected sessions" : undefined}
                  >
                    <button
                      type="button"
                      className={styles.sortButton}
                      aria-label={`Sort by ${label}`}
                      onClick={() => {
                        if (sortColumn === key) {
                          setSortDirection((current) => current === "asc" ? "desc" : "asc");
                        } else {
                          setSortColumn(key);
                          setSortDirection(key === "time_s" ? "desc" : "asc");
                        }
                      }}
                    >
                      {label}
                      <span className={styles.sortIndicator} aria-hidden="true">
                        {sortColumn === key ? sortDirection === "asc" ? "↑" : "↓" : "↕"}
                      </span>
                    </button>
                  </th>
                ))}</tr></thead>
                <tbody>
                  {sortedMetrics.map(([driver, metric]) => {
                    const isTeamDriver = teamDrivers.includes(driver);
                    const isProspect = prospects.includes(driver);
                    const isOverallBest = driver === reference;
                    const teamAccent = teamColor(circuit?.drivers[driver]?.team ?? driver);
                    const rowHighlight = isOverallBest
                      ? "rgba(246, 196, 83, 0.1)"
                      : isTeamDriver
                        ? `${teamAccent}18`
                        : isProspect
                          ? "rgba(185, 138, 255, 0.1)"
                          : undefined;
                    return <tr
                      key={driver}
                      data-team-driver={isTeamDriver || undefined}
                      data-prospect={isProspect || undefined}
                      data-overall-best={isOverallBest || undefined}
                      data-no-data={!metric || undefined}
                      style={rowHighlight ? { backgroundColor: rowHighlight } : undefined}
                    >
                      <td>
                        <span className={styles.inlineCode} style={{ color: isTeamDriver ? teamAccent : isProspect ? "#b98aff" : isOverallBest ? "#f6c453" : undefined }}>{driver}</span>
                        {isTeamDriver && <span className={`${styles.tag} ${styles.teamRoleTag}`} style={{ color: teamAccent, borderColor: teamAccent }}>Team</span>}
                        {isProspect && <span className={`${styles.tag} ${styles.prospectRoleTag}`}>Prospect</span>}
                        {isOverallBest && <span className={`${styles.tag} ${styles.bestRoleTag}`}>Best overall</span>}
                        {!metric && <span className={`${styles.tag} ${styles.missingRoleTag}`}>No data</span>}
                      </td>
                      <td className={styles.tableNumber}>{!metric ? "—" : !isCorner ? "Corner only" : metric.brake_point_m_before_entry == null ? "—" : `${metric.brake_point_m_before_entry.toFixed(0)} m`}</td>
                      <td className={styles.tableNumber}>{metric?.entry_kph.toFixed(1) ?? "—"}</td>
                      <td className={styles.tableNumber}>{metric?.min_kph.toFixed(1) ?? "—"}</td>
                      <td className={styles.tableNumber}>{metric?.exit_kph.toFixed(1) ?? "—"}</td>
                      <td className={styles.tableNumber}>{!metric ? "—" : !isCorner ? "Corner only" : metric.throttle_pickup_m_after_apex == null ? "—" : `${metric.throttle_pickup_m_after_apex.toFixed(0)} m`}</td>
                      <td className={styles.tableNumber}>{!metric ? "—" : !isCorner ? "Corner only" : metric.apex_gear ?? "—"}</td>
                      <td className={styles.tableNumber}>{metric ? `${metric.time_s.toFixed(3)}s` : "—"}</td>
                    </tr>
                  })}
                  {!row && <tr><td colSpan={8}>Metric analysis is not available for this section.</td></tr>}
                </tbody>
              </table>
            </div>
          </article>
        </>
      )}
    </section>
  );
}

function driverDashIndex(driver: string): number {
  let hash = 0;
  for (const character of driver) hash = (hash * 31 + character.charCodeAt(0)) | 0;
  return Math.abs(hash) % 12;
}
