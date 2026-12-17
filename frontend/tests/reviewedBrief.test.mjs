import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readAnalysis } from '../src/analysis.ts';
import { reviewedBrief } from '../src/reviewedBrief.ts';
import { copyDraft, copyQuestions, initialState, reducer } from '../src/workspace.ts';

const fixture = JSON.parse(readFileSync(new URL('../../shared/analysis.fixture.json', import.meta.url), 'utf8'));
const send = (state, ...actions) => actions.reduce(reducer, state);
const start = (payload = fixture) => send(initialState,
  { type: 'start', requestId: 'initial-review', retry: false },
  { type: 'success', requestId: 'initial-review', analysis: readAnalysis(payload, payload.sourceText) });
const inspect = itemId => ({ type: 'inspect', itemId, index: 0 });
const accept = (state, itemId) => send(state, inspect(itemId), { type: 'accept', itemId });
const edit = (state, target, text) => send(state,
  { type: 'editorOpen', editor: { target, text, category: 'deliverable' } }, { type: 'editorSave' });
const rows = (state, title) => reviewedBrief(state.session).sections.find(section => section.title === title)?.rows ?? [];

function reply(state, quote, description, targetItemId, relation) {
  state = send(state, { type: 'replyText', text: `${quote} Private reply history.` },
    { type: 'replyStart', operationId: 'reply-review' });
  return send(state, { type: 'replyResult', operationId: 'reply-review', payload: {
    operationId: 'reply-review', baseRevision: state.session.revision, replyMessageId: 'm1', analysisStatus: 'complete',
    proposals: [{ targetItemId, relation, description, category: 'deliverable', impact: 'Confirm the scope.',
      evidence: { messageId: 'm1', quote, occurrence: 0, span: { start: 0, end: Array.from(quote).length } } }],
  } });
}

test('reviewed brief keeps verbatim multilingual evidence only for individually accepted claims', () => {
  const quote = '📌 क्षेत्र की सामग्री\r\n“२२ दिसंबर”';
  const sourceText = `${quote}\nPrivate request history.`;
  let state = start({ ...fixture, schemaVersion: 2, sourceText, questions: [], items: [{
    ...fixture.items[0], description: 'Content\r\nfor the area',
    evidence: [{ messageId: 'm0', quote, occurrence: 0, span: { start: 0, end: Array.from(quote).length } }],
  }] });
  assert.equal(rows(state, 'Pending source review')[0].text, 'Content for the area');
  assert.equal(rows(state, 'Pending source review')[0].quotes, undefined);
  state = accept(state, 'i1');
  assert.deepEqual(rows(state, 'Accepted scope'), [{
    id: 'i1', text: 'Content for the area', label: 'Source — accepted from request', quotes: [{ label: 'Request', text: quote }],
  }]);
  assert.match(copyDraft(state.session), /क्षेत्र की सामग्री\\r\\n“२२ दिसंबर”/u);
  assert.doesNotMatch(JSON.stringify(reviewedBrief(state.session)), /Private request history|initial-review/);

  const corrupted = { ...state, session: { ...state.session, messages: [{ ...state.session.messages[0], text: 'Different request.' }] } };
  assert.doesNotMatch(JSON.stringify(reviewedBrief(corrupted.session)), /Content for the area|क्षेत्र/);
  assert.doesNotMatch(copyDraft(corrupted.session), /Content for the area|क्षेत्र/);
  state = edit(state, { type: 'source', id: 'i1' }, 'New\u2028wording');
  assert.deepEqual(rows(state, 'User wording'), [{ id: 'i1', text: 'New wording', label: 'User edited — client confirmation needed' }]);
  assert.doesNotMatch(JSON.stringify(reviewedBrief(state.session)), /क्षेत्र/);
});

test('unresolved alternatives stay visible in copy and PDF without their question or source excerpts', () => {
  let state = reply(accept(start(), 'i1'), '५ पेज चाहिए।', 'Five-page website', 'i1', 'conflict');
  state = send(state, { type: 'questionRemove', id: 'dispute-m1-i1' },
    { type: 'decide', itemId: 'm1-i1', decision: 'reject' });
  const decisions = rows(state, 'Open decisions');
  assert.deepEqual(decisions.filter(row => row.id === 'i1' || row.id === 'm1-i1'), [
    { id: 'i1', text: 'Build a three-page website', label: 'To be confirmed · Conflict · earlier wording' },
    { id: 'm1-i1', text: 'Five-page website', label: 'To be confirmed · Conflict · proposed from reply 1' },
  ]);
  assert.match(copyDraft(state.session), /Five-page website — To be confirmed · Conflict/);
  assert.doesNotMatch(JSON.stringify(reviewedBrief(state.session)), /५ पेज|Private reply history/);
  assert.doesNotMatch(copyQuestions(state.session), /Five-page website/);
  assert.equal(rows(state, 'Accepted scope')[0].quotes, undefined);

  state = send(state, inspect('m1-i1'), { type: 'decide', itemId: 'm1-i1', decision: 'keep' });
  assert.equal(rows(state, 'Accepted scope')[0].id, 'i1');
  assert.doesNotMatch(JSON.stringify(reviewedBrief(state.session)), /Five-page website/);
});

test('accepted reply labels, open gaps, user additions and active questions follow the current review', () => {
  let state = reply(start(), 'तीसरा पेज About।', 'Include an About page', 'i7', 'answer');
  state = send(state, inspect('m1-i1'), { type: 'decide', itemId: 'm1-i1', decision: 'accept' },
    { type: 'dismiss', itemId: 'i5' },
    { type: 'questionText', id: 'q3', text: 'Which\nlaunch date?' });
  state = edit(state, null, 'Optional support');
  assert.equal(rows(state, 'Accepted scope')[0].label, 'Source — accepted from reply 1');
  assert.deepEqual(rows(state, 'Accepted scope')[0].quotes, [{ label: 'Reply 1', text: 'तीसरा पेज About।' }]);
  assert.match(rows(state, 'Deliverables checklist').find(row => row.id === 'm1-i1').text, /accepted from reply 1/);
  assert.deepEqual(rows(state, 'Client questions'), [{ id: 'q3', text: 'Which launch date?' }]);
  assert.ok(rows(state, 'Open decisions').every(row => row.quotes === undefined));
  assert.match(rows(state, 'Exclusions')[0].text, /duplicate, not answered by client: 1/);
  assert.match(rows(state, 'User wording')[0].label, /User added/);

  state = send(state, inspect('m1-i1'), { type: 'demote', itemId: 'm1-i1' });
  assert.equal(rows(state, 'Open decisions').find(row => row.id === 'i7').label, 'To be confirmed · Missing detail');
  assert.doesNotMatch(JSON.stringify(reviewedBrief(state.session)), /तीसरा पेज|Include an About page/);
});

test('a manual draft exports the manual notice and reviewer wording without the pasted request', () => {
  let state = send(initialState, { type: 'input', input: 'Private manual request.' },
    { type: 'start', requestId: 'initial-review', retry: false },
    { type: 'failure', requestId: 'initial-review', error: { message: 'Unavailable', retryable: true }, retryAt: 0 },
    { type: 'manual' });
  state = edit(state, null, '<img onerror=example>');
  assert.match(rows(state, 'Review status')[0].text, /Manual draft — no AI analysis performed/);
  assert.equal(rows(state, 'User wording')[0].text, '<img onerror=example>');
  assert.doesNotMatch(JSON.stringify(reviewedBrief(state.session)), /Private manual request/);
});
