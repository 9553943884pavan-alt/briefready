import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readAnalysis } from '../src/analysis.ts';
import {
  activeItems, activeQuestions, copyDraft, copyQuestions, initialState, isDisputed, projectDraft,
  reducer, replyProblem, replyTargets, submitReply,
} from '../src/workspace.ts';

const fixture = JSON.parse(readFileSync(new URL('../../shared/analysis.fixture.json', import.meta.url), 'utf8'));
const page = 'The third page should be About.';
const date = 'Launch the website by 22 December 2026.';
const reply = page + ' ' + date;

function start() {
  const analysis = readAnalysis(fixture, fixture.sourceText);
  return reducer(reducer(initialState, { type: 'start', requestId: '1', retry: false }),
    { type: 'success', requestId: '1', analysis });
}
const inspect = (s, itemId) => reducer(s, { type: 'inspect', itemId, index: 0 });
const accept = (s, itemId) => reducer(inspect(s, itemId), { type: 'accept', itemId });
const decide = (s, itemId, decision = 'accept') => reducer(s, { type: 'decide', itemId, decision });
const propose = (targetItemId, quote, category = 'deliverable', relation = 'answer') =>
  ({ targetItemId, quote, category, relation });

function begin(s, text, operationId = '2') {
  return reducer(reducer(s, { type: 'replyText', text }), { type: 'replyStart', operationId });
}

function response({ session: { reply: { text, operationId }, revision, messages } }, ...changes) {
  const replyMessageId = 'm' + messages.length;
  return { type: 'replyResult', operationId, payload: {
    operationId, baseRevision: revision, replyMessageId, analysisStatus: 'complete', validationWarnings: [],
    proposals: changes.map(({ quote, ...rest }) => {
      const start = Array.from(text.slice(0, text.indexOf(quote))).length;
      return { ...rest, description: quote, impact: 'Review the scope change.',
        evidence: { messageId: replyMessageId, quote, occurrence: 0, span: { start, end: start + Array.from(quote).length } } };
    }),
  } };
}
function analyze(s, text, ...changes) {
  const loading = begin(s, text);
  return reducer(loading, response(loading, ...changes));
}

test('one reply answers two decisions independently with explicit review and exact copy provenance', () => {
  let s = analyze(start(), reply, propose('i7', page), propose('i6', date, 'date'));
  assert.equal(s.session.messages[0].text, fixture.sourceText);
  assert.equal(s.session.messages[1].text, reply);
  assert.ok(Object.isFrozen(s.session.messages[1]));
  assert.equal(projectDraft(s.session).open.length, 3);
  assert.equal(projectDraft(decide(s, 'm1-i1').session).source.length, 0);
  assert.equal(projectDraft(accept(s, 'm1-i1').session).source.length, 0);
  s = decide(inspect(s, 'm1-i1'), 'm1-i1');
  assert.equal(s.session.messageId, 'm1');
  assert.equal(projectDraft(s.session).open.length, 2);
  assert.equal(activeQuestions(s.session).length, 2);
  s = decide(inspect(s, 'm1-i2'), 'm1-i2');
  assert.deepEqual(projectDraft(s.session).open.map(i => i.itemId), ['i5']);
  assert.deepEqual(projectDraft(s.session).source.map(i => i.description), [page, date]);
  assert.match(copyDraft(s.session), /About.*reply 1/i);
  assert.match(copyDraft(s.session), /22 December 2026.*reply 1/i);
  assert.match(copyQuestions(s.session), /modern/);
  assert.doesNotMatch(copyQuestions(s.session), /third|exact date/);
  assert.equal(inspect(s,'i5').session.messageId,'m0');
  assert.ok(replyProblem(reducer(s,{type:'replyText',text:reply}).session));
  assert.ok(!replyTargets(s.session).some(t => t.itemId === 'i6'));
  const demoted = reducer(inspect(s, 'm1-i1'), { type: 'demote', itemId: 'm1-i1' });
  assert.match(copyQuestions(demoted.session), /third/);
  assert.doesNotMatch(copyDraft(demoted.session).split('Pending source review')[0], /About/);
});

test('partial, unanswered and unrelated replies never close a gap, later evidence stays separate', () => {
  let s = start();
  for (const [relation, text] of [['partial','Maybe About.'],['unanswered','Still deciding.'],['unrelated','Hello!']]) {
    s = analyze(s, text, propose(relation === 'unrelated' ? null : 'i7', text, 'deliverable', relation));
    const id = s.session.proposals.at(-1).itemId;
    s = decide(inspect(s,id), id);
    assert.equal(projectDraft(s.session).source.length, 0);
    assert.equal(projectDraft(s.session).open.length, 3);
  }
  s = analyze(s,'📌\r\nAbout.',propose('i7','About.'));
  s = decide(inspect(s,'m4-i1'),'m4-i1');
  assert.equal(projectDraft(s.session).source[0].evidence[0].messageId,'m4');
  assert.equal(s.session.messages.length,5);
});

