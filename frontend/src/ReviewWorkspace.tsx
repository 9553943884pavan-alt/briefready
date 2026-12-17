import { useEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch, RefObject } from 'react';
import { CATEGORIES } from './analysis.ts';
import type { Category, Item, Question } from './analysis.ts';
import { PdfExport } from './PdfExport.tsx';
import { ReplyReview } from './ReplyReview.tsx';
import {
  activeItems, activeQuestions, checklistRows, copyDraft, copyQuestions, impactLabel, isConfirmed,
  isDisputed, projectDraft, sourceDetails, sourceLabel, sourceSegments,
} from './workspace.ts';
import type { Action, DraftEditor, Session, Workspace } from './workspace.ts';

const rowId = (id: string) => `requirement-${id}`;
const questionId = (id: string) => `question-${id}`;

function jumpTo(id: string) {
  const target = document.getElementById(id);
  for (let parent = target?.parentElement; parent; parent = parent.parentElement) {
    if (parent instanceof HTMLDetailsElement) parent.open = true;
  }
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: 'nearest' });
}

function JumpLink({ id, children }: { id: string; children: React.ReactNode }) {
  return <a href={`#${encodeURIComponent(id)}`} onClick={(event) => {
    event.preventDefault();
    jumpTo(id);
  }}>{children}</a>;
}

