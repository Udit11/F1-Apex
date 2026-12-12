import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useEvents } from "../hooks/useApexQueries";
import { useUiStore } from "../state/uiStore";
import type { EventSummary, PageId, PaletteMode, SessionEntry } from "../types";
import { formatDateTimeIST, formatTimeIST } from "../utils/dateTime";
import Countdown from "./Countdown";
import IngestionProgress from "./IngestionProgress";
import styles from "./AppShell.module.css";

const navigation: Array<{ id: PageId; label: string; glyph: string }> = [
  { id: "overview", label: "Overview", glyph: "OV" },
  { id: "weekend", label: "Race Weekend", glyph: "RW" },
  { id: "circuit", label: "Circuit Intelligence", glyph: "CI" },
  { id: "corners", label: "Corner Comparison", glyph: "CC" },
  { id: "telemetry", label: "Telemetry Compare", glyph: "TC" },
  { id: "drivers", label: "Driver Evaluation", glyph: "DE" },
  { id: "tyres", label: "Tyre Intelligence", glyph: "TY" },
  { id: "strategy", label: "Race Strategy", glyph: "RS" },
  { id: "engineer", label: "AI Race Engineer", glyph: "AI" },
];

export interface AppShellContext {
  year: number | undefined;
  gp: string;
  session: string;
  sessions: SessionEntry[];
  analysisSessions: string[];
  events: EventSummary[];
  seasons: number[];
  teamName: string;
  teamDrivers: string[];
  prospects: string[];
  driverRoster: Array<{ driver: string; team: string; number?: number }>;
  pageTitle: string;
  freshness: string;
  sessionReady: boolean;
  refreshing: boolean;
  onContextChange: (year: number, gp: string, session: string) => void;
  onRefresh: () => void;
  onTeamChange: (team: string) => void;
  onProspectsChange: (prospects: string[]) => void;
}

interface AppShellProps extends AppShellContext {
  children: ReactNode;
  notice?: { message: string; tone: "warning" | "error" };
  offlineMessage?: string;
}

function sessionLabel(name: string): string {
  return name
    .replace(/^Practice\s+(\d+)$/i, "FP$1")
    .replace(/^Qualifying$/i, "QUALI")
    .replace(/^Sprint Qualifying$/i, "SPRINT QUALI")
    .replace(/^Sprint Shootout$/i, "SHOOTOUT")
    .toUpperCase();
}

function titleCase(value: string): string {
  return value.replace(/_/g, " ");
}

