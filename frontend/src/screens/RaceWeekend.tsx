import type { CarryForwardReport, SessionEntry } from "../types";
import { formatDateTimeIST } from "../utils/dateTime";
import Countdown from "../components/Countdown";
import IngestionProgress from "../components/IngestionProgress";
import { EmptyState, ErrorState, LoadingState, ScreenHeader } from "./ScreenStates";
import styles from "./Screens.module.css";

interface RaceWeekendProps {
  year: number;
  gp: string;
  sessions: SessionEntry[];
  analysisScope: string[];
  onAnalysisScopeChange: (sessions: string[]) => void;
  compoundFilter: string | undefined;
  onCompoundFilterChange: (compound: string | undefined) => void;
  onRetrySession: (session: string) => void;
  weekendState: "in_progress" | "complete";
  fallbackReason: string | null;
  carry: CarryForwardReport | undefined;
  carryLoading: boolean;
  carryError: unknown;
  carryRetry: () => void;
  onSelectSession: (session: string) => void;
  onSelectSection: (section: string) => void;
}

function stateClass(state: SessionEntry["state"]): string {
  if (state === "ingested") return styles.stateStrong;
  if (state === "failed") return styles.stateWeak;
  if (state === "running" || state === "ingesting" || state === "unavailable_yet" || state === "unavailable_without_login" || state === "degraded") return styles.stateWarning;
  return styles.stateReference;
}

function stateLabel(item: SessionEntry): string {
  if (item.state === "unavailable_without_login") return "public source unavailable";
  if (item.state === "unavailable_yet" && item.step === "waiting_for_live_window") return "historical access paused";
  if (item.state === "degraded") return "lap data only";
  return item.state.replace(/_/g, " ");
}

