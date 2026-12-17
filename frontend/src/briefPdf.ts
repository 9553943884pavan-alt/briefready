import PDFDocument from 'pdfkit';
import { create } from 'fontkit';
import type { ReviewedBrief } from './reviewedBrief.ts';

const ink = '#183033', teal = '#086F69', muted = '#496265', amber = '#815207';
const left = 44, right = 551, bottom = 773;
const limitMessage = 'The PDF is too long. Shorten the draft to fit 12 pages and 32,000 characters or use Preview copy.';
const workingDraft = 'Working draft — client confirmation still needed';

async function loadFont(name: string) {
  const response = await fetch('/fonts/' + name + '.ttf');
  if (!response.ok) throw new Error('Font unavailable');
  return new Uint8Array(await response.arrayBuffer());
}

async function prepareFonts(doc: PDFKit.PDFDocument, texts: string[]) {
  const [regular, bold] = await Promise.all([loadFont('NotoSansDevanagari-Regular'), loadFont('NotoSansDevanagari-Bold')]);
  doc.registerFont('body', regular).registerFont('heading', bold);
  const base = create(regular);
  if (base.type !== 'TTF') throw new Error('Invalid font');
  const extra = new Set<number>();
  for (const text of texts) {
    for (const c of text) {
      const point = c.codePointAt(0)!;
      if (!/[\n\r\t\u2028\u2029\u200c\u200d\ufe0f\ufe0e]/u.test(c) && !base.hasGlyphForCodePoint(point)) extra.add(point);
    }
  }
  if (extra.size) {
    const symbols = await loadFont('NotoEmoji-Regular');
    const font = create(symbols);
    if (font.type !== 'TTF' || [...extra].some(point => !font.hasGlyphForCodePoint(point))) {
      throw new RangeError('Some characters are unavailable in the PDF fonts. Use the copy preview to keep the original wording.');
    }
    doc.registerFont('symbol', symbols);
  }
  return extra;
}

type Run = { text: string; font: string; width: number };
type Line = Run[];

// Shape script runs separately, including Hindi beside Latin punctuation. Never split a grapheme.
function typesetter(doc: PDFKit.PDFDocument, extra: Set<number>) {
  const clusters = new Intl.Segmenter('hi', { granularity: 'grapheme' });

  function runs(word: string, size: number) {
    const parts: Run[] = [];
    for (const { segment } of clusters.segment(word)) {
      const font = Array.from(segment).some(c => extra.has(c.codePointAt(0)!)) ? 'symbol' : 'body';
      const last = parts.at(-1);
      if (last && last.font === 'body' && font === 'body' && !/[\u0900-\u097f]/u.test(last.text[0] + segment[0])) {
        last.text += segment;
      } else parts.push({ text: segment, font, width: 0 });
    }
    for (const part of parts) part.width = doc.font(part.font, size).widthOfString(part.text);
    return parts;
  }

  function wrap(text: string, width: number, size: number) {
    const lines: Line[] = [];
    for (const paragraph of text.split(/\r\n|[\r\n\u2028\u2029]/u)) {
      let line: Line = [], used = 0;
      function flush() {
        lines.push(line);
        line = [];
        used = 0;
      }
      function append(word: string) {
        // Bound shaping work even for a single pasted URL or a long unspaced Hindi sentence.
        const parts = word.length <= 256 ? runs(word, size) : [];
        const length = parts.reduce((n, run) => n + run.width, 0);
        if (!parts.length || length > width) {
          const middle = clusters.segment(word).containing(Math.floor(word.length / 2))!.index;
          if (!middle) throw new RangeError(limitMessage);
          append(word.slice(0, middle));
          append(word.slice(middle));
          return;
        }
        if (used + length > width) flush();
        line.push(...parts);
        used += length;
      }
      for (const word of paragraph.replaceAll('\t', '    ').match(/\S+|[^\S\r\n]+/gu) ?? []) append(word);
      flush();
    }
    return lines;
  }

  function draw(line: Line, x: number, y: number, size: number, color: string) {
    doc.fillColor(color);
    for (const { text, font, width } of line) {
      doc.font(font, size);
      // Preserve logical text when the embedded glyphs are reordered for display.
      const shaped = font === 'symbol' || /[\u0900-\u097f]/u.test(text);
      if (shaped) doc.markContent('Span', { actual: text });
      doc.text(text, x, y, { lineBreak: false });
      if (shaped) doc.endMarkedContent();
      x += width;
    }
  }
  return { wrap, draw };
}

