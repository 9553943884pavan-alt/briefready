import { CATEGORIES, evidenceShape, originalMessage, validEvidence } from './analysis.ts';
import type { Analysis, AnalysisError, Category, Evidence, Item, OutputLanguage, Question, SourceMessage } from './analysis.ts';
import { activeItems, emptyReply, isDisputed, reviewReply } from './replies.ts';
import type { Proposal, ReplyAction, ReplyState } from './replies.ts';
export { activeItems, isDisputed, replyProblem, replyTargets, submitReply } from './replies.ts';

export type DraftEditor = { target: { type: 'source' | 'added'; id: string } | null; text: string; category: Category };
type AddedRow = { id: string; text: string; category: Category };
type Selection = { itemId: string; index: number; navigation: number; returnTo?: string };

export type Session = {
  readonly schemaVersion: 2;
  readonly sessionId: string;
  readonly messages: readonly [SourceMessage, ...SourceMessage[]];
  messageId: string;
  outputLanguage: OutputLanguage;
  revision: number;
  proposals: Proposal[];
  reply: ReplyState;
  analysis: Analysis | null;
  questions: Question[];
  selection: Selection | null;
  inspected: ReadonlySet<string>;
  accepted: ReadonlySet<string>;
  demoted: ReadonlySet<string>;
  dismissed: ReadonlySet<string>;
  editedBySourceId: ReadonlyMap<string, string>;
  added: AddedRow[];
  editor: DraftEditor | null;
  preview: boolean;
};

type RequestState = { phase: 'idle' } | { phase: 'loading'; requestId: string }
  | { phase: 'error'; requestId: string; error: AnalysisError; retryAt: number };
export type Workspace = {
  outputLanguage: OutputLanguage;
  input: string;
  synthetic: boolean;
  request: RequestState;
  retryUsed: boolean;
  session: Session | null;
  copy: { kind: 'draft' | 'questions'; text: string; success: boolean } | null;
};

export const initialState: Workspace = {
  outputLanguage: 'en', input: '', synthetic: false, request: { phase: 'idle' }, retryUsed: false, session: null, copy: null,
};

type ReviewAction =
  | ReplyAction
  | { type: 'selectMessage'; messageId: string }
  | { type: 'inspect'; itemId: string; index: number; returnTo?: string }
  | { type: 'accept' | 'demote' | 'dismiss' | 'restore' | 'restoreDemotion'; itemId: string }
  | { type: 'questionText'; id: string; text: string }
  | { type: 'questionMove'; id: string; direction: -1 | 1 }
  | { type: 'questionRemove'; id: string }
  | { type: 'editorOpen'; editor: DraftEditor }
  | { type: 'editorChange'; changes: Partial<Pick<DraftEditor, 'text' | 'category'>> }
  | { type: 'editorSave' }
  | { type: 'editorClose' }
  | { type: 'preview'; show: boolean };

export type Action = ReviewAction
  | { type: 'openBrief'; session: Session }
  | { type: 'outputLanguage'; language: OutputLanguage }
  | { type: 'input'; input: string; synthetic?: boolean }
  | { type: 'start'; requestId: string; retry: boolean }
  | { type: 'success'; requestId: string; analysis: Analysis }
  | { type: 'failure'; requestId: string; error: AnalysisError; retryAt: number }
  | { type: 'manual' | 'newRequest' }
  | { type: 'copy'; value: Workspace['copy'] };

function createSession(sessionId: string, sourceText: string, analysis: Analysis | null, outputLanguage: OutputLanguage): Session {
  return {
    schemaVersion: 2, sessionId, messages: [originalMessage(sourceText)],
    messageId: 'm0', revision: 0, proposals: [], reply: emptyReply,
    analysis, outputLanguage, questions: analysis?.questions.map(q => ({ ...q, outputLanguage })) ?? [], selection: null, inspected: new Set(),
    accepted: new Set(), demoted: new Set(), dismissed: new Set(), editedBySourceId: new Map(), added: [],
    editor: null, preview: false,
  };
}

export function isConfirmed(session: Session, item: Item): boolean {
  return item.status === 'Confirmed' && item.conflictsWith.length === 0
    && item.reviewState !== 'Evidence error' && item.evidence.length > 0
    && !session.demoted.has(item.itemId) && !isDisputed(session, item.itemId)
    && activeItems(session).includes(item);
}

