import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TelemetryCompare from "../src/screens/TelemetryCompare";
import type { CircuitResponse, TelemetryComparison } from "../src/types";

const queryMocks = vi.hoisted(() => ({
  useTelemetryCoach: vi.fn(),
  useTelemetryComparison: vi.fn(),
  useTelemetryLaps: vi.fn(),
  mutate: vi.fn(),
}));

vi.mock("../src/hooks/useApexQueries", () => queryMocks);
vi.mock("../src/components/Plot", () => ({ default: () => null }));

const circuit: CircuitResponse = {
  reference_driver: "SYN_B",
  sections: [
    { id: "T1", name: "Turn 1", kind: "corner", start: 100, end: 220, apex: 160 },
    { id: "T2", name: "Turn 2", kind: "corner", start: 500, end: 620, apex: 560 },
  ],
  drivers: {
    SYN_A: { team: "Synthetic Racing", lap_time_s: 90.1, compound: "SOFT" },
    SYN_B: { team: "Synthetic Racing", lap_time_s: 89.9, compound: "SOFT" },
  },
  path: { X: [0, 1], Y: [0, 1], Distance: [0, 1000] },
};

const comparison: TelemetryComparison = {
  session: "SYNTHETIC Qualifying",
  section: circuit.sections[0],
  driver: {
    metadata: {
      driver: "SYN_A", lap: 1, lap_time_s: 90.1, compound: "SOFT", tyre_age: 1,
    },
    metrics: { time_s: 2.1, entry_kph: 200, min_kph: 100, exit_kph: 180 },
    trace: { Distance: [100, 160, 220], Speed: [200, 100, 180] },
  },
  reference: {
    metadata: {
      driver: "SYN_B", lap: 3, lap_time_s: 89.9, compound: "SOFT", tyre_age: 1,
    },
    metrics: { time_s: 2.0, entry_kph: 205, min_kph: 105, exit_kph: 185 },
    trace: { Distance: [100, 160, 220], Speed: [205, 105, 185] },
  },
};

function renderScreen() {
  return render(
    <TelemetryCompare
      year={2025}
      gp="SYNTHETIC GP"
      session="SYNTHETIC Qualifying"
      circuit={circuit}
      drivers={["SYN_A", "SYN_B"]}
      teamDrivers={["SYN_A"]}
      selectedModel="gemini-synthetic-flash"
      onModelChange={() => {}}
      models={{
        active_model: "gemini-synthetic-flash",
        fallback_model: null,
        models: [{ id: "gemini-synthetic-flash", display_name: "Synthetic Flash", active: true }],
      }}
      modelsLoading={false}
      modelsError={null}
      retryModels={() => {}}
      circuitLoading={false}
      circuitError={null}
      retryCircuit={() => {}}
    />,
  );
}

describe("Telemetry Compare", () => {
  afterEach(() => cleanup());

  beforeEach(() => {
    queryMocks.useTelemetryCoach.mockReturnValue({
      mutate: queryMocks.mutate,
      isPending: false,
      variables: undefined,
      data: undefined,
      error: null,
    });
    queryMocks.useTelemetryLaps.mockReturnValue({
      data: {
        laps: {
          SYN_A: [
            { lap: 1, lap_time_s: 90.1, compound: "SOFT", tyre_age: 1, lap_validity: "valid" },
            { lap: 2, lap_time_s: 90.2, compound: "SOFT", tyre_age: 2, lap_validity: "valid" },
          ],
          SYN_B: [
            { lap: 3, lap_time_s: 89.9, compound: "SOFT", tyre_age: 1, lap_validity: "valid" },
          ],
        },
      },
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    });
    queryMocks.useTelemetryComparison.mockReturnValue({
      data: comparison,
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    });
    queryMocks.mutate.mockReset();
  });

  it("shows measured metrics and valid lap options for both drivers", async () => {
    renderScreen();

    expect(await screen.findByText("Turn 1 · synchronized telemetry")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Corner speed" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Throttle application" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Brake input" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Gear selection" })).toBeInTheDocument();
    expect(screen.getByText(/Compare speed through entry, apex and exit/)).toBeInTheDocument();
    expect(screen.getByText("2.100 s")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Lap 2/ })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Lap 3/ })).toBeInTheDocument();
  });

  it("sends the selected target/reference laps and corner to the coach", async () => {
    renderScreen();
    await screen.findByText("Turn 1 · synchronized telemetry");

    fireEvent.change(screen.getByLabelText("Corner"), { target: { value: "T2" } });
    fireEvent.change(screen.getByLabelText("Lap for target driver"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Get coaching" }));

    await waitFor(() => expect(queryMocks.mutate).toHaveBeenCalledWith(expect.objectContaining({
      year: 2025,
      gp: "SYNTHETIC GP",
      session: "SYNTHETIC Qualifying",
      section_id: "T2",
      driver: "SYN_A",
      lap: 2,
      reference_driver: "SYN_B",
      reference_lap: 3,
      model: "gemini-synthetic-flash",
    })));
  });
});
