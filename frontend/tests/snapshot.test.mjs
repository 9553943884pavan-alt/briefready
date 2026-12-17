import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { readAnalysis } from '../src/analysis.ts';
import { restoreSession, serializeSession } from '../src/snapshot.ts';
import { copyDraft, copyQuestions, initialState, reducer } from '../src/workspace.ts';

const fixture = JSON.parse(readFileSync(new URL('../../shared/analysis.fixture.json', import.meta.url), 'utf8'));
const send = (state, ...actions) => actions.reduce(reducer, state);
const inspect = itemId => ({ type: 'inspect', itemId, index: 0 });
const decide = (itemId, decision = 'accept') => ({ type: 'decide', itemId, decision });
const edit = (target, text) => [{ type: 'editorOpen', editor: { target, text, category: 'deliverable' } }, { type: 'editorSave' }];
const start = (payload = fixture) => send(initialState, { type: 'start', requestId: 'session', retry: false },
  { type: 'success', requestId: 'session', analysis: readAnalysis(payload, payload.sourceText) });

function reply(state, text, targetItemId, relation, description, quote = text, occurrence = 0) {
  const messageId = 'm' + state.session.messages.length;
  const operationId = 'request-' + messageId;
  let offset = text.indexOf(quote);
  for (let n = 0; n < occurrence; n++) offset = text.indexOf(quote, offset + 1);
  const start = Array.from(text.slice(0, offset)).length;
  return send(state, { type: 'replyText', text }, { type: 'replyStart', operationId }, {
    type: 'replyResult', operationId, payload: {
      operationId, baseRevision: state.session.revision, replyMessageId: messageId, analysisStatus: 'complete',
      proposals: [{ targetItemId, relation, description, category: 'deliverable', impact: 'Review the updated scope.',
        evidence: { messageId, quote, occurrence, span: { start, end: start + Array.from(quote).length } } }],
    },
  });
}

function reviewed() {
  let state = send(start(), inspect('i1'), { type: 'accept', itemId: 'i1' }, inspect('i2'), { type: 'demote', itemId: 'i2' },
    { type: 'dismiss', itemId: 'i6' }, ...edit({ type: 'source', id: 'i5' }, 'A warmer design.'),
    ...edit(null, 'अपनी टिप्पणी'), { type: 'questionText', id: 'q1', text: 'Which exact pages?' },
    { type: 'questionMove', id: 'q1', direction: 1 }, { type: 'questionRemove', id: 'q3' });
  state = send(state, { type: 'outputLanguage', language: 'hi' });
  state = reply(state, '📌\r\nपाँच पेज, पाँच पेज।', 'i1', 'correction', 'पाँच पेज', 'पाँच पेज', 1);
  state = send(state, inspect('m1-i1'), decide('m1-i1'));
  state = send(state, { type: 'outputLanguage', language: 'hi-Latn' });
  state = reply(state, 'Chhe page banayein.', 'm1-i1', 'conflict', 'Chhe page');
  return send(state, decide('m2-i1', 'reject'), { type: 'replyText', text: 'Unsubmitted reply' },
    { type: 'preview', show: true }, { type: 'editorOpen', editor: { target: null, text: 'Uncommitted', category: 'other' } });
}

test('round-trips replacement and dispute history, multilingual evidence, questions and review sets', () => {
  const { session } = reviewed();
  const json = serializeSession(session);
  const restored = restoreSession(json);
  assert.deepEqual(restored, { ...session, messageId: 'm0', selection: null, editor: null, preview: false,
    reply: { text: '', operationId: null, error: null, notice: null } });
  assert.equal(serializeSession(restored), json);
  assert.equal(copyDraft(restored), copyDraft(session));
  assert.equal(copyQuestions(restored), copyQuestions(session));
  assert.ok(restored.messages.every(Object.isFrozen));
  assert.equal(restored.messages[1].text, '📌\r\nपाँच पेज, पाँच पेज।');
  assert.deepEqual(restored.proposals.map(p => p.disposition), ['accepted', 'rejected']);
  assert.deepEqual(restored.questions.map(q => q.questionId), ['q2', 'q1', 'dispute-m1-i1', 'reply-m1-i1-gap', 'dispute-m2-i1']);
  assert.doesNotMatch(json, /Uncommitted|Unsubmitted reply|copyEligible|preview/);
});

test('manual drafts and quarantined originals still reopen without source claims', () => {
  const manual = send(initialState, { type: 'input', input: '🧪\r\nसंक्षिप्त अनुरोध' },
    { type: 'start', requestId: 'manual', retry: false },
    { type: 'failure', requestId: 'manual', retryAt: 0, error: { message: 'Unavailable', retryable: false } },
    { type: 'manual' }, ...edit(null, 'My suggestion')).session;
  const reopened = restoreSession(serializeSession(manual));
  assert.deepEqual(reopened, manual);
  assert.match(copyDraft(reopened), /Manual draft/);

  const invalid = structuredClone(fixture);
  invalid.schemaVersion = 2;
  for (const item of invalid.items) for (const evidence of item.evidence) evidence.messageId = 'm0';
  invalid.items[0].evidence[0].messageId = 'm1';
  const quarantined = restoreSession(serializeSession(start(invalid).session));
  assert.equal(quarantined.analysis.items[0].reviewState, 'Evidence error');
  assert.deepEqual(quarantined.analysis.items[0].evidence, []);
  assert.equal(quarantined.accepted.size, 0);
});

