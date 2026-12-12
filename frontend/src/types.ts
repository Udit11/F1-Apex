export type PageId =
  | "overview"
  | "weekend"
  | "circuit"
  | "corners"
  | "telemetry"
  | "drivers"
  | "tyres"
  | "strategy"
  | "engineer";

export type PaletteMode = "standard" | "colorblind";
export type HeatMetric = "time" | "entry" | "minimum" | "exit";

export interface EventSummary {
  round?: number;
  name: string;
  date_utc: string | null;
  sessions: string[];
  session_schedule: Array<{ name: string; date_utc: string | null }>;
}

export interface SessionEntry {
  name: string;
  date_utc: string;
  estimated_end_utc: string;
  state: "upcoming" | "running" | "completed" | "queued" | "ingesting" | "ingested" | "degraded" | "failed" | "unavailable_yet" | "unavailable_without_login";
  last_error: string | null;
  attempt: number;
  next_retry_at: string | null;
  duration_s: number | null;
  step?: string | null;
  elapsed_s?: number | null;
  bytes_loaded?: number;
  rows_loaded?: number;
  retry_delay_s?: number | null;
  source?: string | null;
  source_by_dataset?: Record<string, string | null>;
}

export interface WeekendStatus {
  sessions: SessionEntry[];
  weekend_state: "in_progress" | "complete";
}

export interface ContextResponse {
  year: number;
  event: {
    name: string;
    country: string;
    location: string;
    date_utc: string;
    sessions: string[];
    session_schedule: Array<{ name: string; date_utc: string }>;
  };
  session: { name: string; date_utc: string } | null;
  ingested_sessions: Array<{ name: string; date_utc: string }>;
  completed_sessions: Array<{ name: string; date_utc: string }>;
  upcoming_sessions: Array<{ name: string; date_utc: string; state: SessionEntry["state"] }>;
  weekend_state: "in_progress" | "complete" | "fallback";
  fallback_reason: string | null;
  config: { team: string | null; prospects: string[] };
}

export interface Section {
  id: string;
  name: string;
  kind: "corner" | "straight";
  start: number;
  end: number;
  apex?: number;
}

export interface DriverMetric {
  time_s: number;
  entry_kph: number;
  min_kph: number;
  exit_kph: number;
  throttle_pickup_m_after_apex?: number | null;
  brake_point_m_before_entry?: number | null;
  apex_gear?: number | null;
}

export interface SectionAnalysis {
  section: Section;
  best_driver: string;
  metrics: Record<string, DriverMetric>;
  coverage?: {
    available_drivers: string[];
    excluded_drivers: string[];
  };
  team: Record<string, {
    loss_to_best_s: number;
    field_position: number;
    status: "weakness" | "strength" | "neutral";
    cause_hint: string | null;
    hint_note: string | null;
  }>;
  ranking: Array<{ driver: string; time_s: number; delta_to_best_s: number }>;
  session_results?: Array<{
    session: string;
    comparison_group: { compound_class: string; lap_type: string };
    lap_by_driver: Record<string, number | null>;
    best_driver: string;
    metrics: Record<string, DriverMetric>;
  }>;
  support?: Record<string, { sessions: number; laps: number; confidence: "high" | "medium" | "low" }>;
  comparison_group?: { compound_class: string; lap_type: string };
  unfair_comparisons?: Array<{ compound_class: string; lap_type: string }>;
  lap_evidence?: Record<string, Array<{
    session: string;
    lap: number;
    driver: string;
    compound: string | null;
    compound_class: string;
    tyre_age: number | null;
    lap_type: string;
    lap_validity: string;
  }>>;
  per_lap_results?: Array<{
    session: string;
    driver: string;
    lap: number;
    compound: string | null;
    compound_class: string;
    tyre_age: number | null;
    lap_type: string;
    lap_validity: string;
    selected_for_comparison: boolean;
    metrics: DriverMetric;
  }>;
}

export interface CircuitResponse {
  reference_driver: string;
  sections: Section[];
  drivers: Record<string, { team: string; lap_time_s: number; compound: string }>;
  path: { X: number[]; Y: number[]; Distance: number[] };
}

export interface DriverTrace {
  Distance: number[];
  Speed?: number[];
  Throttle?: number[];
  Brake?: number[];
  nGear?: number[];
  Delta?: number[];
  X?: number[];
  Y?: number[];
}

export interface TraceResponse {
  section: Section;
  traces: Record<string, DriverTrace>;
  scope_traces: Array<{
    driver: string;
    session: string;
    lap: number | null;
    compound: string | null;
    tyre_age: number | null;
    trace: DriverTrace;
  }>;
}

export interface TelemetryLapChoice {
  lap: number;
  lap_time_s: number | null;
  compound: string | null;
  tyre_age: number | null;
  lap_validity: string;
}

