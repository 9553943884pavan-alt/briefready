export const MAX_REQUEST_POINTS = 8_000;

export const CATEGORIES = {
  deliverable: 'Deliverable',
  feature: 'Feature',
  constraint: 'Constraint',
  date: 'Schedule',
  responsibility: 'Responsibility',
  acceptance: 'Acceptance',
  other: 'Other scope',
};

export type Category = keyof typeof CATEGORIES;
export type OutputLanguage = 'en' | 'hi' | 'hi-Latn';
export type SourceMessage = Readonly<{ messageId: string; kind: 'request' | 'reply'; ordinal: number; text: string }>;
export const originalMessage = (text: string): SourceMessage =>
  Object.freeze({ messageId: 'm0', kind: 'request', ordinal: 0, text });
export type Evidence = { messageId: string; quote: string; occurrence: number; span: { start: number; end: number } };
export type Item = {
  itemId: string;
  description: string;
  category: Category;
  status: 'Confirmed' | 'Unclear' | 'Missing';
  origin: 'Source';
  reviewState: 'Needs review' | 'Evidence error';
  evidence: Evidence[];
  conflictsWith: string[];
  impact: string | null;
};
export type Question = {
  outputLanguage?: OutputLanguage;
  questionId: string;
  text: string;
  itemIds: string[];
  impactArea: string;
  impactReason: string;
  order: number;
};
export type Analysis = {
  analysisStatus: 'complete' | 'partial';
  providerUsed: string;
  modelUsed: string;
  sourceText: string;
  items: Item[];
  questions: Question[];
  validationWarnings: string[];
};
export type AnalysisError = { message: string; retryable: boolean; retryAfterSeconds?: number };

type JsonObject = Record<string, unknown>;
export const object = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null;
export const nonblank = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const natural = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const stringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every(nonblank);
export const category = (value: unknown): value is Category => typeof value === 'string' && Object.hasOwn(CATEGORIES, value);

export function evidenceShape(value: unknown): value is Evidence {
  return object(value) && nonblank(value.messageId) && nonblank(value.quote) && natural(value.occurrence) && object(value.span)
    && natural(value.span.start) && natural(value.span.end);
}

const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('hi', { granularity: 'grapheme' }) : null;

export function validEvidence(message: SourceMessage, evidence: Evidence): boolean {
  if (evidence.messageId !== message.messageId) return false;
  const sourceText = message.text;
  const { quote, occurrence, span: { start, end } } = evidence;
  const points = Array.from(sourceText);
  if (start >= end || end > points.length || points.slice(start, end).join('') !== quote) return false;

  // Compare the occurrence's UTF-16 position with the validated code-point position.
  const target = points.slice(0, start).join('').length;
  // Segmenter indexes UTF-16. Never expand a quote to include extra client wording.
  if (/[^\x00-\x7f]/.test(sourceText)) {
    const segments = graphemes?.segment(sourceText);
    const limit = target + quote.length;
    if (segments?.containing(target)?.index !== target
      || (limit < sourceText.length && segments.containing(limit)?.index !== limit)) return false;
  }
  let position = sourceText.indexOf(quote);
  for (let ordinal = 0; position !== -1; ordinal += 1) {
    if (ordinal === occurrence) return position === target;
    if (position >= target) return false;
    position = sourceText.indexOf(quote, position + (sourceText.codePointAt(position)! > 0xffff ? 2 : 1));
  }
  return false;
}

function readItem(value: unknown, message: SourceMessage, legacy: boolean): Item | null {
  if (!object(value) || !nonblank(value.itemId) || !nonblank(value.description) || !category(value.category)
    || (value.status !== 'Confirmed' && value.status !== 'Unclear' && value.status !== 'Missing')
    || value.origin !== 'Source' || (value.reviewState !== 'Needs review' && value.reviewState !== 'Evidence error')
    || !Array.isArray(value.evidence) || !stringArray(value.conflictsWith)
    || (value.impact !== null && typeof value.impact !== 'string')) return null;

  const conflicting = value.conflictsWith.length > 0;
  const evidence = value.evidence.map((entry: unknown) => {
    if (!legacy || !object(entry)) return entry;
    if (Object.hasOwn(entry, 'messageId')) throw invalidResponse;
    return { ...entry, messageId: message.messageId };
  });
  const verified = value.reviewState !== 'Evidence error'
    && (value.status === 'Missing') === (evidence.length === 0)
    && evidence.every((e): e is Evidence => evidenceShape(e) && validEvidence(message, e));
  return {
    itemId: value.itemId, description: value.description, category: value.category, origin: value.origin,
    status: conflicting || (!verified && value.status !== 'Missing') ? 'Unclear' : value.status,
    reviewState: verified ? value.reviewState : 'Evidence error',
    evidence: verified ? evidence : [],
    conflictsWith: value.conflictsWith, impact: value.impact,
  };
}

