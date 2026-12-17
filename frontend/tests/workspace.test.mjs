import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { analysisEndpoint, readAnalysis, validEvidence } from '../src/analysis.ts';
import { applyTextareaChange, replaceTextareaRange } from '../src/requestText.ts';
import { copyDraft, copyQuestions, initialState, reducer, sourceSegments } from '../src/workspace.ts';

const fixture = JSON.parse(readFileSync(new URL('../../shared/analysis.fixture.json', import.meta.url), 'utf8'));
const result = () => readAnalysis(fixture, fixture.sourceText);
const start = (requestId) => reducer(initialState, { type: 'start', requestId, retry: false });
const sessionState = (analysis = result()) => reducer(start('one'), { type: 'success', requestId: 'one', analysis });
const inspect = (state, itemId) => reducer(state, { type: 'inspect', itemId, index: 0 });
const accept = (state, itemId) => reducer(state, { type: 'accept', itemId });
const sourceSection = (state) => copyDraft(state.session).split('Accepted source-backed scope\n')[1].split('\n\n')[0];

function versionedFixture() {
  const payload = structuredClone(fixture);
  payload.schemaVersion = 2;
  for (const item of payload.items) for (const evidence of item.evidence) evidence.messageId = 'm0';
  return payload;
}

test('legacy and versioned results resolve to the same immutable request and reviewed handoff', () => {
  const current = sessionState(readAnalysis(versionedFixture(), fixture.sourceText));
  const legacy = sessionState();
  assert.deepEqual(legacy.session.messages, [{ messageId: 'm0', kind: 'request', ordinal: 0, text: fixture.sourceText }]);
  assert.equal(legacy.session.schemaVersion, 2);
  assert.equal(legacy.session.analysis.items[0].evidence[0].messageId, 'm0');
  assert.deepEqual(legacy.session, current.session);
  assert.throws(() => { legacy.session.messages[0].text = 'replaced'; });
  assert.equal(copyDraft(accept(inspect(legacy, 'i1'), 'i1').session), copyDraft(accept(inspect(current, 'i1'), 'i1').session));
  assert.equal(copyQuestions(legacy.session), copyQuestions(current.session));
});

test('only the legacy response can omit message IDs and a foreign quote cannot be accepted', () => {
  for (const id of [undefined, '', null, 'm1']) {
    const payload = versionedFixture();
    const evidence = payload.items[0].evidence[0];
    if (id === undefined) delete evidence.messageId;
    else evidence.messageId = id;
    const state = sessionState(readAnalysis(payload, fixture.sourceText));
    assert.equal(state.session.analysis.items[0].reviewState, 'Evidence error');
    assert.equal(state.session.analysis.items[1].reviewState, 'Needs review');
    assert.doesNotMatch(sourceSection(accept(inspect(state, 'i1'), 'i1')), /three-page/);
  }
  const mixed = structuredClone(fixture);
  mixed.items[0].evidence[0].messageId = 'm0';
  assert.throws(() => readAnalysis(mixed, fixture.sourceText));
  assert.throws(() => readAnalysis({ ...fixture, schemaVersion: 3 }, fixture.sourceText));
  assert.throws(() => readAnalysis({ ...versionedFixture(), messages: [{ messageId: 'm0' }, { messageId: 'm0' }] }, fixture.sourceText));
});

test('reset and retry ignore stale results even when the pasted text matches', () => {
  const cleared = reducer(start('one'), { type: 'newRequest' });
  const late = { type: 'success', requestId: 'one', analysis: result() };
  assert.equal(reducer(cleared, late), cleared);
  const newer = start('two');
  assert.equal(reducer(newer, late), newer);
  assert.equal(reducer(newer, { type: 'failure', requestId: 'one', error: {}, retryAt: 0 }), newer);
  const ready = reducer(newer, { ...late, requestId: 'two' });
  assert.equal(ready.session.sessionId, 'two');
  assert.equal(reducer(ready, late), ready);
});

