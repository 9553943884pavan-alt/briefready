import { useEffect, useRef, useState } from 'react';
import type { Dispatch } from 'react';
import type { Item } from './analysis.ts';
import { LanguageChoice } from './OutputLanguage.tsx';
import { applyTextareaChange, replaceTextareaRange, textareaValue } from './requestText.ts';
import { activeItems, isDisputed, replyProblem, replyTargets, submitReply } from './workspace.ts';
import type { Action, Session } from './workspace.ts';

type Props = { session: Session; dispatch: Dispatch<Action> };
type Proposal = Session['proposals'][number];

const relationLabels = {
  answer: 'Proposed answer', partial: 'Partial answer', conflict: 'Conflict', correction: 'Correction',
  new: 'New requirement', unrelated: 'Unrelated', unanswered: 'Unanswered',
};

function Composer({ session, dispatch }: Props) {
  const { text, error, operationId } = session.reply;
  const problem = replyProblem(session);
  const busy = operationId !== null;
  const field = useRef<HTMLTextAreaElement>(null);
  const update = (text: string) => dispatch({ type: 'replyText', text });
  useEffect(() => { field.current?.focus(); }, []);

  return <form className="reply-form" aria-busy={busy} onSubmit={(event) => {
    event.preventDefault();
    if (!busy && !problem) void submitReply(session, dispatch);
  }}>
    <label htmlFor="reply-input" className="eyebrow">Client reply</label>
    <textarea ref={field} id="reply-input" value={textareaValue(text)} rows={3} readOnly={busy}
      placeholder="Paste the client’s follow-up message…" spellCheck={false}
      aria-describedby="reply-count reply-privacy" aria-invalid={Boolean(text && problem)}
      onChange={(event) => update(applyTextareaChange(text, event.target.value))}
      onPaste={(event) => {
        if (busy || !event.clipboardData.types.includes('text/plain')) return;
        const inserted = event.clipboardData.getData('text/plain');
        const input = event.currentTarget;
        const caret = input.selectionStart + textareaValue(inserted).length;
        event.preventDefault();
        update(replaceTextareaRange(text, input.selectionStart, input.selectionEnd, inserted));
        requestAnimationFrame(() => input.setSelectionRange(caret, caret));
      }} />
    <div className="entry-meta" id="reply-count">
      <span className="error-text" role="status">{text && problem}</span>
      <span>{Array.from(text).length.toLocaleString()} / 2,000</span>
    </div>
    <LanguageChoice value={session.outputLanguage} busy={busy} dispatch={dispatch} />
    <p id="reply-privacy">Groq receives this reply and the project details below. Remove private information first.</p>
    <details className="technical">
      <summary>Preview project details sent with this reply</summary>
      <ul>{replyTargets(session).map((item) => <li key={item.itemId}>
        {item.description} ({item.status}) {item.quotes.map((quote, index) => <q key={index}>{quote}</q>)}
      </li>)}</ul>
    </details>
    {error && <p className="notice error" role="alert">{error}</p>}
    <div className="button-row">
      <button type="submit" className="button primary small" disabled={busy || Boolean(problem)}>
        {busy ? 'Analyzing…' : error ? 'Retry reply analysis' : 'Analyze reply'}
      </button>
      {busy && <span className="subtle" role="status">Checking the reply against your brief…</span>}
    </div>
  </form>;
}

