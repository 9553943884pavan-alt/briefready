import { category, evidenceShape, MAX_REQUEST_POINTS, nonblank, object, validEvidence } from './analysis.ts';
import type { Analysis, Evidence, Item, OutputLanguage, Question, SourceMessage } from './analysis.ts';
import { emptyReply, relations, replacement, replacementGap } from './replies.ts';
import type { Proposal } from './replies.ts';
import type { Session } from './workspace.ts';

const MAX_BYTES = 256 * 1024;
const invalidMessage = 'This saved review is invalid or incompatible and could not be opened.';
const messageFields = ['messageId', 'kind', 'ordinal', 'text'] as const;
const evidenceFields = ['messageId', 'quote', 'occurrence', 'span'] as const;
const spanFields = ['start', 'end'] as const;
const itemFields = ['itemId', 'description', 'category', 'status', 'origin', 'reviewState', 'evidence', 'conflictsWith', 'impact'] as const;
const questionFields = ['questionId', 'text', 'itemIds', 'impactArea', 'impactReason', 'order'] as const;
const proposalFields = ['itemId', 'outputLanguage', 'targetItemId', 'relation', 'disposition'] as const;
const analysisFields = ['analysisStatus', 'providerUsed', 'modelUsed', 'items', 'questions', 'validationWarnings'] as const;
const addedFields = ['id', 'category', 'text'] as const;
const snapshotFields = [
  'schemaVersion', 'sessionId', 'revision', 'outputLanguage', 'messages', 'analysis', 'questions', 'proposals',
  'inspected', 'accepted', 'demoted', 'dismissed', 'editedBySourceId', 'added',
];

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error(invalidMessage);
}

function fields(value: unknown, required: readonly string[], optional: readonly string[] = []): value is Record<string, unknown> {
  return object(value) && !Array.isArray(value) && required.every(key => Object.hasOwn(value, key))
    && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}

function pick<T extends object, K extends keyof T>(value: T, keys: readonly K[]) {
  return Object.fromEntries(keys.map(key => [key, value[key]])) as Pick<T, K>;
}

const language = (value: unknown): value is OutputLanguage => value === 'en' || value === 'hi' || value === 'hi-Latn';
const natural = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const unique = <T>(values: readonly T[]) => new Set(values).size === values.length;
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(nonblank);
const ids = (value: unknown): value is string[] => strings(value) && unique(value);
const sameIds = (first: string[], second: string[]) => first.length === second.length && first.every((id, i) => id === second[i]);
const originalId = (id: string) => /^i[1-9][0-9]*$/.test(id);
const generatedId = (id: string) => /^m([1-8])-i(?:[1-9]|1[0-2])(-gap)?$/.exec(id);
const unanswerable = (relation: Proposal['relation']) => relation === 'partial' || relation === 'unanswered' || relation === 'unrelated';

function fits(json: string) {
  return json.length <= MAX_BYTES && new TextEncoder().encode(json).length <= MAX_BYTES;
}

function saveQuestion(question: Question) {
  return { ...pick(question, questionFields), outputLanguage: question.outputLanguage };
}

export function serializeSession(session: Session): string {
  const { schemaVersion, sessionId, revision, outputLanguage, analysis } = session;
  const json = JSON.stringify({
    schemaVersion, sessionId, revision, outputLanguage,
    messages: session.messages.map(message => pick(message, messageFields)),
    analysis: analysis && {
      ...pick(analysis, analysisFields),
      items: analysis.items.map(item => ({
        ...pick(item, itemFields),
        evidence: item.evidence.map(e => ({ ...pick(e, evidenceFields), span: pick(e.span, spanFields) })),
      })),
      questions: analysis.questions.map(saveQuestion),
    },
    questions: session.questions.map(saveQuestion),
    proposals: session.proposals.map(proposal => pick(proposal, proposalFields)),
    inspected: [...session.inspected], accepted: [...session.accepted], demoted: [...session.demoted],
    dismissed: [...session.dismissed], editedBySourceId: [...session.editedBySourceId],
    added: session.added.map(row => pick(row, addedFields)),
  });
  if (!fits(json)) throw new Error('This review exceeds the 256 KiB limit for a saved brief.');
  restoreSession(json);
  return json;
}