function CommandSwitcher(props: AppShellContext & {
  onClose: () => void;
}) {
  const [dialogYear, setDialogYear] = useState(props.year ?? new Date().getUTCFullYear());
  const [selectedEvent, setSelectedEvent] = useState(props.gp);
  const [selectedSession, setSelectedSession] = useState(props.session);
  const [search, setSearch] = useState("");
  const [highlighted, setHighlighted] = useState(0);
  const eventQuery = useEvents(dialogYear);
  const availableEvents = eventQuery.data ?? props.events;
  const chosenEvent: EventSummary | undefined = availableEvents.find((event) => event.name === selectedEvent);
  const options = useMemo(() => [
    ...availableEvents
      .filter((event) => event.name.toLowerCase().includes(search.toLowerCase()))
      .map((event) => ({ kind: "event" as const, label: event.name, event })),
    ...(chosenEvent?.session_schedule ?? [])
      .filter((entry) => entry.name.toLowerCase().includes(search.toLowerCase()))
      .map((entry) => ({ kind: "session" as const, label: entry.name, event: chosenEvent })),
  ],
  [availableEvents, chosenEvent, search]);

  function chooseOption(index: number) {
    const option = options[index];
    if (!option) return;
    if (option.kind === "event") {
      if (!option.event) return;
      setSelectedEvent(option.label);
      setSelectedSession(option.event.session_schedule[0]?.name ?? "");
      setSearch("");
      setHighlighted(0);
    } else {
      setSelectedSession(option.label);
    }
  }

  function apply() {
    if (selectedEvent && selectedSession) {
      props.onContextChange(dialogYear, selectedEvent, selectedSession);
      props.onClose();
    }
  }

  return (
    <div className={styles.dialogBackdrop} onMouseDown={(event) => {
      if (event.target === event.currentTarget) props.onClose();
    }}>
      <section className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="context-dialog-title">
        <div className={styles.dialogHead}>
          <h2 className={styles.dialogTitle} id="context-dialog-title">Switch session context</h2>
          <button className={styles.iconButton} type="button" onClick={props.onClose} aria-label="Close context switcher">×</button>
        </div>
        <div className={styles.dialogBody}>
          <div className={styles.field}>
            <label className={styles.fieldLabel} htmlFor="context-search">Search events and sessions</label>
            <input
              autoFocus
              className={styles.searchInput}
              id="context-search"
              placeholder="Type a Grand Prix or session…"
              value={search}
              onChange={(event) => { setSearch(event.target.value); setHighlighted(0); }}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setHighlighted((index) => Math.min(index + 1, options.length - 1));
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setHighlighted((index) => Math.max(index - 1, 0));
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  chooseOption(highlighted);
                } else if (event.key === "Escape") {
                  props.onClose();
                }
              }}
            />
          </div>
          <div className={styles.field}>
            <span className={styles.fieldLabel}>Season</span>
            <div className={styles.choiceRow} role="group" aria-label="Season">
              {props.seasons.map((season) => (
                <button
                  type="button"
                  className={`${styles.choice} ${dialogYear === season ? styles.choiceSelected : ""}`}
                  key={season}
                  aria-pressed={dialogYear === season}
                  onClick={() => { setDialogYear(season); setSelectedEvent(""); setSelectedSession(""); }}
                >
                  {season}
                </button>
              ))}
            </div>
          </div>
          <div className={styles.commandColumns}>
            <div className={styles.field}>
              <span className={styles.fieldLabel}>Grand Prix</span>
              <div className={styles.commandList} role="listbox" aria-label="Grand Prix">
                {availableEvents.filter((event) => event.name.toLowerCase().includes(search.toLowerCase())).map((event) => (
                  <button
                    className={styles.commandOption}
                    type="button"
                    role="option"
                    aria-selected={selectedEvent === event.name}
                    key={event.name}
                    onClick={() => {
                      setSelectedEvent(event.name);
                      setSelectedSession(event.session_schedule[0]?.name ?? "");
                    }}
                  >
                    <span>{event.name}</span><span className={styles.commandHint}>R{event.round ?? ""}</span>
                  </button>
                ))}
                {eventQuery.isLoading && <div className={styles.commandEmpty}>Loading season schedule…</div>}
                {eventQuery.isError && <div className={styles.commandEmpty}>Schedule unavailable. Retry from the header.</div>}
              </div>
            </div>
            <div className={styles.field}>
              <span className={styles.fieldLabel}>Session</span>
              <div className={styles.commandList} role="listbox" aria-label="Session">
                {(chosenEvent?.session_schedule ?? []).map((entry) => (
                  <button
                    className={styles.commandOption}
                    type="button"
                    role="option"
                    aria-selected={selectedSession === entry.name}
                    key={`${entry.name}-${entry.date_utc}`}
                    onClick={() => setSelectedSession(entry.name)}
                  >
                    <span>{sessionLabel(entry.name)}</span>
                    <span className={styles.commandHint}>
                      {entry.date_utc ? formatTimeIST(entry.date_utc) : ""}
                    </span>
                  </button>
                ))}
                {!chosenEvent && <div className={styles.commandEmpty}>Choose a Grand Prix first.</div>}
              </div>
            </div>
          </div>
          <div className={styles.dialogFooter}>
            <span className={styles.commandHint}>↑ ↓ select · Enter choose · Ctrl K open</span>
            <button type="button" className={styles.actionPrimary} onClick={apply} disabled={!selectedEvent || !selectedSession}>Apply context</button>
          </div>
        </div>
      </section>
    </div>
  );
}

