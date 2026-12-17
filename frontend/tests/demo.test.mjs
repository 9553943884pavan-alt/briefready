import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { readAnalysis } from '../src/analysis.ts';
import { changeBrief, deletionPending, listBriefs, openBrief } from '../src/savedBriefs.ts';
import { initialState, reducer } from '../src/workspace.ts';

test('demo saves are isolated, revision-checked and never use a cloud database', async () => {
  const fixture = JSON.parse(readFileSync(new URL('../../shared/analysis.fixture.json', import.meta.url), 'utf8'));
  const pending = reducer(initialState, { type: 'start', requestId: 'demo', retry: false });
  const { session } = reducer(pending, { type: 'success', requestId: 'demo',
    analysis: readAnalysis(fixture, fixture.sourceText) });
  const first = new Map(), second = new Map();
  const save = { action: 'save', title: 'Review', session, previous: null };
  const record = await changeBrief(null, first, save);
  assert.equal(await deletionPending(null, first), false);
  assert.deepEqual((await listBriefs(null, second)).rows, []);
  await assert.rejects(openBrief(null, second, record.id));
  await assert.rejects(changeBrief(null, second, { ...save, previous: record }));
  const renamed = await changeBrief(null, first, { action: 'rename', previous: record, title: 'Updated' });
  await assert.rejects(changeBrief(null, first, { action: 'delete', previous: record }));
  const restored = await openBrief(null, first, record.id);
  assert.equal(restored.saved.title, 'Updated');
  assert.equal(restored.session.messages[0].text, fixture.sourceText);
  await changeBrief(null, first, { action: 'delete', previous: renamed });
  assert.equal(first.size, 0);
  for (let i = 0; i < 10; i++) await changeBrief(null, first, save);
  await assert.rejects(changeBrief(null, first, save), /ten briefs/);
});
