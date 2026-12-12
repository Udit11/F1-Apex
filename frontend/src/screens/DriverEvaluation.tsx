import { useState } from "react";
import { teamColor, teamColorIndex } from "../utils/colors";
import type { DriverScore, EvaluationResponse } from "../types";
import { EmptyState, ErrorState, LoadingState, ScreenHeader } from "./ScreenStates";
import styles from "./Screens.module.css";

interface DriverEvaluationProps {
  teamName: string;
  teamDrivers: string[];
  prospects: string[];
  roster: Array<{ driver: string; team: string }>;
  scores: EvaluationResponse | undefined;
  loading: boolean;
  error: unknown;
  retry: () => void;
}

const scoreDimensions: Array<{ key: keyof DriverScore; label: string; definition: string }> = [
  { key: "qualifying_pace", label: "Qualifying pace", definition: "Fastest-lap time percentile within the selected session; lower lap time ranks higher." },
  { key: "low_speed_corners", label: "Low-speed corners", definition: "Mean section-time gap percentile across lower-speed corner sections." },
  { key: "high_speed_corners", label: "High-speed corners", definition: "Mean section-time gap percentile across higher-speed corner sections." },
  { key: "consistency", label: "Consistency", definition: "Percentile based on available ingested race stint lap-time variation." },
  { key: "tyre_management", label: "Tyre management", definition: "Percentile based on available non-fuel-corrected tyre degradation fits." },
];

const metricKeys = ["qualifying_pace", "low_speed_corners", "high_speed_corners", "consistency", "tyre_management"] as const;
const driverToneClasses = [
  styles.driverTone0, styles.driverTone1, styles.driverTone2, styles.driverTone3,
  styles.driverTone4, styles.driverTone5, styles.driverTone6, styles.driverTone7,
  styles.driverTone8, styles.driverTone9, styles.driverTone10, styles.driverTone11,
];

function metricValue(score: DriverScore, key: keyof DriverScore): number | null {
  const metric = score[key];
  if ("score" in metric) return metric.score;
  return null;
}

function radarPoint(value: number, index: number, count: number): [number, number] {
  const angle = -Math.PI / 2 + (2 * Math.PI * index) / count;
  const radius = 92 * Math.max(0, Math.min(1, value));
  return [120 + Math.cos(angle) * radius, 120 + Math.sin(angle) * radius];
}

function Radar({ scores, drivers, teamOf }: { scores: EvaluationResponse; drivers: string[]; teamOf: Record<string, string> }) {
  const plotted = drivers.flatMap((driver) => {
    const score = scores[driver];
    if (!score) return [];
    const values = metricKeys.map((key) => metricValue(score, key));
    if (values.some((value) => value === null)) return [];
    const points = values.map((value, index) => radarPoint(value ?? 0, index, values.length));
    return [{ driver, team: teamOf[driver] ?? "Unknown", points }];
  });
  return (
    <figure className={styles.radarWrap} aria-label="Driver DNA radar chart. All axes use within-session field percentile.">
      <figcaption className={styles.srOnly}>Driver DNA comparison for pace, low-speed cornering, high-speed cornering, consistency, and tyre management.</figcaption>
      <svg className={styles.radarSvg} viewBox="0 0 240 240" role="img" aria-label="Radar of measured driver percentiles">
        {[0.25, 0.5, 0.75, 1].map((level) => <polygon
          key={level}
          points={metricKeys.map((_metric, index) => radarPoint(level, index, metricKeys.length).join(",")).join(" ")}
          fill="none"
          stroke="#2a3039"
          strokeWidth="1"
        />)}
        {metricKeys.map((metric, index) => {
          const point = radarPoint(1, index, metricKeys.length);
          return <g key={metric}>
            <line x1="120" y1="120" x2={point[0]} y2={point[1]} stroke="#2a3039" />
            <text x={120 + (point[0] - 120) * 1.16} y={120 + (point[1] - 120) * 1.16} fill="#b2bbc6" fontSize="7" textAnchor="middle">
              {scoreDimensions[index]?.label.split(" ")[0]}
            </text>
          </g>;
        })}
        {plotted.map((item, index) => <polygon
          key={item.driver}
          points={item.points.map((point) => point.join(",")).join(" ")}
          fill={item.team === teamOf[drivers[0] ?? ""] ? `${teamColor(item.team)}20` : "none"}
          stroke={teamColor(item.team)}
          strokeWidth={index < 2 ? 2 : 1.4}
          strokeDasharray={index % 2 ? "5 3" : undefined}
        />)}
      </svg>
      <div className={styles.radarLegend}>
        {plotted.map((item, index) => <span className={`${styles.legendDriver} ${driverToneClasses[teamColorIndex(item.team)] ?? styles.driverTone0}`} key={item.driver}>
          <i className={styles.legendLine} data-style={index % 2 ? "dash" : "solid"} />{item.driver}
        </span>)}
      </div>
      {!plotted.length && <span className={styles.summaryText}>Radar needs complete percentile data across all five dimensions.</span>}
    </figure>
  );
}

