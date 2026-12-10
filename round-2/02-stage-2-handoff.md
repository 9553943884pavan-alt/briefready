# Stage 2 handoff — complete local core workflow

**Status: Stage 2 local acceptance met on 10 December 2026.** BriefReady remains a local Round 2 build. The registered team is **Team_Sharignan**; the solo participant is Thunuguntla Venkata Pavan Kumar. Stage 3 deployment and submission work has not begun.

## What changed

- **Evidence Map:** Exact source spans still require individual inspection and acceptance. Pending source review is separate from missing or unclear decisions. An edited source claim cannot be accepted while the edit exists; restoring a demoted claim clears prior inspection and acceptance. Evidence errors appear as **Unverified proposals** outside the genuine gap count and copied brief. On mobile, source inspection centers the selected phrase and keeps review controls visible; keyboard focus reaches the phrase and returns to its requirement.
- **Scope X-ray:** A bounded page-total check now links conflicting counts for one site, keeps explicit corrections unresolved with both quotes, and avoids linking separately named sites, options, conditions and exclusions. The missing-page supplement is not suppressed by an unrelated style question. Questions are ordered by impact before the five-question cap, and narrow duplicate-date wording is pruned. Removing a question leaves its material decision open. A reviewer can dismiss an immaterial or duplicate gap, with an explicit exclusion disclosure in the copy.
- **Safe Handoff:** The draft and checklist distinguish accepted source facts, pending source review, open decisions, user edits and user additions. A source edit clears copy eligibility. The comparison now labels the **AI-proposed statement**, **exact client wording**, and **your wording** separately. The copied draft labels user wording as needing client confirmation and never treats the suggested About page or edited page count as client-stated scope.
- **Reliability:** The normal path still makes one `openai/gpt-oss-120b` Groq structured-output call, followed by Pydantic and deterministic checks, then human review. A syntactically complete output-limit envelope may be retained as partial only when a usable valid item survives; malformed output returns a sanitized error. Invalid Missing evidence is quarantined, not promoted into a genuine client gap. No database, extra route, Gemini integration or UI runtime library was added.

## F1–F8 local acceptance

| Requirement | Local result and evidence |
|---|---|
| F1 — input and analyze | **Pass.** Live browser `POST /analyze` returned 200 with the exact 100-character example source preserved. Empty/oversized/error handling is covered by tests; a simulated network failure kept the input and offered retry/manual draft. |
| F2 — atomic extraction | **Pass for tested requests.** Live clear and three-page requests separated site total, named pages and copy responsibility. Synthetic tests cover separate site totals, corrections, exclusions and conditional commitments. Model extraction is still fallible. |
| F3 — statuses | **Pass for tested requests.** Live vague `modern`/`ASAP` and absent third page remained open; conflicting page totals became linked Unclear proposals. A later real model output that mixed `modern` into a Confirmed description led to a deterministic review guard and regression tests. |
| F4 — Evidence Map | **Pass.** Quote occurrence, Unicode code-point spans, repeated/overlapping quotes, CRLF, combining marks and emoji have regression coverage. Browser inspection focused the exact mark; acceptance and demotion worked individually. Unverified records cannot be source-backed. |
| F5 — questions | **Pass.** Zero-to-five impact-linked questions are editable, reorderable and removable. Browser removal left the deadline open; question text edits appeared in the copied message. Dismissed mixed-link questions are omitted conservatively because their wording might retain the excluded premise. |
| F6 — brief/checklist | **Pass.** Record-derived sections show accepted, pending, open and user wording separately. The missing third page stayed `To be confirmed` after question removal. |
| F7 — provenance | **Pass.** Browser edit of an accepted three-page claim removed it from source-backed scope; `Five-page website` appeared as `User edited — client confirmation needed`. An added About page was labeled `User added — client confirmation needed`. Original evidence remained inspectable. |
| F8 — copy | **Pass for clipboard invocation.** Both preview strings exactly matched the strings passed to `navigator.clipboard.writeText` in browser automation. The final brief check again matched byte-for-byte and excluded the edited page count from source-backed scope. Direct operating-system clipboard readback was unavailable; selectable preview remains on clipboard failure. |

