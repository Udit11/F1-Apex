# APEX data access findings

Probe date: 2026-11-22 (UTC). No credentials were supplied. FastF1 probes ran
with stdin closed and a 120-second per-attempt limit.

## FastF1 diagnosis

Installed version: `3.9.2` (Python `3.12.9`). FastF1's
[v3.9.0 release notes](https://github.com/theOehrly/Fast-F1/releases/tag/v3.9.0)
say Formula 1 added an authentication requirement to its data APIs in October
2026. FastF1 3.9.0 added support for that requirement. The installed v3.9.2
diagnostic for 2026 Las Vegas Qualifying produced:

```text
DIAG_EXIT 1 ELAPSED_S 16.998
Signing in to Formula 1 account...
Failed to authenticate with Formula 1 account, continuing without authentication:
No F1 account credentials entered.
GET .../SessionStatus.jsonStream HTTP/1.1" 401 0
GET https://livetiming-mirror.fastf1.dev/.../SessionStatus.jsonStream HTTP/1.1" 404
DIAG failure=full_telemetry elapsed_seconds=9.728
exception=DataNotLoadedError: The data you are trying to access has not been loaded yet.
DIAG summary laps_only=failed full_telemetry=failed
```

The same 401-from-F1 / 404-from-mirror pattern appeared for timing, track,
weather, car and race-control resources. FastF1's schedule request succeeded
and exposed these columns:

```text
RoundNumber, Country, Location, OfficialEventName, EventDate, EventName,
EventFormat, Session1, Session1Date, Session1DateUtc, ... Session5DateUtc,
F1ApiSupport
```

The local FastF1 HTTP cache contained 9 response records, but no cached session
lap or telemetry files existed under `backend/data/raw` or the per-session
FastF1 cache directories. Therefore the requested “historical session already
in cache” case was not present to test. A 2025 Abu Dhabi Qualifying request
confirmed that no timing payload was cached and ended with
`DataNotLoadedError`.

The latest published 3.8.x release before the change was `3.8.3`; the latest
published 3.7.x release is `3.7.0` (`3.7.2` does not exist on the configured
package index). Both were installed in temporary environments and probed
without credentials:

| Version | Session | Schedule | Laps | Telemetry | Sign-in log |
|---|---|---:|---:|---:|---:|
| 3.8.3 | 2025 Abu Dhabi Qualifying | OK | `DataNotLoadedError` | no | no |
| 3.8.3 | 2026 Las Vegas Qualifying | OK | `DataNotLoadedError` | no | no |
| 3.7.0 | 2025 Abu Dhabi Qualifying | OK | `DataNotLoadedError` | no | no |
| 3.7.0 | 2026 Las Vegas Qualifying | OK | `DataNotLoadedError` | no | no |

Both older versions logged `Failed to load timing data!`; downgrading avoids
the new sign-in flow but does not restore public timing access in these probes.

FastF1's official
[session API documentation](https://docs.fastf1.dev/fastf1.html) lists
`fastf1`, `f1timing`, and `ergast` backends. `ergast` can provide schedule and
results but not telemetry. Neither that documentation nor the v3.9.0 release
notes document a switch that disables authentication while retaining the
timing archive.

## Public-source comparison

| Source | Access / terms | Coverage and limits | Needed data and observed status |
|---|---|---|---|
| FastF1 | Open-source Python package. v3.9.0 documents the new upstream authentication requirement. | Its docs describe timing support from 2018 to the present. Schedule/results can use the `ergast` backend. | Provides telemetry and GPS when upstream access works; both the installed version and older tested versions returned no Las Vegas or Abu Dhabi laps. |
| [OpenF1](https://openf1.org/docs/) | Historical API is free without authentication. Its site says it is intended for personal, educational and research use; contact the project for other use. The repository is [CC BY-NC-SA 4.0](https://github.com/br-g/openf1/blob/main/LICENSE); OpenF1 disclaims ownership of underlying F1 data. | Historical data from 2023 onward; up to 3 requests/second and 30 requests/minute. Data is classed as live from 30 minutes before a session until 30 minutes after; live access requires a paid subscription. | Documents speed, throttle, brake, gear, RPM, DRS, approximate GPS x/y, lap and sector times, tyre stints, schedule, weather and race-control data. Real probes below confirmed car/GPS/lap/stint/weather data for both tested qualifying sessions. GPS has no lateral placement and an arbitrary origin. |
| [Jolpica-F1](https://api.jolpi.ca/ergast/f1/) | Public, non-commercial use under [CC BY-NC-SA 4.0](https://github.com/jolpica/jolpica-f1/blob/main/TERMS.md). Its current guide states 4 requests/second and 500 requests/hour without a token. | Ergast-compatible historical endpoints; supports race, qualifying, lap, pit-stop, schedule and result queries. The unauthenticated API returned a 2026 race schedule. | No car telemetry or GPS channels, so it cannot supply corner-level analysis. Current Las Vegas result data was not separately tested. |

OpenF1 endpoint observations (HTTP 200; raw counts from this run):

| Session | Session key | Drivers | Laps | Stints | Weather | Car data (driver 1) | Location (driver 1) |
|---|---:|---:|---:|---:|---:|---:|---:|
| 2025 Abu Dhabi Qualifying | 9835 | 22 | 286 | 96 | 77 | 13,378 rows | 13,644 rows |
| 2026 Las Vegas Qualifying | 11416 | 22 | 395 | 75 | 78 | 13,426 rows | 13,833 rows |

The telemetry calls were scoped to one driver and that session's start/end
times. An all-driver telemetry request returned HTTP 422 with
`Failed to retrieve information. You're likely asking for too much data at
once.` The implementation therefore requests per-driver telemetry and honors
OpenF1's rate limits. Las Vegas session metadata reported Qualifying from
`2026-11-21T04:00:00Z` to `2026-11-21T05:00:00Z`; the schedule endpoint also
returned the Las Vegas 2026 meeting and its five sessions.

Jolpica's 2026 race-list endpoint returned 23 races and included Las Vegas
(`2026-11-22`, round 21). That confirms schedule availability, not current
weekend timing or telemetry.

## APEX live ingestion verification

Run on 2026-11-22 UTC with the configured source order (`openf1,fastf1`):

```text
SCHEDULE_SOURCE: openf1 (configured first)
EVENT: Las Vegas Grand Prix
SESSION_SCHEDULE:
  Practice 1  2026-11-20T00:30:00+00:00
  Practice 2  2026-11-20T04:00:00+00:00
  Practice 3  2026-11-21T00:30:00+00:00
  Qualifying  2026-11-21T04:00:00+00:00
  Race        2026-11-22T04:00:00+00:00
EVENT_COUNT: 27
SCHEDULE_SECONDS: 0.81

INGEST_RESULT:
  source=openf1
  source_by_dataset=schedule/results/laps/telemetry/weather/track_status: openf1
  stage=telemetry_ready
  lap_count=395
  valid_lap_count=313
  telemetry_lap_count=300
  telemetry_rows=122454
INGEST_SECONDS: 89.65
```

The ingestion returned no source/network exception. Its `missing` list did
contain 13 telemetry alignment gaps (laps without aligned GPS and car data):
LAW 23/24, VER 20/21, PIA 23, NOR 20, RUS 25/26, GAS 23, COL 22, LIN 24,
ANT 25/26. These laps are omitted rather than filled or interpolated. The
returned metadata also notes that OpenF1 GPS has no lateral placement, so this
ingest does not establish a racing line. This verified the direct source-router
ingestion path; it does not claim that every telemetry sample or lap is
available.

## APEX behavior

APEX now prefers OpenF1 for schedule and completed-session ingestion. It
records a source for each dataset, stores laps before telemetry, and retains
lap-only sessions as degraded data rather than manufacturing corner traces.
If OpenF1 cannot provide a schedule, APEX uses FastF1's timed schedule backend;
the Ergast backend can omit practice-session times and incorrectly place them
at midnight UTC. Completed sessions are automatically queued oldest-first.
FastF1 3.9+ is skipped for timing ingestion before its network auth flow can
start; if no public source succeeds, the queue records the blocked source,
continues with later sessions, and uses 5/15/60-minute retry intervals.
When OpenF1 explicitly reports that its historical API is temporarily
restricted during a live F1 session, APEX records that as temporary
unavailability (not a login requirement) and retries after 5 minutes, then
every 15 minutes until historical access returns. The UI shows that automatic
retry state; this does not enable or require paid live access.

OpenF1's personal/non-commercial terms and upstream data rights apply to this
source choice. APEX does not use or store credentials for any timing source.
