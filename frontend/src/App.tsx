import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import AppShell from "./components/AppShell";
import ScreenErrorBoundary from "./components/ScreenErrorBoundary";
import {
  useAnalysis,
  useAiModels,
  useAsk,
  useCarryForward,
  useCircuit,
  useContext,
  useEvaluation,
  useEvents,
  useRefreshSession,
  useSaveConfig,
  useSeasons,
  useTrace,
  useTyres,
  useWeekend,
  useWeekendStatus,
} from "./hooks/useApexQueries";
import { useUiStore } from "./state/uiStore";
import { resolveTelemetrySessionScope } from "./utils/sessionScope";
import type { PageId } from "./types";
import { EmptyState, ErrorState, LoadingState } from "./screens/ScreenStates";

const Overview = lazy(() => import("./screens/Overview"));
const CircuitIntelligence = lazy(() => import("./screens/CircuitIntelligence"));
const RaceWeekend = lazy(() => import("./screens/RaceWeekend"));
const CornerComparison = lazy(() => import("./screens/CornerComparison"));
const TelemetryCompare = lazy(() => import("./screens/TelemetryCompare"));
const DriverEvaluation = lazy(() => import("./screens/DriverEvaluation"));
const TyreIntelligence = lazy(() => import("./screens/TyreIntelligence"));
const RaceStrategy = lazy(() => import("./screens/RaceStrategy"));
const AiRaceEngineer = lazy(() => import("./screens/AiRaceEngineer"));

const pageTitles: Record<PageId, string> = {
  overview: "Overview",
  weekend: "Race Weekend",
  circuit: "Circuit Intelligence",
  corners: "Corner Comparison",
  telemetry: "Telemetry Compare",
  drivers: "Driver Evaluation",
  tyres: "Tyre Intelligence",
  strategy: "Race Strategy",
  engineer: "AI Race Engineer",
};

interface ContextOverride {
  year: number;
  gp: string;
  session: string;
}