export default function RaceWeekend({
  year,
  gp,
  sessions,
  analysisScope,
  onAnalysisScopeChange,
  compoundFilter,
  onCompoundFilterChange,
  onRetrySession,
  weekendState,
  fallbackReason,
  carry,
  carryLoading,
  carryError,
  carryRetry,
  onSelectSession,
  onSelectSection,
}: RaceWeekendProps) {
  const race = sessions.find((session) => session.name.toLowerCase() === "race");
  const qualifying = sessions.find((session) => /qualifying|shootout/i.test(session.name));
  const raceInProgress = race?.state === "running";
  const racePending = raceInProgress || race?.state === "upcoming";
  const usableForCarry = sessions.filter((session) =>
    session.state === "ingested" && (session.name.toLowerCase().startsWith("practice") || session.name.toLowerCase() === "qualifying"),
  );
  const ingested = sessions.filter((item) => item.state === "ingested");
  function toggleScope(name: string) {
    onAnalysisScopeChange(
      analysisScope.includes(name)
        ? analysisScope.filter((session) => session !== name)
        : [...analysisScope, name],
    );
  }
  return (
    <section className={styles.screen}>
      <ScreenHeader
        eyebrow="Weekend operations"
        title="Race Weekend"
        subtitle={`${year} · ${gp} · ${weekendState === "in_progress" ? "weekend active" : "weekend closed"}`}
      />
      {fallbackReason && <div className={styles.screenStateRibbon} role="status">{fallbackReason}</div>}
      {raceInProgress && analysisScope.length > 0 && (
        <div className={styles.screenStateRibbon} role="status">
          Race in progress, analysis uses {analysisScope.join(" + ")}.
        </div>
      )}
      {qualifying && ["upcoming", "running"].includes(qualifying.state) && ingested.length === 0 && (
        <div className={styles.screenStateRibbon} role="status">
          <strong>Qualifying briefing · awaiting verified telemetry.</strong>
          <span>
            Suggested message: “APEX has no telemetry-ready sessions for this weekend yet, so we can’t support driver-specific setup or corner-loss recommendations. Use the team’s approved run plan; we’ll update this briefing when session data is ingested.”
          </span>
        </div>
      )}
      <div className={styles.weekendGrid}>
        <article className={styles.panel}>
          <div className={styles.panelHead}>
            <h2 className={styles.panelTitle}>Analysis scope</h2>
            <span className={styles.panelMeta}>{analysisScope.length} of {ingested.length} ingested sessions</span>
          </div>
          <div className={styles.panelBody}>
            <div className={styles.scopeChoices} aria-label="Sessions included in analysis">
              {ingested.map((item) => (
                <label className={styles.scopeChoice} key={item.name}>
                  <input
                    type="checkbox"
                    checked={analysisScope.includes(item.name)}
                    onChange={() => toggleScope(item.name)}
                  />
                  <span>{item.name}</span>
                </label>
              ))}
              {!ingested.length && <span className={styles.panelMeta}>No telemetry-ready sessions yet.</span>}
            </div>
            <div className={styles.screenActions}>
              <span className={styles.panelMeta}>Tyre compound</span>
              {["", "soft", "medium", "hard", "intermediate", "wet"].map((compound) => (
                <button
                  type="button"
                  key={compound || "all"}
                  className={`${styles.scopeFilter} ${(compoundFilter ?? "") === compound ? styles.scopeFilterActive : ""}`}
                  aria-pressed={(compoundFilter ?? "") === compound}
                  onClick={() => onCompoundFilterChange(compound || undefined)}
                >
                  {compound ? compound.toUpperCase() : "ALL"}
                </button>
              ))}
            </div>
          </div>
        </article>
        <article className={styles.panel}>
          <div className={styles.panelHead}>
            <h2 className={styles.panelTitle}>Session ledger</h2>
            <span className={styles.panelMeta}>State is independent per session</span>
          </div>
          <div className={styles.panelBody}>
            <div className={styles.raceSessionList}>
              {sessions.map((item) => {
                const canSelect = item.state === "ingested";
                return <div className={styles.raceSession} key={item.name}>
                  <div>
                    <strong>{item.name}</strong>
                    <div className={styles.rowDetail}>
                      {item.date_utc ? formatDateTimeIST(item.date_utc) : "Scheduled start unavailable"}
                      {item.source ? ` · ${item.source}` : ""}
                      {item.duration_s !== null ? ` · ingest ${item.duration_s.toFixed(1)} s` : ""}
                      {item.state === "ingesting" ? ` · ${item.step ?? "loading"} · ${item.elapsed_s?.toFixed(0) ?? 0}s · ${item.rows_loaded ?? 0} rows · ${item.bytes_loaded ?? 0} bytes` : ""}
                    </div>
                    {item.state === "ingesting" && <IngestionProgress session={item} />}
                  </div>
                  <span className={`${styles.stateBadge} ${stateClass(item.state)}`}>{stateLabel(item)}</span>
                  {canSelect
                    ? <button className={styles.hoverLink} type="button" onClick={() => onSelectSession(item.name)}>Open →</button>
                    : <span className={styles.panelMeta}>
                      {item.state === "upcoming" ? "Disabled until available" : item.state === "running" ? "Available after finish" : item.state === "queued" ? "Waiting for worker" : item.step === "waiting_for_live_window" ? "Automatic retry after live session" : item.state === "unavailable_without_login" ? "Timing source restricted; fallback unavailable" : item.state === "degraded" ? "Corner analysis unavailable" : `Attempt ${item.attempt || "—"}`}
                    </span>}
                  {item.last_error && <div className={styles.sessionError}>{item.last_error}</div>}
                  {item.next_retry_at && <div className={styles.retryAt}>
                    <Countdown
                      target={item.next_retry_at}
                      label="Next ingestion retry (not a data-ready guarantee)"
                      expired="Retry due · waiting for updated ingestion status"
                      tone="warning"
                    />
                  </div>}
                  {item.state === "unavailable_yet" && !item.next_retry_at && (
                    <div className={styles.retryAt}>Data availability unknown · no automatic retry is scheduled.</div>
                  )}
                  {(item.state === "failed" || item.state === "unavailable_yet" || item.state === "unavailable_without_login") && (
                    <button className={styles.hoverLink} type="button" onClick={() => onRetrySession(item.name)}>
                      Retry ingest
                    </button>
                  )}
                </div>;
              })}
              {!sessions.length && <EmptyState title="Schedule unavailable" description="No session schedule was returned for this Grand Prix." />}
            </div>
          </div>
        </article>
        <article className={styles.panel}>
          <div className={styles.panelHead}><h2 className={styles.panelTitle}>Weekend readout</h2><span className={styles.panelMeta}>No inferred status</span></div>
          <div className={styles.panelBody}>
            <div className={styles.weekendSummary}>
              <div className={styles.keyValue}><span>Weekend state</span><span>{weekendState.toUpperCase()}</span></div>
              <div className={styles.keyValue}><span>Sessions published</span><span>{sessions.filter((item) => item.state === "ingested").length}/{sessions.length}</span></div>
              <div className={styles.keyValue}><span>Race</span><span>{race?.state.toUpperCase() ?? "NOT SCHEDULED"}</span></div>
            </div>
            {racePending && <div className={styles.screenStateRibbon}>Race data is intentionally not requested while the session is upcoming or running.</div>}
            <h3 className={styles.panelTitle}>Data availability</h3>
            <p className={styles.summaryText}>A completed session is independently eligible for analysis once its own telemetry is ingested. Another session's download does not gate it.</p>
            <div className={styles.screenActions}>
              <span className={styles.tagMeasured}>Measured · ingested sessions</span>
              <span className={styles.tagAssumption}>No timestamp exposed by API</span>
            </div>
          </div>
        </article>
      </div>
      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <div><h2 className={styles.panelTitle}>Race Carry-Forward</h2><span className={styles.panelMeta}>Completed practice and qualifying only</span></div>
          {raceInProgress && <span className={`${styles.stateBadge} ${styles.stateWarning}`}>Race {race?.state}</span>}
        </div>
        <div className={styles.panelBody}>
          {carryError ? <ErrorState error={carryError} retry={carryRetry} /> : null}
          {carryLoading && !carry && <LoadingState label="carry-forward evidence" />}
          {carry?.message && <div className={styles.screenStateRibbon}>{carry.message}</div>}
          {carry && <div className={styles.screenActions}>
            <span className={styles.tagMeasured}>Evidence sessions · {carry.sessions_used.length ? carry.sessions_used.join(", ") : "none ingested"}</span>
            {carry.team && <span className={styles.tag}>{carry.team} · {(carry.team_drivers ?? []).join(" / ") || "drivers incomplete"}</span>}
            <span className={styles.tagAssumption}>Practice degradation not fuel-corrected</span>
          </div>}
          {carry?.findings.length ? (
            <div className={styles.findingGrid}>
              {carry.findings.map((item, index) => (
                <article className={styles.findingCard} key={`${item.finding}-${index}`}>
                  <div className={styles.driverHead}>
                    <span className={styles.rank}>{String(index + 1).padStart(2, "0")}</span>
                    <span className={`${styles.confidenceBadge} ${item.confidence === "high" ? styles.stateStrong : styles.stateWarning}`}>{item.confidence} confidence</span>
                  </div>
                  <h3 className={styles.panelTitle}>{item.finding}</h3>
                  <div className={styles.rowDetail}>Reference driver · {item.reference_driver}</div>
                  <div className={styles.rowDetail}>Potential impact · {item.potential_impact.section_loss_s.toFixed(3)}s measured section gap; not predicted race gain</div>
                  <div className={styles.rowDetail}>
                    Evidence support · {item.support.sessions} {item.support.sessions === 1 ? "session" : "sessions"} · {item.support.laps} {item.support.laps === 1 ? "lap" : "laps"}
                  </div>
                  <div className={styles.causeHint}>{item.cause_hint}</div>
                  <div className={styles.rowDetail}>
                    {item.weakness_also_present_in_fp ? "Weakness repeated in practice" : "Practice consistency not confirmed"}
                    {" · "}{item.race_relevance.area_type}: {item.race_relevance.reason}
                  </div>
                  <div className={styles.evidenceChips}>
                    {item.evidence.map((evidence, evidenceIndex) => (
                      <button
                        type="button"
                        className={styles.sourceChip}
                        key={`${evidence.session}-${evidence.driver}-${evidenceIndex}`}
                        onClick={() => onSelectSection(item.section.id)}
                        title="Open and highlight this measured section"
                      >
                        {evidence.session} · {evidence.driver} · lap {evidence.lap ?? "unavailable"} · {evidence.section_loss_s.toFixed(3)}s
                      </button>
                    ))}
                  </div>
                  <p className={styles.causeHint}>Over a stint: {item.over_stint_assessment.interpretation}</p>
                  {item.over_stint_assessment.practice_degradation.map((row, i) => <div className={styles.rowDetail} key={`${row.session}-${i}`}>
                    {row.session} · {row.compound} · {row.deg_s_per_lap.toFixed(4)} s/lap · {row.laps} laps · not fuel-corrected
                  </div>)}
                  <details className={styles.technicalDetails}>
                    <summary>Limitations</summary>
                    <ul>{item.limitations.map((limitation) => <li key={limitation}>{limitation}</li>)}</ul>
                  </details>
                </article>
              ))}
            </div>
          ) : !carryLoading && carry && usableForCarry.length === 0 ? (
            <EmptyState title="No completed-session telemetry yet" description="Carry-forward uses only ingested practice and qualifying; future and running sessions are not requested." />
          ) : null}
          {carry?.practice_degradation.stints.length ? (
            <div className={`${styles.panel} ${styles.spacedPanel}`}>
              <div className={styles.panelHead}><h3 className={styles.panelTitle}>Practice long-run degradation</h3><span className={styles.tagAssumption}>Not fuel-corrected</span></div>
              <div className={styles.panelBody}>
                {Object.entries(carry.practice_degradation.compounds).map(([compound, estimate]) => (
                  <span className={styles.inlineMetric} key={compound}>{compound} · {estimate.median_s_per_lap.toFixed(4)} s/lap median · {estimate.stints} stints</span>
                ))}
              </div>
            </div>
          ) : null}
          {carry?.qualifying_grid_comparisons.length ? (
            <div className={`${styles.panel} ${styles.spacedPanel}`}>
              <div className={styles.panelHead}><h3 className={styles.panelTitle}>Nearby grid comparisons</h3><span className={styles.panelMeta}>Possibilities, not guarantees</span></div>
              <div className={styles.panelBody}>
                {carry.qualifying_grid_comparisons.map((item, index) => <div className={styles.raceSession} key={`${item.team_driver}-${item.other_driver}-${index}`}>
                  <strong>{item.kind === "potential_target" ? "Potential target" : "Defensive threat"} · {item.other_driver} P{item.other_position}</strong>
                  <span className={styles.tableNumber}>{item.section_evidence.section} · {item.section_evidence.team_gap_s.toFixed(3)}s · {item.section_evidence.exit_speed_gap_kph.toFixed(1)} km/h</span>
                  <span className={styles.rowDetail}>{item.limitation}</span>
                </div>)}
              </div>
            </div>
          ) : null}
          {carry?.predicted_vs_actual && (
            <div className={`${styles.panel} ${styles.spacedPanel}`}>
              <div className={styles.panelHead}><h3 className={styles.panelTitle}>Predicted vs actual</h3><span className={styles.tagMeasured}>Race evidence ingested</span></div>
              <div className={styles.panelBody}>
                {carry.predicted_vs_actual.section_predictions.map((item, index) => <div className={styles.raceSession} key={`${item.finding}-${index}`}>
                  <span>{item.result}</span><span className={styles.tableNumber}>{item.race_section_loss_s === null ? "—" : `${item.race_section_loss_s.toFixed(3)}s race gap`}</span>
                  <span className={styles.stateBadge}>{item.prediction_correct === null ? "not comparable" : item.prediction_correct ? "confirmed" : "not reproduced"}</span>
                </div>)}
              </div>
            </div>
          )}
          {carry?.limitations.map((limitation) => <p className={styles.summaryText} key={limitation}>Limitation · {limitation}</p>)}
          {!carry && !carryLoading && !carryError && <EmptyState title="Carry-forward is waiting" description="The report is available when the API returns completed practice or qualifying evidence." />}
        </div>
      </section>
    </section>
  );
}
