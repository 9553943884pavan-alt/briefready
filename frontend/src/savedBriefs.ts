import {
  collection, doc, getDocFromServer, getDocsFromServer, limit, orderBy, query, runTransaction,
  serverTimestamp, startAfter, Timestamp,
} from 'firebase/firestore';
import type { DocumentSnapshot, Firestore, QueryDocumentSnapshot } from 'firebase/firestore';
import type { User } from 'firebase/auth';
import type { Session } from './workspace.ts';
import { restoreSession, serializeSession } from './snapshot.ts';

export type Saved = { id: string; title: string; revision: number };
export type Page = { rows: (Saved & { updated: Date | null })[]; next?: QueryDocumentSnapshot };
export class BriefError extends Error {}
// Each demo login gets a fresh in-memory library, never a Firebase identity.
export type DemoBriefs = Map<string, Saved & { updated: Date; snapshotJson: string }>;
export type Reader = User | DemoBriefs;

function folder(db: Firestore, user: User) {
  if (!user.emailVerified) throw new BriefError('Verify your email before accessing saved briefs.');
  return collection(db, 'users', user.uid, 'savedBriefs');
}

function metadata(record: DocumentSnapshot) {
  const data = record.data();
  if (!data || data.schemaVersion !== 2 || typeof data.title !== 'string' || !data.title.trim()
    || data.title.length > 120 || !(data.updatedAt instanceof Timestamp) || !(data.createdAt instanceof Timestamp)
    || !Number.isSafeInteger(data.saveRevision) || data.saveRevision < 1 || typeof data.snapshotJson !== 'string') {
    throw new BriefError('This brief is missing or incompatible. Your local work is unchanged.');
  }
  return { id: record.id, title: data.title, revision: Number(data.saveRevision), updated: data.updatedAt.toDate() };
}

export async function listBriefs(db: Firestore, user: Reader, after?: QueryDocumentSnapshot): Promise<Page> {
  if (user instanceof Map) return { rows: [...user.values()].reverse() };
  const page = await getDocsFromServer(query(folder(db, user), orderBy('updatedAt', 'desc'),
    ...(after ? [startAfter(after)] : []), limit(10)));
  const rows = page.docs.map(record => {
    try { return metadata(record); }
    catch {
      return { id: record.id, title: 'Incompatible brief', revision: record.get('saveRevision'), updated: null };
    }
  });
  return { rows, next: page.size === 10 ? page.docs.at(-1) : undefined };
}

export async function deletionPending(db: Firestore, user: Reader) {
  if (user instanceof Map) return false;
  return (await getDocFromServer(doc(db, 'users', user.uid))).exists();
}

export async function openBrief(db: Firestore, user: Reader, id: string) {
  if (user instanceof Map) {
    const record = user.get(id);
    if (!record) throw new BriefError('This demo brief is no longer available.');
    return { session: restoreSession(record.snapshotJson), saved: record };
  }
  const record = await getDocFromServer(doc(folder(db, user), id));
  const saved = metadata(record);
  try {
    return { session: restoreSession(record.get('snapshotJson')), saved };
  } catch {
    throw new BriefError('This review failed validation. Your current work is unchanged.');
  }
}

type Change = { action: 'save'; previous: Saved | null; title: string; session: Session }
  | { action: 'rename'; previous: Saved; title: string }
  | { action: 'delete'; previous: Saved };

export async function changeBrief(db: Firestore, user: Reader, change: Change): Promise<Saved | null> {
  const { previous } = change;
  const title = change.action === 'delete' ? '' : change.title.trim();
  if (change.action !== 'delete' && (!title || title.length > 120)) throw new BriefError('Use a title of 1 to 120 characters.');
  const revision = (previous?.revision ?? 0) + 1;
  let snapshotJson: string | undefined;
  if (change.action === 'save') {
    try {
      snapshotJson = serializeSession(change.session);
    } catch {
      throw new BriefError('This review could not be validated or exceeds 256 KiB. Keep a copy or download the PDF.');
    }
  }
  if (user instanceof Map) {
    const id = previous?.id ?? crypto.randomUUID();
    const stored = user.get(id);
    if (stored?.revision !== previous?.revision) throw new BriefError('Reopen the current demo brief first.');
    if (!previous && user.size >= 10) throw new BriefError('The demo holds ten briefs. Delete one to save another.');
    if (change.action === 'delete') {
      user.delete(id);
      return null;
    }
    const snapshot = snapshotJson ?? stored?.snapshotJson;
    if (!snapshot) throw new BriefError('This demo brief is no longer available.');
    user.delete(id);
    user.set(id, { id, title, revision, updated: new Date(), snapshotJson: snapshot });
    return { id, title, revision };
  }
  const target = folder(db, user);
  const ref = previous ? doc(target, previous.id) : doc(target);
  return runTransaction(db, async tx => {
    const record = await tx.get(ref);
    if (previous ? record.get('saveRevision') !== previous.revision : record.exists()) {
      throw new BriefError('The saved version changed. Reopen it or save a separate copy of your work.');
    }
    if (change.action === 'delete') {
      tx.delete(ref);
      return null;
    }
    const fields = { title, saveRevision: revision, updatedAt: serverTimestamp() };
    if (previous) tx.update(ref, snapshotJson ? { ...fields, snapshotJson } : fields);
    else tx.set(ref, { ...fields, snapshotJson, schemaVersion: 2, createdAt: serverTimestamp() });
    return { id: ref.id, title, revision };
  });
}

export async function deleteLibrary(db: Firestore, user: User) {
  const briefs = folder(db, user);
  const marker = doc(db, 'users', user.uid);
  // Block concurrent saves from other tabs, even if cleanup stops halfway.
  await runTransaction(db, async tx => {
    if (!(await tx.get(marker)).exists()) tx.set(marker, { deleting: true });
  });
  for (;;) {
    const page = await getDocsFromServer(query(briefs, limit(10)));
    if (page.empty) return;
    await runTransaction(db, async tx => {
      for (const record of page.docs) tx.delete(record.ref);
    });
  }
}
