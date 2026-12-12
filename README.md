<div align="center">

# F1-APEX

### From raw laps to race-day decisions.

An evidence-first race engineering workspace for comparing drivers, finding
time corner by corner, and turning a weekend of telemetry into a clearer plan.

**Live timing context · Corner-level telemetry · Explainable analysis**

![Python](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-0.110+-009688?logo=fastapi&logoColor=white)
![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=263238)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)
![License](https://img.shields.io/badge/License-MIT-yellow.svg)

</div>

<p align="center">
  <img src="frontend/screenshots/2026-qatar-driver-evaluation.png" alt="APEX Driver Evaluation using the live 2026 Qatar Grand Prix Practice 3 data available at capture time" width="100%">
</p>

<p align="center"><em>Live application capture: 2026 Qatar Grand Prix, Practice 3. Percentiles are session-relative evidence, not universal driver ratings.</em></p>

APEX is built for the questions that matter on a race weekend: **Where are we
losing time? Which driver is the useful reference? What should we investigate
before the next session?** It brings timing, telemetry, comparisons, caveats,
and data availability into one focused pit-wall workspace.

## What makes APEX different

- **A weekend, not a single lap.** The session timeline shows what is scheduled,
  in progress, available, or still ingesting. Analysis can use the completed,
  ingested sessions in the weekend scope.
- **See where the lap changes.** Compare speed, throttle, brake, gear, and
  speed-derived delta through the same circuit section, with a matching
  trajectory view where GPS evidence is available.
- **Coach a specific lap.** Telemetry Compare lets you select two drivers,
  their individual valid laps, and a corner, then view measured traces and ask
  the AI to identify evidence-backed ways the target driver could improve
  relative to the reference.
- **Compare the team and the field.** Driver Evaluation puts the configured
  team drivers alongside up to three prospects, with evidence availability and
  teammate-relative gaps visible.
- **Carry evidence forward.** Weekend findings identify their session, lap,
  driver, reference, confidence, and limitations. Inferred explanations are
  labeled as inferred.
- **Keep estimates honest.** Tyre degradation and strategy outputs expose
  assumptions such as fuel, traffic, and pit loss instead of presenting a
  model estimate as measured fact.
- **Use AI as an explainer, not a sensor.** The optional Gemini-powered Race
  Engineer receives verified analysis evidence; it does not create telemetry
  or replace the Python analysis.

## A real weekend, on screen

These are **real screenshots from the running APEX app**, captured at 1920x1080
during the 2026 Qatar Grand Prix weekend on November 28, 2026. They show the
publicly sourced, ingested Practice 1-3 data available at capture time. The
screenshots are a dated snapshot; live availability and analysis change as the
weekend progresses.

<table>
  <tr>
    <td width="50%">
      <strong>Overview · Qatar GP · Practice 3</strong><br>
      <img src="frontend/screenshots/2026-qatar-overview.png" alt="Live APEX Overview with measured Qatar Grand Prix Practice 3 data, including teammate gap, gap to pole, section losses, and opportunities" width="100%">
    </td>
    <td width="50%">
      <strong>Circuit Intelligence · Qatar GP</strong><br>
      <img src="frontend/screenshots/2026-qatar-circuit-intelligence.png" alt="Live Qatar circuit map and measured section opportunity ranking from ingested practice sessions" width="100%">
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>Corner Comparison · Turn 1 · Practice 3</strong><br>
      <img src="frontend/screenshots/2026-qatar-corner-comparison.png" alt="Live synchronized Qatar Turn 1 speed, throttle, brake, gear, delta-time, and GPS traces from six drivers" width="100%">
    </td>
    <td width="50%">
      <strong>Driver Evaluation · Qatar GP · Practice 3</strong><br>
      <img src="frontend/screenshots/2026-qatar-driver-evaluation.png" alt="Live Qatar Practice 3 driver percentiles for NOR, PIA, GAS, BOR, and BEA" width="100%">
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <strong>Race Weekend · Qatar GP · live session ledger and carry-forward evidence</strong><br>
      <img src="frontend/screenshots/2026-qatar-race-weekend.png" alt="Live Qatar Grand Prix session states, three ingested practice sessions, analysis scope, and evidence-backed carry-forward findings" width="100%">
    </td>
  </tr>
</table>

## The engineering workflow

1. **Open the weekend.** APEX loads the current event context and shows session
   status and local start times.
2. **Choose the evidence scope.** Browse a session or include/exclude ingested
   sessions from the weekend analysis.
3. **Find a section to investigate.** Circuit Intelligence ranks measured
   section deltas and links the map to the opportunity list.
4. **Compare the telemetry.** Corner Comparison aligns session traces; the
   Telemetry Compare page lets you choose exact laps and a corner, inspect
   speed, throttle, brake and gear, and request advice grounded in those laps.
5. **Carry the finding forward.** Review supporting evidence and limitations
   before using it in a driver or race-day discussion.

## Built with

| Layer | Technologies |
| --- | --- |
| Frontend | React, TypeScript, Vite, TanStack Query, Zustand, Plotly |
| Backend | Python, FastAPI, Pandas, NumPy, SciPy |
| Data | OpenF1 public historical API, with FastF1 used where available |
| Optional AI | Google Gemini through the official `google-genai` SDK |

The backend records source metadata and stages session data so that available
laps can be distinguished from telemetry-ready analysis. Source availability
varies by session and upstream service. See
[`docs/DATA_ACCESS.md`](docs/DATA_ACCESS.md) for verified coverage, terms,
limitations, and diagnostic results.

**No invented telemetry:** if a channel or session is unavailable, APEX reports
that limitation rather than filling it with fabricated or interpolated
measurements. OpenF1's historical access is intended for personal, educational,
and research use; review the source terms before using this project for other
purposes.

## Architecture

```mermaid
flowchart LR
    A[Race schedule and telemetry sources] --> B[FastAPI ingestion services]
    B --> C[Validated session repository]
    C --> D[Python analysis engine]
    D --> E[TanStack Query API hooks]
    E --> F[React + TypeScript workspace]
    D -. optional .-> G[Gemini Race Engineer]
```

APEX separates upstream ingestion, persisted evidence, deterministic analysis,
and presentation. The Gemini integration only explains verified analysis
results; it is not used to create or repair telemetry.

## Run locally

You will need Python, Node.js, and internet access for public schedules and
timing sources.

### 1. Start the backend

From the repository root in PowerShell:

```powershell
Copy-Item backend\.env.example backend\.env
Set-Location backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
$env:PYTHONPATH = "."
uvicorn app.main:app --reload
```

The API and interactive API docs are available at
[http://localhost:8000](http://localhost:8000) and
[http://localhost:8000/docs](http://localhost:8000/docs).

### 2. Start the frontend

In a second terminal, from the repository root:

```powershell
Set-Location frontend
npm install
npm run dev
```

Open [http://localhost:5173](http://localhost:5173).

### Docker Compose

Create `backend/.env` from the example, then run from the repository root:

```powershell
Copy-Item backend\.env.example backend\.env
docker compose --env-file backend\.env up --build
```

## Configuration

The app's core analysis does not require an AI key. To enable Gemini
explanations, set `GEMINI_API_KEY` in `backend/.env`. The key stays on the
backend and is never sent to the browser.

| Variable | Purpose |
| --- | --- |
| `GEMINI_API_KEY` | Optional key for AI Race Engineer |
| `GEMINI_MODEL` | Model ID; blank uses the current default in backend config |
| `GEMINI_FALLBACK_MODEL` | Optional fallback model |
| `GEMINI_TEMPERATURE` | Generation temperature (default `0.2`) |
| `GEMINI_MAX_OUTPUT_TOKENS` | Maximum generated output (default `2048`) |
| `GEMINI_TIMEOUT_S` | Request timeout (default `60`) |
| `LLM_PROVIDER` | AI provider selector (default `gemini`) |
| `GEMINI_MAX_EVIDENCE_CHARS` | Maximum verified evidence sent to the model (default `60000`) |
| `SOURCE_ORDER` | Comma-separated data-source priority (default `openf1,fastf1`) |
| `APEX_INGEST_SESSION_TIMEOUT_SECONDS` | Session ingestion timeout (default `900`) |
| `APEX_FASTF1_AUTH_TIMEOUT_SECONDS` | FastF1 authentication timeout (default `60`) |

The complete example is [`backend/.env.example`](backend/.env.example). Never
commit `backend/.env` or paste a real API key into an issue or screenshot.

## Development checks

Run the backend tests:

```powershell
Set-Location backend
$env:PYTHONPATH = "."
pytest
```

Run the frontend tests and production build:

```powershell
Set-Location frontend
npm run test
npm run build
```

## Repository map

```text
backend/
  app/api/                 FastAPI endpoints
  app/core/                Configuration and shared settings
  app/services/            Ingestion, data sources, and analysis
  app/repositories/        Local session store
  tests/                   Network-free regression tests
frontend/
  src/components/          Workspace shell and shared UI
  src/hooks/               Typed API and server-state hooks
  src/screens/             Engineering screens
  screenshots/             Real Qatar weekend captures used above
docs/
  DATA_ACCESS.md           Data-source evidence and limitations
```

## A note on the numbers

Driver percentiles are relative to the selected evidence set. Lap-time and
tyre comparisons can be affected by tyre age, fuel, traffic, track evolution,
and weather. APEX surfaces these caveats so its output can support engineering
judgment without pretending to replace it.

## License

APEX is released under the [MIT License](LICENSE).
