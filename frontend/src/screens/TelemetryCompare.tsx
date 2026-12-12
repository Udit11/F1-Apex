import { useEffect, useMemo, useState } from "react";
import type { Data, Layout } from "plotly.js";
import PlotView from "../components/Plot";
import { useTelemetryCoach, useTelemetryComparison, useTelemetryLaps } from "../hooks/useApexQueries";
import { teamColor } from "../utils/colors";
import type { AiModelsResponse, CircuitResponse, TelemetryLapChoice } from "../types";
import { EmptyState, ErrorState, LoadingState, ScreenHeader } from "./ScreenStates";
import styles from "./Screens.module.css";

interface TelemetryCompareProps {
  year: number;
  gp: string;
  session: string;
  circuit: CircuitResponse | undefined;
  drivers: string[];
  teamDrivers: string[];
  selectedModel: string | null;
  onModelChange: (model: string | null) => void;
  models: AiModelsResponse | undefined;
  modelsLoading: boolean;
  modelsError: unknown;
  retryModels: () => void;
  circuitLoading: boolean;
  circuitError: unknown;
  retryCircuit: () => void;
}

const channels = [
  {
    key: "Speed",
    title: "Corner speed",
    unit: "km/h",
    explanation: "Compare speed through entry, apex and exit. A stronger exit can help acceleration onto the next section.",
  },
  {
    key: "Throttle",
    title: "Throttle application",
    unit: "%",
    explanation: "Compare how each driver reapplies throttle after the apex; the trace shows timing, not the cause of a difference.",
  },
  {
    key: "Brake",
    title: "Brake input",
    unit: "signal",
    explanation: "Compare brake onset and release through the corner. This is the recorded brake signal, not stopping force.",
  },
  {
    key: "nGear",
    title: "Gear selection",
    unit: "gear",
    explanation: "See downshifts on entry and upshifts on exit to compare how each lap is geared through the turn.",
  },
] as const;

function lapLabel(choice: TelemetryLapChoice): string {
  const time = choice.lap_time_s === null ? "time unavailable" : `${choice.lap_time_s.toFixed(3)}s`;
  const tyre = choice.compound ? ` · ${choice.compound}` : "";
  const age = choice.tyre_age === null ? "" : ` · tyre age ${choice.tyre_age}`;
  const validity = choice.lap_validity === "unknown" ? " · validity unverified" : "";
  return `Lap ${choice.lap} · ${time}${tyre}${age}${validity}`;
}

function sectionMetric(value: number | null | undefined, unit = ""): string {
  return value == null ? "—" : `${value.toFixed(1)}${unit}`;
}

