const TIME_IST_FORMATTER = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  hour: "2-digit",
  minute: "2-digit",
  hour12: true,
});

const DATE_TIME_IST_FORMATTER = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: true,
});

export function formatTimeIST(value: string): string {
  return `${TIME_IST_FORMATTER.format(new Date(value))} IST`;
}

export function formatDateTimeIST(value: string): string {
  return `${DATE_TIME_IST_FORMATTER.format(new Date(value))} IST`;
}

export function formatCountdown(target: string, now = Date.now()): string | null {
  const targetTime = Date.parse(target);
  if (!Number.isFinite(targetTime) || targetTime <= now) return null;
  const totalSeconds = Math.floor((targetTime - now) / 1000);
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  const clock = [hours, minutes, seconds].map((value) => String(value).padStart(2, "0")).join(":");
  return days ? `${days}d ${clock}` : clock;
}
