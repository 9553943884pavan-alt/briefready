import type { Dispatch } from 'react';
import type { OutputLanguage } from './analysis.ts';
import type { Action } from './workspace.ts';

type Props = { value: OutputLanguage; busy: boolean; dispatch: Dispatch<Action> };

export function LanguageChoice({ value, busy, dispatch }: Props) {
  return <div className="language-choice">
    <div>
      <label htmlFor="output-language">Output language</label>
      <p id="language-hint">For the next analysis and new questions. Quotes stay in the original language.</p>
    </div>
    <select id="output-language" aria-describedby="language-hint" value={value} disabled={busy}
      onChange={event => dispatch({ type: 'outputLanguage', language: event.target.value as OutputLanguage })}>
      <option value="en" lang="en">English</option>
      <option value="hi" lang="hi">हिन्दी</option>
      <option value="hi-Latn" lang="hi-Latn">Romanized Hindi</option>
    </select>
  </div>;
}