test('a conflict with accepted scope suspends copy even after rejection until a reviewer keeps or replaces it', () => {
  const text = 'Five pages.';
  let s = analyze(accept(start(),'i1'), text, propose('i1',text,'deliverable','conflict'));
  assert.ok(isDisputed(s.session,'i1'));
  assert.equal(projectDraft(s.session).source.length,0);
  assert.match(copyDraft(s.session), /three-page website.*To be confirmed/i);
  assert.equal(projectDraft(s.session).open.length,4);
  s = decide(s,'m1-i1','reject');
  assert.equal(projectDraft(s.session).source.length,0);
  s = decide(inspect(s,'m1-i1'),'m1-i1','keep');
  assert.equal(projectDraft(s.session).source[0].itemId,'i1');
  const correction = 'Correction, five pages instead of three.';
  s = analyze(s, correction, propose('i1',correction,'deliverable','correction'));
  s = decide(inspect(s,'m2-i1'),'m2-i1');
  assert.deepEqual(projectDraft(s.session).source.map(i=>i.itemId),['m2-i1']);
  assert.ok(!activeItems(s.session).some(i=>i.itemId==='i1'));
  assert.ok(s.session.analysis.items.some(i=>i.itemId==='i1'));
  assert.match(copyDraft(s.session), /page names|additional pages/i);
  assert.doesNotMatch(copyDraft(s.session), /Build a three-page website/);
});