function DriverCard({ code, team, score, teamDriver, teammateMode }: {
  code: string | undefined;
  team: string | undefined;
  score: DriverScore | undefined;
  teamDriver: boolean;
  teammateMode: boolean;
}) {
  if (!code) return (
    <article className={styles.driverCard}>
      <span className={styles.fieldLabel}>Available slot</span>
      <strong className={styles.driverCode}>—</strong>
      <p className={styles.summaryText}>Choose a driver in settings to populate this comparison slot.</p>
    </article>
  );
  if (!score) return (
    <article className={`${styles.driverCard} ${teamDriver ? styles.driverCardTeam : ""}`}>
      <div className={styles.driverHead}><strong className={styles.driverCode}>{code}</strong><span className={styles.panelMeta}>{team ?? "Team unavailable"}</span></div>
      <p className={styles.summaryText}>No evaluation scores were returned for this driver and session.</p>
    </article>
  );
  return (
    <article className={`${styles.driverCard} ${teamDriver ? styles.driverCardTeam : ""}`}>
      <div className={styles.driverHead}>
        <strong className={styles.driverCode}>{code}</strong>
        <span className={styles.panelMeta}>{team ?? "—"}</span>
      </div>
      <div className={styles.driverMetricList}>
        {scoreDimensions.map((dimension) => {
          const value = metricValue(score, dimension.key);
          const row = score[dimension.key];
          return <div className={styles.driverMetricRow} key={dimension.key} title={`${dimension.definition} Evidence: returned for the selected session; car and conditions may differ.`}>
            <span className={styles.driverMetricLabel}>{dimension.label} <span aria-hidden="true">ⓘ</span></span>
            <strong>{value === null ? "—" : `${(value * 100).toFixed(0)}%`}</strong>
            <div className={styles.percentileTrack} aria-label={value === null ? "No percentile available" : `Percentile ${(value * 100).toFixed(0)} percent`}>
              {value !== null && <svg width="100%" height="4" aria-hidden="true"><rect width={`${value * 100}%`} height="4" fill={teamColor(team ?? code)} /></svg>}
            </div>
            {teammateMode && dimension.key === "qualifying_pace" && "gap_to_teammate_s" in row && row.gap_to_teammate_s !== null && row.gap_to_teammate_s !== undefined &&
              <span className={styles.metricFootnote}>Teammate gap {row.gap_to_teammate_s > 0 ? "+" : ""}{row.gap_to_teammate_s.toFixed(3)}s</span>}
          </div>;
        })}
      </div>
      {score.caveats.length > 0 && <details className={styles.caveatDetails}><summary>Evidence and caveats</summary><ul>{score.caveats.map((caveat) => <li key={caveat}>{caveat}</li>)}</ul></details>}
    </article>
  );
}

export default function DriverEvaluation({
  teamName,
  teamDrivers,
  prospects,
  roster,
  scores,
  loading,
  error,
  retry,
}: DriverEvaluationProps) {
  const [teammateMode, setTeammateMode] = useState(true);
  const drivers = [...teamDrivers.slice(0, 2), ...prospects.slice(0, 3)];
  const rosterByCode = Object.fromEntries(roster.map((driver) => [driver.driver, driver.team]));
  const teamOf = Object.fromEntries(drivers.map((driver) => [driver, rosterByCode[driver] ?? teamName]));
  return (
    <section className={styles.screen}>
      <ScreenHeader
        eyebrow="Driver performance / comparative"
        title="Driver Evaluation"
        subtitle="Within-session percentiles · teammate-relative deltas are the car-dependentness check"
        actions={<button className={styles.subtleButton} type="button" aria-pressed={teammateMode} onClick={() => setTeammateMode(!teammateMode)}>Teammate-relative {teammateMode ? "ON" : "OFF"}</button>}
      />
      {error ? <ErrorState error={error} retry={retry} /> : null}
      {loading && <LoadingState label="driver scorecards" />}
      {!loading && !error && !scores && <EmptyState title="No driver evaluation yet" description="Select an ingested session and configure your team and prospect drivers to request scorecards." />}
      {scores && (
        <>
          <article className={styles.panel}>
            <div className={styles.panelHead}><div><h2 className={styles.panelTitle}>Driver DNA</h2><span className={styles.panelMeta}>Scale 0–100 · higher is better · gaps left blank when evidence is unavailable</span></div><span className={styles.tagMeasured}>Session percentiles</span></div>
            <Radar scores={scores} drivers={drivers} teamOf={teamOf} />
          </article>
          <div className={styles.driverCards} aria-label="Driver evaluation slots">
            {Array.from({ length: 5 }, (_, index) => {
              const code = drivers[index];
              return <DriverCard
                key={code ?? `slot-${index}`}
                code={code}
                team={code ? rosterByCode[code] : undefined}
                score={code ? scores[code] : undefined}
                teamDriver={index < 2}
                teammateMode={teammateMode}
              />;
            })}
          </div>
          <div className={styles.summaryText}>Percentiles are based on available evidence and are not directly comparable across different circuits or sessions.</div>
        </>
      )}
    </section>
  );
}
