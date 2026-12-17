import { useEffect, useReducer, useRef, useState } from 'react';
import type { ClipboardEvent, FormEvent } from 'react';
import { analyzeRequest, MAX_REQUEST_POINTS } from './analysis.ts';
import type { AnalysisError } from './analysis.ts';
import { applyTextareaChange, replaceTextareaRange, textareaValue } from './requestText.ts';
import { initialState, reducer } from './workspace.ts';
import { LanguageChoice } from './OutputLanguage.tsx';
import { ReviewWorkspace } from './ReviewWorkspace.tsx';
import type { User } from 'firebase/auth';
import type { DemoBriefs, Saved } from './savedBriefs.ts';

const pages = ['login', 'signup', 'recover', 'account', 'verify', 'briefs', 'save'] as const;
function currentPage() {
  return pages.find(page => location.hash === '#/' + page);
}
function home() { location.hash = '/'; }
type Cloud = typeof import('./cloud.ts');

function hasAccountSession() {
  try { return sessionStorage.getItem('briefready.active') === '1'; }
  catch { return false; }
}

const synthetic = "Please build a modern three-page website with Home and Contact. We need it ASAP. I'll send the copy.";

function retryDelayLabel(seconds: number): string {
  if (seconds >= 3_600) return `${Math.ceil(seconds / 3_600)} hours`;
  if (seconds >= 60) return `${Math.ceil(seconds / 60)} minutes`;
  return `${seconds} seconds`;
}