test('suggesting an answer does not remove the open decision from the handoff', () => {
  let state = reducer(sessionState(), { type: 'editorOpen', editor: {
    target: { type: 'source', id: 'i7' }, text: 'About page', category: 'deliverable',
  } });
  state = reducer(state, { type: 'editorSave' });
  assert.match(copyDraft(state.session), /Identity of the third page — To be confirmed/);
  assert.match(copyDraft(state.session), /About page \(User edited — client confirmation needed\)/);
});

test('only individually inspected and accepted source claims enter source-backed copy', () => {
  let state = sessionState();
  const initial = sourceSection(state);
  state = accept(state, 'i1');
  assert.equal(sourceSection(state), initial);

  state = inspect(state, 'i1');
  state = accept(state, 'i2');
  assert.equal(sourceSection(state), initial);
  state = accept(state, 'i1');
  assert.equal(sourceSection(state), '- Build a three-page website');

  state = reducer(state, { type: 'demote', itemId: 'i1' });
  assert.equal(sourceSection(state), initial);
  assert.match(copyDraft(state.session), /Build a three-page website — To be confirmed/);
  assert.equal(state.session.messages[0].text, fixture.sourceText);
});

test('an edited accepted claim and an added deliverable retain separate user origin', () => {
  let state = accept(inspect(sessionState(), 'i2'), 'i2');
  state = reducer(state, { type: 'editorOpen', editor: { target: { type: 'source', id: 'i2' }, text: 'Include a landing page', category: 'deliverable' } });
  state = reducer(state, { type: 'editorSave' });
  state = reducer(state, { type: 'editorOpen', editor: { target: null, text: 'About page', category: 'deliverable' } });
  state = reducer(state, { type: 'editorSave' });

  const draft = copyDraft(state.session);
  assert.doesNotMatch(sourceSection(state), /landing|About|Home/);
  assert.doesNotMatch(draft, /Include a Home page/);
  assert.match(draft, /Include a landing page \(User edited — client confirmation needed\)/);
  assert.match(draft, /About page \(User added — client confirmation needed\)/);
  assert.match(draft, /Identity of the third page — To be confirmed/);
  assert.equal(state.session.analysis.items.find((item) => item.itemId === 'i2').description, 'Include a Home page');
});

test('reverting an edited source line still requires a fresh inspection and acceptance', () => {
  let state = accept(inspect(sessionState(), 'i2'), 'i2');
  assert.match(sourceSection(state), /Include a Home page/);
  state = reducer(state, { type: 'editorOpen', editor: { target: { type: 'source', id: 'i2' }, text: 'Include a landing page', category: 'deliverable' } });
  state = reducer(state, { type: 'editorSave' });
  state = reducer(state, { type: 'editorOpen', editor: { target: { type: 'source', id: 'i2' }, text: 'Include a Home page', category: 'deliverable' } });
  state = reducer(state, { type: 'editorSave' });
  assert.doesNotMatch(sourceSection(state), /Include a Home page/);
  state = accept(state, 'i2');
  assert.doesNotMatch(sourceSection(state), /Include a Home page/);
  state = accept(inspect(state, 'i2'), 'i2');
  assert.match(sourceSection(state), /Include a Home page/);
});

test('question removal and reordering change question copy without resolving gaps', () => {
  let state = sessionState();
  state = reducer(state, { type: 'questionRemove', id: 'q1' });
  state = reducer(state, { type: 'questionMove', id: 'q3', direction: -1 });
  state = reducer(state, { type: 'questionText', id: 'q2', text: 'What are your visual references?' });
  const copiedQuestions = copyQuestions(state.session);
  assert.doesNotMatch(copiedQuestions, /third/);
  assert.match(copiedQuestions, /1\. What exact date/);
  assert.match(copiedQuestions, /2\. What are your visual references\?/);
  assert.match(copyDraft(state.session), /Identity of the third page — To be confirmed/);
  state = reducer(state, { type: 'dismiss', itemId: 'i5' });
  assert.match(copyDraft(state.session), /Excluded by reviewer as immaterial or duplicate, not answered by client: 1/);
  assert.doesNotMatch(copyQuestions(state.session), /visual references/);
});

