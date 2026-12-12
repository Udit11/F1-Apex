export function resolveTelemetrySessionScope(
  selectedSession: string,
  selectedSessionReady: boolean,
  latestIngestedSession: string | undefined,
  explicitScope: string[] | null,
): { activeSession: string | undefined; sessions: string[] } {
  const activeSession = selectedSessionReady ? selectedSession : latestIngestedSession;
  return {
    activeSession,
    sessions: explicitScope ?? (activeSession ? [activeSession] : []),
  };
}