function SourcePane({ session, dispatch }: { session: Session; dispatch: Dispatch<Action> }) {
  const markRef = useRef<HTMLElement>(null);
  const { selection } = session;
  const items = session.analysis?.items;
  const selectedItem = items?.find((item) => item.itemId === selection?.itemId);
  const selectedEvidence = selection && selectedItem?.evidence[selection.index];
  const message = session.messages.find((entry) => entry.messageId === session.messageId);
  const multiple = session.messages.length > 1;
  const active = activeItems(session);
  function recordLink(id: string) {
    if (active.some((item) => item.itemId === id)) return rowId(id);
    const proposal = session.proposals.find((p) => p.itemId === id || p.targetItemId === id);
    return proposal ? `proposal-${proposal.itemId}` : 'replies';
  }
  const segments = useMemo(() => message ? sourceSegments(message, items ?? []) : [], [message, items]);
  const selectedConfirmed = selectedItem && isConfirmed(session, selectedItem);
  const accepted = selectedItem && session.accepted.has(selectedItem.itemId);
  const edited = selectedItem && session.editedBySourceId.has(selectedItem.itemId);
  const related = new Map(segments.flatMap(({ start, ranges }) => selectedEvidence && start >= selectedEvidence.span.start
    && start < selectedEvidence.span.end ? ranges.map(({ item }) => [item.itemId, item] as const) : []));
  if (selectedItem) related.delete(selectedItem.itemId);
  // One mark keeps Devanagari conjuncts intact when other evidence overlaps.
  const points = selectedEvidence && message ? Array.from(message.text) : null;

  useEffect(() => {
    if (!selection) return;
    markRef.current?.focus({ preventScroll: true });
    // A narrow screen needs the selected phrase and review actions in view together.
    markRef.current?.scrollIntoView({ block: window.innerWidth <= 899 ? 'center' : 'nearest' });
  }, [selection]);

  return (
    <aside className="panel source-pane" aria-labelledby="original-request">
      <div className="panel-heading">
        <h2 id="original-request" tabIndex={-1}>{multiple ? 'Client messages' : 'Original request'}</h2>
        <span className="tag neutral">Read only</span>
      </div>
      {multiple && <select className="source-selector" aria-label="Source message" value={session.messageId}
        onChange={(event) => dispatch({ type: 'selectMessage', messageId: event.target.value })}>
        {session.messages.map((entry) => <option key={entry.messageId} value={entry.messageId}>
          {entry.kind === 'request' ? 'Original request' : `Client reply ${entry.ordinal}`}
        </option>)}
      </select>}
      {!selection && <p className="source-hint">{session.analysis
        ? <>Inspect a quote to highlight its exact wording here.</>
        : 'Your original request stays here while you write a manual draft.'}</p>}
      <div className="source-scroll">
        <div className="source-text">{points && selectedEvidence && selectedItem ? <>
          {points.slice(0, selectedEvidence.span.start).join('')}
          <mark ref={markRef} tabIndex={-1} aria-describedby="selected-source-label"
            data-linked-records={[selectedItem.itemId, ...related.keys()].map(recordLink).join(' ')}>{selectedEvidence.quote}</mark>
          {points.slice(selectedEvidence.span.end).join('')}
        </> : message?.text}</div>
      </div>
      {!selection && multiple && <details className="technical">
        <summary>Linked records</summary>
        <ul>{items?.filter((item) => item.evidence.some((e) => e.messageId === session.messageId)).map((item) =>
          <li key={item.itemId}><JumpLink id={recordLink(item.itemId)}>{item.description}</JumpLink></li>)}</ul>
      </details>}
      {!selection && !multiple && session.analysis && <div className="source-guide"><span className="guide-icon" aria-hidden="true">↗</span><p><strong>Keep the original in view</strong><br />Choose a quote to compare it with the request before accepting.</p></div>}
      {message && selectedItem && selectedEvidence && <div className="source-context">
        <div className="eyebrow" id="selected-source-label">Selected wording for {selectedItem.description}</div>
        {selectedConfirmed && <p>{edited ? 'This statement has edited draft wording. Revert that edit before accepting the original source claim.' : accepted ? 'Accepted source requirement' : 'Does this wording fully support the proposed claim? A matching quote alone does not establish its meaning.'}</p>}
        <div className="button-row">
          {selectedConfirmed && !accepted && !edited && <button className="button primary small" onClick={() => {
            dispatch({ type: 'accept', itemId: selectedItem.itemId });
            requestAnimationFrame(() => jumpTo(rowId(selectedItem.itemId)));
          }}>Accept source claim</button>}
          {selectedConfirmed && <button className="button secondary small" onClick={() => {
            dispatch({ type: 'demote', itemId: selectedItem.itemId });
            const proposal = session.proposals.find((p) => p.itemId === selectedItem.itemId && p.targetItemId);
            requestAnimationFrame(() => jumpTo(proposal ? `proposal-${proposal.itemId}` : rowId(selectedItem.itemId)));
          }}>Demote to Unclear</button>}
          <JumpLink id={selection.returnTo ?? recordLink(selectedItem.itemId)}>{selection.returnTo ? 'Back to comparison' : 'Back to requirement'}</JumpLink>
        </div>
        <details className="technical">
          <summary>Evidence details</summary>
          <p>{sourceDetails(selectedEvidence)}</p>
          {related.size > 0 && <ul>{[...related.values()].map((item) => <li key={item.itemId}>
            <JumpLink id={recordLink(item.itemId)}>{item.description}</JumpLink>
          </li>)}</ul>}
        </details>
      </div>}
    </aside>
  );
}

function EvidenceLinks({ item, dispatch }: { item: Item; dispatch: Dispatch<Action> }) {
  if (item.reviewState === 'Evidence error') return <p className="error-text">Source link could not be verified. <JumpLink id="original-request">View source</JumpLink></p>;
  if (item.status === 'Missing') return <p className="subtle">Not stated in the request</p>;
  return <ul className="evidence-list">{item.evidence.map((evidence, index) => (
    <li key={`${evidence.span.start}-${index}`}>
      {evidence.messageId !== 'm0' && <span className="tag neutral">Reply {evidence.messageId.slice(1)}</span>}
      <q>{evidence.quote}</q>
      <button className="text-button" onClick={() => dispatch({ type: 'inspect', itemId: item.itemId, index })}
        aria-label={`Inspect source for ${item.description}${item.evidence.length > 1 ? `, quote ${index + 1}` : ''}`}>Inspect source</button>
    </li>
  ))}</ul>;
}