test('code-point spans and overlapping occurrences survive emoji, combining marks and CRLF', () => {
  const sourceText = '😀e\u0301\r\naaa';
  const message = { messageId: 'm0', kind: 'request', ordinal: 0, text: sourceText };
  const first = { messageId: 'm0', quote: 'aa', occurrence: 0, span: { start: 5, end: 7 } };
  const second = { messageId: 'm0', quote: 'aa', occurrence: 1, span: { start: 6, end: 8 } };
  assert.equal(validEvidence(message, first), true);
  assert.equal(validEvidence(message, second), true);
  assert.equal(validEvidence(message, { ...second, occurrence: 0 }), false);
  assert.equal(validEvidence(message, { ...second, occurrence: 2 }), false);
  assert.equal(validEvidence(message, { ...second, messageId: 'm1' }), false);

  const items = [first, second].map((evidence, index) => ({ ...fixture.items[index], evidence: [evidence] }));
  items[0].evidence.unshift({ ...first, messageId: 'm1' });
  const segments = sourceSegments(message, items);
  assert.equal(segments.find(({ start }) => start === 5).ranges[0].index, 1);
  assert.equal(segments.map(({ text }) => text).join(''), sourceText);
  assert.deepEqual(segments.find(({ start }) => start === 6).ranges.map(({ item }) => item.itemId), ['i1', 'i2']);
  assert.equal(replaceTextareaRange('😀e\r\nnext', 4, 8, 'two\r\nlines'), '😀e\r\ntwo\r\nlines');
  assert.equal(applyTextareaChange('😀e\r\nnext', '😀e\nnext!'), '😀e\r\nnext!');
});

test('mismatched evidence is quarantined and mismatched source rejects the response', () => {
  const payload = structuredClone(fixture);
  payload.items[0].evidence[0].span.start += 1;
  const analysis = readAnalysis(payload, fixture.sourceText);
  assert.equal(analysis.analysisStatus, 'partial');
  assert.equal(analysis.items[0].reviewState, 'Evidence error');
  assert.deepEqual(analysis.items[0].evidence, []);
  const state = accept(inspect(sessionState(analysis), 'i1'), 'i1');
  assert.match(sourceSection(state), /No source claims/);
  assert.doesNotMatch(copyDraft(state.session), /Source evidence could not be verified — To be confirmed/);
  assert.doesNotMatch(copyDraft(state.session), /Build a three-page website — To be confirmed/);
  assert.throws(() => readAnalysis(payload, `${fixture.sourceText}\n`));
});

test('invalid Missing evidence and its dependent question are quarantined', () => {
  const payload = structuredClone(fixture);
  payload.items[6].reviewState = 'Evidence error';
  payload.items[6].evidence = [];
  const analysis = readAnalysis(payload, fixture.sourceText);
  assert.equal(analysis.items[6].status, 'Missing');
  assert.equal(analysis.items[6].reviewState, 'Evidence error');
  assert.equal(analysis.questions.some((question) => question.itemIds.includes('i7')), false);
  const state = sessionState(analysis);
  assert.doesNotMatch(copyDraft(state.session), /Source evidence could not be verified — To be confirmed/);
  assert.doesNotMatch(copyQuestions(state.session), /third/);
});

test('a question with one invalid or excluded linked premise is not copied under another link', () => {
  const payload = structuredClone(fixture);
  payload.items[6].reviewState = 'Evidence error';
  payload.questions[0].itemIds = ['i7', 'i6'];
  const analysis = readAnalysis(payload, fixture.sourceText);
  assert.equal(analysis.questions.some((question) => question.questionId === 'q1'), false);

  let state = sessionState();
  state.session.questions[0].itemIds = ['i7', 'i6'];
  state = reducer(state, { type: 'dismiss', itemId: 'i7' });
  assert.doesNotMatch(copyQuestions(state.session), /Which page should be the third/);
  assert.match(copyDraft(state.session), /Delivery is requested ASAP — To be confirmed/);
});