export function App() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [page, setPage] = useState(currentPage);
  const [cloud, setCloud] = useState<Cloud | null>(null);
  const [accountError, setAccountError] = useState('');
  const [user, setUser] = useState<User | null>(null);
  const [demo, setDemo] = useState<DemoBriefs | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [verified, setVerified] = useState(false);
  const [accountRequested, setAccountRequested] = useState(() => Boolean(currentPage()) || hasAccountSession());
  const [writing, setWriting] = useState(false);
  const reviewEpoch = useRef(0);
  const owner = useRef<string | DemoBriefs | null>(null);

  useEffect(() => {
    const route = () => {
      if (currentPage()) setAccountRequested(true);
      setPage(currentPage());
      if (location.hash.startsWith('#/')) window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', route);
    return () => window.removeEventListener('hashchange', route);
  }, []);

  useEffect(() => {
    if (!accountRequested) return;
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    function unavailable() {
      if (!disposed) setAccountError('Accounts are unavailable. You can still review and export as a guest.');
    }
    void import('./cloud.ts').then(client => {
      if (disposed) return;
      unsubscribe = client.onIdTokenChanged(client.auth, next => {
        if (disposed) return;
        try {
          if (next) sessionStorage.setItem('briefready.active', '1');
          else sessionStorage.removeItem('briefready.active');
        } catch { /* The SDK owns credentials. This hint only defers loading. */ }
        if (owner.current !== null && owner.current !== next?.uid) {
          // Drop all account-bound component state, in-flight callbacks and memory caches.
          reviewEpoch.current++;
          dispatch({ type: 'newRequest' });
          setSaved(null);
          setUser(null);
          setCloud(null);
          history.replaceState(null, '', location.pathname);
          location.reload();
          return;
        }
        owner.current = next?.uid ?? null;
        setUser(next);
        setVerified(next?.emailVerified === true);
        setCloud(client);
      }, unavailable);
    }).catch(unavailable);
    return () => { disposed = true; unsubscribe?.(); };
  }, [accountRequested]);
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
    if (state.input && !window.confirm('Start a new request? This will clear the current review and any local changes.')) return;
    reviewEpoch.current++;
    setSaved(null);
    dispatch({ type: 'newRequest' });
    home();
    requestAnimationFrame(() => inputRef.current?.focus());
  }

  function startDemo() {
    if (!cloud || user || cloud.auth.currentUser || writing || busy) return;
    const briefs: DemoBriefs = new Map();
    owner.current = briefs;
    setDemo(briefs);
    if (!state.input) dispatch({ type: 'input', synthetic: true,
      input: 'हमें तीन पेज की वेबसाइट चाहिए। Home और Contact रखें। Design modern हो। जल्दी लॉन्च करें।' });
    home();
  }

  function exitDemo() {
    if ((state.session || demo?.size) && !window.confirm('Exit the demo and clear this review and all demo saves?')) return;
    history.replaceState(null, '', location.pathname);
    location.reload();
  }

  const failure = state.request.phase === 'error' ? state.request.error : null;
  const waitingToRetry = retryAt > 0 && !retryReady;
  const retryLabel = waitingToRetry ? `Retry after ${retryDelayLabel(failure?.retryAfterSeconds ?? 0)}` : 'Retry analysis';
  const library = page === 'briefs' || page === 'save';
  const reader = demo ?? user;
  const epoch = reviewEpoch.current;
  const accountPage = library ? user ? 'verify' : 'login' : demo ? undefined : page;
  const sameOwner = () => demo ? demo === owner.current && !cloud?.auth.currentUser : Boolean(user && cloud?.auth.currentUser?.uid === user.uid);

  return (
    <div className="page">
      <header className="site-header">
        <div className="header-inner">
          <a className="wordmark" href="#/">
            <span className="wordmark-symbol" aria-hidden="true"><i /><i /><i /></span>
            BriefReady
          </a>
          <nav className="site-nav" aria-label="Workspace">
            {page && accountPage ? <a href="#/">{reader ? 'Workspace' : 'Continue as guest'}</a>
              : state.session && <button className="button secondary small" onClick={newRequest}>New request</button>}
            {reader && cloud ? <>
              {state.session && !accountPage && <a className="button primary small" href="#/save">Save brief</a>}
              <a href="#/briefs">My Briefs</a>
              {demo ? <button className="text-button" onClick={exitDemo}>Exit demo</button> : <>
              <a href="#/account">Account</a>
              <button className="text-button" onClick={() => {
                if (!state.input || window.confirm('Log out and clear this device’s current review? Unsaved changes will be lost.')) {
                  void cloud.signOut(cloud.auth).catch(() => setAccountError('Log out failed. Try again before leaving this device.'));
                }
              }}>Log out</button>
              </>}
            </> : <>
              {page !== 'login' && <a href="#/login">Log in</a>}
              {page !== 'signup' && <a href="#/signup" className="button primary small">Sign up</a>}
            </>}
          </nav>
        </div>
      </header>
      {demo && <div role="status" className="demo-banner"><strong>Demo account</strong> · Saves stay in this tab and clear on refresh or exit.</div>}
      {accountError && (page || user) && <p role="alert" className="page-inner notice error">{accountError}</p>}
      {writing && <p role="status" className="page-inner">Updating My Briefs…</p>}
      {page && accountPage ? !cloud ? <main className="page-inner library">
        {!accountError && <p role="status">Opening your account…</p>}<a href="#/">Continue as guest</a>
      </main> : library && reader && (demo || verified) ?
        <cloud.Library key={(user?.uid ?? 'demo') + page} db={cloud.db} user={reader} session={state.session}
          saved={saved} writing={writing} setWriting={setWriting} onNew={newRequest} saving={page === 'save'}
          onSaved={record => {
            if (reviewEpoch.current === epoch && sameOwner()) setSaved(record);
          }}
          onOpen={(session, record) => {
            if (!sameOwner() || (state.input && !window.confirm('Replace current work? Unsaved changes will be lost.'))) return;
            reviewEpoch.current++;
            setSaved(record);
            dispatch({ type: 'openBrief', session });
            home();
          }} />
        : <cloud.Account auth={cloud.auth} user={user} page={accountPage} googleEnabled={cloud.googleEnabled}
            onDemo={!user && !busy && !writing ? startDemo : undefined}
            onDeleteData={account => cloud.deleteLibrary(cloud.db, account)} onExit={home} />
      : !state.session ? (
        <main className="entry page-inner">
          <div className="entry-intro">
            <span className="intro-kicker">Clarity before commitment</span>
            <h1>From client request to <em>clear project brief.</em></h1>
            <p>Check the client’s words, resolve open questions and download a brief in English, Hindi or Hinglish.</p>
            {!reader && <div className="entry-links">
              <a href="#request-text" className="guest-link">Continue as guest <span aria-hidden="true">↓</span></a>
              <a href="#/login" className="guest-link">Try demo account <span aria-hidden="true">→</span></a>
            </div>}
          </div>
          <form className="panel entry-form" onSubmit={analyze} aria-busy={busy}>
            <div className="entry-label">
              <div><span className="form-step">01 / YOUR REQUEST</span><label htmlFor="request-text">Paste one client request</label></div>
              {state.synthetic && <span className="tag neutral">Synthetic example</span>}
            </div>
            <textarea id="request-text" ref={inputRef} rows={6} value={textareaValue(state.input)} readOnly={busy}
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
            <p id="request-privacy" className="privacy">Analysis sends your request to Groq. Remove sensitive information first. {!demo && 'Only an explicit save stores your review in Firebase. '}PDF export runs on your device.</p>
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
