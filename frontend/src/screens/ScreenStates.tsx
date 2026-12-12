import type { ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { PageId } from "../types";
import styles from "./Screens.module.css";

export function ScreenHeader({
  eyebrow,
  title,
  subtitle,
  actions,
}: {
  eyebrow: string;
  title: string;
  subtitle: string;
  actions?: ReactNode;
}) {
  return (
    <header className={styles.pageHead}>
      <div>
        <div className={styles.eyebrow}>{eyebrow}</div>
        <h1 className={styles.pageTitle}>{title}</h1>
        <p className={styles.pageSubtitle}>{subtitle}</p>
      </div>
      {actions && <div className={styles.screenActions}>{actions}</div>}
    </header>
  );
}

export function LoadingState({ label }: { label: string }) {
  return (
    <div className={styles.statePanel} role="status" aria-live="polite">
      <span className={styles.stateIcon}>···</span>
      <h2>Loading {label}</h2>
      <p>Requesting session data from the APEX backend.</p>
      <div className={styles.stateSkeleton} aria-hidden="true">
        <span className={`${styles.skeleton} ${styles.skeletonLine}`} />
        <span className={`${styles.skeleton} ${styles.skeletonLine}`} />
        <span className={`${styles.skeleton} ${styles.skeletonLine}`} />
      </div>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className={styles.statePanel} role="status">
      <span className={styles.stateIcon}>—</span>
      <h2>{title}</h2>
      <p>{description}</p>
      {action}
    </div>
  );
}

export function ErrorState({ error, retry }: { error: unknown; retry: () => void }) {
  const detail = error instanceof Error ? error.message : "The backend returned an unknown error.";
  return (
    <div className={styles.statePanel} role="alert">
      <span className={styles.stateIcon}>!</span>
      <h2>Data could not be loaded</h2>
      <p>APEX kept the failure visible. Check the connection or retry the request.</p>
      <button className={styles.stateButton} type="button" onClick={retry}>Retry request</button>
      <details className={styles.technicalDetails}>
        <summary>Technical details</summary>
        <pre>{detail}</pre>
      </details>
    </div>
  );
}

export function QueryState<T>({
  query,
  label,
  empty,
}: {
  query: UseQueryResult<T, Error>;
  label: string;
  empty: boolean;
}) {
  if (query.isError) return <ErrorState error={query.error} retry={() => void query.refetch()} />;
  if (query.isLoading) return <LoadingState label={label} />;
  if (empty) {
    return <EmptyState title="No session data available" description={`No ${label.toLowerCase()} data is present for the selected context.`} />;
  }
  return null;
}

export function PageUnavailable({ page }: { page: PageId }) {
  const pageLabels: Record<PageId, string> = {
    overview: "Overview",
    weekend: "Race Weekend",
    circuit: "Circuit Intelligence",
    corners: "Corner Comparison",
    telemetry: "Telemetry Compare",
    drivers: "Driver Evaluation",
    tyres: "Tyre Intelligence",
    strategy: "Race Strategy",
    engineer: "AI Race Engineer",
  };
  return <EmptyState title="Select a session" description={`${pageLabels[page]} needs a season, Grand Prix, and session context.`} />;
}