function Requirement({ item, session, dispatch, questions }: { item: Item; session: Session; dispatch: Dispatch<Action>; questions: Question[] }) {
  const confirmed = isConfirmed(session, item);
  const status = item.reviewState === 'Evidence error' ? 'Unverified' : confirmed ? 'Confirmed' : item.status === 'Missing' ? 'Missing' : 'Unclear';
  const accepted = confirmed && session.accepted.has(item.itemId);
  const edited = session.editedBySourceId.has(item.itemId);
  const questionsForItem = questions.filter((q) => q.itemIds.includes(item.itemId));
  const relatedItems = activeItems(session).filter((other) => item.conflictsWith.includes(other.itemId));
  const selected = session.selection?.itemId === item.itemId;
  const dismissed = session.dismissed.has(item.itemId);
  const dispute = session.proposals.find((p) => p.targetItemId === item.itemId
    && (p.relation === 'correction' || p.relation === 'conflict') && (p.disposition === 'rejected' || p.disposition === 'pending'));
  return <article className={`record status-${status.toLowerCase()}${selected ? ' selected' : ''}`} id={rowId(item.itemId)} tabIndex={-1}>
    <div className="record-meta">
      <span className={`tag ${status.toLowerCase()}`}>{confirmed ? (edited ? 'User edited' : accepted ? 'Accepted source requirement' : 'Pending source review') : status}</span>
      <span className="subtle">{CATEGORIES[item.category]}</span>
    </div>
    {!confirmed && item.reviewState !== 'Evidence error' && <p className="impact"><strong>This could change</strong> · {impactLabel(item, questionsForItem)}</p>}
    <h3>{item.description}</h3>
    {dispute && <p className="conflict">Disputed scope. <JumpLink id={`proposal-${dispute.itemId}`}>Compare both statements</JumpLink></p>}
    {edited && !confirmed && <p className="subtle">Your replacement is in User wording and still needs client confirmation.</p>}
    <EvidenceLinks item={item} dispatch={dispatch} />
    {relatedItems.map((relatedItem) => <div className="conflict" key={relatedItem.itemId}>
      <strong>Conflicting wording for <JumpLink id={rowId(relatedItem.itemId)}>{relatedItem.description}</JumpLink></strong>
      <EvidenceLinks item={relatedItem} dispatch={dispatch} />
    </div>)}
    {!confirmed && item.impact && <p className="impact">{item.impact}</p>}
    {questionsForItem.length > 0 && <ul className="related-questions">{questionsForItem.map((q) => (
      <li key={q.questionId} lang={q.outputLanguage}><JumpLink id={questionId(q.questionId)}>{q.text.trim() || 'Untitled question'}</JumpLink></li>
    ))}</ul>}
    {!dispute && session.demoted.has(item.itemId) && <button className="text-button" onClick={() => {
      dispatch({ type: 'restoreDemotion', itemId: item.itemId });
      requestAnimationFrame(() => jumpTo(rowId(item.itemId)));
    }}>Restore as pending source review</button>}
    {!dispute && !confirmed && item.reviewState !== 'Evidence error' && <button className="text-button quiet" onClick={() => {
      dispatch({ type: dismissed ? 'restore' : 'dismiss', itemId: item.itemId });
      requestAnimationFrame(() => jumpTo(dismissed ? rowId(item.itemId) : 'excluded-gaps'));
    }}>{dismissed ? 'Restore decision' : 'Exclude as immaterial or duplicate'}</button>}
  </article>;
}