export async function createBriefPdf(brief: ReviewedBrief, title: string): Promise<Blob> {
  const texts = [title, ...brief.sections.flatMap(section => section.rows.flatMap(row =>
    [row.text, ...(row.quotes ?? []).map(quote => quote.text)]))];
  if (title.length > 90 || texts.length > 400 || texts.reduce((n, text) => n + text.length, 0) > 32000)
    throw new RangeError(limitMessage);
  if (/[\r\n\u2028\u2029]/u.test(title)) throw new RangeError('Use a single line for the project title.');

  const doc = new PDFDocument({ size: 'A4', pdfVersion: '1.7', margin: 0, font: '', autoFirstPage: false,
    info: { Title: 'Project brief', Creator: 'BriefReady' } });
  const { wrap, draw } = typesetter(doc, await prepareFonts(doc, texts));
  let page = 0, y = 0;

  function caption(text: string, x: number, top: number, size: number, color: string, font = 'body') {
    doc.font(font, size).fillColor(color).text(text, x, top, { lineBreak: false });
  }
  function rule(top: number) {
    doc.rect(left, top, right - left, 0.7).fill('#CEDAD6');
  }
  function nextPage() {
    if (++page > 12) throw new RangeError(limitMessage);
    doc.addPage();
    doc.rect(0, 0, doc.page.width, 60).fill('#F7F6F2');
    doc.roundedRect(left, 21, 19, 20, 4).fill(teal);
    for (const [i, width] of [11, 7, 9].entries()) doc.rect(left + 4, 26 + i * 4, width, 1.4).fill('#FFFFFF');
    caption('BriefReady', left + 26, 21, 14, teal, 'heading');
    caption('PROJECT BRIEF', right - 72, 25, 9, muted, 'heading');
    rule(789);
    caption('BriefReady   /   Working draft', left, 800, 9, muted);
    caption('Page ' + page, right - 37, 800, 9, muted);
    y = 76;
  }

  nextPage();
  for (const line of wrap(title, right - left, 23)) {
    draw(line, left, y, 23, ink);
    y += 32;
  }
  caption(workingDraft, left, y + 1, 11, muted);
  y += 30;

  for (const [index, section] of brief.sections.entries()) {
    const checklist = section.title === 'Deliverables checklist';
    const questions = section.title === 'Client questions';
    const color = ['Open decisions', 'Pending source review'].includes(section.title) ? amber : teal;
    const x = left + 26;
    function heading(continued: boolean) {
      rule(y);
      caption(String(index + 1).padStart(2, '0'), left, y + 11, 10, color, 'heading');
      caption(section.title + (continued ? ' (continued)' : ''), x, y + 8, 14, color, 'heading');
      y += 36;
    }

    for (const [rowIndex, row] of section.rows.entries()) {
      const lines = wrap(row.text, right - x, 11.5);
      const quotes = (row.quotes ?? []).map(q => ({ label: q.label, lines: wrap(q.text, right - x - 14, 10.5) }));
      const height = (row.label ? 15 : 0) + lines.length * 18 + quotes.reduce((h, q) => h + 18 + q.lines.length * 16, 0);
      const newPage = y + (rowIndex ? 0 : 36) + Math.min(height, 200) > bottom;
      if (newPage) nextPage();
      if (!rowIndex || newPage) heading(rowIndex > 0);
      if (row.label) {
        caption(row.label, x, y, 9.5, color, 'heading');
        y += 15;
      }
      if (checklist) doc.roundedRect(left + 3, y + 4, 9, 9, 1.5).lineWidth(1).stroke(teal);
      if (questions) caption(String(rowIndex + 1) + '.', left + 3, y, 11, teal, 'heading');
      for (const line of lines) {
        if (y + 18 > bottom) {
          nextPage();
          heading(true);
          if (row.label) { caption(row.label, x, y, 9.5, color, 'heading'); y += 15; }
        }
        draw(line, x, y, 11.5, ink);
        y += 18;
      }
      for (const quote of quotes) {
        for (const [i, line] of quote.lines.entries()) {
          const resume = y + (i ? 16 : 34) > bottom;
          if (resume) { nextPage(); heading(true); }
          if (!i || resume) {
            caption(quote.label + (i ? ' (continued)' : ''), x + 10, y + 2, 9, muted, 'heading');
            y += 18;
          }
          doc.rect(x, y, 2, 16).fill('#87BDB3');
          draw(line, x + 10, y, 10.5, muted);
          y += 16;
        }
      }
      y += 9;
    }
    y += 7;
  }

  return new Promise((resolve, reject) => {
    const chunks: BlobPart[] = [];
    doc.on('data', (chunk: Uint8Array) => chunks.push(new Uint8Array(chunk)));
    doc.on('error', reject);
    doc.on('end', () => resolve(new Blob(chunks, { type: 'application/pdf' })));
    doc.end();
  });
}
