import { category, evidenceShape, nonblank, object, postAnalysis, validEvidence } from './analysis.ts';
import type { Item, OutputLanguage, Question, SourceMessage } from './analysis.ts';
import type { Action, Session } from './workspace.ts';

export const relations = ['answer', 'partial', 'unanswered', 'new', 'conflict', 'correction', 'unrelated'] as const;
export type Proposal = {
  outputLanguage: OutputLanguage;
  itemId: string;
  targetItemId: string | null;
  relation: typeof relations[number];
  disposition: 'pending' | 'accepted' | 'rejected' | 'kept' | 'stale';
};
export type ReplyAction =
  | { type: 'replyText'; text: string }
  | { type: 'replyStart'; operationId: string }
  | { type: 'replyResult'; operationId: string; payload: unknown }
  | { type: 'replyError'; operationId: string; error: string }
  | { type: 'decide'; itemId: string; decision: 'accept' | 'reject' | 'keep' };
export type ReplyState = { text: string; operationId: string | null; error: string | null; notice: string | null };
export const emptyReply: ReplyState = { text: '', operationId: null, error: null, notice: null };

export const replacement = (p: Proposal) => p.relation === 'conflict' || p.relation === 'correction';
export function isDisputed(session: Session, id: string): boolean {
  return session.proposals.some(p => p.targetItemId === id && replacement(p)
    && (p.disposition === 'pending' || p.disposition === 'rejected'));
}

// Keep every original item and comparison inspectable, even after it leaves active scope.
export function activeItems(session: Session): Item[] {
  const hidden = new Set<string>();
  for (const p of session.proposals) {
    if (p.disposition !== 'accepted') hidden.add(p.itemId);
    else if (p.targetItemId) hidden.add(p.targetItemId);
  }
  return (session.analysis?.items ?? []).filter(({ itemId }) =>
    !hidden.has(itemId) && !(itemId.endsWith('-gap') && hidden.has(itemId.slice(0, -4))));
}

export function replyTargets(session: Session) {
  return activeItems(session)
    .filter(item => item.reviewState !== 'Evidence error' && !session.dismissed.has(item.itemId))
    .map(({ itemId, description, category, status, evidence }) => ({
      itemId, description, category, status: session.demoted.has(itemId) ? 'Unclear' as const : status,
      quotes: evidence.map(e => e.quote),
    }));
}

export function replyProblem(session: Session): string | null {
  const { text } = session.reply;
  if (session.messages.length > 8) return 'This review has reached its limit of eight replies.';
  if (!text.trim()) return 'Paste a client reply first.';
  if (Array.from(text).length > 2000) return 'Shorten the reply to 2,000 characters or fewer.';
  if (session.messages.some(m => m.kind === 'reply' && m.text.trim() === text.trim()))
    return 'This reply is already in the review. Select it in the source list.';
  const targets = replyTargets(session);
  if (targets.length > 24 || Array.from(text + targets.map(t => t.description + t.quotes.join('')).join('')).length > 12000)
    return 'This review exceeds the limit of 24 active records or 12,000 characters including context. Your brief is unchanged.';
  return null;
}

export async function submitReply(session: Session, dispatch: (action: Action) => void) {
  if (!session.analysis || session.reply.operationId || replyProblem(session)) return;
  const operationId = crypto.getRandomValues(new Uint32Array(4)).join('-');
  dispatch({ type: 'replyStart', operationId });
  try {
    const payload = await postAnalysis('reconcile', {
      operationId, outputLanguage: session.outputLanguage, baseRevision: session.revision, targets: replyTargets(session),
      reply: { messageId: 'm' + session.messages.length, text: session.reply.text },
    });
    dispatch({ type: 'replyResult', operationId, payload });
  } catch (failure) {
    const error = object(failure) && nonblank(failure.message) ? failure.message : 'Could not review the reply.';
    const wait = object(failure) && typeof failure.retryAfterSeconds === 'number' ? ' Retry in ' + failure.retryAfterSeconds + ' seconds.' : '';
    dispatch({ type: 'replyError', operationId, error: error + wait });
  }
}