test('manual recovery keeps the original source and explicitly labels the draft', () => {
  let state = reducer(initialState, { type: 'input', input: fixture.sourceText });
  state = reducer(state, { type: 'start', requestId: 'manual', retry: false });
  state = reducer(state, { type: 'failure', requestId: 'manual', error: { message: 'Unavailable', retryable: true }, retryAt: 0 });
  state = reducer(state, { type: 'manual' });
  assert.equal(state.session.messages[0].text, fixture.sourceText);
  assert.match(copyDraft(state.session), /Manual draft — no AI analysis performed/);
  assert.match(sourceSection(state), /No source claims/);
  assert.equal(copyQuestions(state.session), '');
});

test('pending source review is distinguished from unresolved decisions in draft and checklist', () => {
  const state = sessionState();
  const draft = copyDraft(state.session);
  assert.match(draft, /Pending source review\n- Build a three-page website — Pending source review/);
  assert.match(draft, /Identity of the third page — To be confirmed/);
});

test('an edited source record cannot be accepted until reverted and inspected again', () => {
  let state = accept(inspect(sessionState(), 'i2'), 'i2');
  state = reducer(state, { type: 'editorOpen', editor: { target: { type: 'source', id: 'i2' }, text: 'Include a landing page', category: 'deliverable' } });
  state = reducer(state, { type: 'editorSave' });
  state = accept(inspect(state, 'i2'), 'i2');
  assert.equal(state.session.accepted.has('i2'), false);
  assert.match(copyDraft(state.session), /Include a landing page \(User edited — client confirmation needed\)/);
  assert.doesNotMatch(sourceSection(state), /Home page/);
});

test('unverified Missing proposal is excluded from draft and cannot be dismissed as a gap', () => {
  const payload = structuredClone(fixture);
  payload.items[6].reviewState = 'Evidence error';
  payload.items[6].evidence = [];
  const analysis = readAnalysis(payload, fixture.sourceText);
  let state = sessionState(analysis);
  state = reducer(state, { type: 'dismiss', itemId: 'i7' });
  assert.equal(state.session.dismissed.has('i7'), false);
  assert.doesNotMatch(copyDraft(state.session), /Identity of the third page|Source evidence could not be verified/);
  state = reducer(state, { type: 'editorOpen', editor: { target: null, text: 'Confirm the third page', category: 'deliverable' } });
  state = reducer(state, { type: 'editorSave' });
  assert.match(copyDraft(state.session), /Confirm the third page \(User added — client confirmation needed\)/);
});


test('restoring a demoted claim requires fresh inspection and acceptance', () => {
  let state = accept(inspect(sessionState(), 'i1'), 'i1');
  state = reducer(state, { type: 'demote', itemId: 'i1' });
  state = reducer(state, { type: 'dismiss', itemId: 'i1' });
  state = reducer(state, { type: 'restoreDemotion', itemId: 'i1' });
  assert.equal(state.session.dismissed.has('i1'), false);
  assert.equal(state.session.inspected.has('i1'), false);
  assert.equal(state.session.selection, null);
  assert.match(copyDraft(state.session), /Build a three-page website — Pending source review/);
  state = accept(state, 'i1');
  assert.doesNotMatch(sourceSection(state), /Build a three-page website/);
  state = accept(inspect(state, 'i1'), 'i1');
  assert.match(sourceSection(state), /Build a three-page website/);
});


test('demoting an edited claim keeps its replacement labeled and avoids a duplicate commitment', () => {
  let state = accept(inspect(sessionState(), 'i2'), 'i2');
  state = reducer(state, { type: 'editorOpen', editor: { target: { type: 'source', id: 'i2' }, text: 'Include a landing page', category: 'deliverable' } });
  state = reducer(state, { type: 'editorSave' });
  state = reducer(inspect(state, 'i2'), { type: 'demote', itemId: 'i2' });
  assert.equal(state.session.demoted.has('i2'), true);
  assert.match(copyDraft(state.session), /Include a landing page \(User edited — client confirmation needed\)/);
  assert.doesNotMatch(copyDraft(state.session), /Include a Home page/);
});

 test('analysis endpoint supports local proxy and configured backend origins', () => {
  assert.equal(analysisEndpoint(undefined), '/analyze');
  assert.equal(analysisEndpoint('  https://api.example.com/  '), 'https://api.example.com/analyze');
});
