import { useEffect, useRef, useState } from 'react';
import type { Firestore } from 'firebase/firestore';
import type { Session } from './workspace.ts';
import { BriefError, changeBrief, deletionPending, listBriefs, openBrief } from './savedBriefs.ts';
import type { Page, Reader, Saved } from './savedBriefs.ts';

type Props = {
  db: Firestore; user: Reader; session: Session | null; saved: Saved | null;
  onSaved: (saved: Saved | null) => void;
  onOpen: (session: Session, saved: Saved) => void;
  onNew: () => void;
  saving: boolean;
  writing: boolean;
  setWriting: (value: boolean) => void;
};

export function Library({ db, user, session, saved, onSaved, onOpen, onNew, saving, writing, setWriting }: Props) {
  const [page, setPage] = useState<Page>();
  const [editing, setEditing] = useState<Saved | null>(null);
  const [title, setTitle] = useState(saved?.title ?? '');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [loading, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [waitingForPrevious, setWaitingForPrevious] = useState(writing);
  const busy = writing || loading;
  const generation = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const blocked = session?.editor || session?.reply.operationId || session?.reply.text;

  async function run(action: (current: () => boolean) => Promise<void>, write = false) {
    if (write) setWriting(true);
    const id = ++generation.current;
    const current = () => generation.current === id;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action(current);
    } catch (failure) {
      if (current()) setError(failure instanceof BriefError ? failure.message
        : 'Couldn’t confirm the operation. Check your connection and reload My Briefs before retrying.');
    } finally {
      if (write) setWriting(false);
      if (current()) setBusy(false);
    }
  }

  function load(after?: Page['next']) {
    void run(async current => {
      const result = await listBriefs(db, user, after);
      if (current()) {
        setPage(result);
        setEditing(null);
        heading.current?.focus();
      }
    });
  }

  useEffect(() => {
    heading.current?.focus();
    if (waitingForPrevious) return;
    void run(async current => {
      const locked = await deletionPending(db, user);
      if (!current()) return;
      setDeleting(locked);
      if (!locked && !saving) load();
    });
    return () => { generation.current++; };
  }, [waitingForPrevious]);

  useEffect(() => {
    if (!writing && waitingForPrevious) {
      setTitle(saved?.title ?? '');
      setWaitingForPrevious(false);
    }
  }, [writing, waitingForPrevious, saved]);

  function save(previous: Saved | null) {
    if (!session || blocked) return;
    void run(async current => {
      const result = await changeBrief(db, user, { action: 'save', session, previous, title });
      onSaved(result);
      if (current()) setNotice('Saved to My Briefs. Future changes stay local until you save again.');
    }, true);
  }

  function modify(previous: Saved, action: 'delete' | 'rename') {
    if (action === 'delete' && !window.confirm('Permanently delete “' + previous.title + '” from My Briefs?')) return;
    void run(async current => {
      const result = await changeBrief(db, user, action === 'delete'
        ? { action, previous } : { action, previous, title });
      if (saved?.id === previous.id) onSaved(result);
      if (!current()) return;
      setEditing(null);
      setNotice(result ? 'Brief renamed.' : 'Saved brief deleted. Any open review stays local.');
      const updated = await listBriefs(db, user);
      if (current()) setPage(updated);
    }, true);
  }

  return <main className="library page-inner">
    <span className="intro-kicker">{user instanceof Map ? 'Temporary workspace' : 'Private workspace'}</span>
    <div className="panel-heading">
      <h1 ref={heading} tabIndex={-1}>{saving ? 'Save your brief' : 'My Briefs'}</h1>
      {!saving && <button className="button primary" onClick={onNew}>New brief</button>}
    </div>
    {deleting ? <section className="panel"><h2>Account deletion is incomplete</h2>
      <p>Saving is locked. Confirm your identity in Account to finish removing your briefs and account.</p>
      <a href="#/account">Resume account deletion</a></section> : saving ? <section className="panel">
      {user instanceof Map ? <p>Save up to ten briefs in this tab. Download a PDF to keep a copy after the demo.</p>
        : <p>This saves your source messages, review decisions, edits and questions in your private Firebase workspace for <strong>{user.email}</strong>. PDF files stay on this device.</p>}
      {!session || blocked ? <p role="alert">{!session ? 'Start a review first.' : 'Finish your edit or analyze or clear your reply before saving.'}</p>
        : <form onSubmit={e => {e.preventDefault(); save(saved);}}>
          <label>Brief title<input required maxLength={120} value={title} onChange={e => setTitle(e.target.value)}
            placeholder="e.g. Studio website" disabled={busy} /></label>
          <div className="button-row">
            <button className="button primary" disabled={busy || !title.trim()}>{saved ? 'Save changes' : 'Save brief'}</button>
            {saved && <button type="button" className="button secondary" disabled={busy || !title.trim()} onClick={() => save(null)}>Save as a copy</button>}
          </div>
        </form>}
      <a href="#/">Return to review</a>
    </section> : <>
      <p className="subtle">Only briefs you choose to save appear here. Opening one replaces your current work.</p>
      {page?.rows.map(row => <article key={row.id} className="panel library-row">
        {editing?.id === row.id ? <form onSubmit={e => {e.preventDefault(); modify(row, 'rename');}}>
          <label>New title<input autoFocus required maxLength={120} value={title} disabled={busy} onChange={e => setTitle(e.target.value)} /></label>
          <div className="button-row">
            <button className="button primary small" disabled={busy || !title.trim()}>Update title</button>
            <button className="text-button" type="button" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </form> : <>
          <div><h2>{row.title}</h2><p className="subtle">{row.updated
            ? 'Saved ' + row.updated.toLocaleString() + ' · Revision ' + row.revision : 'This record failed validation.'}</p></div>
          <div className="button-row">
            <button className="button secondary small" disabled={busy || !row.updated} onClick={() => void run(async current => {
              const result = await openBrief(db, user, row.id);
              if (current()) onOpen(result.session, result.saved);
            })}>Open</button>
            <button className="text-button" disabled={busy || !row.updated} onClick={() => {setTitle(row.title); setEditing(row);}}>Rename</button>
            <button className="text-button error-text" disabled={busy} onClick={() => modify(row, 'delete')}>Delete</button>
          </div>
        </>}
      </article>)}
      {page && !page.rows.length && <div className="panel"><h2>No briefs on this page</h2>
        <p className="subtle">Use Save brief from any review to keep it here.</p></div>}
      <div className="button-row">
        <button className="text-button" disabled={busy} onClick={() => load()}>Refresh latest</button>
        {page?.next && <button className="button secondary small" disabled={busy} onClick={() => load(page.next)}>Older briefs</button>}
      </div>
    </>}
    <p role="status">{busy ? 'Connecting to your workspace…' : notice}</p>
    {error && <p className="notice error" role="alert">{error}</p>}
  </main>;
}