function receive(session: Session, payload: unknown): Session {
  const ordinal = session.messages.length;
  const message: SourceMessage = Object.freeze({ messageId: 'm' + ordinal, kind: 'reply', ordinal, text: session.reply.text });
  const invalid = { ...session, reply: { ...session.reply, operationId: null,
    error: 'Could not verify the reply analysis. Your reply and earlier review are still here.' } };
  if (!session.analysis || !object(payload) || payload.operationId !== session.reply.operationId
    || payload.baseRevision !== session.revision || payload.replyMessageId !== message.messageId
    || (payload.analysisStatus !== 'complete' && payload.analysisStatus !== 'partial')
    || !Array.isArray(payload.proposals) || payload.proposals.length > 12) return invalid;
  const targets = replyTargets(session);
  const proposals: Proposal[] = [];
  const candidates: Item[] = [];
  const questions = [...session.questions];
  for (const row of payload.proposals) {
    if (!object(row) || !nonblank(row.description) || !nonblank(row.impact)
      || !category(row.category) || !evidenceShape(row.evidence) || !validEvidence(message, row.evidence)) continue;
    const relation = relations.find(r => r === row.relation);
    if (!relation) continue;
    const target = targets.find(t => t.itemId === row.targetItemId);
    if (relation === 'new' || relation === 'unrelated' ? row.targetItemId !== null : !target) continue;
    const itemId = message.messageId + '-i' + (proposals.length + 1);
    if (session.analysis.items.some(i => i.itemId === itemId)) return invalid;
    const proposal: Proposal = { itemId, outputLanguage: session.outputLanguage, targetItemId: target?.itemId ?? null, disposition: 'pending',
      relation: relation === 'answer' && target?.status === 'Confirmed' ? 'conflict' : relation };
    if (proposals.some((p, index) => p.targetItemId === proposal.targetItemId && candidates[index].description === row.description)) continue;
    proposals.push(proposal);
    candidates.push({ itemId, description: row.description, category: row.category,
      status: ['partial', 'unrelated', 'unanswered'].includes(relation) ? 'Unclear' : 'Confirmed',
      origin: 'Source', reviewState: 'Needs review', evidence: [row.evidence], conflictsWith: [], impact: row.impact });
    if (target && replacement(proposal) && !questions.some(q => q.itemIds.includes(target.itemId) && !q.questionId.startsWith('dispute-'))) {
      const question = session.outputLanguage === 'hi'
        ? `किसे मानें — “${target.description}” या “${row.description}”?`
        : session.outputLanguage === 'hi-Latn'
          ? `Kise maanein — “${target.description}” ya “${row.description}”?`
          : `Which should apply — “${target.description}” or “${row.description}”?`;
      questions.push(questionFor(target.itemId, question, row.impact, session.outputLanguage, 'dispute-' + itemId));
    }
  }
  if (!proposals.length && (payload.proposals.length || payload.analysisStatus === 'partial')) return invalid;
  const partial = proposals.length !== payload.proposals.length || payload.analysisStatus === 'partial';
  const notice = partial ? 'Some proposals could not be verified. Check the full reply before continuing.'
    : proposals.length ? null : 'No changes were identified. Existing decisions remain open.';
  return {
    ...session, messages: [...session.messages, message], messageId: message.messageId, selection: null,
    reply: { ...emptyReply, notice }, questions, proposals: [...session.proposals, ...proposals],
    analysis: { ...session.analysis, items: [...session.analysis.items, ...candidates] },
  };
}

function questionFor(id: string, text: string, impact: string, outputLanguage: OutputLanguage, questionId = 'reply-' + id): Question {
  return { questionId, outputLanguage, text, itemIds: [id], impactArea: 'scope', impactReason: impact, order: 1 };
}

const counts = [
  'zero one two three four five six seven eight nine ten',
  'shunya ek do teen chaar paanch chhe saat aath nau das',
  'शून्य एक दो तीन चार पाँच छह सात आठ नौ दस',
].map(words => words.split(' '));

function pageCount(text: string) {
  // Parse a temporary numeric view only. Source text and offsets remain untouched.
  const token = text.toLowerCase().match(/(?:^|[^\p{L}\p{M}\p{N}])([\p{L}\p{M}\p{N}]+)[ -]+(?:pages?|पेज|पृष्ठ)(?![\p{L}\p{M}])/u)?.[1];
  if (!token) return null;
  const digits = token.replace(/[०-९]/g, d => String(d.charCodeAt(0) - 0x966));
  if (/^\d+$/.test(digits)) return Number(digits);
  if (['paanch', 'panch', 'पांच'].includes(token)) return 5;
  return counts.map(words => words.indexOf(token)).find(n => n > 0);
}

