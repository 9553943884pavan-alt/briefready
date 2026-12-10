import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { analysisEndpoint, readAnalysis, validEvidence } from '../src/analysis.ts';
import { applyTextareaChange, replaceTextareaRange } from '../src/requestText.ts';
import { copyDraft, copyQuestions, initialState, reducer, sourceSegments } from '../src/workspace.ts';

const fixture = JSON.parse(readFileSync(new URL('../../shared/analysis.fixture.json', import.meta.url), 'utf8'));
const result = () => readAnalysis(fixture, fixture.sourceText);
const sessionState = () => reducer(initialState, { type: 'success', analysis: result() });
const inspect = (state, itemId) => reducer(state, { type: 'inspect', itemId, index: 0 });
const accept = (state, itemId) => reducer(state, { type: 'accept', itemId });
const sourceSection = (state) => copyDraft(state.session).split('Accepted source-backed scope\n')[1].split('\n\n')[0];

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
  assert.equal(state.session.sourceText, fixture.sourceText);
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
  const first = { quote: 'aa', occurrence: 0, span: { start: 5, end: 7 } };
  const second = { quote: 'aa', occurrence: 1, span: { start: 6, end: 8 } };
  assert.equal(validEvidence(sourceText, first), true);
  assert.equal(validEvidence(sourceText, second), true);
  assert.equal(validEvidence(sourceText, { ...second, occurrence: 0 }), false);

  const items = [first, second].map((evidence, index) => ({ ...fixture.items[index], evidence: [evidence] }));
  const segments = sourceSegments(sourceText, items);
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
  const state = accept(inspect(reducer(initialState, { type: 'success', analysis }), 'i1'), 'i1');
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
  const state = reducer(initialState, { type: 'success', analysis });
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
  state = reducer(state, { type: 'failure', error: { message: 'Unavailable', retryable: true }, retryAt: 0 });
  state = reducer(state, { type: 'manual' });
  assert.equal(state.session.sourceText, fixture.sourceText);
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
  let state = reducer(initialState, { type: 'success', analysis });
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
