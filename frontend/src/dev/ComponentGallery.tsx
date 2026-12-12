import { EmptyState, ErrorState, LoadingState, ScreenHeader } from "../screens/ScreenStates";
import styles from "../screens/Screens.module.css";
import shell from "../components/AppShell.module.css";

const sessionStates = ["upcoming", "running", "completed", "ingesting", "ingested", "unavailable_yet", "failed"] as const;

export default function ComponentGallery() {
  return (
    <main className={styles.gallery}>
      <ScreenHeader
        eyebrow="Development only / design system"
        title="APEX component gallery"
        subtitle="Control, loading, empty, error, and partial-data states · no telemetry values"
      />
      <section className={styles.panel}>
        <div className={styles.panelHead}><h2 className={styles.panelTitle}>Session states</h2></div>
        <div className={styles.panelBody}>
          <div className={styles.galleryStates}>
            {sessionStates.map((state) => <span className={shell.sessionPill} data-state={state} key={state}>
              {state.replace(/_/g, " ")}<i className={shell.stateDot} aria-hidden="true" />
            </span>)}
          </div>
        </div>
      </section>
      <section className={styles.panel}>
        <div className={styles.panelHead}><h2 className={styles.panelTitle}>Action primitives</h2></div>
        <div className={styles.panelBody}>
          <div className={styles.galleryStates}>
            <button type="button" className={styles.accentButton}>Primary action</button>
            <button type="button" className={styles.subtleButton}>Secondary action</button>
            <button type="button" className={styles.subtleButton} disabled>Disabled action</button>
            <span className={styles.tagMeasured}>Measured</span>
            <span className={styles.tagModel}>Model estimate</span>
            <span className={styles.tagAssumption}>Assumption</span>
          </div>
        </div>
      </section>
      <section className={styles.galleryGrid}>
        <div className={styles.panel}><div className={styles.panelHead}><h2 className={styles.panelTitle}>Loading</h2></div><div className={styles.panelBody}><LoadingState label="session data" /></div></div>
        <div className={styles.panel}><div className={styles.panelHead}><h2 className={styles.panelTitle}>Empty</h2></div><div className={styles.panelBody}><EmptyState title="No session data" description="No measured values are present for this state." /></div></div>
        <div className={styles.panel}><div className={styles.panelHead}><h2 className={styles.panelTitle}>Error</h2></div><div className={styles.panelBody}><ErrorState error={new Error("Gallery-only technical detail")} retry={() => undefined} /></div></div>
      </section>
      <section className={styles.panel}>
        <div className={styles.panelHead}><h2 className={styles.panelTitle}>Partial data and evidence affordances</h2></div>
        <div className={styles.panelBody}>
          <div className={styles.screenStateRibbon}>Partial telemetry · channels unavailable are named per driver.</div>
          <div className={styles.evidenceChips}>
            <button className={styles.sourceChip} type="button">Source session · lap · driver</button>
            <span className={styles.stateBadge}>Confidence unavailable</span>
          </div>
        </div>
      </section>
    </main>
  );
}