export default function App() {
  const { page, setPage, pinnedSession, setPinnedSession, selectedSection, setSelectedSection, setSelectedSections, palette, setPalette, selectedDrivers, setSelectedDrivers, selectedAiModel, setSelectedAiModel } = useUiStore();
  const seasonsQuery = useSeasons();
  const contextQuery = useContext();
  const [contextOverride, setContextOverride] = useState<ContextOverride>();
  const [analysisScope, setAnalysisScope] = useState<string[] | null>(null);
  const [compoundFilter, setCompoundFilter] = useState<string | undefined>();
  const priorIngestedSessions = useRef<string[]>([]);
  const [teamName, setTeamName] = useState("");
  const [prospects, setProspects] = useState<string[]>([]);
  const [configLoaded, setConfigLoaded] = useState(false);
  const [browserOffline, setBrowserOffline] = useState(!navigator.onLine);
  const saveConfig = useSaveConfig();
  const refreshSession = useRefreshSession();

  useEffect(() => {
    const update = () => setBrowserOffline(!navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  useEffect(() => {
    const context = contextQuery.data;
    if (!context) return;
    if (!contextOverride) {
      setContextOverride({ year: context.year, gp: context.event.name, session: context.session?.name ?? "" });
      setTeamName(context.config.team ?? "");
      setProspects(context.config.prospects ?? []);
      setConfigLoaded(true);
    }
  }, [contextQuery.data, contextOverride]);

  useEffect(() => {
    if (!configLoaded || !teamName) return;
    saveConfig.mutate({ team: teamName, prospects });
  }, [teamName, prospects, configLoaded]);

  const year = contextOverride?.year;
  const gp = contextOverride?.gp ?? "";
  const session = contextOverride?.session ?? "";
  const eventsQuery = useEvents(year);
  const statusQuery = useWeekendStatus(year, gp);
  const scheduleSessions = statusQuery.data?.sessions ?? [];
  const selectedStatus = scheduleSessions.find((item) => item.name === session);
  const ingestedNames = useMemo(
    () => scheduleSessions.filter((item) => item.state === "ingested").map((item) => item.name),
    [scheduleSessions],
  );

  useEffect(() => {
    if (!statusQuery.data) return;
    setAnalysisScope((current) => {
      if (current === null) return null;
      const newlyIngested = ingestedNames.filter((name) => !priorIngestedSessions.current.includes(name));
      return [...current.filter((name) => ingestedNames.includes(name)), ...newlyIngested];
    });
    priorIngestedSessions.current = ingestedNames;
  }, [statusQuery.data, ingestedNames]);

  useEffect(() => {
    if (pinnedSession || !statusQuery.data || !scheduleSessions.length) return;
    const latestAvailable = [...scheduleSessions].reverse().find((item) => item.state === "ingested");
    if (latestAvailable && latestAvailable.name !== session) {
      setContextOverride((current) => current ? { ...current, session: latestAvailable.name } : current);
    }
  }, [scheduleSessions, pinnedSession, session, statusQuery.data]);

  const sessionReady = selectedStatus?.state === "ingested";
  const scopedSessions = analysisScope ?? ingestedNames;
  const latestIngestedSession = [...scheduleSessions].reverse().find((item) => item.state === "ingested")?.name;
  const { activeSession: analysisSession, sessions: telemetrySessions } = resolveTelemetrySessionScope(
    session,
    sessionReady,
    latestIngestedSession,
    analysisScope,
  );
  const telemetryPage = page === "overview" || page === "circuit" || page === "corners";
  const circuitPage = telemetryPage || page === "telemetry";
  const circuitQuery = useCircuit(year, gp, analysisSession, Boolean(analysisSession) && circuitPage);
  const weekendQuery = useWeekend(year, gp, analysisSession);
  const roster = weekendQuery.data?.drivers ?? [];
  const actualTeamDrivers = roster.filter((driver) => driver.team === teamName).slice(0, 2).map((driver) => driver.driver);
  const effectiveDrivers = actualTeamDrivers;
  const analysisDrivers = [...new Set([...effectiveDrivers, ...prospects])];
  useEffect(() => {
    if (actualTeamDrivers.length && !selectedDrivers.length) {
      setSelectedDrivers([...actualTeamDrivers, ...prospects].slice(0, 5));
    }
  }, [actualTeamDrivers, prospects, selectedDrivers.length, setSelectedDrivers]);
  const analysisQuery = useAnalysis(year, gp, telemetrySessions, analysisDrivers, compoundFilter, telemetryPage);
  const allEvaluationDrivers = selectedDrivers.length
    ? selectedDrivers.slice(0, 5)
    : [...effectiveDrivers, ...prospects].slice(0, 5);
  const evaluationQuery = useEvaluation(year, gp, scopedSessions, allEvaluationDrivers, compoundFilter, page === "drivers");
  const carryRace = scheduleSessions.find((item) => item.name.toLowerCase() === "race");
  const carryPoll = carryRace?.state === "upcoming" || carryRace?.state === "running";
  const carryEnabled = page === "weekend" || Boolean(carryRace && ["upcoming", "running", "completed", "ingesting", "ingested", "degraded", "unavailable_yet", "unavailable_without_login"].includes(carryRace.state));
  const carryQuery = useCarryForward(year, gp, scopedSessions, compoundFilter, carryEnabled, carryPoll);
  const tyresQuery = useTyres(year, gp, scopedSessions, compoundFilter);
  const referenceDriver = circuitQuery.data?.reference_driver;
  const traceDrivers = [...new Set([...(referenceDriver ? [referenceDriver] : []), ...selectedDrivers])];
  const traceQuery = useTrace(year, gp, telemetrySessions, selectedSection, traceDrivers, compoundFilter, page === "corners");
  const ask = useAsk();
  const aiModelsQuery = useAiModels(page === "engineer" || page === "telemetry");
  const notice = (() => {
    if (selectedStatus?.state === "unavailable_yet") {
      if (selectedStatus.step === "waiting_for_live_window") {
        return {
          tone: "warning" as const,
          message: `${session}: OpenF1 is temporarily restricting historical requests during a live session. APEX will retry automatically; no live-data subscription is used.`,
        };
      }
      return { tone: "warning" as const, message: `${session}: session data unavailable yet — ${selectedStatus.last_error ?? "retry scheduled"}` };
    }
    if (selectedStatus?.state === "unavailable_without_login") {
      return { tone: "warning" as const, message: `${session}: this timing source is restricted; using available public data instead.` };
    }
    if (selectedStatus?.state === "degraded") {
      return { tone: "warning" as const, message: `${session}: lap timing is available, but corner-level telemetry is not.` };
    }
    if (selectedStatus?.state === "failed") {
      return { tone: "error" as const, message: `${session}: ingestion failed — ${selectedStatus.last_error ?? "technical details are in the evidence drawer"}` };
    }
    if (selectedStatus?.state === "ingesting") {
      return { tone: "warning" as const, message: `${session}: downloading session data · attempt ${selectedStatus.attempt} · this session is independent of other sessions` };
    }
    if (selectedStatus?.state === "completed") {
      return { tone: "warning" as const, message: `${session}: session complete · data download is queued` };
    }
    if (refreshSession.isError) {
      return { tone: "error" as const, message: "Refresh request failed. Check technical details in the evidence drawer." };
    }
    if (saveConfig.isError) {
      return { tone: "error" as const, message: "Settings could not be saved to the backend." };
    }
    if (contextQuery.data?.fallback_reason && contextQuery.data.event.name === gp && contextQuery.data.year === year) {
      return { tone: "warning" as const, message: contextQuery.data.fallback_reason };
    }
    if (statusQuery.isError) {
      return { tone: "error" as const, message: "Weekend session status is unavailable; retry the schedule request." };
    }
    return undefined;
  })();

  function changeContext(nextYear: number, nextGp: string, nextSession: string) {
    setContextOverride({ year: nextYear, gp: nextGp, session: nextSession });
    setPinnedSession(true);
    setAnalysisScope(null);
    setCompoundFilter(undefined);
    priorIngestedSessions.current = [];
    setSelectedSection(null);
    setSelectedSections([]);
  }

  function chooseTeam(team: string) {
    setTeamName(team);
    const choices = roster.filter((driver) => driver.team === team).slice(0, 2).map((driver) => driver.driver);
    setSelectedDrivers([...choices, ...prospects].slice(0, 5));
  }

  function chooseProspects(next: string[]) {
    const limited = next.slice(0, 3);
    setProspects(limited);
    setSelectedDrivers([...actualTeamDrivers, ...limited].slice(0, 5));
  }

  function selectSection(id: string) {
    setSelectedSection(id);
    setSelectedSections([id]);
    setPage("circuit");
  }

  function refresh() {
    if (!year || !gp || !session) return;
    refreshSession.mutate({ year, gp, session });
  }

  const freshness = sessionReady ? `${session} ingested · timestamp unavailable` : `${session || "No session"} · data pending`;
  const child = contextQuery.isError
    ? <ErrorState error={contextQuery.error} retry={() => void contextQuery.refetch()} />
    : contextQuery.isLoading
      ? <LoadingState label="season and event context" />
      : !year || !gp
        ? <EmptyState title="Weekend context unavailable" description="Select a season and Grand Prix using the context switcher." />
        : <Suspense fallback={<LoadingState label={pageTitles[page]} />}>
          {page === "overview" ? (
            <Overview
              year={year}
              gp={gp}
              session={session}
              teamName={teamName}
              teamDrivers={effectiveDrivers}
              circuit={circuitQuery.data}
              analysis={analysisQuery.data?.analysis}
              sessionReady={sessionReady}
              analysisReady={telemetrySessions.length > 0}
              loading={circuitQuery.isLoading}
              error={circuitQuery.error}
              analysisLoading={analysisQuery.isLoading}
              analysisError={analysisQuery.error}
              retry={() => void circuitQuery.refetch()}
              retryAnalysis={() => void analysisQuery.refetch()}
              onNavigate={setPage}
              onSelectSection={selectSection}
            />
          ) : page === "weekend" ? (
            <RaceWeekend
              year={year}
              gp={gp}
              sessions={scheduleSessions}
              analysisScope={scopedSessions}
              onAnalysisScopeChange={(nextScope) => setAnalysisScope(nextScope)}
              compoundFilter={compoundFilter}
              onCompoundFilterChange={setCompoundFilter}
              onRetrySession={(retrySession) => refreshSession.mutate({ year, gp, session: retrySession })}
              weekendState={statusQuery.data?.weekend_state ?? "complete"}
              fallbackReason={contextQuery.data?.event.name === gp && contextQuery.data.year === year ? contextQuery.data.fallback_reason : null}
              carry={carryQuery.data}
              carryLoading={carryQuery.isLoading}
              carryError={carryQuery.error}
              carryRetry={() => void carryQuery.refetch()}
              onSelectSession={(nextSession) => changeContext(year, gp, nextSession)}
              onSelectSection={selectSection}
            />
          ) : page === "circuit" ? (
            <CircuitIntelligence
              circuit={circuitQuery.data}
              analysis={analysisQuery.data?.analysis}
              drivers={effectiveDrivers}
              isLoading={circuitQuery.isLoading}
              analysisLoading={analysisQuery.isLoading}
              error={circuitQuery.error}
              analysisError={analysisQuery.error}
              retry={() => void circuitQuery.refetch()}
              retryAnalysis={() => void analysisQuery.refetch()}
              onCompare={() => setPage("corners")}
            />
          ) : page === "corners" ? (
            <CornerComparison
              circuit={circuitQuery.data}
              analysis={analysisQuery.data?.analysis}
              traces={traceQuery.data}
              drivers={Object.keys(circuitQuery.data?.drivers ?? {})}
              teamDrivers={effectiveDrivers}
              prospects={prospects}
              reference={referenceDriver}
              selectedSection={selectedSection}
              traceLoading={traceQuery.isLoading}
              error={traceQuery.error}
              retry={() => void traceQuery.refetch()}
              onSelectSection={() => setPage("circuit")}
              onToggleDriver={(driver) => {
                const next = selectedDrivers.includes(driver)
                  ? selectedDrivers.filter((item) => item !== driver)
                  : selectedDrivers.length < 4 ? [...selectedDrivers, driver] : selectedDrivers;
                setSelectedDrivers(next);
              }}
            />
          ) : page === "telemetry" ? (
            <TelemetryCompare
              year={year}
              gp={gp}
              session={analysisSession ?? ""}
              circuit={circuitQuery.data}
              drivers={Object.keys(circuitQuery.data?.drivers ?? {})}
              teamDrivers={effectiveDrivers}
              selectedModel={selectedAiModel}
              onModelChange={setSelectedAiModel}
              models={aiModelsQuery.data}
              modelsLoading={aiModelsQuery.isLoading}
              modelsError={aiModelsQuery.error}
              retryModels={() => void aiModelsQuery.refetch()}
              circuitLoading={circuitQuery.isLoading}
              circuitError={circuitQuery.error}
              retryCircuit={() => void circuitQuery.refetch()}
            />
          ) : page === "drivers" ? (
            <DriverEvaluation
              teamName={teamName}
              teamDrivers={effectiveDrivers}
              prospects={prospects}
              roster={roster}
              scores={evaluationQuery.data}
              loading={evaluationQuery.isLoading}
              error={evaluationQuery.error}
              retry={() => void evaluationQuery.refetch()}
            />
          ) : page === "tyres" ? (
            <TyreIntelligence
              data={tyresQuery.data}
              loading={tyresQuery.isLoading}
              error={tyresQuery.error}
              retry={() => void tyresQuery.refetch()}
              sessions={scopedSessions}
            />
          ) : page === "strategy" ? (
            <RaceStrategy
              year={year}
              gp={gp}
              sessions={scopedSessions}
              compound={compoundFilter}
            />
          ) : page === "engineer" ? (
            <AiRaceEngineer
              year={year}
              gp={gp}
              session={analysisSession ?? session}
              teamDrivers={effectiveDrivers}
              analysis={analysisQuery.data?.analysis}
              ask={ask}
              models={aiModelsQuery.data}
              modelsLoading={aiModelsQuery.isLoading}
              modelsError={aiModelsQuery.error}
              retryModels={() => void aiModelsQuery.refetch()}
              selectedModel={selectedAiModel}
              onModelChange={setSelectedAiModel}
              onSelectSection={selectSection}
            />
          ) : (
            <EmptyState title="Screen unavailable" description="Choose one of the APEX navigation sections." />
          )}
        </Suspense>;

  return (
    <AppShell
      year={year}
      gp={gp}
      session={session}
      sessions={scheduleSessions}
      analysisSessions={scopedSessions}
      events={eventsQuery.data ?? []}
      seasons={seasonsQuery.data ?? []}
      teamName={teamName}
      teamDrivers={effectiveDrivers}
      prospects={prospects}
      driverRoster={roster}
      pageTitle={pageTitles[page]}
      freshness={freshness}
      sessionReady={sessionReady}
      refreshing={refreshSession.isPending}
      notice={notice}
      offlineMessage={browserOffline ? "Offline · APEX is showing cached workspace state; live session data is unavailable." : contextQuery.isError ? "Backend unavailable · reconnect to load live APEX data." : undefined}
      onContextChange={changeContext}
      onRefresh={refresh}
      onTeamChange={chooseTeam}
      onProspectsChange={chooseProspects}
    >
      <ScreenErrorBoundary key={`${page}|${year ?? ""}|${gp}|${session}`}>
        {child}
      </ScreenErrorBoundary>
    </AppShell>
  );
}
