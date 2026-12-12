import type { SessionEntry } from "../types";
import styles from "./IngestionProgress.module.css";

interface IngestionProgressProps {
  session: SessionEntry;
}

export default function IngestionProgress({ session }: IngestionProgressProps) {
  const details = [
    (session.step ?? "working").replace(/_/g, " "),
    `${Math.floor(session.elapsed_s ?? 0)}s`,
    `${(session.rows_loaded ?? 0).toLocaleString("en-IN")} rows`,
    `${(session.bytes_loaded ?? 0).toLocaleString("en-IN")} bytes`,
  ].join(" · ");

  return (
    <div className={styles.progress}>
      <div className={styles.details}>
        <strong>{session.name} ingestion</strong>
        <span>{details}</span>
      </div>
      <div
        className={styles.track}
        role="progressbar"
        aria-label={`${session.name} data ingestion`}
        aria-valuetext={`Progress unknown; ${details}`}
      >
        <span className={styles.bar} />
      </div>
    </div>
  );
}
