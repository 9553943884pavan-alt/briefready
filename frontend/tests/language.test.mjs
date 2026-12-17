import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { analyzeRequest, readAnalysis, validEvidence, originalMessage } from '../src/analysis.ts';
import { activeQuestions, copyDraft, copyQuestions, initialState, projectDraft, reducer, submitReply } from '../src/workspace.ts';

const load = name => JSON.parse(readFileSync(new URL('../../shared/' + name, import.meta.url), 'utf8'));
const cases = load('multilingual.fixture.json');
const base = load('analysis.fixture.json');
const text = '📌 क्षेत्र की सामग्री\r\nक्षेत्र की सामग्री';
const quote = 'क्षेत्र की सामग्री';
const last = Array.from(text).length;
const start = last - Array.from(quote).length;
const evidence = { messageId: 'm0', quote, span: { start, end: last }, occurrence: 1 };

test('literal Hindi quotes use code points and cannot split matras, conjuncts or emoji', () => {
  const message = originalMessage(text);
  assert.ok(validEvidence(message, evidence));
  assert.equal(validEvidence(message, { ...evidence, occurrence: 0 }), false);
  assert.equal(validEvidence(message, { ...evidence, quote: 'content' }), false);
  for (const [source, fragment] of [['कि','क'], ['क्षेत्र','क्'], ['👩‍💻','👩'], ['क़','क़']]) {
    assert.equal(validEvidence(originalMessage(source), {
      messageId: 'm0', occurrence: 0, quote: fragment, span: { start: 0, end: Array.from(fragment).length },
    }), false);
  }
});

test('reviewing a translated interpretation retains verbatim evidence and edits never inherit its source', () => {
  const payload = { ...base, schemaVersion: 2, sourceText: text, questions: [],
    items: [{ ...base.items[0], description: 'Content for the area', evidence: [evidence] }] };
  const analysis = readAnalysis(payload, text);
  let s = initialState;
  const send = a => { s = reducer(s, a); };
  send({ type: 'start', requestId: 'one', retry: false });
  send({ type: 'success', requestId: 'one', analysis });
  send({ type: 'inspect', itemId: 'i1', index: 0 });
  send({ type: 'accept', itemId: 'i1' });
  assert.ok(copyDraft(s.session).includes(quote));
  assert.equal(s.session.messages[0].text, text);
  send({ type: 'editorOpen', editor: { target: { type: 'source', id: 'i1' }, text: 'मेरी सामग्री', category: 'deliverable' } });
  send({ type: 'editorSave' });
  assert.equal(projectDraft(s.session).source.length, 0);
  assert.match(copyDraft(s.session), /मेरी सामग्री \(User edited/);
  assert.ok(!copyDraft(s.session).includes(quote));
  assert.equal(s.session.analysis.items[0].evidence[0].quote, quote);
});

for (const sample of cases) test(sample.id + ' sends the selected language exactly once per explicit action', async t => {
  const { requestText, reply, outputLanguage } = sample;
  let state = initialState;
  const send = a => { state = reducer(state, a); };
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push(body);
    assert.equal(body.outputLanguage, outputLanguage);
    if (url === '/analyze') {
      assert.equal(body.requestText, requestText);
      const item = { ...base.items[0], description: 'तीन पेज', evidence: [{
        quote: requestText, occurrence: 0, span: { start: 0, end: Array.from(requestText).length },
      }] };
      return Response.json({ ...base, sourceText: requestText, items: [item], questions: [] });
    }
    assert.equal(url, '/reconcile');
    assert.equal(body.reply.text, reply);
    const proposals = sample.id === 'mixed' ? [{
      targetItemId: 'i1', category: 'deliverable', relation: 'conflict', description: 'Website ke total pages ki sankhya 5 karna',
      impact: 'Scope', evidence: { messageId: 'm1', quote: '५ पेज', occurrence: 0,
        span: { start: Array.from(reply.split('५')[0]).length, end: Array.from(reply.split('५')[0] + '५ पेज').length } },
    }] : [];
    return Response.json({ proposals, operationId: body.operationId, baseRevision: body.baseRevision,
      replyMessageId: 'm1', analysisStatus: 'complete', validationWarnings: [] });
  });
  send({ type: 'outputLanguage', language: outputLanguage });
  assert.equal(calls.length, 0);
  send({ type: 'start', requestId: 'one', retry: false });
  send({ type: 'success', requestId: 'one', analysis: await analyzeRequest(requestText, state.outputLanguage) });
  send({ type: 'replyText', text: reply });
  await submitReply(state.session, send);
  assert.deepEqual(state.session.messages.map(m => m.text), [requestText, reply]);
  assert.equal(calls.length, 2);
  const before = copyQuestions(state.session);
  send({ type: 'outputLanguage', language: 'en' });
  assert.equal(copyQuestions(state.session), before);
  assert.equal(calls.length, 2);
  if (sample.id === 'mixed') {
    assert.match(before, /kaun|kya|kise/i);
    for (const itemId of ['i1','m1-i1']) send({ type: 'inspect', itemId, index: 0 });
    send({ type: 'decide', itemId: 'm1-i1', decision: 'accept' });
    assert.match(activeQuestions(state.session)[0].text, /5.*page/i);
    assert.match(copyDraft(state.session), /५ पेज/);
  }
});
