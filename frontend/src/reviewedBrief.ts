import { handoffDraft, handoffQuestions } from './workspace.ts';
import type { Session } from './workspace.ts';

type ReviewedRow = { id: string; text: string; label?: string; quotes?: { label: string; text: string }[] };
export type ReviewedBrief = { schemaVersion: 1; sections: { title: string; rows: ReviewedRow[] }[] };

export function reviewedBrief(session: Session): ReviewedBrief {
  const { manual, accepted, pending, open, user, checklist, exclusions } = handoffDraft(session);
  const questions = handoffQuestions(session).map(({ id, text }) => ({ id, text }));
  return {
    schemaVersion: 1,
    sections: [
      { title: 'Review status', rows: manual ? [{ id: 'manual', text: manual }] : [] },
      { title: 'Accepted scope', rows: accepted.length ? accepted : [{ id: 'no-accepted', text: 'No source claims have been accepted for this draft.' }] },
      { title: 'Pending source review', rows: pending },
      { title: 'Open decisions', rows: open },
      { title: 'User wording', rows: user },
      { title: 'Deliverables checklist', rows: checklist },
      { title: 'Exclusions', rows: exclusions ? [{ id: 'exclusions', text: exclusions }] : [] },
      { title: 'Client questions', rows: questions },
    ].filter(section => section.rows.length > 0),
  };
}
