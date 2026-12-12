import { Component, type ReactNode } from "react";
import styles from "../screens/Screens.module.css";

interface ScreenErrorBoundaryProps {
  children: ReactNode;
}

interface ScreenErrorBoundaryState {
  error: Error | null;
}

export default class ScreenErrorBoundary extends Component<
  ScreenErrorBoundaryProps,
  ScreenErrorBoundaryState
> {
  state: ScreenErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ScreenErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: { componentStack: string | null }) {
    console.error("APEX screen failed to render", error, info);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <section className={styles.statePanel} role="alert">
        <span className={styles.stateIcon}>!</span>
        <h2>This screen failed to render</h2>
        <p>APEX kept the failure visible instead of leaving a blank page.</p>
        <button
          className={styles.stateButton}
          type="button"
          onClick={() => window.location.reload()}
        >
          Reload APEX
        </button>
        <details className={styles.technicalDetails}>
          <summary>Technical details</summary>
          <pre>{this.state.error.stack ?? this.state.error.message}</pre>
        </details>
      </section>
    );
  }
}