function readMessages(raw: unknown): Session['messages'] {
  check(Array.isArray(raw) && raw.length > 0 && raw.length <= 9);
  const messages = raw.map((entry: unknown, ordinal): SourceMessage => {
    const kind = ordinal === 0 ? 'request' : 'reply';
    const messageId = 'm' + ordinal;
    check(fields(entry, messageFields) && entry.messageId === messageId && entry.kind === kind
      && entry.ordinal === ordinal && nonblank(entry.text)
      && Array.from(entry.text).length <= (ordinal === 0 ? MAX_REQUEST_POINTS : 2000));
    return Object.freeze({ messageId, kind, ordinal, text: entry.text });
  });
  const [first, ...replies] = messages;
  check(unique(replies.map(m => m.text.trim())));
  return [first, ...replies];
}

function validItem(value: unknown, messages: ReadonlyMap<string, SourceMessage>): value is Item {
  if (!fields(value, itemFields) || !nonblank(value.itemId) || !nonblank(value.description) || !category(value.category)
    || (value.status !== 'Confirmed' && value.status !== 'Unclear' && value.status !== 'Missing')
    || value.origin !== 'Source' || (value.reviewState !== 'Needs review' && value.reviewState !== 'Evidence error')
    || (value.impact !== null && typeof value.impact !== 'string') || !ids(value.conflictsWith) || !Array.isArray(value.evidence)
    || (value.status === 'Confirmed' && value.conflictsWith.length > 0)) return false;
  if (value.reviewState === 'Evidence error') return value.status !== 'Confirmed' && value.evidence.length === 0;
  if (value.status === 'Missing' && value.evidence.length > 0) return false;
  if (value.status !== 'Missing' && value.evidence.length === 0 && value.conflictsWith.length === 0) return false;
  return value.evidence.every((e: unknown): e is Evidence => {
    if (!fields(e, evidenceFields) || !fields(e.span, spanFields) || !evidenceShape(e)) return false;
    const message = messages.get(e.messageId);
    return !!message && validEvidence(message, e);
  });
}

function validQuestion(value: unknown): value is Question {
  return fields(value, questionFields, ['outputLanguage']) && nonblank(value.questionId) && typeof value.text === 'string'
    && ids(value.itemIds) && value.itemIds.length > 0 && nonblank(value.impactArea) && nonblank(value.impactReason)
    && natural(value.order) && value.order > 0 && (value.outputLanguage === undefined || language(value.outputLanguage));
}

function validProposal(value: unknown): value is Proposal {
  return fields(value, proposalFields) && nonblank(value.itemId) && language(value.outputLanguage)
    && (value.targetItemId === null || nonblank(value.targetItemId)) && relations.some(relation => relation === value.relation)
    && (value.disposition === 'pending' || value.disposition === 'accepted' || value.disposition === 'rejected'
      || value.disposition === 'stale' || value.disposition === 'kept');
}

function readAnalysis(raw: unknown, messages: Session['messages']): Analysis | null {
  if (raw === null) return null;
  const sourceById = new Map(messages.map(message => [message.messageId, message]));
  check(fields(raw, analysisFields) && (raw.analysisStatus === 'complete' || raw.analysisStatus === 'partial')
    && nonblank(raw.providerUsed) && nonblank(raw.modelUsed) && strings(raw.validationWarnings)
    && Array.isArray(raw.items) && raw.items.every(item => validItem(item, sourceById))
    && Array.isArray(raw.questions) && raw.questions.length <= 5 && raw.questions.every(validQuestion));
  return {
    analysisStatus: raw.analysisStatus, providerUsed: raw.providerUsed, modelUsed: raw.modelUsed, sourceText: messages[0].text,
    items: raw.items, questions: raw.questions, validationWarnings: raw.validationWarnings,
  };
}

