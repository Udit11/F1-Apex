import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import IngestionProgress from "../src/components/IngestionProgress";
import CircuitIntelligence from "../src/screens/CircuitIntelligence";
import CornerComparison from "../src/screens/CornerComparison";
import Overview from "../src/screens/Overview";
import RaceWeekend from "../src/screens/RaceWeekend";
import { EmptyState, LoadingState } from "../src/screens/ScreenStates";
import { teamColor } from "../src/utils/colors";
import { formatCountdown, formatDateTimeIST, formatTimeIST } from "../src/utils/dateTime";
import { estimateScenario } from "../src/utils/strategyModel";
import { resolveTelemetrySessionScope } from "../src/utils/sessionScope";
import { useUiStore } from "../src/state/uiStore";
import type { CircuitResponse, SectionAnalysis, TraceResponse, TyreResponse } from "../src/types";

vi.mock("../src/components/Plot", () => ({ default: () => null }));

const SYNTHETIC_CIRCUIT: CircuitResponse = {
  reference_driver: "SYN",
  sections: [{ id: "synthetic-straight", name: "Synthetic Straight", kind: "straight", start: 0, end: 100 }],
  drivers: {
    SYN: { team: "Synthetic Racing", lap_time_s: 90, compound: "SYNTHETIC_SOFT" },
    DR1: { team: "Synthetic Racing", lap_time_s: 91, compound: "SYNTHETIC_SOFT" },
  },
  path: { X: [0, 1], Y: [0, 1], Distance: [0, 100] },
};
const SYNTHETIC_MODELS: TyreResponse["compound_models"] = {
  SYNTHETIC_SOFT: { base_s: 90, deg_s_per_lap: 0.1, n_stints: 2 },
  SYNTHETIC_HARD: { base_s: 91, deg_s_per_lap: 0.05, n_stints: 1 },
};
const SYNTHETIC_STRAIGHT_ANALYSIS: SectionAnalysis = {
  section: { id: "synthetic-straight", name: "Synthetic Straight", kind: "straight", start: 0, end: 100 },
  best_driver: "SYN",
  metrics: { SYN: { time_s: 1, entry_kph: 100, min_kph: 100, exit_kph: 120 } },
  team: { SYN: { loss_to_best_s: 0, field_position: 1, status: "strength", cause_hint: null, hint_note: null } },
  ranking: [{ driver: "SYN", time_s: 1, delta_to_best_s: 0 }],
};
const SYNTHETIC_CORNER = {
  id: "synthetic-turn",
  name: "Synthetic Turn 1",
  kind: "corner" as const,
  start: 0,
  end: 100,
  apex: 50,
};
const SYNTHETIC_CORNER_CIRCUIT: CircuitResponse = {
  ...SYNTHETIC_CIRCUIT,
  sections: [...SYNTHETIC_CIRCUIT.sections, SYNTHETIC_CORNER],
};
const SYNTHETIC_CORNER_ANALYSIS: SectionAnalysis = {
  ...SYNTHETIC_STRAIGHT_ANALYSIS,
  best_driver: "DR1",
  section: SYNTHETIC_CORNER,
  metrics: {
    SYN: {
      time_s: 1,
      entry_kph: 100,
      min_kph: 80,
      exit_kph: 120,
      brake_point_m_before_entry: 12,
      throttle_pickup_m_after_apex: 8,
      apex_gear: 4,
    },
    DR1: {
      time_s: 0.95,
      entry_kph: 98,
      min_kph: 82,
      exit_kph: 118,
      brake_point_m_before_entry: 10,
      throttle_pickup_m_after_apex: 10,
      apex_gear: 4,
    },
  },
};
const SYNTHETIC_STRAIGHT_TRACE: TraceResponse = {
  section: SYNTHETIC_STRAIGHT_ANALYSIS.section,
  traces: {},
  scope_traces: [{
    driver: "SYN",
    session: "SYNTHETIC",
    lap: 1,
    compound: "SYNTHETIC_SOFT",
    tyre_age: 1,
    trace: { Distance: [0, 50, 100], Speed: [100, 110, 120], Throttle: [80, 90, 100], Brake: [0, 0, 0], nGear: [4, 5, 6], X: [0, 1, 2], Y: [0, 1, 0] },
  }],
};