function SettingsDialog(props: AppShellContext & {
  palette: PaletteMode;
  onPaletteChange: (palette: PaletteMode) => void;
  onClose: () => void;
}) {
  const teams = [...new Set(props.driverRoster.map((item) => item.team))].sort();
  const [driverSearch, setDriverSearch] = useState("");
  const availableProspects = props.driverRoster
    .filter((driver) => driver.team !== props.teamName && driver.driver.toLowerCase().includes(driverSearch.toLowerCase()));
  const teamSlots = props.driverRoster.filter((driver) => driver.team === props.teamName).slice(0, 2);

  return (
    <div className={styles.dialogBackdrop} onMouseDown={(event) => {
      if (event.target === event.currentTarget) props.onClose();
    }}>
      <section className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <div className={styles.dialogHead}>
          <h2 className={styles.dialogTitle} id="settings-title">Pit wall settings</h2>
          <button className={styles.iconButton} type="button" onClick={props.onClose} aria-label="Close settings">×</button>
        </div>
        <div className={styles.dialogBody}>
          <div className={styles.switchRow}>
            <div><strong>Colour-blind safe palette</strong><div className={styles.commandHint}>Uses distinct orange / blue semantic signals</div></div>
            <button
              className={styles.toggle}
              type="button"
              role="switch"
              aria-label="Colour-blind safe palette"
              aria-checked={props.palette === "colorblind"}
              aria-pressed={props.palette === "colorblind"}
              onClick={() => props.onPaletteChange(props.palette === "standard" ? "colorblind" : "standard")}
            />
          </div>
          <div className={styles.field}>
            <span className={styles.fieldLabel}>Team</span>
            <div className={styles.choiceRow} role="group" aria-label="Select team">
              {teams.map((team) => (
                <button
                  key={team}
                  type="button"
                  className={`${styles.choice} ${props.teamName === team ? styles.choiceSelected : ""}`}
                  aria-pressed={props.teamName === team}
                  onClick={() => props.onTeamChange(team)}
                >
                  <span className={`${styles.driverSwatch} ${teamColourClass(team)}`} />
                  {team}
                </button>
              ))}
              {!teams.length && <span className={styles.commandEmpty}>Team choices appear when session data is available.</span>}
            </div>
          </div>
          <div className={styles.driverSlots}>
            <div className={styles.slotGroup}>
              <span className={styles.fieldLabel}>Team drivers · {teamSlots.length}/2</span>
              {teamSlots.map((driver) => <span className={styles.driverChip} key={driver.driver}>
                <i className={`${styles.driverSwatch} ${teamColourClass(driver.team)}`} />
                {driver.driver}<small>{driver.number ? `#${driver.number}` : driver.team}</small>
              </span>)}
            </div>
            <div className={styles.slotGroup}>
              <span className={styles.fieldLabel}>Prospects · {props.prospects.length}/3</span>
              <div className={styles.chipRow}>
                {props.prospects.map((driverCode) => {
                  const driver = props.driverRoster.find((item) => item.driver === driverCode);
                  return <button
                    className={styles.driverChip}
                    type="button"
                    key={driverCode}
                    onClick={() => props.onProspectsChange(props.prospects.filter((item) => item !== driverCode))}
                    aria-label={`Remove prospect ${driverCode}`}
                  >
                    <i className={`${styles.driverSwatch} ${teamColourClass(driver?.team ?? driverCode)}`} />
                    {driverCode}<small>×</small>
                  </button>;
                })}
              </div>
              <input
                className={styles.searchInput}
                aria-label="Search prospect drivers"
                placeholder="Search drivers to add"
                value={driverSearch}
                onChange={(event) => setDriverSearch(event.target.value)}
              />
              <div className={styles.driverResults} role="listbox" aria-label="Prospect drivers" aria-multiselectable="true">
                {availableProspects.map((driver) => {
                  const selected = props.prospects.includes(driver.driver);
                  return <button
                    className={styles.commandOption}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    disabled={!selected && props.prospects.length >= 3}
                    key={driver.driver}
                    onClick={() => props.onProspectsChange(selected
                      ? props.prospects.filter((item) => item !== driver.driver)
                      : [...props.prospects, driver.driver])}
                  >
                    <span className={styles.prospectLabel}>
                      <i className={`${styles.driverSwatch} ${teamColourClass(driver.team)}`} />
                      {driver.driver}{driver.number ? ` · #${driver.number}` : ""}
                    </span>
                    <span className={styles.commandHint}>{driver.team}</span>
                  </button>;
                })}
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

export function teamColourClass(team: string): string {
  const known: Record<string, string> = {
    Ferrari: styles.teamFerrari,
    Mercedes: styles.teamMercedes,
    "Red Bull Racing": styles.teamRedBull,
    McLaren: styles.teamMcLaren,
    Williams: styles.teamWilliams,
    Alpine: styles.teamAlpine,
    "Aston Martin": styles.teamAstonMartin,
    "Kick Sauber": styles.teamSauber,
    "Haas F1 Team": styles.teamHaas,
    "Racing Bulls": styles.teamRacingBulls,
  };
  if (known[team]) return known[team];
  let hash = 0;
  for (const character of team) hash = (hash * 31 + character.charCodeAt(0)) | 0;
  return styles[`tone${Math.abs(hash) % 12}`];
}

export default function AppShell(props: AppShellProps) {
  const { page, setPage, railExpanded, setRailExpanded, evidenceOpen, setEvidenceOpen, palette, setPalette } = useUiStore();
  const [commandOpen, setCommandOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandOpen(true);
      }
      if (event.key === "Escape") {
        setCommandOpen(false);
        setSettingsOpen(false);
      }
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const activeSession = props.sessions.find((item) => item.name === props.session);
  return (
    <div className={styles.app} data-palette={palette}>
      <aside className={`${styles.rail} ${railExpanded ? styles.railExpanded : ""}`} aria-label="Primary navigation">
        <button className={styles.brand} type="button" aria-label="APEX home" onClick={() => setPage("overview")}>
          <span className={styles.brandMark}>A</span><span className={styles.brandText}>APEX</span>
        </button>
        <nav className={styles.railNav}>
          {navigation.map((item) => (
            <button
              type="button"
              className={`${styles.navItem} ${page === item.id ? styles.navItemActive : ""}`}
              key={item.id}
              aria-current={page === item.id ? "page" : undefined}
              onClick={() => setPage(item.id)}
              title={item.label}
            >
              <span className={styles.navIcon} aria-hidden="true">{item.glyph}</span>
              <span className={styles.navLabel}>{item.label}</span>
            </button>
          ))}
        </nav>
        <button
          type="button"
          className={styles.railToggle}
          aria-expanded={railExpanded}
          aria-label={railExpanded ? "Collapse navigation" : "Expand navigation"}
          onClick={() => setRailExpanded(!railExpanded)}
        >
          <span className={styles.navIcon}>{railExpanded ? "‹" : "›"}</span><span className={styles.navLabel}>Collapse</span>
        </button>
      </aside>
      <div className={styles.workspace}>
        {props.offlineMessage && <div className={styles.offlineBanner} role="alert">{props.offlineMessage}</div>}
        <header className={styles.topbar}>
          <div className={styles.topbarLeft}>
            <button className={styles.contextButton} type="button" onClick={() => setCommandOpen(true)} aria-label="Switch season, Grand Prix, and session">
              <span>
                <span className={styles.contextPrimary}>{props.year ?? "—"} · {props.gp || "Select Grand Prix"}</span>
                <span className={styles.contextMeta}>{props.session || "Select session"} <span className={styles.contextChevron}>⌄</span></span>
              </span>
              <kbd className={styles.commandHint}>⌘K</kbd>
            </button>
          </div>
          <div className={styles.topbarRight}>
            <span className={styles.teamBadge} title={props.teamName || "Select your team in settings"}>
              <i className={`${styles.teamDot} ${teamColourClass(props.teamName || "Reference")}`} />
              {props.teamName || "TEAM NOT SET"}
            </span>
            <span className={`${styles.freshness} ${props.sessionReady ? styles.freshnessReady : ""}`} title="Ingestion timestamps are not part of the current API response">
              <i className={styles.freshnessDot} />
              {props.freshness}
            </span>
            <button
              type="button"
              className={styles.action}
              onClick={props.onRefresh}
              disabled={!props.sessionReady || props.refreshing}
              title={props.sessionReady ? "Explicitly refresh this session's data" : "Refresh becomes available when the selected session is ingested"}
            >
              ↻ <span>{props.refreshing ? "Refreshing" : "Refresh data"}</span>
            </button>
            <button className={styles.iconButton} type="button" onClick={() => setSettingsOpen(true)} aria-label="Open settings" title="Settings">⚙</button>
          </div>
        </header>
        {props.sessions.length > 0 && (
          <div className={styles.timelineArea}>
            <div className={styles.timelineWrap}>
              <span className={styles.timelineLabel}>Session timeline</span>
              <div className={styles.timeline} role="list" aria-label="Session timeline">
                {props.sessions.map((item) => {
                  const isReady = item.state === "ingested";
                  return (
                    <button
                      className={styles.sessionPill}
                      key={item.name}
                      type="button"
                      role="listitem"
                      data-state={item.state}
                      data-active={item.name === props.session}
                      disabled={!isReady}
                      title={`${item.name} · ${item.date_utc ? formatDateTimeIST(item.date_utc) : "start time unavailable"} · ${titleCase(item.state)}${item.last_error ? ` · ${item.last_error}` : ""}`}
                      onClick={() => props.onContextChange(props.year ?? new Date().getUTCFullYear(), props.gp, item.name)}
                    >
                      <span>{sessionLabel(item.name)}</span><i className={styles.stateDot} aria-hidden="true" />
                      <span className="srOnly">{titleCase(item.state)}</span>
                    </button>
                  );
                })}
              </div>
              {props.sessions.some((item) => item.state === "upcoming") && !props.sessions.some((item) => item.state === "running") && (() => {
                const nextSession = props.sessions.find((item) => item.state === "upcoming");
                return nextSession ? (
                  <Countdown
                    target={nextSession.date_utc}
                    label={`Next on-track session · ${sessionLabel(nextSession.name)} starts`}
                    expired="Next session start time reached"
                  />
                ) : null;
              })()}
            </div>
          </div>
        )}
        {props.sessions.filter((item) => item.state === "ingesting").map((item) => (
          <div className={styles.ingestionInline} key={item.name}>
            <IngestionProgress session={item} />
          </div>
        ))}
        {props.sessions.some((item) => item.state === "running") && (
          <div className={styles.runningInline} role="status">
            <i className={styles.stateDot} aria-hidden="true" />
            {props.sessions.find((item) => item.state === "running")?.name}: session in progress · data available after it ends
            {props.sessions.find((item) => item.state === "running") && (
              <Countdown
                target={props.sessions.find((item) => item.state === "running")!.estimated_end_utc}
                label="Estimated data availability (schedule-based)"
                expired="Estimated data window reached; waiting for source publication"
                tone="warning"
              />
            )}
            {props.analysisSessions.length ? ` · cross-session tools use ${props.analysisSessions.join(" + ")}` : ""}
          </div>
        )}
        {props.notice && !props.sessions.some((item) => item.state === "running") && (
          <div className={`${styles.sessionNotice} ${props.notice.tone === "error" ? styles.sessionNoticeError : ""}`} role="status">
            {props.notice.message}
          </div>
        )}
        <div className={`${styles.mainGrid} ${!evidenceOpen ? styles.mainGridEvidenceClosed : ""}`}>
          <main className={styles.mainContent}>
            {props.children}
          </main>
          <aside className={`${styles.evidence} ${!evidenceOpen ? styles.evidenceClosed : ""}`} aria-label="Evidence and limitations">
            {evidenceOpen ? (
              <>
                <div className={styles.evidenceHeader}>
                  <span className={styles.evidenceTitle}>Evidence & limitations</span>
                  <button className={styles.iconButton} type="button" onClick={() => setEvidenceOpen(false)} aria-label="Collapse evidence drawer">›</button>
                </div>
                <div className={styles.evidenceBody}>
                  <div className={styles.evidenceBlock}><span className={styles.evidenceLabel}>Source session</span><span className={styles.evidenceValue}>{props.session || "No session selected"}</span></div>
                  <div className={styles.evidenceBlock}><span className={styles.evidenceLabel}>Data state</span><span className={styles.evidenceValue}>{activeSession?.state ?? "Schedule not loaded"}</span></div>
                  <div className={styles.evidenceBlock}><span className={styles.evidenceLabel}>Ingest duration</span><span className={styles.evidenceValue}>{activeSession?.duration_s !== null && activeSession?.duration_s !== undefined ? `${activeSession.duration_s.toFixed(1)} s` : "Not reported"}</span></div>
                  <div className={styles.evidenceBlock}><span className={styles.evidenceLabel}>Session start</span><span className={styles.evidenceValue}>{activeSession?.date_utc ? formatDateTimeIST(activeSession.date_utc) : "Not available"}</span></div>
                  <div className={styles.evidenceBlock}><span className={styles.evidenceLabel}>Compound / lap</span><span className={styles.evidenceValue}>Shown with the selected telemetry evidence; not assumed from the schedule.</span></div>
                  <div className={styles.evidenceBlock}><span className={styles.evidenceLabel}>Limitations</span><span className={styles.evidenceValue}>Fastest-lap comparisons are not controlled for fuel, tyre age, traffic, or track evolution.</span></div>
                  {activeSession?.last_error && <div className={styles.evidenceBlock}><span className={styles.evidenceLabel}>Last ingestion error</span><span className={styles.evidenceError}>{activeSession.last_error}</span></div>}
                  <div className={styles.evidenceBlock}><span className={styles.evidenceLabel}>Freshness</span><span className={styles.evidenceValue}>The API does not expose an ingestion timestamp; no age is inferred.</span></div>
                </div>
              </>
            ) : (
              <button className={styles.iconButton} type="button" onClick={() => setEvidenceOpen(true)} aria-label="Open evidence drawer" title="Evidence & limitations">‹</button>
            )}
          </aside>
        </div>
      </div>
      {commandOpen && <CommandSwitcher {...props} onClose={() => setCommandOpen(false)} />}
      {settingsOpen && (
        <SettingsDialog
          {...props}
          palette={palette}
          onPaletteChange={setPalette}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}