export function replacementGap(proposal: Proposal, target: Item, candidate: Item) {
  const before = pageCount(target.description) ?? pageCount(target.evidence[0]?.quote ?? '');
  const after = pageCount(candidate.description) ?? pageCount(candidate.evidence[0]?.quote ?? '');
  if (!before || !after || before === after) return null;
  const [description, impact, question] = proposal.outputLanguage === 'hi'
    ? [`संशोधित वेबसाइट के ${after} पेज के नाम`, 'पेज की नई सूची की पुष्टि करें।', `वेबसाइट में अब कौन से ${after} पेज चाहिए?`]
    : proposal.outputLanguage === 'hi-Latn'
      ? [`Nayi website ke ${after} page ke naam`, 'Pannon ki nayi list pakki karein.', `Website mein ab kaun se ${after} page chahiye?`]
      : [`Page names for the revised ${after}-page scope`, 'Confirm the updated list of deliverables.', `Which pages should the revised ${after}-page site include?`];
  const item: Item = { itemId: candidate.itemId + '-gap', category: 'deliverable', status: 'Missing', origin: 'Source',
    reviewState: 'Needs review', description, evidence: [], conflictsWith: [], impact };
  return { item, question: questionFor(item.itemId, question, impact, proposal.outputLanguage) };
}

function decide(session: Session, action: Extract<ReplyAction, { type: 'decide' }>): Session {
  const { itemId, decision } = action;
  const p = session.proposals.find(entry => entry.itemId === itemId);
  if (!session.analysis || !p || (p.disposition !== 'pending'
    && !(decision === 'keep' && p.disposition === 'rejected' && replacement(p)))) return session;
  const target = activeItems(session).find(i => i.itemId === p.targetItemId);
  if (p.targetItemId && (!target || session.dismissed.has(p.targetItemId))) return session;
  if (decision !== 'reject') {
    if (decision === 'accept' && (session.demoted.has(itemId) || session.editedBySourceId.has(itemId))) return session;
    if (!session.inspected.has(itemId) || ['partial','unanswered','unrelated'].includes(p.relation)) return session;
    if (decision === 'keep' && !replacement(p)) return session;
    if (replacement(p) && target?.evidence.length && !session.inspected.has(target.itemId)) return session;
  }
  const disposition = decision === 'accept' ? 'accepted' : decision === 'keep' ? 'kept' : 'rejected';
  const proposals = session.proposals.map((entry): Proposal => {
    if (entry === p) return { ...entry, disposition };
    if (target && entry.targetItemId === target.itemId && decision === 'accept'
      && ['pending','rejected'].includes(entry.disposition)) return { ...entry, disposition: 'stale' };
    return entry;
  });
  if (decision !== 'accept') return { ...session, proposals };
  const accepted = new Set(session.accepted).add(itemId);
  const next = { ...session, proposals, accepted };
  if (!target || !replacement(p)) return next;
  const candidate = session.analysis.items.find(i => i.itemId === itemId)!;
  const gap = replacementGap(p, target, candidate);
  if (!gap || session.analysis.items.some(i => i.itemId === gap.item.itemId)) return next;
  return { ...next, analysis: { ...session.analysis, items: [...session.analysis.items, gap.item] },
    questions: [...session.questions, gap.question] };
}

export function reviewReply(session: Session, action: ReplyAction): Session {
  switch (action.type) {
    case 'replyText':
      return session.reply.operationId ? session : { ...session, reply: { ...emptyReply, text: action.text } };
    case 'replyStart':
      if (!session.analysis || session.reply.operationId || replyProblem(session)) return session;
      return { ...session, reply: { ...session.reply, operationId: action.operationId, error: null } };
    case 'replyError':
    case 'replyResult':
      if (!session.reply.operationId || action.operationId !== session.reply.operationId) return session;
      if (action.type === 'replyError') return { ...session, reply: { ...session.reply, operationId: null, error: action.error } };
      return receive(session, action.payload);
    case 'decide':
      return decide(session, action);
  }
}
