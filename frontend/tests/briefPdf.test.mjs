import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import { createBriefPdf } from '../src/briefPdf.ts';

const brief = (text) => ({
  schemaVersion: 1,
  sections: [{ title: 'Accepted scope', rows: [{
    id: 'private-session-marker', text: 'A bilingual website', label: 'Source — accepted from reply 1',
    quotes: [{ label: 'Reply 1', text }],
  }] }],
});

function localFonts(t) {
  t.mock.method(globalThis, 'fetch', async path => {
    assert.match(path, /^\/fonts\/Noto[A-Za-z-]+\.ttf$/);
    return new Response(await readFile(new URL('../public' + path, import.meta.url)));
  });
}

test('PDF export embeds local fonts, wraps long quotes and omits private IDs and active content', async t => {
  localFonts(t);
  const quote = '📌 Website:क्षेत्र स्पष्ट करें। २२ दिसंबर से पहले।\r\n' + 'प्रश्न'.repeat(100)
    + '\n' + 'Contact\n'.repeat(45) + '<script>alert(1)</script>';
  const blob = await createBriefPdf(brief(quote), 'सेवा वेबसाइट');
  assert.equal(blob.type, 'application/pdf');
  const pdf = Buffer.from(await blob.arrayBuffer()).toString('latin1');
  assert.match(pdf, /^%PDF-/);
  assert.match(pdf, /%%EOF\s*$/);
  assert.match(pdf, /NotoSansDevanagari/);
  assert.match(pdf, /NotoEmoji/);
  const pageStream = pdf.split('\nstream\n')[1].split('\nendstream')[0];
  assert.ok(inflateSync(Buffer.from(pageStream, 'latin1')).includes('/ActualText'));
  assert.equal(pdf.match(/\/Type \/Page\b/g).length, 2);
  assert.doesNotMatch(pdf, /private-session-marker|\/JavaScript|\/OpenAction|\/URI|\/EmbeddedFiles/);
});

test('export refuses oversized content, unsupported glyphs and excessive page counts', async t => {
  localFonts(t);
  await assert.rejects(createBriefPdf(brief('a'.repeat(32000)), 'Test'), /32,000 characters/);
  assert.equal(fetch.mock.callCount(), 0);
  await assert.rejects(createBriefPdf(brief('漢字'), 'Test'), /unavailable/);
  await assert.rejects(createBriefPdf(brief('a\n'.repeat(550)), 'Test'), /12 pages/);
});