function validateHistory(session: Session, items: ReadonlyMap<string, Item>) {
  const { messages, proposals, accepted, dismissed, inspected, demoted, editedBySourceId, analysis } = session;
  const byProposal = new Map(proposals.map(p => [p.itemId, p]));
  const resolved = new Set<string>();
  const generatedQuestions = new Map<string, Question>();
  const compared = new Set<string>();
  let lastReply = 0;
  let lastLanguage: OutputLanguage | undefined;
  let index = 0;
  for (const p of proposals) {
    const generated = generatedId(p.itemId);
    const item = items.get(p.itemId);
    check(generated && !generated[2] && item && item.reviewState === 'Needs review' && item.conflictsWith.length === 0
      && item.evidence.length === 1 && nonblank(item.impact) && item.status === (unanswerable(p.relation) ? 'Unclear' : 'Confirmed'));
    const ordinal = Number(generated[1]);
    const messageId = 'm' + ordinal;
    check(ordinal >= lastReply && ordinal < messages.length);
    if (ordinal > lastReply) {
      lastReply = ordinal;
      lastLanguage = p.outputLanguage;
      index = 0;
      compared.clear();
    }
    index += 1;
    const comparison = JSON.stringify([p.targetItemId, item.description]);
    check(p.outputLanguage === lastLanguage && !compared.has(comparison) && index <= 12
      && item.itemId === messageId + '-i' + index && item.evidence[0].messageId === messageId);
    compared.add(comparison);

    const target = p.targetItemId === null ? undefined : items.get(p.targetItemId);
    const targetOrdinal = target && (originalId(target.itemId) ? 0 : Number(generatedId(target.itemId)?.[1]));
    check(p.relation === 'new' || p.relation === 'unrelated' ? p.targetItemId === null
      : target && targetOrdinal !== undefined && targetOrdinal < ordinal && target.reviewState !== 'Evidence error'
        && (!byProposal.has(target.itemId) || target.status === 'Confirmed'));
    check(p.disposition !== 'accepted' || (!unanswerable(p.relation) && (!target || accepted.has(p.itemId))));
    check(p.disposition !== 'kept' || replacement(p));
    check(p.disposition !== 'stale' || target);
    check(!accepted.has(p.itemId) || p.disposition === 'accepted');
    if (!target) continue;
    if (p.disposition === 'accepted') {
      check(!resolved.has(target.itemId) && !dismissed.has(target.itemId));
      resolved.add(target.itemId);
    }
    if (replacement(p)) {
      const disputeId = 'dispute-' + p.itemId;
      generatedQuestions.set(disputeId, { questionId: disputeId, text: '', itemIds: [target.itemId],
        impactArea: 'scope', impactReason: item.impact, order: 1, outputLanguage: p.outputLanguage });
      const gap = replacementGap(p, target, item);
      const savedGap = gap && items.get(gap.item.itemId);
      check(p.disposition !== 'accepted' || !gap || savedGap);
      if (gap && savedGap) {
        check(savedGap.status === 'Missing' && savedGap.reviewState === 'Needs review' && savedGap.conflictsWith.length === 0
          && savedGap.category === gap.item.category && savedGap.description === gap.item.description && savedGap.impact === gap.item.impact);
        generatedQuestions.set(gap.question.questionId, gap.question);
      }
    }
  }
  check(!proposals.some(p => p.targetItemId && resolved.has(p.targetItemId)
    && (p.disposition === 'pending' || p.disposition === 'rejected')));
  let candidateIndex = 0;
  const seen = new Set<string>();
  for (const item of items.values()) {
    if (!originalId(item.itemId)) {
      if (byProposal.has(item.itemId)) {
        check(item.itemId === proposals[candidateIndex]?.itemId);
        candidateIndex += 1;
      } else {
        check(generatedQuestions.has('reply-' + item.itemId) && seen.has(item.itemId.slice(0, -4)));
      }
    } else {
      check(candidateIndex === 0 && item.evidence.every(e => e.messageId === 'm0') && item.conflictsWith.every(id =>
        id !== item.itemId && originalId(id) && items.get(id)?.conflictsWith.includes(item.itemId)));
    }
    seen.add(item.itemId);
  }

  const originalQuestions = new Map(analysis?.questions.map(q => [q.questionId, q]));
  check(originalQuestions.size === (analysis?.questions.length ?? 0));
  for (const q of originalQuestions.values()) {
    check(nonblank(q.text) && !q.questionId.startsWith('dispute-') && !q.questionId.startsWith('reply-')
      && q.itemIds.every(id => originalId(id) && items.has(id) && items.get(id)?.status !== 'Confirmed'
        && items.get(id)?.reviewState !== 'Evidence error'));
  }
  for (const q of session.questions) {
    const generated = generatedQuestions.get(q.questionId);
    const source = generated ?? originalQuestions.get(q.questionId);
    check(source && language(q.outputLanguage) && (!generated || generated.outputLanguage === q.outputLanguage)
      && sameIds(source.itemIds, q.itemIds) && source.order === q.order && source.impactArea === q.impactArea
      && source.impactReason === q.impactReason);
  }

  for (const id of inspected) check(items.get(id)?.evidence.length);
  for (const id of demoted) check(items.get(id)?.status === 'Confirmed');
  for (const id of accepted) {
    check(items.get(id)?.status === 'Confirmed' && inspected.has(id) && !demoted.has(id)
      && !dismissed.has(id) && !editedBySourceId.has(id));
  }
  for (const id of dismissed) {
    const proposal = byProposal.get(id);
    check(items.has(id) && items.get(id)?.reviewState !== 'Evidence error'
      && (items.get(id)?.status !== 'Confirmed' || demoted.has(id))
      && (!proposal || (proposal.targetItemId === null && proposal.disposition === 'accepted')));
  }
  for (const [id, text] of editedBySourceId) check(items.has(id) && items.get(id)?.description !== text);
  const originalReviews = [...accepted, ...demoted].filter(originalId).length;
  const decided = proposals.filter(p => !['pending', 'stale'].includes(p.disposition)).length;
  check(session.revision >= messages.length - 1 + originalReviews + decided + session.added.length + dismissed.size);
}