function Comparison({ session, dispatch, proposal, candidate, prior, current }: Props & {
  proposal: Proposal; candidate: Item; prior?: Item; current: boolean;
}) {
  const { itemId, relation, disposition } = proposal;
  const returnTo = `proposal-${itemId}`;
  const replacement = relation === 'conflict' || relation === 'correction';
  const excluded = prior && session.dismissed.has(prior.itemId);
  const pending = disposition === 'pending' && !excluded;
  const canAccept = relation === 'new' || relation === 'answer' || replacement;
  const canKeep = replacement && prior && !excluded && (pending || (disposition === 'rejected' && isDisputed(session, prior.itemId)));
  const needsPrior = replacement && prior?.evidence.length && !session.inspected.has(prior.itemId);
  const edited = session.editedBySourceId.has(itemId);
  const demoted = session.demoted.has(itemId);
  const ready = session.inspected.has(itemId) && !needsPrior;
  const outcome = {
    pending: excluded ? 'Decision excluded' : edited ? 'User edited' : demoted ? 'Demoted' : canAccept ? 'Needs review' : 'No change',
    rejected: canKeep ? 'Rejected · Still disputed' : 'Rejected',
    accepted: !current ? 'Superseded' : isDisputed(session, itemId) ? 'Disputed'
      : session.accepted.has(itemId) ? 'Accepted' : 'Previously accepted',
    kept: 'Earlier wording kept', stale: 'No longer applies',
  }[disposition];

  function decide(decision: 'accept' | 'reject' | 'keep') {
    dispatch({ type: 'decide', itemId, decision });
    requestAnimationFrame(() => document.getElementById(returnTo)?.focus({ preventScroll: true }));
  }

  function quotes(item: Item) {
    return item.evidence.map((evidence, index) => <div key={index} className="reply-quote">
      <q>{evidence.quote}</q>
      <button className="text-button" onClick={() => dispatch({ type: 'inspect', itemId: item.itemId, index, returnTo })}>
        {item === candidate ? 'Inspect reply' : evidence.messageId === 'm0' ? 'Inspect original' : `Inspect reply ${evidence.messageId.slice(1)}`}
      </button>
    </div>);
  }

  return <article id={returnTo} tabIndex={-1} aria-labelledby={`${returnTo}-title`}
    className={`record comparison${replacement ? ' status-unclear' : ''}${session.selection?.returnTo === returnTo ? ' selected' : ''}`}>
    <div className="panel-heading">
      <span className={`tag ${replacement || !canAccept ? 'unclear' : 'neutral'}`}>{relationLabels[relation]}</span>
      <span role="status" className={`tag ${outcome === 'Accepted' ? 'confirmed' : 'neutral'}`}>{outcome}</span>
    </div>
    {prior && <div className="prior-scope">
      <span className="progress-label">{disposition === 'accepted' && replacement ? 'REPLACED' : 'EARLIER BRIEF'}</span>
      <p>{prior.description}</p>
      {quotes(prior)}
      {session.editedBySourceId.has(prior.itemId) && <p className="impact">Your edit remains separate in User wording.</p>}
      {excluded && <p className="impact">Restore this decision in Scope X-ray to review the reply.</p>}
    </div>}
    <h3 id={`${returnTo}-title`}>{candidate.description}</h3>
    {quotes(candidate)}
    {candidate.impact && <p className="impact">{candidate.impact}</p>}
    {(pending || canKeep) && <div className="comparison-actions">
      {edited && <p className="subtle">Revert your edit in <a href="#draft">User wording</a> before accepting this reply.</p>}
      {demoted && <button className="text-button" onClick={() => dispatch({ type: 'restoreDemotion', itemId })}>Restore for review</button>}
      {canAccept && !ready && !demoted && !edited && <p className="subtle">{replacement && prior?.evidence.length
        ? 'Inspect both statements before choosing which to keep.' : 'Inspect the reply before accepting.'}</p>}
      {!canAccept && <p className="subtle">This leaves the brief unchanged.</p>}
      <div className="button-row">
        {pending && canAccept && <button className="button primary small" disabled={!ready || demoted || edited} onClick={() => decide('accept')}>
          {replacement ? 'Accept replacement' : relation === 'new' ? 'Accept requirement' : 'Accept answer'}
        </button>}
        {canKeep && <button className="button secondary small" disabled={!ready} onClick={() => decide('keep')}>Keep earlier wording</button>}
        {pending && <button className="text-button quiet" onClick={() => decide('reject')}>Reject</button>}
      </div>
    </div>}
  </article>;
}

export function ReplyReview({ session, dispatch }: Props) {
  const [editing, setEditing] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const count = session.messages.length - 1;
  const items = new Map(session.analysis?.items.map((item) => [item.itemId, item]));
  const current = new Set(activeItems(session).map((item) => item.itemId));
  useEffect(() => {
    if (count > 0) {
      setEditing(false);
      heading.current?.focus();
    }
  }, [count]);

  return <section className="panel review-section reply-section" aria-labelledby="replies">
    <div className="panel-heading">
      <h2 id="replies" tabIndex={-1} ref={heading}>Client replies</h2>
      {count < 8 ? <button className="button secondary small" aria-expanded={editing}
        disabled={session.reply.operationId !== null} onClick={() => setEditing(!editing)}>
        {editing ? 'Hide editor' : 'Review client reply'}
      </button> : <span className="subtle">8 replies added · Session limit reached</span>}
    </div>
    {!count && !editing && <p className="subtle">Compare a follow-up with your brief before changing the scope.</p>}
    {editing && <Composer session={session} dispatch={dispatch} />}
    {session.reply.notice && <p role="status" className="notice">{session.reply.notice}</p>}
    {session.messages.slice(1).reverse().map((message) => {
      const proposals = session.proposals.filter((p) => items.get(p.itemId)?.evidence[0]?.messageId === message.messageId);
      const pending = proposals.filter((p) => p.disposition === 'pending').length;
      return <details className="reply-history" key={message.messageId} open={message.ordinal === count}>
        <summary>Client reply {message.ordinal} · {pending ? `${pending} to review` : 'Review history'}</summary>
        {proposals.length ? <div className="reply-comparisons">
          {proposals.map((proposal) => <Comparison key={proposal.itemId} session={session} dispatch={dispatch} proposal={proposal}
            candidate={items.get(proposal.itemId)!} prior={proposal.targetItemId ? items.get(proposal.targetItemId) : undefined}
            current={current.has(proposal.itemId)} />)}
        </div> : <p className="subtle">No supported changes were found. Open decisions remain in Scope X-ray.</p>}
      </details>;
    })}
  </section>;
}
