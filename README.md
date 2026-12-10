# BriefReady

**Clarity before commitment.** BriefReady turns one pasted project request into a reviewable draft brief. The website shows proposed requirements beside their exact source wording, identifies decisions that remain open, and keeps reviewer additions separate from what the client said.

This repository contains the Round 1 planning record and the Round 2 implementation. The current registered team is **Team_Sharignan**; the submitted Round 1 PDF used the earlier team name **The_King**. The solo participant is Thunuguntla Venkata Pavan Kumar.

**Public demo:** [briefready-39ui.onrender.com](https://briefready-39ui.onrender.com/) · [Public source](https://github.com/9553943884pavan-alt/briefready). The demo runs on one Render Free Docker web service; its first visit after idle may take longer. Try only synthetic or redacted requests.

## What the website does

1. Paste one project request or try the clearly labeled synthetic example. The example uses the same live Groq analysis as a new request.
2. **Evidence Map:** inspect the exact source wording for each proposed requirement and accept it individually only when it supports the claim.
3. **Scope X-ray:** see missing, vague, or conflicting decisions and up to five editable client questions tied to their possible impact.
4. **Safe Handoff:** edit the brief and checklist, compare changes with the source, then preview and copy the draft and questions separately. User edits and additions remain labeled as needing client confirmation.

## Local development setup

Requirements: Python 3.12 and Node.js 24 or compatible current versions. Use a Groq **Free** API key for live analysis. Copy [`.env.example`](.env.example) to `backend/.env`, replace the placeholder value, and keep that file local. The key is read only by the Python backend. Never place it in frontend environment variables, source code, commits, screenshots, or shared logs.

In one terminal:

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

In a second terminal:

```powershell
cd frontend
npm install
npm run dev
```

Open the local URL printed by Vite, normally `http://localhost:5173`. The development server forwards analysis requests to the local backend. `GET http://127.0.0.1:8000/health` checks process liveness only; it does not prove Groq access.

The checked-in [shared fixture](shared/analysis.fixture.json) is synthetic data for development and tests. The running Analyze action must use the real backend and Groq call. If the key is unavailable, the app should show an error and a labeled manual draft option, never silently use fixture output.

## Architecture and scope

React, Vite, TypeScript, and CSS form one responsive page. FastAPI and Pydantic validate a single Groq structured response, exact quotes, and source spans. The browser holds review/edit state for the current session and derives two copy previews. There is no database, account system, or project history.

Only a valid, unchanged, individually inspected and accepted **Source Confirmed** item may appear in the source-backed portion of the copied brief. Pending source review and unresolved decisions remain separately labeled. Reviewer edits and additions retain **client confirmation needed** labels. Invalid evidence appears only as an unverified proposal and is excluded from the copied brief. The [implementation contract](shared/analysis-contract.md) fixes the API shape.

The public demo uses one Docker service to serve the compiled frontend and API from the same HTTPS origin. `Dockerfile` and `deploy/railway_app.py` provide that build; `GET /health` checks service liveness. The backend has a small per-process limit of two concurrent analyses, eight attempts per minute, and 80 per day to protect the free quota. A restart resets those counters. This is not a distributed abuse barrier.

## Tests

```powershell
cd backend
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe -m pytest -q
.\.venv\Scripts\python.exe -m ruff check app tests
.\.venv\Scripts\python.exe -m ruff format --check app tests

cd ..\frontend
npm test
npm run build
```

Stage 3 local checks passed **72 backend tests**, **15 frontend tests**, Ruff lint/format, Python dependency checks, and the TypeScript/Vite build. A local live synthetic browser request returned a sanitized HTTP 502 on the first attempt and succeeded on the user-triggered retry. The original request stayed intact. The public site then returned HTTP 200 from real Groq analysis; a fresh signed-out browser session completed source inspection, individual acceptance, question and brief editing, original comparison, and both copy actions. Each clipboard-write invocation equaled its visible preview. Desktop/tablet/mobile layouts were checked locally. These are bounded observations, not an accuracy claim.

See the [Stage 2 handoff](round-2/02-stage-2-handoff.md) for the earlier core acceptance record. Stage 1 remains in its [earlier handoff](round-2/01-stage-1-handoff.md).

## Known limits and next round

The model can propose a misleading interpretation even when a quote matches. The user must review each source claim and confirm open decisions with the client. Groq free-tier rate limits, latency, and occasional invalid structured responses can interrupt analysis; a manual draft is available and clearly labeled as having no AI analysis. The website does not store sessions on the server. Use synthetic or redacted requests because the AI provider receives pasted text.

Client-reply reconciliation, focused Hindi/mixed-language requests, and provenance-preserving PDF export are proposed for Round 3. They are not part of this Round 2 implementation.

## Contribution and reuse

This is a solo participant project. Codex subagents assisted with implementation, UI refinement, documentation, and verification under the participant's direction. The code uses the open-source libraries named in each package manifest. No external code repository or dataset has been copied into the runtime application. The public release preserves selected development milestones and dates while using the participant's GitHub no-reply address for commit contact metadata.