function review(session: Session, action: ReviewAction): Session {
  switch (action.type) {
    case 'replyText':
    case 'replyStart':
    case 'replyResult':
    case 'replyError':
    case 'decide':
      return reviewReply(session, action);
    case 'selectMessage':
      return session.messages.some(m => m.messageId === action.messageId)
        ? { ...session, messageId: action.messageId, selection: null } : session;
    case 'inspect': {
      const item = session.analysis?.items.find((item) => item.itemId === action.itemId);
      if (!item?.evidence[action.index]) return session;
      const selection = { returnTo: action.returnTo, itemId: action.itemId, index: action.index, navigation: (session.selection?.navigation ?? 0) + 1 };
      return { ...session, messageId: item.evidence[action.index].messageId, selection, inspected: new Set([...session.inspected, action.itemId]) };
    }
    case 'accept':
    case 'demote': {
      const item = session.analysis?.items.find((item) => item.itemId === action.itemId);
      if (!item || !isConfirmed(session, item) || session.selection?.itemId !== action.itemId
        || !session.inspected.has(action.itemId)) return session;
      if (action.type === 'accept') {
        if (session.editedBySourceId.has(action.itemId)) return session;
        return { ...session, accepted: new Set([...session.accepted, action.itemId]) };
      }
      const accepted = new Set(session.accepted);
      accepted.delete(action.itemId);
      return { ...session, accepted, demoted: new Set([...session.demoted, action.itemId]) };
    }
    case 'restoreDemotion': {
      if (!session.demoted.has(action.itemId)) return session;
      const demoted = new Set(session.demoted);
      const dismissed = new Set(session.dismissed);
      const accepted = new Set(session.accepted);
      const inspected = new Set(session.inspected);
      demoted.delete(action.itemId);
      dismissed.delete(action.itemId);
      accepted.delete(action.itemId);
      inspected.delete(action.itemId);
      const proposals = session.proposals.map((p): Proposal =>
        p.targetItemId === action.itemId && p.disposition === 'pending' ? { ...p, disposition: 'stale' } : p);
      return { ...session, demoted, dismissed, accepted, inspected, proposals,
        selection: session.selection?.itemId === action.itemId ? null : session.selection };
    }
    case 'dismiss':
    case 'restore': {
      const item = session.analysis?.items.find((item) => item.itemId === action.itemId);
      if (!item || item.reviewState === 'Evidence error' || isConfirmed(session, item) || isDisputed(session, item.itemId)
        || !activeItems(session).includes(item)) return session;
      const dismissed = new Set(session.dismissed);
      if (action.type === 'dismiss') dismissed.add(action.itemId);
      else dismissed.delete(action.itemId);
      return { ...session, dismissed };
    }
    case 'questionText':
      return { ...session, questions: session.questions.map((q) => q.questionId === action.id ? { ...q, text: action.text } : q) };
    case 'questionMove': {
      const visible = activeQuestions(session);
      const index = visible.findIndex((q) => q.questionId === action.id);
      const first = visible[index];
      const second = visible[index + action.direction];
      if (!first || !second) return session;
      return { ...session, questions: session.questions.map((q) => q === first ? second : q === second ? first : q) };
    }
    case 'questionRemove':
      return { ...session, questions: session.questions.filter((q) => q.questionId !== action.id) };
    case 'editorOpen':
      return { ...session, editor: action.editor };
    case 'editorChange':
      return session.editor ? { ...session, editor: { ...session.editor, ...action.changes } } : session;
    case 'editorClose':
      return { ...session, editor: null };
    case 'editorSave': {
      if (!session.editor?.text.trim()) return session;
      const { target, text, category } = session.editor;
      const wording = text.trim();
      if (target?.type === 'source') {
        const item = session.analysis?.items.find((item) => item.itemId === target.id);
        if (!item) return session;
        const editedBySourceId = new Map(session.editedBySourceId);
        const changed = wording !== item.description || editedBySourceId.has(item.itemId);
        if (wording === item.description) editedBySourceId.delete(item.itemId);
        else editedBySourceId.set(item.itemId, wording);
        if (!changed) return { ...session, editor: null };
        const accepted = new Set(session.accepted);
        const inspected = new Set(session.inspected);
        accepted.delete(item.itemId);
        inspected.delete(item.itemId);
        return {
          ...session, editedBySourceId, accepted, inspected,
          selection: session.selection?.itemId === item.itemId ? null : session.selection,
          editor: null,
        };
      }
      const row = { id: target?.id ?? `added-${session.added.length + 1}`, text: wording, category };
      const added = target ? session.added.map((existing) => existing.id === target.id ? row : existing) : [...session.added, row];
      return { ...session, added, editor: null };
    }
    case 'preview':
      return { ...session, preview: action.show };
  }
}