function QuestionQueue({ session, dispatch }: { session: Session; dispatch: Dispatch<Action> }) {
  const questions = activeQuestions(session);
  return <section className="panel review-section questions-section" aria-labelledby="questions">
    <div className="panel-heading"><h2 id="questions" tabIndex={-1}>Client questions</h2><span className="count">{questions.length}</span></div>
    <p className="subtle">Edit or reorder these questions. Removing one does not resolve its linked decision.</p>
    {questions.length === 0 && <p className="subtle">No client questions are queued.</p>}
    <div className="record-stack">
      {questions.map((q, index) => {
        const linkedItems = session.analysis?.items.filter((item) => q.itemIds.includes(item.itemId) && !session.dismissed.has(item.itemId)) ?? [];
        return <article className="record" key={q.questionId} id={questionId(q.questionId)} tabIndex={-1}>
          <label className="eyebrow" htmlFor={`text-${q.questionId}`}>{index === 0 ? 'Ask first' : `Question ${index + 1}`}</label>
          <textarea rows={2} id={`text-${q.questionId}`} lang={q.outputLanguage} value={q.text}
            onChange={(event) => dispatch({ type: 'questionText', id: q.questionId, text: event.target.value })} />
          <p className="impact" lang={q.outputLanguage}>{q.impactReason}</p>
          <ul className="related-questions">{linkedItems.map((item) => <li key={item.itemId}><JumpLink id={rowId(item.itemId)}>{item.description}</JumpLink></li>)}</ul>
          <div className="button-row">
            <button className="button secondary small" disabled={index === 0} aria-label={`Move up, question ${index + 1}`} onClick={() => dispatch({ type: 'questionMove', id: q.questionId, direction: -1 })}>Move up</button>
            <button className="button secondary small" disabled={index === questions.length - 1} aria-label={`Move down, question ${index + 1}`} onClick={() => dispatch({ type: 'questionMove', id: q.questionId, direction: 1 })}>Move down</button>
            <button className="text-button quiet" aria-label={`Remove question ${index + 1}`} onClick={() => {
              const next = questions[index + 1] ?? questions[index - 1];
              dispatch({ type: 'questionRemove', id: q.questionId });
              requestAnimationFrame(() => jumpTo(next ? questionId(next.questionId) : 'questions'));
            }}>Remove</button>
          </div>
        </article>;
      })}
    </div>
  </section>;
}