## Verification record

**Before edits:** 36 backend tests, 9 frontend tests, Ruff lint/format, Python dependency check, TypeScript and Vite build all passed. The pre-edit browser flow returned a real Groq result for the approved synthetic example, with four Confirmed candidates, three open decisions and three questions; no console error or failed request was observed.

**After integration:** `backend/.venv/Scripts/python.exe -m pytest tests -q` passed **69 tests**; Ruff lint and format checks passed, and `pip check` found no broken requirements. `frontend/npm test` passed **14 tests**; `npm run build` passed TypeScript and Vite. `git diff --check` passed. The Python coding standards skill's optional auditor reported **zero errors/warnings** for the new `page_scope.py`; its full-app diagnostic flagged two pre-existing fixed URL literals and style heuristics, which were reviewed rather than turned into unrelated configuration work.

**Real Groq probes, all synthetic inputs:** A clear request returned 200/complete with seven proposed Confirmed records, two Missing decisions and two questions. The approved vague request returned 200/complete with four Confirmed, two Unclear, one Missing and three questions. A same-site three-versus-five-page request returned 200/partial with two linked Unclear page totals and two questions. A subsequent live browser request after the final corrections returned 200/complete with four Confirmed candidates, three open decisions and three questions. These are individual observations, not measured accuracy or guaranteed model behavior. One earlier ambiguous output incorrectly put `modern` into a Confirmed description; the new regression guard demotes that mixed wording for review.

**Browser:** The integrated journey covered Analyze → inspect exact source → accept/demote → edit/remove questions → edit/add draft wording → compare evidence → preview/copy. At 1440px desktop, 820px tablet and 390px mobile, no horizontal overflow was observed. On mobile, a selected source mark was centered, Tab reached **Accept source claim**, and keyboard activation of **Back to requirement** focused the correct article. The final browser console had zero errors and its `/analyze` request returned 200. A deliberate browser-only fetch rejection showed a non-destructive error and **Manual draft — no AI analysis performed**, with the original source preserved and no accepted source facts. The error injection was a UI test, not a provider outage.

Actual browser captures: [desktop evidence review](stage2-desktop-evidence.png), [edited wording comparison](stage2-desktop-handoff.png), [tablet layout](stage2-tablet.png), [mobile layout](stage2-mobile.png), [mobile source inspection](stage2-mobile-evidence.png).

## Tools, assistance and scope

PowerShell, Python, Ruff, pytest, Node, TypeScript, Vite and Playwright MCP were used for implementation and checks. The frontend worker used Design + Repo Workbench/Design Inspiration searches, the Shadcn audit checklist and Magic UI registry search to guide a restrained CSS/native-control pass; no Shadcn, Magic UI or Aceternity runtime dependency was imported. The Python coding standards and FastAPI skills guided backend edits. Two scoped coding subagents owned backend and frontend files, and an independent read-only subagent found consequential edge cases. A later backend follow-up hit the agent credit limit; the main agent completed and retested the last two audit fixes. The main agent owned the shared contract, browser verification, integration and handoff.

The public API response shape is unchanged. `GET /health` and `POST /analyze` remain the only application routes. Review state is local to one browser session. Gemini remains disabled and no paid inference is used.

## Remaining limits and Stage 3 prerequisites

- Exact quotations and the bounded English page-count checks cannot prove semantic support. Other conflicts, irrelevant model gaps or misleading paraphrases can still occur; human inspection and client confirmation remain necessary.
- Provider output varies. Free-tier availability, account quotas, structured-output errors and latency can affect a live demonstration. There is no automatic second call or retry loop.
- Clipboard API arguments were verified against the preview; an independent operating-system clipboard read was not obtained. The copy failure path leaves preview text selectable.
- This is not yet publicly deployed. Stage 3 must verify a signed-out judge journey, public repository access, hosting behavior, mobile/keyboard polish and updated submission material. These are prerequisites for Round 2 submission, not claims of Stage 2 completion.

**Stop point:** Stage 2 local acceptance is complete. Do not start Stage 3 without a new instruction.