test('edited and added wording survive a new requirement, rejection and conflicting deadlines', () => {
  let s = start();
  for (const [target, text] of [[{type:'source',id:'i6'},'My estimate'],[null,'My suggestion']]) {
    s = reducer(reducer(s, {type:'editorOpen',editor:{target,text,category:'date'}}),{type:'editorSave'});
  }
  assert.doesNotMatch(JSON.stringify(replyTargets(s.session)), /My estimate|My suggestion/);
  s = analyze(s,date,propose('i6',date,'date'));
  s = decide(inspect(s,'m1-i1'),'m1-i1');
  s = analyze(s,'Include search.',propose(null,'Include search.','feature','new'));
  s = decide(s,'m2-i1','reject');
  assert.doesNotMatch(copyDraft(s.session), /Include search/);
  s = analyze(s,'Add a blog.',propose(null,'Add a blog.','deliverable','new'));
  s = decide(inspect(s,'m3-i1'),'m3-i1');
  s = analyze(s,'Launch on 27 December.',propose('m1-i1','Launch on 27 December.','date','conflict'));
  assert.ok(isDisputed(s.session,'m1-i1'));
  assert.deepEqual(projectDraft(s.session).source.map(i=>i.itemId),['m3-i1']);
  assert.match(copyDraft(s.session),/My estimate \(User edited/);
  assert.match(copyDraft(s.session),/My suggestion \(User added/);
});

test('malformed, obsolete, reset and repeated results cannot apply twice or erase work', () => {
  const s = begin(accept(start(),'i1'), page);
  const action = response(s, propose('i7',page));
  for (const patch of [{targetItemId:'bad'},{evidence:{...action.payload.proposals[0].evidence,messageId:'m0'}},
    {evidence:{...action.payload.proposals[0].evidence,occurrence:2}}, {relation:'accepted'}]) {
    const bad = structuredClone(action);
    Object.assign(bad.payload.proposals[0], patch);
    const next = reducer(s,bad);
    assert.equal(next.session.messages.length,1);
    assert.ok(next.session.reply.error);
    assert.equal(next.session.reply.text,page);
    assert.equal(copyDraft(next.session),copyDraft(s.session));
  }
  const changed = accept(s,'i2');
  assert.equal(reducer(changed,action).session.messages.length,1);
  assert.equal(reducer(initialState,action).session,null);
  const once = reducer(s,action);
  assert.equal(reducer(once,action).session.messages.length,2);
  assert.equal(once.session.proposals.length,1);
});

test('timeout and quota errors retain exact reply, edits and prior review', async (t) => {
  let s = reducer(accept(start(),'i1'),{type:'replyText',text:page});
  const before = copyDraft(s.session);
  const post = t.mock.method(globalThis,'fetch',async () => {throw Error('timeout');});
  await submitReply(s.session, a => {s=reducer(s,a);});
  assert.ok(s.session.reply.error);
  post.mock.mockImplementation(async () => Response.json({error:{message:'Quota reached',code:'RATE_LIMIT',retryable:true,retryAfterSeconds:60}},{status:429}));
  await submitReply(s.session, a => {s=reducer(s,a);});
  assert.match(s.session.reply.error,/Quota/);
  assert.equal(s.session.reply.text,page);
  assert.equal(copyDraft(s.session),before);
  assert.equal(post.mock.callCount(),2);
});

test('a named website page classified as a feature reaches the checklist, unlike a date', () => {
  let s = analyze(start(), reply, propose('i7', page, 'feature'), propose('i6', date, 'date'));
  for (const id of ['m1-i1', 'm1-i2']) s = decide(inspect(s, id), id);
  const checklist = copyDraft(s.session).split('Deliverables checklist')[1];
  assert.match(checklist, /About.*reply 1/);
  assert.doesNotMatch(checklist, /December/);
});

test('demoting and reaccepting a replacement never duplicates its dependent question or gap', () => {
  const correction = 'Correction, five pages instead of three.';
  let s = analyze(accept(start(), 'i1'), correction, propose('i1', correction, 'deliverable', 'correction'));
  const id = 'm1-i1';
  s = decide(inspect(s, id), id);
  s = reducer(inspect(s, id), { type: 'demote', itemId: id });
  assert.equal(decide(s, id).session.proposals[0].disposition, 'pending');
  assert.doesNotMatch(copyDraft(s.session), /revised 5-page/);
  s = reducer(s, { type: 'restoreDemotion', itemId: id });
  s = decide(inspect(s, id), id);
  assert.equal(projectDraft(s.session).open.filter(i => i.itemId.endsWith('-gap')).length, 1);
  assert.equal(activeQuestions(s.session).filter(q => q.text.includes('revised')).length, 1);
});

test('a second conflict after keeping the original asks about the current alternative only', () => {
  const s = analyze(accept(start(),'i1'),'Five pages.',propose('i1','Five pages.','deliverable','conflict'));
  const kept = decide(inspect(s,'m1-i1'),'m1-i1','keep');
  const later = analyze(kept,'Six pages.',propose('i1','Six pages.','deliverable','conflict'));
  assert.match(copyQuestions(later.session),/Six pages/);
  assert.doesNotMatch(copyQuestions(later.session),/Five pages/);
});

test('later answers keep matching text tied to its own source and retire earlier proposals', () => {
  let s = analyze(start(), 'Maybe About.', propose('i7', 'About', 'deliverable', 'partial'));
  const earlier = s.session.messages[1];
  assert.equal(s.session.analysis.items.at(-1).status, 'Unclear');
  s = analyze(s, 'Use About.', propose('i7', 'About'));
  assert.equal(inspect(s, 'm1-i1').session.messageId, 'm1');
  s = decide(inspect(s, 'm2-i1'), 'm2-i1');
  assert.equal(s.session.proposals[0].disposition, 'stale');
  assert.equal(s.session.messages[1], earlier);
  assert.equal(projectDraft(s.session).source[0].evidence[0].messageId, 'm2');
  assert.equal(inspect(s, 'm1-i1').session.messageId, 'm1');
});

test('a restored commitment cannot be replaced by an old answer to a demoted decision', () => {
  let s = reducer(inspect(start(), 'i1'), { type: 'demote', itemId: 'i1' });
  s = analyze(s, 'Five pages.', propose('i1', 'Five pages.'));
  s = reducer(s, { type: 'restoreDemotion', itemId: 'i1' });
  s = accept(s, 'i1');
  s = decide(inspect(s, 'm1-i1'), 'm1-i1');
  assert.equal(s.session.proposals[0].disposition, 'stale');
  assert.deepEqual(projectDraft(s.session).source.map(i => i.itemId), ['i1']);
});

test('a partial response keeps only valid siblings and enforces the session limit', () => {
  let s = analyze(start(), reply, propose('i7', page), propose('unknown', date, 'date'));
  assert.equal(s.session.proposals.length, 1);
  assert.ok(s.session.reply.notice);
  for (let n = 2; n <= 8; n++) s = analyze(s, 'Thanks ' + n);
  assert.equal(s.session.messages.length, 9);
  assert.match(replyProblem(s.session), /eight/);
  assert.equal(begin(s, 'More').session.reply.operationId, null);
});
