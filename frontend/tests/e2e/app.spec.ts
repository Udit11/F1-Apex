import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

test("SYNTHETIC API smoke test and 1440/1920 screen captures", async ({ page }) => {
  const fixturePath = fileURLToPath(new URL("../fixtures/synthetic-api.json", import.meta.url));
  const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as Record<string, unknown>;
  const screenshots = path.join(path.dirname(fileURLToPath(import.meta.url)), "screenshots");
  mkdirSync(screenshots, { recursive: true });
  const pageErrors: string[] = [];
  const requestedPreRaceScopes: { tyres: string[]; strategy: string[] } = { tyres: [], strategy: [] };
  let simulateMissingKey = false;
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const requestUrl = new URL(request.url());
    if (pathname === "/api/tyres") {
      requestedPreRaceScopes.tyres.push(requestUrl.searchParams.get("sessions") ?? "");
    }
    if (pathname === "/api/strategy") {
      requestedPreRaceScopes.strategy.push(requestUrl.searchParams.get("sessions") ?? "");
    }
    const responseByPath: Record<string, unknown> = {
      "/api/context": fixture.context,
      "/api/seasons": fixture.seasons,
      "/api/events/2025": fixture.events,
      "/api/weekend/status": fixture.weekendStatus,
      "/api/weekend": fixture.weekend,
      "/api/circuit": fixture.circuit,
      "/api/analysis/sections": fixture.analysis,
      "/api/analysis/trace": fixture.trace,
      "/api/analysis/telemetry-laps": {
        laps: {
          A01: [{ lap: 8, lap_time_s: 90.12, compound: "SYNTHETIC SOFT", tyre_age: 2, lap_validity: "valid" }],
          B02: [{ lap: 7, lap_time_s: 90.22, compound: "SYNTHETIC SOFT", tyre_age: 2, lap_validity: "valid" }],
        },
      },
      "/api/analysis/telemetry-comparison": {
        session: "Qualifying",
        section: { id: "T1", name: "Turn 1", kind: "corner", start: 0, end: 500, apex: 250 },
        driver: {
          metadata: { driver: "A01", lap: 8, lap_time_s: 90.12, compound: "SYNTHETIC SOFT", tyre_age: 2 },
          metrics: { time_s: 10.12, entry_kph: 210, min_kph: 105, exit_kph: 180, brake_point_m_before_entry: 72, throttle_pickup_m_after_apex: 18 },
          trace: { Distance: [0, 100, 200, 300, 400, 500], Speed: [210, 170, 120, 105, 150, 180], Throttle: [0, 0, 20, 70, 100, 100], Brake: [1, 1, 0, 0, 0, 0], nGear: [8, 6, 4, 4, 5, 6] },
        },
        reference: {
          metadata: { driver: "B02", lap: 7, lap_time_s: 90.22, compound: "SYNTHETIC SOFT", tyre_age: 2 },
          metrics: { time_s: 10.18, entry_kph: 208, min_kph: 103, exit_kph: 178, brake_point_m_before_entry: 75, throttle_pickup_m_after_apex: 20 },
          trace: { Distance: [0, 100, 200, 300, 400, 500], Speed: [208, 168, 118, 103, 148, 178], Throttle: [0, 0, 15, 65, 98, 100], Brake: [1, 1, 0, 0, 0, 0], nGear: [8, 6, 4, 4, 5, 6] },
        },
      },
      "/api/carry-forward": fixture.carryForward,
      "/api/drivers/evaluation": fixture.evaluation,
      "/api/tyres": fixture.tyres,
      "/api/strategy": fixture.strategy,
      "/api/config": fixture.config,
      "/api/ai/models": fixture.aiModels,
      "/api/ingest": { state: "queued" },
      "/api/ai/ask": fixture.ai,
      "/api/ai/telemetry-coach": fixture.ai,
    };
    const response = responseByPath[pathname];
    if (pathname === "/api/ai/models" && simulateMissingKey) {
      await route.fulfill({
        status: 503,
        json: { detail: { code: "missing_api_key", message: "Set GEMINI_API_KEY in backend/.env to use Gemini features.", retryable: false } },
      });
      return;
    }
    if (response === undefined) {
      await route.fulfill({ status: 404, json: { detail: `Unknown SYNTHETIC test route: ${pathname}` } });
      return;
    }
    await route.fulfill({ status: 200, json: response });
  });

  for (const viewport of [{ width: 1440, height: 900 }, { width: 1920, height: 1080 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
    await expect(page.getByText("SYNTHETIC Grand Prix", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Circuit section heatmap" })).toBeVisible();
    await page.screenshot({ path: path.join(screenshots, `${viewport.width}x${viewport.height}-overview.png`) });

    const navButton = (name: string) => page.getByRole("button", { name, exact: true });
    await navButton("Circuit Intelligence").click();
    await expect(page.getByRole("heading", { name: "Circuit Intelligence" })).toBeVisible();
    await expect(page.getByText("Section loss ranking")).toBeVisible();
    await page.screenshot({ path: path.join(screenshots, `${viewport.width}x${viewport.height}-circuit.png`) });
    await page.getByRole("option", { name: "Turn 1, weakness" }).click();

    await navButton("Corner Comparison").click();
    await expect(page.getByRole("heading", { name: "Corner Comparison" })).toBeVisible();
    await expect(page.getByText("Linked telemetry channels")).toBeVisible();
    await page.screenshot({ path: path.join(screenshots, `${viewport.width}x${viewport.height}-corners.png`) });

    await navButton("Telemetry Compare").click();
    await expect(page.getByRole("heading", { name: "Telemetry Compare" })).toBeVisible();
    await expect(page.getByText("Turn 1 · synchronized telemetry")).toBeVisible();
    await page.getByRole("button", { name: "Get coaching" }).click();
    await expect(page.getByText(/SYNTHETIC fixture answer/)).toBeVisible();

    await navButton("Driver Evaluation").click();
    await expect(page.getByRole("heading", { name: "Driver Evaluation" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Driver DNA" })).toBeVisible();
    await page.screenshot({ path: path.join(screenshots, `${viewport.width}x${viewport.height}-drivers.png`) });

    await navButton("Tyre Intelligence").click();
    await expect(page.getByRole("heading", { name: "Tyre Intelligence" })).toBeVisible();
    await expect(page.getByText("Degradation fit cloud")).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: /Pre-race model/ })).toBeVisible();
    await expect.poll(() => requestedPreRaceScopes.tyres).toContain("Practice 1,Practice 2,Practice 3,Qualifying");
    await page.screenshot({ path: path.join(screenshots, `${viewport.width}x${viewport.height}-tyres.png`) });

    await navButton("Race Strategy").click();
    await expect(page.getByRole("heading", { name: "Race Strategy" })).toBeVisible();
    await expect(page.getByText("Scenario builder")).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: /Pre-race strategy estimate/ })).toBeVisible();
    await expect.poll(() => requestedPreRaceScopes.strategy).toContain("Practice 1,Practice 2,Practice 3,Qualifying");
    await page.screenshot({ path: path.join(screenshots, `${viewport.width}x${viewport.height}-strategy.png`) });

    await navButton("AI Race Engineer").click();
    await expect(page.getByRole("heading", { name: "AI Race Engineer" })).toBeVisible();
    await expect(page.getByText("Suggested questions")).toBeVisible();
    const modelButton = page.getByRole("button", { name: "Gemini model: gemini-synthetic-flash" });
    await expect(modelButton).toBeVisible();
    await modelButton.click();
    await page.getByRole("option", { name: /gemini-synthetic-pro/ }).click();
    await expect(page.getByRole("button", { name: "Gemini model: gemini-synthetic-pro" })).toBeVisible();
    await page.getByRole("button", { name: /Explain .* measured loss/ }).click();
    await expect(page.getByRole("alert").getByText(/Possible ungrounded numbers detected: 9.0/)).toBeVisible();
    await page.screenshot({ path: path.join(screenshots, `${viewport.width}x${viewport.height}-engineer.png`) });

    await navButton("Race Weekend").click();
    await expect(page.getByRole("heading", { name: "Race Weekend" })).toBeVisible();
    await expect(page.getByText("Race Carry-Forward")).toBeVisible();
    await expect(page.getByText("Evidence support · 2 sessions · 2 laps")).toBeVisible();
    await page.screenshot({ path: path.join(screenshots, `${viewport.width}x${viewport.height}-weekend.png`) });
  }
  simulateMissingKey = true;
  await page.goto("/");
  await page.getByRole("button", { name: "AI Race Engineer" }).click();
  await expect(page.getByRole("alert").getByText(/Set GEMINI_API_KEY in backend\/\.env/)).toBeVisible();
  expect(pageErrors).toEqual([]);
});
