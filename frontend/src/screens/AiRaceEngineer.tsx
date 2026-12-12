import { useMemo, useState } from "react";
import type { UseMutationResult } from "@tanstack/react-query";
import { ApiError } from "../api";
import type { AiModelsResponse, AskResponse, SectionAnalysis } from "../types";
import { EmptyState, ScreenHeader } from "./ScreenStates";
import styles from "./Screens.module.css";

interface AiRaceEngineerProps {
  year: number;
  gp: string;
  session: string;
  teamDrivers: string[];
  analysis: SectionAnalysis[] | undefined;
  ask: UseMutationResult<AskResponse, Error, { year: number; gp: string; team: string; question: string; session: string; model?: string }>;
  models: AiModelsResponse | undefined;
  modelsLoading: boolean;
  modelsError: unknown;
  retryModels: () => void;
  selectedModel: string | null;
  onModelChange: (model: string | null) => void;
  onSelectSection: (section: string) => void;
}

function aiErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return "APEX could not reach the AI service. Check the backend connection and retry.";
  switch (error.code) {
    case "missing_api_key":
      return "Set GEMINI_API_KEY in backend/.env to enable AI Race Engineer.";
    case "invalid_api_key":
      return "Gemini rejected the configured API key or its permissions. Check GEMINI_API_KEY in backend/.env.";
    case "rate_limited":
      return "Gemini quota or rate limit was reached. The backend retried this request; try again later.";
    case "safety_block":
      return "Gemini blocked this request or response for safety reasons. Rephrase the question.";
    case "timeout":
      return "Gemini did not respond before the configured timeout. You can retry.";
    case "incomplete_response":
      return "Gemini reached its output limit before completing the answer. Retry or select a model that supports longer responses.";
    case "invalid_model":
    case "model_unavailable":
      return "The selected Gemini model is not available to the configured API key. Choose another model.";
    case "empty_response":
      return "Gemini returned an empty response. You can retry.";
    default:
      return error.message;
  }
}

