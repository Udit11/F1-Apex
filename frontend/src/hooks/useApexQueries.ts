import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import type {
  AiModelsResponse,
  AskResponse,
  CarryForwardReport,
  ContextResponse,
  TelemetryComparison,
  WeekendStatus,
} from "../types";

export const queryKeys = {
  seasons: ["seasons"] as const,
  events: (year: number) => ["events", year] as const,
  context: ["context"] as const,
  weekend: (year: number, gp: string) => ["weekend", year, gp] as const,
  status: (year: number, gp: string) => ["weekend-status", year, gp] as const,
  circuit: (year: number, gp: string, session: string) => ["circuit", year, gp, session] as const,
  analysis: (year: number, gp: string, sessions: string, team: string, compound: string) => ["analysis", year, gp, sessions, team, compound] as const,
  trace: (year: number, gp: string, sessions: string, section: string, drivers: string, compound: string) => ["trace", year, gp, sessions, section, drivers, compound] as const,
  telemetryLaps: (year: number, gp: string, session: string, section: string, drivers: string) =>
    ["telemetry-laps", year, gp, session, section, drivers] as const,
  telemetryComparison: (
    year: number, gp: string, session: string, section: string,
    driver: string, lap: number, reference: string, referenceLap: number,
  ) => ["telemetry-comparison", year, gp, session, section, driver, lap, reference, referenceLap] as const,
  carry: (year: number, gp: string, sessions: string, compound: string) => ["carry-forward", year, gp, sessions, compound] as const,
  evaluation: (year: number, gp: string, session: string, drivers: string, compound: string) => ["evaluation", year, gp, session, drivers, compound] as const,
  tyres: (year: number, gp: string, sessions: string, compound: string) =>
    ["tyres", year, gp, sessions, compound] as const,
  strategy: (year: number, gp: string, laps: number, pitLoss: number, safetyCar: number, sessions: string, compound: string) =>
    ["strategy", year, gp, laps, pitLoss, safetyCar, sessions, compound] as const,
};

export function useSeasons() {
  return useQuery({ queryKey: queryKeys.seasons, queryFn: api.seasons, staleTime: 60 * 60_000 });
}

export function useEvents(year: number | undefined) {
  return useQuery({
    queryKey: queryKeys.events(year ?? 0),
    queryFn: () => api.events(year ?? 0),
    enabled: year !== undefined,
    staleTime: 30 * 60_000,
  });
}

export function useContext() {
  return useQuery<ContextResponse>({ queryKey: queryKeys.context, queryFn: api.context, staleTime: 60_000 });
}

export function useWeekendStatus(year: number | undefined, gp: string) {
  return useQuery<WeekendStatus>({
    queryKey: queryKeys.status(year ?? 0, gp),
    queryFn: () => api.weekendStatus(year ?? 0, gp),
    enabled: year !== undefined && gp.length > 0,
    refetchInterval: (query) => {
      const sessions = query.state.data?.sessions ?? [];
      if (sessions.some((session) => session.state === "ingesting")) return 5_000;
      if (sessions.some((session) => session.state === "queued")) return 10_000;
      const nextRetry = sessions
        .map((session) => session.next_retry_at ? Date.parse(session.next_retry_at) : NaN)
        .filter(Number.isFinite)
        .sort((left, right) => left - right)[0];
      if (nextRetry !== undefined) {
        const untilRetry = nextRetry - Date.now();
        return untilRetry > 0 ? Math.min(60_000, Math.max(1_000, untilRetry)) : 60_000;
      }
      return query.state.data?.weekend_state === "in_progress" ? 60_000 : false;
    },
  });
}

export function useWeekend(year: number | undefined, gp: string, session: string | undefined) {
  return useQuery({
    queryKey: queryKeys.weekend(year ?? 0, gp),
    queryFn: () => api.weekend(year ?? 0, gp, session),
    enabled: year !== undefined && gp.length > 0,
    staleTime: 60_000,
  });
}

export function useCircuit(year: number | undefined, gp: string, session: string | undefined, ready: boolean) {
  return useQuery({
    queryKey: queryKeys.circuit(year ?? 0, gp, session ?? ""),
    queryFn: () => api.circuit(year ?? 0, gp, session ?? ""),
    enabled: year !== undefined && gp.length > 0 && Boolean(session) && ready,
    staleTime: 5 * 60_000,
  });
}

export function useAnalysis(
  year: number | undefined,
  gp: string,
  sessions: string[],
  teamDrivers: string[],
  compound: string | undefined,
  ready: boolean,
) {
  const team = teamDrivers.join(",");
  const scope = sessions.join(",");
  return useQuery({
    queryKey: queryKeys.analysis(year ?? 0, gp, scope, team, compound ?? ""),
    queryFn: () => api.sections(year ?? 0, gp, team, sessions, compound),
    enabled: year !== undefined && gp.length > 0 && sessions.length > 0 && Boolean(team) && ready,
    staleTime: 5 * 60_000,
  });
}

export function useTrace(
  year: number | undefined,
  gp: string,
  sessions: string[],
  section: string | null,
  drivers: string[],
  compound: string | undefined,
  enabled = true,
) {
  const selected = drivers.join(",");
  const scope = sessions.join(",");
  return useQuery({
    queryKey: queryKeys.trace(year ?? 0, gp, scope, section ?? "", selected, compound ?? ""),
    queryFn: () => api.trace(year ?? 0, gp, section ?? "", selected, sessions, compound),
    enabled: enabled && year !== undefined && gp.length > 0 && sessions.length > 0 && Boolean(section) && Boolean(selected),
    staleTime: 5 * 60_000,
  });
}

