# Stage 3 handoff — refinement and public release

**Status on 10 December 2026:** UI and local release checks passed. The public source repository is verified; Railway deployment is being connected and must still pass a signed-out, real-AI browser journey. This file will be finalized only after that check. The registered team is **Team_Sharignan**. The solo participant is Thunuguntla Venkata Pavan Kumar.

## Release locations

- Public source: [BriefReady on GitHub](https://github.com/9553943884pavan-alt/briefready). Anonymous HTML and Git `main` access returned 200. The public release replays the development milestones with a GitHub no-reply contact address; the local master history was not published unchanged.
- Public website: **pending Railway deployment and signed-out workflow test**.
- Local source commit: `cee76d9` (follow-up Python readability change pending a new commit). Public mirror `main`: `a1a84251e107fcf37a9b408c3ad8b4f0c90d2cec` before any later release updates.
- Updated Round 2 document: [six-page draft](../submission/BriefReady_Round2_Draft.pdf), with [editable HTML](../submission/BriefReady_Round2_Draft.html). It explicitly marks public deployment pending and is not the final submission PDF.

## Product and architecture

The final local UI retains F1–F8 and exactly three signatures. **Evidence Map** links each proposal to the exact client words and requires per-item human acceptance. **Scope X-ray** distinguishes unclear, missing and conflicting decisions and connects concise client questions to possible scope impact. **Safe Handoff** keeps accepted source facts, open decisions and user edits/additions separately labeled in the exact copy preview. No unseen bulk approval was added.

Stage 3 added a clearer entry screen with a one-click, explicitly synthetic example that uses real AI, a stronger review hierarchy and progress cues, paired desktop work panels, responsive layouts, improved question fields, provenance comparison, and more legible loading/error/manual guidance. The approved ivory, teal, dark ink, Inter and Source Serif 4 identity remains. Reduced motion is respected. The UI still uses native controls and CSS without a component-library dependency.

The deployment image uses a Node build stage and a Python runtime stage. One FastAPI process serves the built Vite interface and the existing `GET /health` and `POST /analyze` API on the same HTTPS origin. A normal analysis uses one structured Groq `openai/gpt-oss-120b` call, then Pydantic, deterministic evidence checks, individual human review, and local record-derived copy. No database, authentication, Gemini fallback, paid inference, RAG or additional runtime agents were added. A best-effort in-process gate allows two active analyses, eight attempts per minute and 80 per day; counters reset with the process. The Groq key remains in a server-only Railway variable.

## Checks observed

| Check | Result |
|---|---|
| Backend regression | 72 tests passed; Ruff lint and formatting passed; `pip check` passed. The new gate and deployment entrypoint passed the Python coding standards skill's strict AST audit with zero findings. |
| Frontend regression | 15 tests passed; TypeScript and Vite production build passed. |
| Linux container rehearsal | The image built and ran as UID 10001. `/`, `/health` and built JS returned 200; missing assets returned 404; missing-key `/analyze` returned a sanitized 503. No `.env` entered the image. |
| Local browser journey | A first real synthetic analysis returned a sanitized 502. The user-triggered retry returned a complete review with four proposed Confirmed claims and three open decisions. Individual source inspection/acceptance, an edited page total, a user-added About page, original comparison, exact preview and both copy actions worked. |
| Copy verification | Each browser clipboard-write invocation exactly equaled its visible preview. The edited five-page total was absent from source-backed scope, and the missing third page remained open. Direct operating-system clipboard readback was unavailable. |
| Responsive and accessibility | At 1440px, 820px and 390px there was no horizontal overflow. Mobile source selection focused the exact quote; the keyboard return behavior had passed Stage 2 and its logic was unchanged. A desktop entry Lighthouse run scored 100 for accessibility and 100 for best practices; this is one local entry-page audit, not a claim about every state. |
| Safe failure | A synthetic browser-only network failure retained the original source and offered retry/manual mode. Manual mode said no AI analysis was performed and did not create accepted source facts. |

Five additional bounded live local probes used **synthetic** inputs after fixture checks. Complete: HTTP 200/complete in 3.0 s, six Confirmed proposals, no questions. Conflict: HTTP 200/complete in 6.9 s, three Confirmed, two Unclear, one Missing and two questions. Incomplete: HTTP 200/partial in 3.6 s with three validation warnings. Ambiguous: HTTP 200/complete in 3.0 s with two Unclear, one Missing and three questions. Exclusion/condition: HTTP 200/partial in 4.3 s with one validation warning. These observations show that the path runs and flags some uncertainty; they are not accuracy percentages or proof that every interpretation is correct.

Browser evidence: [entry desktop](stage3-entry-desktop-final.png), [entry mobile](stage3-entry-mobile-final.png), [review desktop](stage3-workspace-desktop-final.png), [review tablet](stage3-workspace-tablet-final.png), [review mobile](stage3-workspace-mobile-final.png), [mobile evidence inspection](stage3-mobile-evidence-final.png), and [source comparison plus exact preview](stage3-handoff-desktop-final.png). The local error capture was produced with a synthetic fetch rejection, not a real provider outage.

## Scope, assistance and remaining gate

The main agent integrated the release. Four scoped subagents handled UI refinement, hosting/repository preparation, draft PDF production and independent read-only audit. The audit found a misleading wait time when minute and daily demo budgets overlapped and two low-contrast focus/control borders; these were corrected and the tests rerun. The visual agent could not access the design-resource plugins in the current tool catalog, so the team used the approved design specifications, browser screenshots, CSS and native controls. PowerShell, Python, Ruff, npm/Vite, Docker, Playwright, Chrome DevTools/Lighthouse, GitHub CLI and the Railway connector were used. The PDF skill guided the six-page draft.

The remaining release gate is a public Railway URL that opens signed out and completes **new request → real Groq analysis → inspect/accept/demote → edit questions and brief → preview → copy**. Verify the cold start and note the free service's sleep/usage limits. Confirm the exact public URL, deployed commit, final repository access and browser/network results here. Update the PDF with observed public facts, then hand Stage 4 only the verified links and the correct team name. Do not submit the official form in Stage 3.

The three genuine Round 3 additions remain **client-reply reconciliation**, **focused Hindi/mixed-language request support**, and **provenance-preserving PDF export**. They are not implemented in Round 2.
