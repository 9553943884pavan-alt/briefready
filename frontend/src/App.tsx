import { useEffect, useReducer, useRef, useState } from 'react';
import type { ClipboardEvent, FormEvent } from 'react';
import { analyzeRequest, MAX_REQUEST_POINTS } from './analysis.ts';
import type { AnalysisError } from './analysis.ts';
import { applyTextareaChange, replaceTextareaRange, textareaValue } from './requestText.ts';
import { initialState, reducer } from './workspace.ts';
import { LanguageChoice } from './OutputLanguage.tsx';
import { ReviewWorkspace } from './ReviewWorkspace.tsx';

const synthetic = "Please build a modern three-page website with Home and Contact. We need it ASAP. I'll send the copy.";

function retryDelayLabel(seconds: number): string {
  if (seconds >= 3_600) return `${Math.ceil(seconds / 3_600)} hours`;
  if (seconds >= 60) return `${Math.ceil(seconds / 60)} minutes`;
  return `${seconds} seconds`;
}

export function App() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [retryReady, setRetryReady] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const inFlight = useRef(false);
  const count = Array.from(state.input).length;
  const oversize = count > MAX_REQUEST_POINTS;
  const valid = Boolean(state.input.trim()) && !oversize;
  const busy = state.request.phase === 'loading';
  const retryAt = state.request.phase === 'error' ? state.request.retryAt : 0;
  const sessionReady = Boolean(state.session);

  useEffect(() => {
    if (!retryAt) return;
    const timer = window.setTimeout(() => setRetryReady(true), Math.max(0, retryAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [retryAt]);

  useEffect(() => {
    if (sessionReady) headingRef.current?.focus();
  }, [sessionReady]);

  function capturePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    if (inFlight.current || !event.clipboardData.types.includes('text/plain')) return;
    const inserted = event.clipboardData.getData('text/plain');
    const field = event.currentTarget;
    const { selectionStart, selectionEnd } = field;
    const caret = selectionStart + textareaValue(inserted).length;
    event.preventDefault();
    dispatch({ type: 'input', input: replaceTextareaRange(state.input, selectionStart, selectionEnd, inserted) });
    requestAnimationFrame(() => field.setSelectionRange(caret, caret));
  }

  async function runAnalysis(input: string) {
    if (!input.trim() || Array.from(input).length > MAX_REQUEST_POINTS || inFlight.current) return;
    const request = state.request;
    const retry = request.phase === 'error';
    if (retry && (state.retryUsed || !request.error.retryable || request.retryAt > Date.now())) return;
    inFlight.current = true;
    const requestId = crypto.getRandomValues(new Uint32Array(4)).join('-');
    dispatch({ type: 'start', requestId, retry });
    setRetryReady(false);
    try {
      const analysis = await analyzeRequest(input, state.outputLanguage);
      dispatch({ type: 'success', requestId, analysis });
    } catch (failure) {
      const error = failure as AnalysisError;
      dispatch({ type: 'failure', requestId, error, retryAt: error.retryAfterSeconds ? Date.now() + error.retryAfterSeconds * 1000 : 0 });
    } finally {
      inFlight.current = false;
    }
  }

  function analyze(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void runAnalysis(state.input);
  }

  function newRequest() {
    if (state.session && !window.confirm('Start a new request? This will clear the current review and any local changes.')) return;
    dispatch({ type: 'newRequest' });
    requestAnimationFrame(() => inputRef.current?.focus());
  }

  const failure = state.request.phase === 'error' ? state.request.error : null;
  const waitingToRetry = retryAt > 0 && !retryReady;
  const retryLabel = waitingToRetry ? `Retry after ${retryDelayLabel(failure?.retryAfterSeconds ?? 0)}` : 'Retry analysis';

  return (
    <div className="page">
      <header className="site-header">
        <div className="header-inner">
          <div className="wordmark">
            <span className="wordmark-symbol" aria-hidden="true"><i /><i /><i /></span>
            BriefReady
          </div>
          {state.session && <button className="button secondary small" onClick={newRequest}>New request</button>}
        </div>
      </header>
      {!state.session ? (
        <main className="entry page-inner">
          <div className="entry-intro">
            <span className="intro-kicker"><span aria-hidden="true">✦</span> Clarity before commitment</span>
            <h1>Turn a rough request into a reviewable project brief.</h1>
            <p>Turn an email or message into a draft grounded in the client’s words. Review the evidence, uncover gaps, and leave with a clearer next step.</p>
          </div>
          <form className="panel entry-form" onSubmit={analyze} aria-busy={busy}>
            <div className="entry-label">
              <div><span className="form-step">01 / YOUR REQUEST</span><label htmlFor="request-text">Paste one client request</label></div>
              {state.synthetic && <span className="tag neutral">Synthetic example</span>}
            </div>
            <textarea id="request-text" ref={inputRef} rows={8} value={textareaValue(state.input)} readOnly={busy}
              aria-describedby="request-count request-privacy" aria-invalid={oversize || undefined}
              placeholder="Paste a request in English, Hindi or Hinglish…" spellCheck={false}
              onChange={(event) => dispatch({ type: 'input', input: applyTextareaChange(state.input, event.target.value) })}
              onPaste={capturePaste}
            />
            <div className="entry-meta" id="request-count">
              <span>{oversize ? 'Shorten the request to 8,000 characters or fewer.' : 'Plain text'}</span>
              <span className={oversize ? 'error-text' : undefined}>{count.toLocaleString()} / 8,000</span>
            </div>
            <LanguageChoice value={state.outputLanguage} busy={busy} dispatch={dispatch} />
            {failure && <div className="notice error" role="alert">
              <strong>Analysis unavailable</strong>
              <p>{failure.message}</p>
              {state.retryUsed && <p>You can start a manual draft with the original request.</p>}
            </div>}
            <div className="button-row entry-actions">
              {(!failure || (failure.retryable && !state.retryUsed)) && <button className="button primary" type="submit" disabled={!valid || busy || waitingToRetry}>
                {busy ? 'Analyzing…' : failure ? retryLabel : 'Analyze request'}
              </button>}
              {failure ? (
                <button type="button" className="button secondary" onClick={() => dispatch({ type: 'manual' })}>Start a manual draft</button>
              ) : (
                <button type="button" className="button secondary" disabled={busy} onClick={() => {
                  if (state.input && !state.synthetic && !window.confirm('Replace your current text with a synthetic example?')) return;
                  dispatch({ type: 'input', input: synthetic, synthetic: true });
                  void runAnalysis(synthetic);
                }}>Try a synthetic example <span aria-hidden="true">↗</span></button>
              )}
            </div>
            {busy && <p className="loading-note" role="status">Keeping your request safe while the analysis runs. A free demo service may take a minute to wake.</p>}
            <p className="example-note">The example is fictional and uses the same live AI analysis.</p>
            <p id="request-privacy" className="privacy">Analysis sends the request to Groq. Remove confidential details and personal data before submitting.</p>
          </form>
          <section className="entry-features" aria-label="How BriefReady helps">
            <article><span>01</span><h2>Evidence Map</h2><p>Trace proposed requirements back to the exact words.</p></article>
            <article><span>02</span><h2>Scope X-ray</h2><p>Spot unclear details and decisions that could change the work.</p></article>
            <article><span>03</span><h2>Safe Handoff</h2><p>Review your draft and questions before sharing them.</p></article>
          </section>
          <p className="sr-only" role="status">{busy ? 'Analyzing your request.' : ''}</p>
        </main>
      ) : (
        <ReviewWorkspace state={state} session={state.session} dispatch={dispatch} headingRef={headingRef} />
      )}
    </div>
  );
}