test('round-trips withdrawn and reaccepted corrections, and accepted new items later excluded', () => {
  let state = send(start(), inspect('i1'), { type: 'accept', itemId: 'i1' });
  state = reply(state, 'Five pages.', 'i1', 'correction', 'Five pages.');
  state = send(state, inspect('m1-i1'), decide('m1-i1'), { type: 'demote', itemId: 'm1-i1' });
  let reopened = restoreSession(serializeSession(state.session));
  assert.equal(reopened.proposals[0].disposition, 'pending');
  assert.doesNotMatch(copyDraft(reopened), /revised 5-page/);
  state = send({ ...state, session: reopened }, { type: 'restoreDemotion', itemId: 'm1-i1' }, inspect('m1-i1'), decide('m1-i1'));
  state = reply(state, 'Add search.', null, 'new', 'Add search.');
  state = send(state, inspect('m2-i1'), decide('m2-i1'), { type: 'demote', itemId: 'm2-i1' }, { type: 'dismiss', itemId: 'm2-i1' });
  reopened = restoreSession(serializeSession(state.session));
  assert.equal(reopened.proposals[1].disposition, 'accepted');
  assert.ok(reopened.dismissed.has('m2-i1'));
  assert.doesNotMatch(copyDraft(reopened), /Add search/);
});

test('rejects malformed, foreign, forged and inconsistent snapshot records without leaking their contents', () => {
  const json = serializeSession(reviewed().session);
  const invalid = [
    data => { data.schemaVersion = 1; },
    data => { data.uid = 'private'; },
    data => { data.analysis.items[0].copyEligible = true; },
    data => { data.messages[2].messageId = 'm1'; },
    data => { data.messages[1].ordinal = 2; },
    data => { delete data.analysis.items[0].evidence[0].messageId; },
    data => { data.analysis.items[0].evidence[0].messageId = 'm1'; },
    data => { data.analysis.items.find(i => i.itemId === 'm1-i1').evidence[0].occurrence = 0; },
    data => { data.analysis.items.find(i => i.itemId === 'm1-i1').evidence[0].span.start += 1; },
    data => { data.analysis.items.push(data.analysis.items[0]); },
    data => { data.analysis.items[0].conflictsWith = ['unknown']; },
    data => { data.analysis = null; },
    data => { data.accepted.push('i2'); },
    data => { data.accepted.push('i4'); },
    data => { data.inspected.push(data.inspected[0]); },
    data => { data.editedBySourceId.push(data.editedBySourceId[0]); },
    data => { data.questions[0].itemIds = ['i4']; },
    data => { data.questions.push(data.questions[0]); },
    data => { data.proposals[0].targetItemId = 'm2-i1'; },
    data => { data.proposals[0].disposition = 'rejected'; },
    data => { data.proposals[1].relation = 'partial'; },
    data => { data.analysis.items = data.analysis.items.filter(i => i.itemId !== 'm1-i1-gap'); },
    data => { data.revision = 0; },
  ];
  const safeError = { message: 'This saved review is invalid or incompatible and could not be opened.' };
  for (const mutate of invalid) {
    const data = JSON.parse(json);
    mutate(data);
    assert.throws(() => restoreSession(JSON.stringify(data)), safeError, String(mutate));
  }
  for (const raw of ['{private', 'null', '[]', '42']) assert.throws(() => restoreSession(raw), safeError);
});

test('bounds saves and restores by UTF-8 bytes', () => {
  const session = start().session;
  const row = { id: 'added-1', text: 'ह'.repeat(88_000), category: 'other' };
  assert.throws(() => serializeSession({ ...session, revision: 1, added: [row] }), /256 KiB/);
  const data = JSON.parse(serializeSession(session));
  data.added.push(row);
  data.revision = 1;
  const json = JSON.stringify(data);
  assert.ok(json.length < 256 * 1024 && Buffer.byteLength(json) > 256 * 1024);
  assert.throws(() => restoreSession(json), /invalid or incompatible/);
});

test('a quote that matches another saved reply cannot transfer between reply records', () => {
  let state = reply(start(), 'Home again.', null, 'new', 'Use Home', 'Home');
  state = send(state, inspect('m1-i1'), decide('m1-i1'));
  state = reply(state, 'Home later.', null, 'unrelated', 'Discuss Home later', 'Home');
  const data = JSON.parse(serializeSession(state.session));
  data.analysis.items.find(item => item.itemId === 'm1-i1').evidence[0].messageId = 'm2';
  assert.throws(() => restoreSession(JSON.stringify(data)), /invalid or incompatible/);
});