describe("APEX interface states", () => {
  it("uses the selected ingested session for telemetry unless an explicit multi-session scope is set", () => {
    expect(resolveTelemetrySessionScope("Practice 1", true, "Practice 3", null)).toEqual({
      activeSession: "Practice 1",
      sessions: ["Practice 1"],
    });
    expect(resolveTelemetrySessionScope("Qualifying", false, "Practice 3", null)).toEqual({
      activeSession: "Practice 3",
      sessions: ["Practice 3"],
    });
    expect(resolveTelemetrySessionScope("Practice 1", true, "Practice 3", ["Practice 1", "Practice 2"])).toEqual({
      activeSession: "Practice 1",
      sessions: ["Practice 1", "Practice 2"],
    });
  });

  it("shows indeterminate progress and live counters for an ingesting session", () => {
    render(
      <IngestionProgress
        session={{
          name: "Practice 1",
          date_utc: "2026-11-27T13:30:00+00:00",
          estimated_end_utc: "2026-11-27T14:40:00+00:00",
          state: "ingesting",
          last_error: null,
          attempt: 1,
          next_retry_at: null,
          duration_s: null,
          step: "loading_laps",
          elapsed_s: 12,
          rows_loaded: 345,
          bytes_loaded: 2048,
        }}
      />,
    );

    expect(screen.getByRole("progressbar", { name: "Practice 1 data ingestion" }))
      .toHaveAttribute("aria-valuetext", expect.stringContaining("345 rows"));
    expect(screen.getByText(/loading laps · 12s · 345 rows · 2,048 bytes/)).toBeInTheDocument();
  });

  it("announces loading and empty states accessibly", () => {
    const { rerender } = render(<LoadingState label="synthetic test data" />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading synthetic test data");
    rerender(<EmptyState title="Synthetic empty state" description="No measured data returned." />);
    expect(screen.getByRole("status")).toHaveTextContent("No measured data returned.");
  });

  it("keeps measured circuit telemetry visible while section analysis is loading", () => {
    render(
      <Overview
        year={2026}
        gp="Synthetic Grand Prix"
        session="Qualifying"
        teamName="Synthetic Racing"
        teamDrivers={["SYN", "DR1"]}
        circuit={SYNTHETIC_CIRCUIT}
        analysis={undefined}
        sessionReady={true}
        analysisReady={true}
        loading={false}
        error={undefined}
        analysisLoading={true}
        analysisError={undefined}
        retry={() => {}}
        retryAnalysis={() => {}}
        onNavigate={() => {}}
        onSelectSection={() => {}}
      />,
    );

    expect(screen.getByRole("img", { name: "Measured circuit path by section time loss" })).toBeInTheDocument();
    expect(screen.getByText("Telemetry is ready; multi-session section comparisons are still calculating.")).toBeInTheDocument();
    expect(screen.queryByText("Loading overview telemetry")).not.toBeInTheDocument();
  });

  it("explains when a selected session has no section comparisons for the team driver", () => {
    render(
      <CircuitIntelligence
        circuit={SYNTHETIC_CIRCUIT}
        analysis={[{ ...SYNTHETIC_STRAIGHT_ANALYSIS, team: {} }]}
        drivers={["SYN"]}
        isLoading={false}
        analysisLoading={false}
        error={undefined}
        analysisError={undefined}
        retry={() => {}}
        retryAnalysis={() => {}}
        onCompare={() => {}}
      />,
    );

    expect(screen.getByText("No section comparisons are available for SYN in the selected session scope.")).toBeInTheDocument();
  });

  it("explains straight-only metric gaps and lets the user select a corner", () => {
    render(
      <CornerComparison
        circuit={SYNTHETIC_CORNER_CIRCUIT}
        analysis={[SYNTHETIC_STRAIGHT_ANALYSIS]}
        traces={SYNTHETIC_STRAIGHT_TRACE}
        drivers={["SYN"]}
        teamDrivers={["SYN"]}
        prospects={[]}
        reference="SYN"
        selectedSection="synthetic-straight"
        traceLoading={false}
        error={undefined}
        retry={() => {}}
        onSelectSection={() => {}}
        onToggleDriver={() => {}}
      />,
    );

    expect(screen.getByRole("heading", { name: "Measured section metrics" })).toBeInTheDocument();
    expect(screen.getByText(/Selected section: Synthetic Straight \(straight\)\. Section ranking includes straights and turns/)).toBeInTheDocument();
    expect(screen.getByText(/This circuit has 1 detected turn—choose one below\./)).toBeInTheDocument();
    expect(screen.getAllByText("Corner only")).toHaveLength(3);
    fireEvent.change(screen.getByRole("combobox", { name: "Corner" }), { target: { value: "synthetic-turn" } });
    expect(useUiStore.getState().selectedSection).toBe("synthetic-turn");
    useUiStore.getState().setSelectedSection(null);
    useUiStore.getState().setSelectedSections([]);
  });

  it("shows measured brake point, throttle pickup, and apex gear for a selected corner", () => {
    render(
      <CornerComparison
        circuit={SYNTHETIC_CORNER_CIRCUIT}
        analysis={[SYNTHETIC_CORNER_ANALYSIS]}
        traces={SYNTHETIC_STRAIGHT_TRACE}
        drivers={["SYN", "DR1"]}
        teamDrivers={["SYN", "MISS"]}
        prospects={["DR1"]}
        reference="SYN"
        selectedSection="synthetic-turn"
        traceLoading={false}
        error={undefined}
        retry={() => {}}
        onSelectSection={() => {}}
        onToggleDriver={() => {}}
      />,
    );

    expect(screen.getByRole("heading", { name: "Measured corner metrics" })).toBeInTheDocument();
    expect(screen.getByText("12 m")).toBeInTheDocument();
    expect(screen.getByText("8 m")).toBeInTheDocument();
    expect(screen.getAllByText("4", { selector: "td" })).toHaveLength(2);
    const tables = screen.getAllByRole("table");
    const table = tables[tables.length - 1]!;
    expect(within(table).getAllByText("Team")).toHaveLength(2);
    expect(within(table).getByText("Prospect")).toBeInTheDocument();
    expect(within(table).getByText("Best overall")).toBeInTheDocument();
    expect(within(table).getByRole("row", { name: /SYN Team Best overall/ })).toHaveAttribute("data-overall-best", "true");
    expect(within(table).getByRole("row", { name: /DR1 Prospect/ })).toHaveAttribute("data-prospect", "true");
    expect(within(table).getByRole("row", { name: /MISS Team No data/ })).toHaveAttribute("data-no-data", "true");
    const rows = within(table).getAllByRole("row");
    expect(rows[1]).toHaveTextContent("SYN");
    fireEvent.click(within(table).getByRole("button", { name: "Sort by Section time" }));
    expect(within(table).getAllByRole("row")[1]).toHaveTextContent("DR1");
    expect(within(table).getByRole("columnheader", { name: /Section time/ })).toHaveAttribute("aria-sort", "ascending");
  });

  it("shows one telemetry session at a time and defaults to the latest", () => {
    const traces: TraceResponse = {
      ...SYNTHETIC_STRAIGHT_TRACE,
      scope_traces: ["Practice 1", "Practice 3"].map((session) => ({
        ...SYNTHETIC_STRAIGHT_TRACE.scope_traces[0]!,
        session,
      })),
    };

    render(
      <CornerComparison
        circuit={SYNTHETIC_CIRCUIT}
        analysis={[SYNTHETIC_STRAIGHT_ANALYSIS]}
        traces={traces}
        drivers={["SYN"]}
        teamDrivers={["SYN"]}
        prospects={[]}
        reference="SYN"
        selectedSection="synthetic-straight"
        traceLoading={false}
        error={undefined}
        retry={() => {}}
        onSelectSection={() => {}}
        onToggleDriver={() => {}}
      />,
    );

    expect(screen.getByText("Showing 1 driver lap · Practice 3 only")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Practice 1" }));
    expect(screen.getByText("Showing 1 driver lap · Practice 1 only")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Practice 1" })).toHaveAttribute("aria-pressed", "true");
  });

  it("shows a countdown to the next ingestion retry and avoids invented qualifying advice", () => {
    const retryAt = new Date(Date.now() + 60 * 60_000).toISOString();
    const session = (name: string, state: "unavailable_yet" | "upcoming") => ({
      name,
      date_utc: new Date(Date.now() - 60 * 60_000).toISOString(),
      estimated_end_utc: new Date(Date.now() - 30 * 60_000).toISOString(),
      state,
      last_error: null,
      attempt: 1,
      next_retry_at: state === "unavailable_yet" ? retryAt : null,
      duration_s: null,
    });

    render(
      <RaceWeekend
        year={2026}
        gp="SYNTHETIC GRAND PRIX"
        sessions={[
          session("Practice 3", "unavailable_yet"),
          session("Qualifying", "upcoming"),
          session("Race", "upcoming"),
        ]}
        analysisScope={[]}
        onAnalysisScopeChange={() => {}}
        compoundFilter={undefined}
        onCompoundFilterChange={() => {}}
        onRetrySession={() => {}}
        weekendState="in_progress"
        fallbackReason={null}
        carry={undefined}
        carryLoading={false}
        carryError={undefined}
        carryRetry={() => {}}
        onSelectSession={() => {}}
        onSelectSection={() => {}}
      />,
    );

    expect(screen.getByRole("timer", { name: /Next ingestion retry/ })).toBeInTheDocument();
    expect(screen.getByText(/we can’t support driver-specific setup or corner-loss recommendations/i)).toBeInTheDocument();
  });
});

describe("evidence-based display helpers", () => {
  it("formats schedule timestamps in IST regardless of browser timezone", () => {
    const utc = "2026-11-27T13:30:00+00:00";

    expect(formatTimeIST(utc)).toMatch(/0?7:00.*IST/i);
    expect(formatDateTimeIST(utc)).toContain("27 Nov 2026");
    expect(formatDateTimeIST(utc)).toMatch(/0?7:00.*IST/i);
  });

  it("formats upcoming data and session availability countdowns", () => {
    const now = Date.parse("2026-11-28T15:00:00Z");
    expect(formatCountdown("2026-11-28T16:01:02Z", now)).toBe("01:01:02");
    expect(formatCountdown("2026-11-30T16:01:02Z", now)).toBe("2d 01:01:02");
    expect(formatCountdown("2026-11-28T15:00:00Z", now)).toBeNull();
    expect(formatCountdown("not-a-date", now)).toBeNull();
  });

  it("returns a stable team colour for an unknown team name", () => {
    expect(teamColor("SYNTHETIC UNKNOWN TEAM")).toBe(teamColor("SYNTHETIC UNKNOWN TEAM"));
  });

  it("estimates strategy time from provided compound models and rejects invalid stints", () => {
    const valid = estimateScenario(SYNTHETIC_MODELS, {
      label: "SYNTHETIC",
      totalLaps: 40,
      pitLossSeconds: 20,
      safetyCarFactor: 1.1,
      stops: 1,
      compounds: ["SYNTHETIC_SOFT", "SYNTHETIC_HARD"],
      pitWindows: [20],
    });
    expect(valid?.stint_laps).toEqual([20, 20]);
    expect(valid?.race_time_s).toBeCloseTo(90 * 20 + 0.1 * 20 * 21 / 2 + 91 * 20 + 0.05 * 20 * 21 / 2 + 22);
    expect(estimateScenario(SYNTHETIC_MODELS, {
      label: "SYNTHETIC INVALID",
      totalLaps: 40,
      pitLossSeconds: 20,
      safetyCarFactor: 1,
      stops: 1,
      compounds: ["SYNTHETIC_SOFT", "SYNTHETIC_HARD"],
      pitWindows: [5],
    })).toBeNull();
  });
});
