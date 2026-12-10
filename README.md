# BriefReady

**Clarity before commitment.** BriefReady turns one pasted project request into a reviewable draft brief. The website shows proposed requirements beside their exact source wording, identifies decisions that remain open, and keeps reviewer additions separate from what the client said.

This repository contains the Round 1 planning record and the Round 2 implementation. The current registered team is **Team_Sharignan**; the submitted Round 1 PDF used the earlier team name **The_King**. The solo participant is Thunuguntla Venkata Pavan Kumar.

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

See the [Stage 2 handoff](round-2/02-stage-2-handoff.md) for the latest observed results, known limits and the next gate. Stage 1 remains recorded in its [earlier handoff](round-2/01-stage-1-handoff.md).

## Contribution and reuse

This is a solo participant project. Codex subagents assisted with implementation and verification under the participant's direction. The code uses the open-source libraries named in each package manifest; the Round 1 research and PDF source are preserved under `research/`, `product/`, `architecture/`, and `submission/`. No external code repository or dataset has been copied into the runtime application.
