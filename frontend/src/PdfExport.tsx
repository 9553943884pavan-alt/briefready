import { useEffect, useMemo, useState } from 'react';
import { reviewedBrief } from './reviewedBrief.ts';
import type { Session } from './workspace.ts';

const defaultTitle = 'Project brief';

export function PdfExport({ session }: { session: Session }) {
  const [title, setTitle] = useState('');
  const draft = useMemo(() => ({
    brief: reviewedBrief(session),
    title: title.trim() || defaultTitle,
  }), [session, title]);
  const [request, setRequest] = useState<{ draft: typeof draft } | null>(null);
  const [result, setResult] = useState<{
    request: NonNullable<typeof request>;
    url?: string;
    error?: string;
  } | null>(null);
  const activeRequest = request?.draft === draft ? request : null;
  const current = result?.request === activeRequest ? result : null;
  const pending = Boolean(activeRequest && !current);
  const blocked = Boolean(session.editor || session.reply.operationId);

  useEffect(() => {
    if (!activeRequest) return;
    let cancelled = false;
    let url: string | undefined;

    async function generate(request: NonNullable<typeof activeRequest>) {
      try {
        const { createBriefPdf } = await import('./briefPdf.ts');
        if (cancelled) return;
        const blob = await createBriefPdf(request.draft.brief, request.draft.title);
        if (cancelled) return;
        url = URL.createObjectURL(blob);
        setResult({ request, url });
      } catch (error) {
        if (cancelled) return;
        setResult({ request, error: error instanceof RangeError ? error.message : 'PDF unavailable. Try again or use Preview copy.' });
      }
    }
    void generate(activeRequest);

    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [activeRequest]);

  const filenamePart = Array.from(draft.title.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, '-'))
    .slice(0, 48).join('').replace(/^-+|-+$/g, '');
  const filename = filenamePart ? `briefready-${filenamePart}.pdf` : 'briefready-project-brief.pdf';

  return <section className="pdf-export" aria-labelledby="pdf-export-heading">
    <h3 id="pdf-export-heading" tabIndex={-1}>PDF export</h3>
    <p className="subtle" id="pdf-privacy">The PDF is generated in your browser. It includes accepted client excerpts. Review them for private details before sharing.</p>
    <form onSubmit={(event) => {
      event.preventDefault();
      if (!blocked && !pending) setRequest({ draft });
    }}>
      <label htmlFor="pdf-title">Project title <span className="subtle">(optional)</span></label>
      <input id="pdf-title" type="text" value={title} placeholder={defaultTitle} maxLength={90}
        onChange={(event) => setTitle(event.target.value)} />
      <button className="button secondary" disabled={pending || blocked} aria-describedby="pdf-privacy">
        {pending ? 'Generating PDF…' : current?.error ? 'Retry PDF preview' : 'Generate PDF preview'}
      </button>
    </form>
    <p role="status" className={current?.error ? 'error-text' : 'subtle'}>
      {session.editor ? 'Save or cancel your draft edit before exporting.' :
        session.reply.operationId ? 'Wait for the reply review to finish before exporting.' :
        pending ? 'Generating PDF preview.' : current?.error || (current?.url ? 'PDF ready to open or download.' : '')}
    </p>
    {current?.url && <>
      <div className="button-row">
        <a className="button primary" href={current.url} download={filename}>Download PDF</a>
        <a className="button secondary" href={current.url} target="_blank" rel="noopener noreferrer">Open PDF in new tab</a>
      </div>
      {navigator.pdfViewerEnabled && <object className="pdf-viewer" type="application/pdf" data={current.url} aria-label="Generated PDF preview">
        <p className="subtle">Use Open PDF in new tab or view the text preview below.</p>
      </object>}
    </>}
    <details className="pdf-text">
      <summary>PDF text preview</summary>
      <h4>{draft.title}</h4>
      <p>Working draft — client confirmation still needed</p>
      {draft.brief.sections.map((section) => <section key={section.title}>
        <h5>{section.title}</h5>
        <ul className="plain-list">
          {section.rows.map((row, rowIndex) => <li key={rowIndex}>
            {row.label && <strong>{row.label}</strong>}
            <p>{row.text}</p>
            {row.quotes?.map((quote, quoteIndex) => <blockquote key={quoteIndex}>
              <strong>{quote.label}</strong>
              <p>{quote.text}</p>
            </blockquote>)}
          </li>)}
        </ul>
      </section>)}
    </details>
  </section>;
}