export function reducer(state: Workspace, action: Action): Workspace {
  switch (action.type) {
    case 'openBrief':
      return { ...initialState, input: action.session.messages[0].text,
        outputLanguage: action.session.outputLanguage, session: action.session };
    case 'outputLanguage':
      if (state.request.phase === 'loading' || state.session?.reply.operationId) return state;
      return { ...state, outputLanguage: action.language,
        session: state.session && { ...state.session, outputLanguage: action.language } };
    case 'input':
      return { ...state, input: action.input, synthetic: action.synthetic ?? false, request: { phase: 'idle' }, retryUsed: false };
    case 'start':
      return { ...state, request: { phase: 'loading', requestId: action.requestId }, retryUsed: action.retry, copy: null };
    case 'success':
      if (state.request.phase !== 'loading' || state.request.requestId !== action.requestId) return state;
      return { ...state, request: { phase: 'idle' }, session: createSession(action.requestId, action.analysis.sourceText, action.analysis, state.outputLanguage) };
    case 'failure':
      if (state.request.phase !== 'loading' || state.request.requestId !== action.requestId) return state;
      return { ...state, request: { phase: 'error', requestId: action.requestId, error: action.error, retryAt: action.retryAt } };
    case 'manual':
      if (state.request.phase !== 'error') return state;
      return { ...state, request: { phase: 'idle' }, session: createSession(state.request.requestId, state.input, null, state.outputLanguage), copy: null };
    case 'newRequest':
      return { ...initialState, outputLanguage: state.outputLanguage };
    case 'copy':
      return { ...state, copy: action.value };
    default: {
      const previous = state.session;
      if (!previous) return state;
      let session = review(previous, action);
      if (session === previous) return state;
      const changed = session.analysis !== previous.analysis || session.accepted !== previous.accepted
        || session.proposals !== previous.proposals || session.dismissed !== previous.dismissed
        || session.added !== previous.added;
      if (changed) {
        // Editing or demoting a reply withdraws its authority to resolve the earlier decision.
        if (action.type === 'demote' || action.type === 'editorSave') {
          const proposals = session.proposals.map((p): Proposal =>
            p.disposition === 'accepted' && p.targetItemId && previous.accepted.has(p.itemId) && !session.accepted.has(p.itemId)
              ? { ...p, disposition: 'pending' } : p);
          session = { ...session, proposals };
        }
        const reply = session.reply.operationId ? { ...session.reply, operationId: null,
          error: 'Scope changed while reviewing this reply. Analyze it again against the updated brief.' } : session.reply;
        session = { ...session, revision: previous.revision + 1, reply };
      }
      return { ...state, session, copy: null };
    }
  }
}

export function activeQuestions(session: Session): Question[] {
  // A mixed-link question may still mention the excluded decision in its text.
  const active = new Map(activeItems(session).map(item => [item.itemId, item]));
  const disputed = new Set(session.proposals.filter(p => p.disposition === 'pending' || p.disposition === 'rejected')
    .map(p => 'dispute-' + p.itemId));
  return session.questions.filter(q => q.itemIds.every(id => {
    const item = active.get(id);
    return item && !session.dismissed.has(id) && validDraftItem(session, item);
  })
    && (!q.questionId.startsWith('dispute-') || disputed.has(q.questionId))).slice(0, 5);
}