export default function AiRaceEngineer({
  year,
  gp,
  session,
  teamDrivers,
  analysis,
  ask,
  models,
  modelsLoading,
  modelsError,
  retryModels,
  selectedModel,
  onModelChange,
  onSelectSection,
}: AiRaceEngineerProps) {
  const [question, setQuestion] = useState("");
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const drivers = teamDrivers.join(",");
  const activeModel = models?.active_model ?? "";
  const effectiveModel = selectedModel ?? activeModel;
  const missingKey = modelsError instanceof ApiError && modelsError.code === "missing_api_key";
  const suggestions = useMemo(() => {
    const first = teamDrivers[0];
    const biggestLoss = first
      ? [...(analysis ?? [])].sort((a, b) => (b.team[first]?.loss_to_best_s ?? 0) - (a.team[first]?.loss_to_best_s ?? 0))[0]
      : undefined;
    const items: string[] = [];
    if (biggestLoss && first) items.push(`Explain ${first}'s measured loss in ${biggestLoss.section.name} against ${biggestLoss.best_driver}.`);
    if (teamDrivers.length >= 2) items.push(`Compare ${teamDrivers[0]} and ${teamDrivers[1]} using only this session's evidence.`);
    items.push("Which measured section evidence should the team review next?");
    return items;
  }, [analysis, teamDrivers]);

  function submit(questionText: string) {
    const normalized = questionText.trim();
    if (!normalized || !drivers) return;
    setQuestion(normalized);
    ask.mutate({ year, gp, team: drivers, question: normalized, session, model: selectedModel ?? undefined });
  }

  const response = ask.data;
  const evidenceCards = response ? Object.entries(response.evidence.opportunities).flatMap(([driver, rows]) =>
    rows.map((row) => ({ driver, row })),
  ) : [];
  return (
    <section className={styles.screen}>
      <ScreenHeader
        eyebrow="Race engineering / evidence assistant"
        title="AI Race Engineer"
        subtitle="Explanations are grounded in the selected session's measured evidence"
      />
      {!teamDrivers.length && <EmptyState title="Team not configured" description="Choose a team with two ingested drivers in settings before asking for a comparison." />}
      {missingKey && <div className={styles.aiNotice} role="alert">Set GEMINI_API_KEY in backend/.env to enable AI Race Engineer. The key stays on the backend and is never sent to the browser.</div>}
      <div className={styles.chatLayout}>
        <article className={styles.panel}>
          <div className={styles.panelHead}>
            <div><h2 className={styles.panelTitle}>Engineering conversation</h2><span className={styles.panelMeta}>{session} · {teamDrivers.join(" / ") || "no team selected"}</span></div>
            <div className={styles.aiHeaderControls}>
              <span className={styles.tagMeasured}>Verified evidence only</span>
              <div className={styles.modelPicker}>
                <span className={styles.fieldLabel}>Gemini model</span>
                <button
                  type="button"
                  className={styles.modelPickerButton}
                  aria-haspopup="listbox"
                  aria-expanded={modelMenuOpen}
                  aria-label={`Gemini model: ${effectiveModel || (modelsLoading ? "Loading" : "Unavailable")}`}
                  disabled={!models?.models.length}
                  onClick={() => setModelMenuOpen((open) => !open)}
                >
                  {effectiveModel || (modelsLoading ? "Loading models…" : "Models unavailable")} <span aria-hidden="true">⌄</span>
                </button>
                {modelMenuOpen && models?.models.length ? (
                  <div className={styles.modelList} role="listbox" aria-label="Available Gemini models">
                    {models.models.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        aria-selected={effectiveModel === item.id}
                        className={styles.modelOption}
                        onClick={() => {
                          onModelChange(item.id === activeModel ? null : item.id);
                          setModelMenuOpen(false);
                        }}
                      >
                        <span>{item.display_name}</span>
                        <span className={styles.panelMeta}>{item.id}{item.active ? " · default" : ""}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
          </div>
          {Boolean(modelsError) && !missingKey && (
            <div className={styles.aiInlineError} role="status">
              <span>{aiErrorMessage(modelsError)} Model discovery failed; the configured default may still work.</span>
              <button type="button" className={styles.subtleButton} onClick={retryModels}>Retry model list</button>
            </div>
          )}
          <div className={styles.chatThread} aria-live="polite">
            {!response && !ask.isPending && <div className={styles.emptyInline}>
              <strong>Ask a session-specific question</strong>
              <span>Suggestions are based on the currently loaded data, when available.</span>
            </div>}
            {ask.isPending && <div className={styles.loadingAnswer} role="status" aria-label="Generating evidence-based response">
              <span className={styles.skeletonLine} /><span className={styles.skeletonLine} /><span className={styles.skeletonLine} />
              <span className={styles.panelMeta}>Checking the evidence pack…</span>
            </div>}
            {ask.isError && (
              <div className={styles.aiError} role="alert">
                <strong>{aiErrorMessage(ask.error)}</strong>
                {ask.error instanceof ApiError && (
                  <details>
                    <summary>Technical details</summary>
                    <code>{ask.error.code ?? "request_failed"} · HTTP {ask.error.status} · retryable: {String(ask.error.retryable)}</code>
                  </details>
                )}
                <button type="button" className={styles.stateButton} onClick={() => submit(question)}>Retry request</button>
              </div>
            )}
            {response && (
              <>
                {!response.llm && <div className={styles.screenStateRibbon} role="status">Gemini explanation unavailable. The response below is verified evidence only; no generated explanation was added.</div>}
                {response.ungrounded_numbers.length > 0 && (
                  <div className={styles.aiWarning} role="alert">
                    Possible ungrounded numbers detected: {response.ungrounded_numbers.join(", ")}. Verify these against the evidence before use.
                  </div>
                )}
                {response.evidence_trimming.trimmed && (
                  <div className={styles.aiInlineError} role="status">
                    Evidence was prioritized to fit the model input: removed {response.evidence_trimming.removed_opportunities} lower-ranked opportunities and {response.evidence_trimming.removed_lap_meta} lap metadata records.
                  </div>
                )}
                <div className={styles.chatExchange}>
                  <div className={styles.questionBubble}><span className={styles.fieldLabel}>Engineer question</span>{question}</div>
                  <div className={styles.chatAnswer}>
                    <span className={styles.fieldLabel}>{response.llm ? `AI explanation · ${response.model}` : "Verified evidence response"}</span>
                    {response.answer}
                  </div>
                </div>
                {evidenceCards.length > 0 && <div className={styles.findingGrid}>
                  {evidenceCards.map(({ driver, row }, index) => <article className={styles.findingCard} key={`${driver}-${row.id}-${index}`}>
                    <span className={styles.tagMeasured}>Measured finding</span>
                    <h3 className={styles.panelTitle}>{driver} · {row.status} · {row.section}</h3>
                    <div className={styles.rowDetail}>Evidence · {response.evidence.session} · section gap {row.loss_to_best_s.toFixed(3)}s</div>
                    <div className={styles.rowDetail}>Reference driver · {row.reference}</div>
                    <div className={styles.rowDetail}>Potential impact · measured section gap; not a predicted race-time gain</div>
                    <div className={styles.rowDetail}>Confidence · not returned by the analysis API</div>
                    {row.cause_hint && <div className={styles.causeHint}>Inferred hint · {row.cause_hint}</div>}
                    <button className={styles.sourceChip} type="button" onClick={() => onSelectSection(row.id)}>Open evidence section →</button>
                    <details className={styles.caveatDetails}><summary>Limitations</summary><ul>{response.evidence.limitations.map((limitation) => <li key={limitation}>{limitation}</li>)}</ul></details>
                  </article>)}
                </div>}
              </>
            )}
          </div>
          <form className={styles.chatComposer} onSubmit={(event) => { event.preventDefault(); submit(question); }}>
            <input
              aria-label="Ask the race engineer"
              placeholder="Ask about measured telemetry…"
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
            />
            <button type="submit" className={styles.accentButton} disabled={!drivers || !question.trim() || ask.isPending || missingKey}>Ask</button>
          </form>
        </article>
        <aside className={styles.panel}>
          <div className={styles.panelHead}><h2 className={styles.panelTitle}>Suggested questions</h2></div>
          <div className={styles.panelBody}>
            <div className={styles.suggestionList}>
              {suggestions.map((suggestion) => <button className={styles.suggestionButton} key={suggestion} type="button" onClick={() => { setQuestion(suggestion); submit(suggestion); }} disabled={!drivers || ask.isPending}>
                <span>{suggestion}</span><span className={styles.reference}>↗</span>
              </button>)}
            </div>
            <p className={styles.summaryText}>The model may explain evidence but does not create telemetry or alter measured values.</p>
            {response?.evidence.team_drivers.length ? <div className={styles.keyValue}><span>Evidence drivers</span><span>{response.evidence.team_drivers.join(" / ")}</span></div> : null}
          </div>
        </aside>
      </div>
    </section>
  );
}