export function restoreSession(snapshotJson: string): Session {
  check(typeof snapshotJson === 'string' && fits(snapshotJson));
  let raw: unknown;
  try {
    raw = JSON.parse(snapshotJson);
  } catch {
    throw new Error(invalidMessage);
  }
  check(fields(raw, snapshotFields) && raw.schemaVersion === 2 && nonblank(raw.sessionId)
    && natural(raw.revision) && raw.revision < Number.MAX_SAFE_INTEGER && language(raw.outputLanguage));
  const messages = readMessages(raw.messages);
  const analysis = readAnalysis(raw.analysis, messages);
  const items = new Map(analysis?.items.map(item => [item.itemId, item]));
  check(items.size === (analysis?.items.length ?? 0));
  check(Array.isArray(raw.proposals) && raw.proposals.length <= 12 * (messages.length - 1)
    && raw.proposals.every(validProposal) && unique(raw.proposals.map(p => p.itemId)));
  check(Array.isArray(raw.questions) && raw.questions.every(validQuestion) && unique(raw.questions.map(q => q.questionId)));
  check(analysis || (messages.length === 1 && raw.questions.length === 0));
  check(ids(raw.inspected) && ids(raw.accepted) && ids(raw.demoted) && ids(raw.dismissed));
  check(Array.isArray(raw.editedBySourceId) && raw.editedBySourceId.every((pair): pair is [string, string] =>
    Array.isArray(pair) && pair.length === 2 && nonblank(pair[0]) && nonblank(pair[1]) && pair[1].trim() === pair[1]));
  const edits = new Map(raw.editedBySourceId);
  check(edits.size === raw.editedBySourceId.length);
  check(Array.isArray(raw.added) && raw.added.every((row: unknown, i): row is Session['added'][number] =>
    fields(row, addedFields) && row.id === 'added-' + (i + 1) && category(row.category)
    && nonblank(row.text) && row.text.trim() === row.text));
  const session: Session = {
    schemaVersion: 2, sessionId: raw.sessionId, revision: raw.revision, outputLanguage: raw.outputLanguage, messages,
    analysis, proposals: raw.proposals, questions: raw.questions, editedBySourceId: edits, added: raw.added,
    inspected: new Set(raw.inspected), accepted: new Set(raw.accepted), demoted: new Set(raw.demoted), dismissed: new Set(raw.dismissed),
    messageId: 'm0', selection: null, reply: { ...emptyReply }, editor: null, preview: false,
  };
  validateHistory(session, items);
  return session;
}