export function projectDraft(session: Session) {
  const source: Item[] = [];
  const open: Item[] = [];
  const user: Array<AddedRow & { origin: 'User edited' | 'User added'; original?: Item }> = [];
  const active = new Set(activeItems(session));
  for (const item of session.analysis?.items ?? []) {
    const confirmed = isConfirmed(session, item);
    const unchanged = confirmed && session.inspected.has(item.itemId)
      && session.accepted.has(item.itemId) && !session.editedBySourceId.has(item.itemId);
    const edit = session.editedBySourceId.get(item.itemId);
    if (edit) user.push({ id: item.itemId, category: item.category, text: edit, origin: 'User edited', original: item });
    if (!active.has(item) || session.dismissed.has(item.itemId) || !validDraftItem(session, item)) continue;
    if (unchanged) source.push(item);
    else if (!edit || item.status !== 'Confirmed' || isDisputed(session, item.itemId)) open.push(item);
  }
  for (const row of session.added) user.push({ ...row, origin: 'User added' });
  const pending = open.filter((item) => isConfirmed(session, item));
  const decisions = open.filter((item) => !isConfirmed(session, item));
  const byId = new Map(session.analysis?.items.map(item => [item.itemId, item]));
  const unresolved = decisions.flatMap(item => {
    const disputed = isDisputed(session, item.itemId);
    const label = disputed ? 'Conflict · earlier wording'
      : item.conflictsWith.some(id => decisions.some(other => other.itemId === id)) ? 'Conflicting wording'
      : session.demoted.has(item.itemId) ? 'Demoted during review'
      : item.status === 'Missing' ? 'Missing detail' : 'Unclear detail';
    const variants = session.proposals.filter(p => p.targetItemId === item.itemId
      && (p.relation === 'conflict' || p.relation === 'correction')
      && (p.disposition === 'pending' || p.disposition === 'rejected'));
    return [{ item, label }, ...variants.flatMap(p => {
      const candidate = byId.get(p.itemId);
      return candidate?.evidence[0] && validDraftItem(session, candidate)
        ? [{ item: candidate, label: `Conflict · proposed from ${messageLabel(candidate.evidence[0].messageId).toLowerCase()}` }] : [];
    })];
  });
  return { source, open: decisions, unresolved, pending, user };
}

function validDraftItem(session: Session, item: Item) {
  return item.origin === 'Source' && item.reviewState !== 'Evidence error'
    && (item.status === 'Missing') === (item.evidence.length === 0)
    && item.evidence.every(e => {
      const message = session.messages.find(m => m.messageId === e?.messageId);
      return message && evidenceShape(e) && validEvidence(message, e);
    });
}

const singleLine = (text: string) => text.replace(/[\r\n\v\f\u0085\u2028\u2029]+/g, ' ').trim();
const messageLabel = (id: string) => id === 'm0' ? 'Request' : 'Reply ' + id.slice(1);
const list = (items: string[]) => items.map((text) => `- ${text}`).join('\n');

export function sourceLabel(item: Item) {
  return 'Source — accepted from ' + messageLabel(item.evidence[0].messageId).toLowerCase();
}

type HandoffRow = { id: string; text: string; label: string };
const itemRow = (item: Item, label: string): HandoffRow => ({ id: item.itemId, text: singleLine(item.description), label });
const acceptedRow = (item: Item) => itemRow(item, sourceLabel(item));
const pendingRow = (item: Item) => itemRow(item, 'Pending source review');
const decisionRow = ({ item, label }: { item: Item; label: string }) => itemRow(item, `To be confirmed · ${label}`);
const userRow = (row: { id: string; text: string; origin: string }): HandoffRow => ({
  id: row.id, text: singleLine(row.text), label: `${row.origin} — client confirmation needed`,
});
const inlineStatus = (row: HandoffRow) => `${row.text} — ${row.label}`;
const parenthesizedStatus = (row: HandoffRow) => `${row.text} (${row.label})`;

function checklistEntries(draft: ReturnType<typeof projectDraft>) {
  // Website pages can arrive as features even when named as concrete deliverables.
  const deliverable = (item: Item) => item.category === 'deliverable'
    || (item.category === 'feature' && /\bpages?\b|पेज|पृष्ठ/i.test(item.description));
  return [
    ...draft.source.filter(deliverable).map(acceptedRow).map(row => ({ id: row.id, text: parenthesizedStatus(row) })),
    ...draft.pending.filter(deliverable).map(pendingRow).map(row => ({ id: row.id, text: inlineStatus(row) })),
    ...draft.unresolved.filter(({ item }) => deliverable(item)).map(decisionRow).map(row => ({ id: row.id, text: inlineStatus(row) })),
    ...draft.user.filter(row => row.original ? deliverable(row.original) : row.category === 'deliverable')
      .map(userRow).map(row => ({ id: `user-${row.id}`, text: parenthesizedStatus(row) })),
  ];
}

export function checklistRows(draft: ReturnType<typeof projectDraft>): string[] {
  return checklistEntries(draft).map(row => row.text);
}