export interface TelemetryComparison {
  session: string;
  section: Section;
  driver: {
    metadata: {
      driver: string;
      lap: number;
      lap_time_s: number | null;
      compound: string | null;
      tyre_age: number | null;
    };
    metrics: DriverMetric;
    trace: DriverTrace;
  };
  reference: {
    metadata: {
      driver: string;
      lap: number;
      lap_time_s: number | null;
      compound: string | null;
      tyre_age: number | null;
    };
    metrics: DriverMetric;
    trace: DriverTrace;
  };
}

export interface WeekendDrivers {
  sessions: string[];
  session: string | null;
  drivers: Array<{ driver: string; team: string }>;
}

export interface DegradationRow {
  driver: string;
  stint: number;
  compound: string;
  laps: number;
  deg_s_per_lap: number;
  base_s: number;
  consistency_std_s: number;
  caveat: string;
  session?: string;
  source?: string | null;
}

export interface TyreResponse {
  stints: DegradationRow[];
  compound_models: Record<string, { base_s: number; deg_s_per_lap: number; n_stints: number }>;
  sessions_used: string[];
  sources_by_session: Record<string, string>;
  limitations: string[];
}

export interface StrategyRow {
  stops: number;
  compounds: string[];
  stint_laps: number[];
  race_time_s: number;
  delta_to_best_s: number;
}

export interface StrategyResponse {
  compound_models: TyreResponse["compound_models"];
  strategies: StrategyRow[];
  sessions_used: string[];
  sources_by_session: Record<string, string>;
  limitations: string[];
  assumptions: {
    pit_loss_s: number;
    sc_factor: number;
    fuel_correction: boolean;
    traffic_modelled: boolean;
  };
}

export interface DriverMetricScore {
  score: number | null;
  mean_loss_s?: number | null;
  best_lap_s?: number | null;
  gap_to_teammate_s?: number | null;
}

export interface DriverScore {
  qualifying_pace: DriverMetricScore;
  low_speed_corners: DriverMetricScore;
  high_speed_corners: DriverMetricScore;
  consistency: DriverMetricScore;
  tyre_management: DriverMetricScore;
  caveats: string[];
}

export type EvaluationResponse = Record<string, DriverScore>;

export interface CarryForwardFinding {
  finding: string;
  section: Section;
  evidence: Array<{ session: string; lap: number | null; driver: string; section_loss_s: number }>;
  support: { sessions: number; laps: number };
  reference_driver: string;
  potential_impact: { section_loss_s: number; note: string };
  confidence: string;
  cause_hint: string;
  weakness_also_present_in_fp: boolean;
  race_relevance: { matters: boolean | null; area_type: string; reason: string };
  over_stint_assessment: {
    qualifying_compound: string | null;
    practice_degradation: Array<{ session: string; compound: string; laps: number; deg_s_per_lap: number }>;
    interpretation: string;
    fuel_corrected: false;
  };
  limitations: string[];
}

export interface CarryForwardReport {
  status: string;
  message?: string;
  team?: string | null;
  team_drivers?: string[];
  sessions_used: string[];
  findings: CarryForwardFinding[];
  practice_degradation: {
    stints: DegradationRow[];
    compounds: Record<string, { median_s_per_lap: number; stints: number }>;
    fuel_corrected: false;
    limitations: string[];
  };
  qualifying_grid_comparisons: Array<{
    kind: "potential_target" | "defensive_threat";
    team_driver: string;
    team_position: number;
    other_driver: string;
    other_position: number;
    section_evidence: { section: string; kind: string; team_gap_s: number; exit_speed_gap_kph: number };
    limitation: string;
  }>;
  predicted_vs_actual: {
    section_predictions: Array<{
      finding: string;
      race_section_loss_s: number | null;
      prediction_correct: boolean | null;
      result: string;
    }>;
    grid_comparison_outcomes: Array<Record<string, string | number | boolean>>;
    race_positions: Record<string, number>;
    limitations: string[];
  } | null;
  limitations: string[];
}

export interface AskResponse {
  llm: boolean;
  answer: string;
  model: string;
  ungrounded_numbers: string[];
  evidence_trimming: {
    trimmed: boolean;
    original_chars: number;
    sent_chars: number;
    removed_lap_meta: number;
    removed_opportunities: number;
    removed_limitations: number;
  };
  evidence: {
    session: string;
    team_drivers: string[];
    opportunities: Record<string, Array<{
      section: string;
      id: string;
      loss_to_best_s: number;
      field_position: number;
      status: string;
      cause_hint: string | null;
      hint_note: string | null;
      reference: string;
    }>>;
    limitations: string[];
    lap_meta: Record<string, { lap_time_s: number; lap: number; compound: string; team: string }>;
  };
}

export interface AiModel {
  id: string;
  display_name: string;
  active: boolean;
}

export interface AiModelsResponse {
  active_model: string;
  fallback_model: string | null;
  models: AiModel[];
}