function isQuestion(value: unknown): value is Question {
  return object(value) && nonblank(value.questionId) && nonblank(value.text) && stringArray(value.itemIds)
    && nonblank(value.impactArea) && nonblank(value.impactReason) && natural(value.order) && value.order > 0;
}

const hasRows = (value: unknown): boolean => object(value) && Array.isArray(value.rows);
const invalidResponse: AnalysisError = { message: 'The analysis service returned an unusable response. Your request is still here.', retryable: true };

export function readAnalysis(payload: unknown, sourceText: string): Analysis {
  if (!object(payload) || (payload.analysisStatus !== 'complete' && payload.analysisStatus !== 'partial')
    || payload.sourceText !== sourceText || !nonblank(payload.providerUsed) || !nonblank(payload.modelUsed)
    || !Array.isArray(payload.items) || !Array.isArray(payload.questions) || !stringArray(payload.validationWarnings)
    || !hasRows(payload.brief) || !hasRows(payload.checklist)) throw invalidResponse;

  // Only the original, unversioned single-request envelope may omit message IDs.
  const legacy = !Object.hasOwn(payload, 'schemaVersion');
  if ((!legacy && payload.schemaVersion !== 2) || Object.hasOwn(payload, 'messages')) throw invalidResponse;
  const original = originalMessage(sourceText);
  const items = new Map<string, Item>();
  let invalidRecords = false;
  for (const rawItem of payload.items) {
    const item = readItem(rawItem, original, legacy);
    if (!item || items.has(item.itemId)) {
      invalidRecords = true;
      if (item) items.set(item.itemId, { ...items.get(item.itemId)!, status: 'Unclear', reviewState: 'Evidence error', evidence: [] });
      continue;
    }
    if (item.reviewState === 'Evidence error' || item.status !== rawItem.status) invalidRecords = true;
    items.set(item.itemId, item);
  }

  for (const [id, item] of items) {
    const conflictsWith = [...new Set(item.conflictsWith)].filter((other) => other !== id && items.has(other));
    if (conflictsWith.length !== item.conflictsWith.length) invalidRecords = true;
    items.set(id, { ...item, conflictsWith });
    for (const other of conflictsWith) {
      const conflicting = items.get(other)!;
      if (conflicting.status === 'Confirmed') invalidRecords = true;
      const paired = [...new Set([...conflicting.conflictsWith, id])];
      items.set(other, { ...conflicting, status: 'Unclear', conflictsWith: paired });
    }
  }

  const questions = new Map<string, Question>();
  for (const question of payload.questions) {
    if (!isQuestion(question) || questions.has(question.questionId)) {
      invalidRecords = true;
      continue;
    }
    const itemIds = [...new Set(question.itemIds)].filter((id) => items.has(id)
      && items.get(id)?.status !== 'Confirmed' && items.get(id)?.reviewState !== 'Evidence error');
    if (itemIds.length !== question.itemIds.length || !itemIds.length) {
      invalidRecords = true;
      continue;
    }
    questions.set(question.questionId, { ...question, itemIds });
  }

  const validationWarnings = [...payload.validationWarnings];
  if (invalidRecords) validationWarnings.push('Some analysis records need extra review or could not be shown.');
  return {
    analysisStatus: invalidRecords ? 'partial' : payload.analysisStatus,
    providerUsed: payload.providerUsed, modelUsed: payload.modelUsed, sourceText,
    items: [...items.values()],
    questions: [...questions.values()].sort((a, b) => a.order - b.order).slice(0, 5),
    validationWarnings,
  };
}

export function analysisEndpoint(baseUrl: string | undefined, path = 'analyze'): string {
  return `${(baseUrl ?? '').trim().replace(/\/+$/, '')}/${path}`;
}

export async function analyzeRequest(requestText: string, outputLanguage: OutputLanguage = 'en'): Promise<Analysis> {
  return readAnalysis(await postAnalysis('analyze', { requestText, outputLanguage }), requestText);
}

export async function postAnalysis(path: 'analyze' | 'reconcile', body: object): Promise<unknown> {
  // Allow the free backend to wake before its bounded provider request starts.
  const signal = AbortSignal.timeout(95_000);
  let response: Response;
  try {
    response = await fetch(analysisEndpoint(import.meta.env?.VITE_API_BASE_URL, path), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal,
    });
  } catch {
    throw {
      message: signal.aborted ? 'The analysis timed out. Your request is still here.' : 'Could not reach the analysis service. Your request is still here.',
      retryable: true,
    } satisfies AnalysisError;
  }

  const payload: unknown = await response.json().catch(() => null);
  if (response.ok) return payload;
  if (object(payload) && object(payload.error) && nonblank(payload.error.code) && nonblank(payload.error.message)
    && typeof payload.error.retryable === 'boolean') {
    const { message, retryable, retryAfterSeconds } = payload.error;
    throw { message, retryable, retryAfterSeconds: natural(retryAfterSeconds) ? retryAfterSeconds : undefined } satisfies AnalysisError;
  }
  throw invalidResponse;
}