export default function TelemetryCompare({
  year,
  gp,
  session,
  circuit,
  drivers,
  teamDrivers,
  selectedModel,
  onModelChange,
  models,
  modelsLoading,
  modelsError,
  retryModels,
  circuitLoading,
  circuitError,
  retryCircuit,
}: TelemetryCompareProps) {
  const availableDrivers = useMemo(
    () => [...new Set(drivers)].sort((left, right) => left.localeCompare(right)),
    [drivers],
  );
  const teamCandidates = useMemo(
    () => teamDrivers.filter((driver) => availableDrivers.includes(driver)),
    [availableDrivers, teamDrivers],
  );
  const corners = useMemo(
    () => circuit?.sections.filter((section) => section.kind === "corner") ?? [],
    [circuit],
  );
  const [driver, setDriver] = useState("");
  const [referenceDriver, setReferenceDriver] = useState("");
  const [sectionId, setSectionId] = useState("");
  const [lap, setLap] = useState<number>();
  const [referenceLap, setReferenceLap] = useState<number>();
  const coach = useTelemetryCoach();

  useEffect(() => {
    if (!availableDrivers.includes(driver)) {
      setDriver(teamCandidates[0] ?? availableDrivers[0] ?? "");
    }
    if (!availableDrivers.includes(referenceDriver) || referenceDriver === driver) {
      setReferenceDriver(
        teamCandidates.find((candidate) => candidate !== driver)
          ?? availableDrivers.find((candidate) => candidate !== driver)
          ?? "",
      );
    }
  }, [availableDrivers, driver, referenceDriver, teamCandidates]);

  useEffect(() => {
    if (!corners.some((corner) => corner.id === sectionId)) {
      setSectionId(corners[0]?.id ?? "");
    }
  }, [corners, sectionId]);

  const lapChoicesQuery = useTelemetryLaps(
    year,
    gp,
    session,
    sectionId,
    driver && referenceDriver && driver !== referenceDriver ? [driver, referenceDriver] : [],
    Boolean(circuit && sectionId),
  );
  const lapChoices = lapChoicesQuery.data?.laps ?? {};
  const driverLaps = lapChoices[driver] ?? [];
  const referenceLaps = lapChoices[referenceDriver] ?? [];

  useEffect(() => {
    if (!driverLaps.some((choice) => choice.lap === lap)) {
      setLap([...driverLaps].sort((left, right) =>
        (left.lap_time_s ?? Number.POSITIVE_INFINITY) - (right.lap_time_s ?? Number.POSITIVE_INFINITY),
      )[0]?.lap);
    }
  }, [driverLaps, lap]);

  useEffect(() => {
    if (!referenceLaps.some((choice) => choice.lap === referenceLap)) {
      setReferenceLap([...referenceLaps].sort((left, right) =>
        (left.lap_time_s ?? Number.POSITIVE_INFINITY) - (right.lap_time_s ?? Number.POSITIVE_INFINITY),
      )[0]?.lap);
    }
  }, [referenceLaps, referenceLap]);

  const comparisonQuery = useTelemetryComparison(
    year,
    gp,
    session,
    sectionId,
    driver,
    lap,
    referenceDriver,
    referenceLap,
    Boolean(session && circuit),
  );
  const comparison = comparisonQuery.data;
  const selectedCorner = corners.find((corner) => corner.id === sectionId);
  const coachingRequest = coach.variables;
  const responseMatchesSelection = Boolean(coachingRequest
    && coachingRequest.driver === driver
    && coachingRequest.reference_driver === referenceDriver
    && coachingRequest.lap === lap
    && coachingRequest.reference_lap === referenceLap
    && coachingRequest.section_id === sectionId
    && coachingRequest.session === session);

  function channelData(channel: typeof channels[number]): Data[] {
    if (!comparison) return [];
    return [comparison.driver, comparison.reference].flatMap((entry, driverIndex) => {
      const values = entry.trace[channel.key];
      if (!values) return [];
      return [{
        type: "scatter" as const,
        mode: "lines" as const,
        x: entry.trace.Distance.slice(0, values.length),
        y: values,
        name: entry.metadata.driver,
        line: {
          color: teamColor(circuit?.drivers[entry.metadata.driver]?.team ?? entry.metadata.driver),
          dash: driverIndex === 0 ? "solid" as const : "dash" as const,
          width: 2,
        },
        hovertemplate: `%{x:.0f} m · %{y:.1f} ${channel.unit}<extra>${entry.metadata.driver} · lap ${entry.metadata.lap}</extra>`,
      }];
    });
  }

  function channelLayout(channel: typeof channels[number]): Partial<Layout> {
    return {
      height: 280,
      margin: { t: 30, r: 12, b: 42, l: 48 },
      hovermode: "x unified",
      shapes: selectedCorner ? [
        { type: "line", x0: selectedCorner.start, x1: selectedCorner.start, y0: 0, y1: 1, yref: "paper", line: { color: "#e6b450", dash: "dash", width: 1 } },
        ...(selectedCorner.apex === undefined ? [] : [
          { type: "line" as const, x0: selectedCorner.apex, x1: selectedCorner.apex, y0: 0, y1: 1, yref: "paper" as const, line: { color: "#55a9e8", dash: "dot" as const, width: 1 } },
        ]),
        { type: "line", x0: selectedCorner.end, x1: selectedCorner.end, y0: 0, y1: 1, yref: "paper", line: { color: "#e6b450", dash: "dash", width: 1 } },
      ] : [],
      xaxis: { title: { text: "Distance (m)" }, gridcolor: "#292f37" },
      yaxis: {
        title: { text: channel.unit },
        gridcolor: "#292f37",
        ...(channel.key === "Throttle" ? { range: [0, 100] as [number, number] } : {}),
        ...(channel.key === "Brake" ? { range: [0, 1] as [number, number] } : {}),
        ...(channel.key === "nGear" ? { range: [0, 9] as [number, number], dtick: 2 } : {}),
      },
      legend: { orientation: "h", y: 1.2, x: 0 },
    };
  }

  function requestCoaching() {
    if (!selectedCorner || lap === undefined || referenceLap === undefined || !driver || !referenceDriver) return;
    coach.mutate({
      year,
      gp,
      session,
      section_id: selectedCorner.id,
      driver,
      lap,
      reference_driver: referenceDriver,
      reference_lap: referenceLap,
      model: selectedModel ?? undefined,
    });
  }

  return (
    <section className={styles.screen}>
      <ScreenHeader
        eyebrow="Telemetry / selected-lap coaching"
        title="Telemetry Compare"
        subtitle={`${gp} · ${session || "No ingested session"} · compare one driver's corner to another`}
      />
      {circuitError ? <ErrorState error={circuitError} retry={retryCircuit} /> : null}
      {circuitLoading && <LoadingState label="circuit and corner telemetry" />}
      {!session && !circuitLoading && <EmptyState title="No ingested session" description="Choose a completed, telemetry-ready session from the context switcher." />}
      {circuit && (
        <>
          <article className={styles.panel}>
            <div className={styles.panelHead}>
              <div>
                <h2 className={styles.panelTitle}>Select laps to compare</h2>
                <span className={styles.panelMeta}>Stored laps must cover the selected corner; legacy lap validity may be unverified</span>
              </div>
            </div>
            <div className={styles.telemetryFilters}>
              <label className={styles.telemetryField}>
                <span className={styles.fieldLabel}>Driver to improve</span>
                <select
                  className={styles.telemetrySelect}
                  aria-label="Driver to improve"
                  value={driver}
                  onChange={(event) => {
                    const next = event.currentTarget.value;
                    setDriver(next);
                    setLap(undefined);
                    if (next === referenceDriver) {
                      setReferenceDriver(availableDrivers.find((candidate) => candidate !== next) ?? "");
                      setReferenceLap(undefined);
                    }
                  }}
                >
                  {availableDrivers.map((code) => <option key={code} value={code}>{code}</option>)}
                </select>
              </label>
              <label className={styles.telemetryField}>
                <span className={styles.fieldLabel}>Reference driver</span>
                <select
                  className={styles.telemetrySelect}
                  aria-label="Reference driver"
                  value={referenceDriver}
                  onChange={(event) => {
                    setReferenceDriver(event.currentTarget.value);
                    setReferenceLap(undefined);
                  }}
                >
                  {availableDrivers.filter((code) => code !== driver).map((code) => <option key={code} value={code}>{code}</option>)}
                </select>
              </label>
              <label className={styles.telemetryField}>
                <span className={styles.fieldLabel}>{driver || "Target"} lap</span>
                <select
                  className={styles.telemetrySelect}
                  aria-label="Lap for target driver"
                  value={lap ?? ""}
                  disabled={!driverLaps.length}
                  onChange={(event) => setLap(Number(event.currentTarget.value))}
                >
                  {!driverLaps.length && <option value="">No valid laps</option>}
                  {driverLaps.map((choice) => <option key={choice.lap} value={choice.lap}>{lapLabel(choice)}</option>)}
                </select>
              </label>
              <label className={styles.telemetryField}>
                <span className={styles.fieldLabel}>{referenceDriver || "Reference"} lap</span>
                <select
                  className={styles.telemetrySelect}
                  aria-label="Lap for reference driver"
                  value={referenceLap ?? ""}
                  disabled={!referenceLaps.length}
                  onChange={(event) => setReferenceLap(Number(event.currentTarget.value))}
                >
                  {!referenceLaps.length && <option value="">No valid laps</option>}
                  {referenceLaps.map((choice) => <option key={choice.lap} value={choice.lap}>{lapLabel(choice)}</option>)}
                </select>
              </label>
              <label className={styles.telemetryField}>
                <span className={styles.fieldLabel}>Corner</span>
                <select
                  className={styles.telemetrySelect}
                  aria-label="Corner"
                  value={sectionId}
                  onChange={(event) => {
                    setSectionId(event.currentTarget.value);
                    setLap(undefined);
                    setReferenceLap(undefined);
                  }}
                >
                  {corners.map((corner) => <option key={corner.id} value={corner.id}>{corner.name}</option>)}
                </select>
              </label>
            </div>
            {lapChoicesQuery.isLoading && <p className={styles.telemetryNotice}>Finding valid laps for this corner…</p>}
            {lapChoicesQuery.error && <ErrorState error={lapChoicesQuery.error} retry={() => void lapChoicesQuery.refetch()} />}
            {!availableDrivers.length && <p className={styles.telemetryNotice}>No drivers with session telemetry are available.</p>}
            {corners.length === 0 && <p className={styles.telemetryNotice}>No corners were detected in this session's telemetry.</p>}
          </article>

          <div className={styles.telemetryLayout}>
            <div className={styles.telemetryMain}>
              {comparisonQuery.error && <ErrorState error={comparisonQuery.error} retry={() => void comparisonQuery.refetch()} />}
              {comparisonQuery.isLoading && <LoadingState label="selected-lap telemetry" />}
              {comparison && (
                <>
                  <article className={styles.panel}>
                    <div className={styles.panelHead}>
                      <div>
                        <h2 className={styles.panelTitle}>{comparison.section.name} · synchronized telemetry</h2>
                        <span className={styles.panelMeta}>Solid: {comparison.driver.metadata.driver} · dashed: {comparison.reference.metadata.driver}</span>
                      </div>
                      <span className={styles.tagMeasured}>Measured laps</span>
                    </div>
                    <div className={styles.telemetryCharts}>
                      {channels.map((channel) => {
                        const data = channelData(channel);
                        return (
                          <article className={`${styles.panel} ${styles.telemetrySignalCard}`} key={channel.key}>
                            <div className={styles.panelHead}>
                              <h3 className={styles.panelTitle}>{channel.title}</h3>
                              <span className={styles.panelMeta}>{channel.unit}</span>
                            </div>
                            <p className={styles.telemetryInterpretation}>{channel.explanation}</p>
                            {data.length ? (
                              <PlotView
                                data={data}
                                layout={channelLayout(channel)}
                                className={styles.telemetryChart}
                                summary={`${channel.title}: measured ${channel.key} through ${comparison.section.name}, compared by lap distance for ${comparison.driver.metadata.driver} and ${comparison.reference.metadata.driver}.`}
                              />
                            ) : (
                              <p className={styles.telemetryUnavailable}>This channel is unavailable for the selected laps.</p>
                            )}
                          </article>
                        );
                      })}
                    </div>
                  </article>
                  <article className={styles.panel}>
                    <div className={styles.panelHead}>
                      <div>
                        <h2 className={styles.panelTitle}>Measured corner metrics</h2>
                        <span className={styles.panelMeta}>Selected lap only · entry and exit are read at the corner boundaries</span>
                      </div>
                      <span className={styles.panelMeta}>Solid = target · dashed = reference</span>
                    </div>
                    <div className={styles.dataTableWrap}>
                      <table className={`${styles.dataTable} ${styles.telemetryMetricsTable}`}>
                        <thead>
                          <tr>
                            <th scope="col">Driver / lap</th>
                            <th scope="col">Corner time (s)</th>
                            <th scope="col">Entry (km/h)</th>
                            <th scope="col">Minimum (km/h)</th>
                            <th scope="col">Exit (km/h)</th>
                            <th scope="col">Brake point (m)</th>
                            <th scope="col">Throttle pickup (m)</th>
                          </tr>
                        </thead>
                        <tbody>
                          {[comparison.driver, comparison.reference].map((entry, driverIndex) => (
                            <tr key={`${entry.metadata.driver}-${entry.metadata.lap}`}>
                              <td>
                                <span className={styles.telemetryDriverKey}>
                                  <i style={{
                                    borderTopColor: teamColor(circuit?.drivers[entry.metadata.driver]?.team ?? entry.metadata.driver),
                                    borderTopStyle: driverIndex === 0 ? "solid" : "dashed",
                                  }} />
                                  {entry.metadata.driver} · lap {entry.metadata.lap}
                                </span>
                                <span className={styles.telemetryDriverMeta}>
                                  {entry.metadata.compound ?? "Compound n/a"} · tyre age {entry.metadata.tyre_age ?? "n/a"}
                                </span>
                              </td>
                              <td className={styles.tableNumber}>{entry.metrics.time_s.toFixed(3)} s</td>
                              <td className={styles.tableNumber}>{sectionMetric(entry.metrics.entry_kph)}</td>
                              <td className={styles.tableNumber}>{sectionMetric(entry.metrics.min_kph)}</td>
                              <td className={styles.tableNumber}>{sectionMetric(entry.metrics.exit_kph)}</td>
                              <td className={styles.tableNumber}>{sectionMetric(entry.metrics.brake_point_m_before_entry, " m")}</td>
                              <td className={styles.tableNumber}>{sectionMetric(entry.metrics.throttle_pickup_m_after_apex, " m")}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </article>
                </>
              )}
              {!comparison && !comparisonQuery.isLoading && !comparisonQuery.error && (
                <EmptyState
                  title="Choose two laps with corner coverage"
                  description="The chart and measured metrics appear once valid telemetry laps are available for both selected drivers."
                />
              )}
            </div>

            <aside className={`${styles.panel} ${styles.telemetryCoach}`} aria-label="AI telemetry coach">
              <div className={styles.panelHead}>
                <div>
                  <h2 className={styles.panelTitle}>AI corner coach</h2>
                  <span className={styles.panelMeta}>Advice grounded in the two selected laps</span>
                </div>
              </div>
              <div className={styles.telemetryCoachBody}>
                <label className={styles.telemetryField}>
                  <span className={styles.fieldLabel}>AI model</span>
                  <select
                    className={styles.telemetrySelect}
                    aria-label="AI model"
                    value={selectedModel ?? models?.active_model ?? ""}
                    disabled={modelsLoading || !models?.models.length}
                    onChange={(event) => onModelChange(event.currentTarget.value || null)}
                  >
                    {models?.models.map((model) => <option key={model.id} value={model.id}>{model.display_name}</option>)}
                  </select>
                </label>
                {modelsError !== null && modelsError !== undefined && <p className={styles.telemetryNotice}>Model discovery failed: {modelsError instanceof Error ? modelsError.message : "AI models are unavailable."} <button type="button" className={styles.telemetryLink} onClick={retryModels}>Retry</button></p>}
                <p className={styles.summaryText}>
                  Ask what {driver || "the selected driver"} can improve relative to {referenceDriver || "the reference driver"} through {selectedCorner?.name ?? "the selected corner"}. The model receives measured section metrics and lap conditions, not inferred setup data.
                </p>
                <button
                  type="button"
                  className={styles.telemetryAction}
                  onClick={requestCoaching}
                  disabled={!comparison || coach.isPending}
                >
                  {coach.isPending ? "Analyzing selected laps…" : "Get coaching"}
                </button>
                {coach.error && responseMatchesSelection && (
                  <div className={styles.telemetryCoachError} role="alert">
                    Coaching unavailable: {coach.error.message}
                  </div>
                )}
                {coach.data && responseMatchesSelection && (
                  <div className={styles.telemetryCoachAnswer}>
                    <div className={styles.panelMeta}>Response from {coach.data.model}</div>
                    <p>{coach.data.answer}</p>
                    {coach.data.ungrounded_numbers.length > 0 && (
                      <p className={styles.telemetryNotice}>
                        Check unsupported numeric claims: {coach.data.ungrounded_numbers.join(", ")}
                      </p>
                    )}
                    <p className={styles.telemetryNotice}>
                      Observed differences do not establish cause; tyre age, fuel, traffic, setup and track evolution are not controlled.
                    </p>
                  </div>
                )}
                {!coach.data && !coach.error && (
                  <p className={styles.telemetryNotice}>Choose two valid laps, then request coaching. The chart remains available without an AI model configuration.</p>
                )}
              </div>
            </aside>
          </div>
        </>
      )}
    </section>
  );
}