export function handoffDraft(session: Session) {
  const draft = projectDraft(session);
  return {
    manual: session.analysis ? '' : 'Manual draft — no AI analysis performed.',
    accepted: draft.source.map(item => ({ ...acceptedRow(item), quotes: item.evidence.map(e => ({
      label: messageLabel(e.messageId), text: e.quote,
    })) })),
    pending: draft.pending.map(pendingRow),
    open: draft.unresolved.map(decisionRow),
    user: draft.user.map(userRow),
    checklist: checklistEntries(draft),
    exclusions: session.dismissed.size > 0
      ? `Excluded by reviewer as immaterial or duplicate, not answered by client: ${session.dismissed.size}` : '',
  };
}

export function copyDraft(session: Session): string {
  const { accepted, open, pending, user, checklist, manual, exclusions } = handoffDraft(session);
  // Keep quoted client text separate from interpretation. Escape embedded line breaks in plain text.
  const quotes = accepted.flatMap(row => row.quotes.map(quote => {
    const literal = JSON.stringify(quote.text).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
    return quote.label + ' · ' + row.text + ' — ' + literal;
  }));
  return [
    'Working draft — client confirmation still needed',
    manual,
    ['', 'Accepted source-backed scope', accepted.length ? list(accepted.map(row => row.quotes[0].label === 'Request' ? row.text : parenthesizedStatus(row))) : 'No source claims have been accepted for this draft.'].join('\n'),
    ['', 'Pending source review', pending.length ? list(pending.map(inlineStatus)) : 'No source claims are awaiting review.'].join('\n'),
    ['', 'To be confirmed', open.length ? list(open.map(inlineStatus)) : 'No open decisions are listed.'].join('\n'),
    user.length > 0 && ['', 'User wording', list(user.map(parenthesizedStatus))].join('\n'),
    quotes.length > 0 && ['', 'Original wording for accepted claims', list(quotes)].join('\n'),
    ['', 'Deliverables checklist', checklist.length ? list(checklist.map(row => row.text)) : 'No deliverables are listed.'].join('\n'),
    exclusions && `\n${exclusions}`,
  ].filter(Boolean).join('\n');
}

export function handoffQuestions(session: Session) {
  return activeQuestions(session).map(q => ({ id: q.questionId, text: singleLine(q.text), language: q.outputLanguage }))
    .filter(q => q.text);
}

export function copyQuestions(session: Session): string {
  const questions = handoffQuestions(session);
  const language = questions[0]?.language;
  if (!questions.length) return '';
  const [heading, greeting, thanks] = language === 'hi'
    ? ['क्लाइंट के लिए सवाल', 'नमस्ते, कृपया इन सवालों के जवाब दें।', 'धन्यवाद!']
    : language === 'hi-Latn'
      ? ['Client ke liye sawaal', 'Namaste, kripya in sawaalon ke jawaab dein.', 'Dhanyavaad!']
      : ['Draft client questions', 'Hi, could you clarify a few details about the request?', 'Thanks!'];
  return [
    heading, '', greeting, '',
    ...questions.map(({ text }, index) => `${index + 1}. ${text}`), '', thanks,
  ].join('\n');
}

export function sourceSegments(message: SourceMessage, items: Item[]) {
  const points = Array.from(message.text);
  const ranges = items.flatMap((item) => item.evidence.flatMap((evidence, index) =>
    evidence.messageId === message.messageId ? [{ item, evidence, index }] : []));
  const offsets = new Set([0, points.length]);
  for (const { evidence } of ranges) {
    offsets.add(evidence.span.start);
    offsets.add(evidence.span.end);
  }
  const boundaries = [...offsets].sort((a, b) => a - b);
  return boundaries.slice(0, -1).map((start, index) => {
    const end = boundaries[index + 1];
    return {
      start,
      text: points.slice(start, end).join(''),
      ranges: ranges.filter(({ evidence: { span } }) => start >= span.start && end <= span.end),
    };
  });
}

export function impactLabel(item: Item, linked: Question[]): string {
  const impact = linked[0]?.impactArea;
  if (impact && Object.hasOwn(CATEGORIES, impact)) return CATEGORIES[impact as Category];
  return impact ? impact.charAt(0).toUpperCase() + impact.slice(1) : CATEGORIES[item.category];
}

export function sourceDetails(evidence: Evidence): string {
  return `Occurrence ${evidence.occurrence + 1} · Code points ${evidence.span.start}–${evidence.span.end}`;
}
