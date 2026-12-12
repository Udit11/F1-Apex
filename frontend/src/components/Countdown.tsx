import { useEffect, useState } from "react";
import { formatCountdown, formatTimeIST } from "../utils/dateTime";
import styles from "./Countdown.module.css";

interface CountdownProps {
  target: string;
  label: string;
  expired: string;
  tone?: "default" | "warning";
}

export default function Countdown({ target, label, expired, tone = "default" }: CountdownProps) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const countdown = formatCountdown(target, now);
  return (
    <span
      className={`${styles.countdown} ${tone === "warning" ? styles.warning : ""}`}
      role="timer"
      aria-label={countdown ? `${label} at ${formatTimeIST(target)}, in ${countdown}` : expired}
    >
      {countdown ? (
        <>
          <span>{label}</span>
          <span className={styles.countdownAt}>at {formatTimeIST(target)}</span>
          <b>{countdown}</b>
        </>
      ) : expired}
    </span>
  );
}