export function useTelemetryLaps(
  year: number | undefined,
  gp: string,
  session: string,
  section: string,
  drivers: string[],
  enabled: boolean,
) {
  const selected = drivers.join(",");
  return useQuery({
    queryKey: queryKeys.telemetryLaps(year ?? 0, gp, session, section, selected),
    queryFn: () => api.telemetryLaps(year ?? 0, gp, session, section, drivers),
    enabled: enabled && year !== undefined && gp.length > 0 && Boolean(session) && Boolean(section) && Boolean(selected),
    staleTime: 5 * 60_000,
  });
}

export function useTelemetryComparison(
  year: number | undefined,
  gp: string,
  session: string,
  section: string,
  driver: string,
  lap: number | undefined,
  reference: string,
  referenceLap: number | undefined,
  enabled: boolean,
) {
  return useQuery<TelemetryComparison>({
    queryKey: queryKeys.telemetryComparison(
      year ?? 0, gp, session, section, driver, lap ?? 0, reference, referenceLap ?? 0,
    ),
    queryFn: () => api.telemetryComparison(
      year ?? 0, gp, session, section, driver, lap ?? 0, reference, referenceLap ?? 0,
    ),
    enabled: enabled && year !== undefined && gp.length > 0 && Boolean(session) && Boolean(section)
      && Boolean(driver) && lap !== undefined && Boolean(reference) && referenceLap !== undefined,
    staleTime: 5 * 60_000,
  });
}

export function useTelemetryCoach() {
  return useMutation<AskResponse, Error, {
    year: number;
    gp: string;
    session: string;
    section_id: string;
    driver: string;
    lap: number;
    reference_driver: string;
    reference_lap: number;
    model?: string;
  }>({
    mutationFn: api.telemetryCoach,
  });
}

export function useCarryForward(year: number | undefined, gp: string, sessions: string[], compound: string | undefined, enabled: boolean, poll: boolean) {
  const scope = sessions.join(",");
  const filter = compound ?? "";
  return useQuery<CarryForwardReport>({
    queryKey: queryKeys.carry(year ?? 0, gp, scope, filter),
    queryFn: () => api.carryForward(year ?? 0, gp, sessions, compound),
    enabled: year !== undefined && gp.length > 0 && enabled,
    refetchInterval: poll ? 60_000 : false,
  });
}

export function useEvaluation(year: number | undefined, gp: string, sessions: string[], drivers: string[], compound: string | undefined, enabled: boolean) {
  const selected = drivers.join(",");
  const scope = sessions.join(",");
  return useQuery({
    queryKey: queryKeys.evaluation(year ?? 0, gp, scope, selected, compound ?? ""),
    queryFn: () => api.evaluation(year ?? 0, gp, selected, sessions, compound),
    enabled: enabled && year !== undefined && gp.length > 0 && sessions.length > 0 && Boolean(selected),
    staleTime: 5 * 60_000,
  });
}

export function useTyres(year: number | undefined, gp: string, sessions: string[], compound: string | undefined) {
  const scope = sessions.join(",");
  const filter = compound ?? "";
  return useQuery({
    queryKey: queryKeys.tyres(year ?? 0, gp, scope, filter),
    queryFn: () => api.tyres(year ?? 0, gp, sessions, compound),
    enabled: year !== undefined && gp.length > 0 && sessions.length > 0,
    staleTime: 10 * 60_000,
  });
}

export function useStrategy(
  year: number | undefined,
  gp: string,
  laps: number,
  pitLoss: number,
  safetyCar: number,
  sessions: string[],
  compound: string | undefined,
  enabled: boolean,
) {
  const scope = sessions.join(",");
  const filter = compound ?? "";
  return useQuery({
    queryKey: queryKeys.strategy(year ?? 0, gp, laps, pitLoss, safetyCar, scope, filter),
    queryFn: () => api.strategy(year ?? 0, gp, laps, pitLoss, safetyCar, sessions, compound),
    enabled: enabled && year !== undefined && gp.length > 0 && sessions.length > 0,
    staleTime: 5 * 60_000,
  });
}

export function useRefreshSession() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ year, gp, session }: { year: number; gp: string; session: string }) =>
      api.ingest(year, gp, session),
    onSuccess: (_result, variables) => {
      void client.invalidateQueries({ queryKey: queryKeys.status(variables.year, variables.gp) });
      void client.invalidateQueries({ queryKey: queryKeys.circuit(variables.year, variables.gp, variables.session) });
    },
  });
}

export function useSaveConfig() {
  return useMutation({
    mutationFn: (config: { team: string; prospects: string[] }) => api.putConfig(config),
  });
}

export function useAsk() {
  return useMutation<AskResponse, Error, { year: number; gp: string; team: string; question: string; session: string; model?: string }>({
    mutationFn: api.ask,
  });
}

export function useAiModels(enabled: boolean) {
  return useQuery<AiModelsResponse>({
    queryKey: ["ai-models"],
    queryFn: api.aiModels,
    enabled,
    staleTime: 10 * 60_000,
    retry: false,
  });
}