function DraftSection({ session, dispatch }: { session: Session; dispatch: Dispatch<Action> }) {
  const draft = projectDraft(session);
  const checklist = checklistRows(draft);
  const field = useRef<HTMLTextAreaElement>(null);
  const editing = Boolean(session.editor);

  useEffect(() => {
    if (editing) field.current?.focus();
  }, [editing, session.editor?.target]);

  function openEditor(editor: DraftEditor) {
    dispatch({ type: 'editorOpen', editor });
  }

  return <section className="panel review-section draft-section" aria-labelledby="draft">
    <div className="panel-heading"><h2 id="draft" tabIndex={-1}>Draft &amp; checklist</h2></div>
    <div className="draft-group">
      <h3>Accepted source-backed scope</h3>
      {draft.source.length ? <ul className="draft-list">{draft.source.map((item) => <li key={item.itemId}>
        <div><p>{item.description}</p><span className="subtle">{sourceLabel(item)}</span></div>
        <button className="text-button" disabled={editing} aria-label={`Edit ${item.description}`} onClick={() => openEditor({ target: { type: 'source', id: item.itemId }, text: item.description, category: item.category })}>Edit</button>
      </li>)}</ul> : <p className="subtle">No source claims have been accepted for this draft.</p>}
    </div>
    <div className="draft-group">
      <h3>Pending source review</h3>
      {draft.pending.length ? <ul className="plain-list">{draft.pending.map((item) => <li key={item.itemId}><JumpLink id={rowId(item.itemId)}>{item.description}</JumpLink> <span className="subtle">— Pending source review</span></li>)}</ul>
        : <p className="subtle">No source claims are awaiting review.</p>}
    </div>
    <div className="draft-group">
      <h3>To be confirmed</h3>
      {draft.open.length ? <ul className="plain-list">{draft.open.map((item) => <li key={item.itemId}>{item.description} <span className="subtle">— To be confirmed</span></li>)}</ul>
        : <p className="subtle">No open decisions are listed.</p>}
    </div>
    <div className="draft-group">
      {draft.user.length > 0 && <><h3>User wording</h3><ul className="draft-list">{draft.user.map((row) => <li key={`${row.origin}-${row.id}`}>
        <div>
          <p>{row.text}</p>
          <span className="tag neutral">{row.origin} — client confirmation needed</span>
          {row.original && <details className="technical"><summary>Compare with original</summary>
            <p><strong>AI-proposed statement</strong> · {row.original.description}</p>
            <p><strong>Exact client wording</strong></p>
            <EvidenceLinks item={row.original} dispatch={dispatch} />
            <p><strong>Your wording</strong> · {row.text}</p>
          </details>}
        </div>
        <button className="text-button" disabled={editing} aria-label={`Edit ${row.text}`} onClick={() => openEditor({
          target: { type: row.original ? 'source' : 'added', id: row.id }, text: row.text, category: row.category,
        })}>Edit</button>
      </li>)}</ul></>}
      {session.editor ? <form className="record draft-editor" onSubmit={(event) => {
        event.preventDefault();
        dispatch({ type: 'editorSave' });
        requestAnimationFrame(() => jumpTo('add-draft-line'));
      }}>
        <label className="eyebrow" htmlFor="draft-wording">{session.editor.target ? 'Edit draft wording' : 'Add draft wording'}</label>
        <textarea ref={field} id="draft-wording" value={session.editor.text} rows={2}
          onChange={(event) => dispatch({ type: 'editorChange', changes: { text: event.target.value } })} />
        {session.editor.target?.type !== 'source' && <label className="category-select">Category <select value={session.editor.category}
          onChange={(event) => dispatch({ type: 'editorChange', changes: { category: event.target.value as Category } })}>
          {Object.entries(CATEGORIES).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
        </select></label>}
        <div className="button-row">
          <button className="button primary small" disabled={!session.editor.text.trim()}>Save line</button>
          <button className="button secondary small" type="button" onClick={() => {
            dispatch({ type: 'editorClose' });
            requestAnimationFrame(() => jumpTo('add-draft-line'));
          }}>Cancel</button>
        </div>
      </form> : <button className="button secondary small" id="add-draft-line" onClick={() => openEditor({ target: null, text: '', category: 'deliverable' })}>Add draft line</button>}
    </div>
    <div className="draft-group">
      <h3>Deliverables checklist</h3>
      {checklist.length ? <ul className="plain-list checklist">{checklist.map((text, index) => <li key={index}>{text}</li>)}</ul>
        : <p className="subtle">No deliverables are listed.</p>}
    </div>
  </section>;
}

function Handoff({ session, copy, dispatch }: { session: Session; copy: Workspace['copy']; dispatch: Dispatch<Action> }) {
  const [pdfOpen, setPdfOpen] = useState(false);
  const draftText = copyDraft(session);
  const questionText = copyQuestions(session);

  async function copyText(kind: 'draft' | 'questions', text: string) {
    let success = false;
    try {
      await navigator.clipboard.writeText(text);
      success = true;
    } catch {
      // Keep the exact text selectable if the browser denies clipboard access.
    }
    dispatch({ type: 'copy', value: { kind, text, success } });
  }

  const current = copy && copy.text === (copy.kind === 'draft' ? draftText : questionText) ? copy : null;
  return <section className="panel review-section handoff" aria-labelledby="handoff">
    <div className="panel-heading"><h2 id="handoff" tabIndex={-1}>Safe handoff</h2></div>
    <p className="subtle">Preview the draft, open decisions and your own wording before copying. Accepted claims include exact client quotes in their original language. Check them for private details before sharing.</p>
    <div className="button-row handoff-actions">
      <button className="button primary" aria-expanded={session.preview} aria-controls="exact-preview" onClick={() => {
        dispatch({ type: 'preview', show: !session.preview });
        if (!session.preview) requestAnimationFrame(() => jumpTo('draft-preview-label'));
      }}>{session.preview ? 'Hide copy preview' : 'Preview copy'}</button>
      <button className="button secondary" aria-expanded={pdfOpen} aria-controls="pdf-export" onClick={() => {
        setPdfOpen(!pdfOpen);
        if (!pdfOpen) requestAnimationFrame(() => jumpTo('pdf-export-heading'));
      }}>{pdfOpen ? 'Hide PDF export' : 'Export PDF'}</button>
    </div>
    <div id="pdf-export" hidden={!pdfOpen}>
      {pdfOpen && <PdfExport key={session.sessionId} session={session} />}
    </div>
    <div id="exact-preview" hidden={!session.preview}>
      {session.preview && <>
        <div className="preview-block">
          <h3 id="draft-preview-label" tabIndex={-1}>Draft brief &amp; checklist</h3>
          <textarea aria-labelledby="draft-preview-label" value={draftText} readOnly rows={11} dir="auto" />
          <button className="button primary small" onClick={() => void copyText('draft', draftText)}>Copy draft brief &amp; checklist</button>
        </div>
        <div className="preview-block">
          <h3 id="questions-preview-label">Client question message</h3>
          {questionText ? <textarea aria-labelledby="questions-preview-label" value={questionText} readOnly rows={7} dir="auto" />
            : <p className="subtle">No questions to copy.</p>}
          <button className="button primary small" disabled={!questionText} onClick={() => void copyText('questions', questionText)}>Copy client questions</button>
        </div>
        <p role="status" className={current?.success ? 'copy-status' : 'error-text'}>{current && (current.success
          ? current.kind === 'draft' ? 'Draft brief and checklist copied.' : 'Client questions copied.'
          : 'Clipboard unavailable. Select the preview text and copy it manually.')}</p>
      </>}
    </div>
  </section>;
}

export function ReviewWorkspace({ state, session, dispatch, headingRef }: {
  state: Workspace; session: Session; dispatch: Dispatch<Action>; headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  const items = activeItems(session);
  const confirmed = items.filter((item) => isConfirmed(session, item));
  const gaps = items.filter((item) => item.reviewState !== 'Evidence error' && !isConfirmed(session, item) && !session.dismissed.has(item.itemId));
  const unverified = items.filter((item) => item.reviewState === 'Evidence error');
  const excludedGaps = items.filter((item) => session.dismissed.has(item.itemId));
  const questions = activeQuestions(session);
  const analysis = session.analysis;
  const pendingCount = confirmed.filter((item) => !session.accepted.has(item.itemId) && !session.editedBySourceId.has(item.itemId)).length;
  const disputed = gaps.some((item) => isDisputed(session, item.itemId));
  const nextStep = disputed ? 'Compare the disputed statements in Client replies'
    : session.proposals.some((p) => p.disposition === 'pending') ? 'Review the client’s reply and inspect each proposal'
    : pendingCount ? `Inspect ${pendingCount} source ${pendingCount === 1 ? 'claim' : 'claims'}` : 'Review open decisions and handoff';
  return <main className="page-inner workspace">
    <div className="workspace-intro">
      <span className="intro-kicker">YOUR REVIEW WORKSPACE</span>
      <h1 ref={headingRef} tabIndex={-1}>{analysis ? 'Review your project brief' : 'Manual draft'}</h1>
      {analysis ? <p className="subtle">Inspect each claim, resolve open decisions, then prepare your handoff.</p>
        : <p className="subtle">No AI analysis performed. Add your own draft wording below.</p>}
    </div>
    <nav className="workspace-nav" aria-label="Review sections">
      <JumpLink id="original-request">{session.messages.length > 1 ? 'Client messages' : 'View original request'}</JumpLink>
      {analysis && <JumpLink id="replies">Client replies</JumpLink>}
      {analysis && <><JumpLink id="evidence-map">Evidence Map</JumpLink><JumpLink id="scope-xray">Scope X-ray</JumpLink><JumpLink id="questions">Questions</JumpLink></>}
      <JumpLink id="draft">Draft &amp; checklist</JumpLink><JumpLink id="handoff">Safe handoff</JumpLink>
    </nav>
    {analysis && <div className="review-progress" role="status">
      <div><span className="progress-label">YOUR NEXT STEP</span><strong>{nextStep}</strong></div>
      <div className="progress-metrics">
        <span><b>{projectDraft(session).source.length}</b> accepted</span>
        <span><b>{gaps.length}</b> open {gaps.length === 1 ? 'decision' : 'decisions'}</span>
      </div>
    </div>}
    <div className="workspace-grid">
      <SourcePane session={session} dispatch={dispatch} />
      <div className="review-stack">
        {analysis && <>
          <ReplyReview session={session} dispatch={dispatch} />
          {(analysis.analysisStatus === 'partial' || analysis.validationWarnings.length > 0) && <div className="notice" role="status">
            <strong>{analysis.analysisStatus === 'partial' ? 'Partial analysis' : 'Analysis notes'}</strong>
            <p>Review the results below and check the original wording before copying.</p>
            {analysis.validationWarnings.length > 0 && <ul>{analysis.validationWarnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
          </div>}
          <section className="panel review-section evidence-section" aria-labelledby="evidence-map">
            <div className="panel-heading"><h2 id="evidence-map" tabIndex={-1}>Evidence Map</h2><span className="count">{confirmed.length}</span></div>
            <p className="subtle">Inspect the client’s wording, then accept the claim or mark it unclear.</p>
            {!confirmed.length && <p className="empty">No confirmed requirements are proposed.</p>}
            <div className="record-stack">{confirmed.map((item) => <Requirement key={item.itemId} item={item} session={session} dispatch={dispatch} questions={questions} />)}</div>
          </section>
          <section className="panel review-section scope-section" aria-labelledby="scope-xray">
            <div className="panel-heading"><h2 id="scope-xray" tabIndex={-1}>Scope X-ray</h2><span className="count">{gaps.length}</span></div>
            <p className="subtle">See where unclear or missing details could change the work.</p>
            {!gaps.length && <p className="empty">No unclear or missing decisions are listed.</p>}
            <div className="record-stack">{gaps.map((item) => <Requirement key={item.itemId} item={item} session={session} dispatch={dispatch} questions={questions} />)}</div>
            {excludedGaps.length > 0 && <details className="excluded"><summary id="excluded-gaps">Reviewer exclusions ({excludedGaps.length})</summary>
              <div className="record-stack">{excludedGaps.map((item) => <Requirement key={item.itemId} item={item} session={session} dispatch={dispatch} questions={questions} />)}</div>
            </details>}
          </section>
          {unverified.length > 0 && <section className="panel review-section" aria-labelledby="unverified-proposals">
            <div className="panel-heading"><h2 id="unverified-proposals" tabIndex={-1}>Unverified proposals</h2><span className="count">{unverified.length}</span></div>
            <p className="subtle">These proposals could not be verified against the request. Review the original wording; they are excluded from the draft and decision count.</p>
            <div className="record-stack">{unverified.map((item) => <Requirement key={item.itemId} item={item} session={session} dispatch={dispatch} questions={questions} />)}</div>
          </section>}
          <QuestionQueue session={session} dispatch={dispatch} />
        </>}
        <DraftSection session={session} dispatch={dispatch} />
        <Handoff session={session} copy={state.copy} dispatch={dispatch} />
      </div>
    </div>
  </main>;
}
