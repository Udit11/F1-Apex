import type {
  AskResponse,
  AiModelsResponse,
  CarryForwardReport,
  CircuitResponse,
  ContextResponse,
  DegradationRow,
  EvaluationResponse,
  EventSummary,
  StrategyResponse,
  TelemetryComparison,
  TelemetryLapChoice,
  TraceResponse,
  TyreResponse,
  WeekendDrivers,
  WeekendStatus,
} from "./types";

class ApiError extends Error {
  readonly status: number;
  readonly detail: string;
  readonly code: string | undefined;
  readonly retryable: boolean;

  constructor(status: number, detail: string, code?: string, retryable = false) {
    super(detail);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
    this.code = code;
    this.retryable = retryable;
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) {
    let detail = response.statusText || "Request failed";
    let code: string | undefined;
    let retryable = false;
    try {
      const body: { detail?: string | { code?: string; message?: string; retryable?: boolean } } = await response.json();
      if (typeof body.detail === "string") {
        detail = body.detail;
      } else if (body.detail) {
        detail = body.detail.message ?? detail;
        code = body.detail.code;
        retryable = body.detail.retryable ?? false;
      }
    } catch {
      detail = response.statusText || `HTTP ${response.status}`;
    }
    throw new ApiError(response.status, detail, code, retryable);
  }
  return response.json() as Promise<T>;
}

function query(values: Record<string, string | number | boolean | undefined>): string {
  const entries = Object.entries(values).filter((entry): entry is [string, string | number | boolean] => entry[1] !== undefined);
  return new URLSearchParams(entries.map(([key, value]) => [key, String(value)])).toString();
}

export const api = {
  seasons: (): Promise<number[]> => request("/api/seasons"),
  events: (year: number): Promise<EventSummary[]> => request(`/api/events/${year}`),
  context: (): Promise<ContextResponse> => request("/api/context"),
  weekend: (year: number, gp: string, session?: string): Promise<WeekendDrivers> =>
    request(`/api/weekend?${query({ year, gp, session })}`),
  weekendStatus: (year: number, gp: string): Promise<WeekendStatus> =>
    request(`/api/weekend/status?${query({ year, gp })}`),
  carryForward: (year: number, gp: string, sessions: string[], compound?: string): Promise<CarryForwardReport> =>
    request(`/api/carry-forward?${query({ year, gp, sessions: sessions.join(","), compound })}`),
  ingest: (year: number, gp: string, session: string): Promise<{ state: string }> =>
    request("/api/ingest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ year, gp, session }),
    }),
  putConfig: (config: { team: string; prospects: string[] }): Promise<{ team: string; prospects: string[] }> =>
    request("/api/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(config),
    }),
  circuit: (year: number, gp: string, session: string): Promise<CircuitResponse> =>
    request(`/api/circuit?${query({ year, gp, session })}`),
  sections: (year: number, gp: string, team: string, sessions: string[], compound?: string) =>
    request<{ analysis: import("./types").SectionAnalysis[]; opportunities: Record<string, unknown>; limitations: string[] }>(
      `/api/analysis/sections?${query({ year, gp, team, sessions: sessions.join(","), compound })}`,
    ),
  trace: (year: number, gp: string, sectionId: string, drivers: string, sessions: string[], compound?: string): Promise<TraceResponse> =>
    request(`/api/analysis/trace?${query({ year, gp, section_id: sectionId, drivers, sessions: sessions.join(","), compound })}`),
  telemetryLaps: (
    year: number,
    gp: string,
    session: string,
    sectionId: string,
    drivers: string[],
  ): Promise<{ laps: Record<string, TelemetryLapChoice[]> }> =>
    request(`/api/analysis/telemetry-laps?${query({ year, gp, session, section_id: sectionId, drivers: drivers.join(",") })}`),
  telemetryComparison: (
    year: number,
    gp: string,
    session: string,
    sectionId: string,
    driver: string,
    lap: number,
    referenceDriver: string,
    referenceLap: number,
  ): Promise<TelemetryComparison> =>
    request(`/api/analysis/telemetry-comparison?${query({
      year,
      gp,
      session,
      section_id: sectionId,
      driver,
      lap,
      reference_driver: referenceDriver,
      reference_lap: referenceLap,
    })}`),
  evaluation: (year: number, gp: string, drivers: string, sessions: string[], compound?: string): Promise<EvaluationResponse> =>
    request(`/api/drivers/evaluation?${query({ year, gp, drivers, sessions: sessions.join(","), compound })}`),
  tyres: (year: number, gp: string, sessions: string[], compound?: string): Promise<TyreResponse> =>
    request(`/api/tyres?${query({ year, gp, sessions: sessions.join(","), compound })}`),
  strategy: (
    year: number,
    gp: string,
    totalLaps: number,
    pitLossSeconds: number,
    safetyCarFactor: number,
    sessions: string[],
    compound?: string,
  ): Promise<StrategyResponse> =>
    request(`/api/strategy?${query({
      year,
      gp,
      total_laps: totalLaps,
      pit_loss_s: pitLossSeconds,
      sc_factor: safetyCarFactor,
      sessions: sessions.join(","),
      compound,
    })}`),
  aiModels: (): Promise<AiModelsResponse> => request("/api/ai/models"),
  ask: (body: { year: number; gp: string; team: string; question: string; session: string; model?: string }): Promise<AskResponse> =>
    request("/api/ai/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  telemetryCoach: (body: {
    year: number;
    gp: string;
    session: string;
    section_id: string;
    driver: string;
    lap: number;
    reference_driver: string;
    reference_lap: number;
    model?: string;
  }): Promise<AskResponse> =>
    request("/api/ai/telemetry-coach", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
};

export { ApiError };
