# Stage 1 handoff — working local BriefReady slice

**Status: Stage 1 acceptance met on 10 December 2026.** This handoff describes observed local behavior. It does not claim public deployment or Stage 2 completion. Team: **Team_Sharignan**, solo participant Thunuguntla Venkata Pavan Kumar. The submitted Round 1 PDF used the prior team name The_King.

## What runs

- `frontend/`: React 19, Vite 8, TypeScript, plain CSS and native controls. The input sends one request to the backend. The review page keeps the exact original source visible, groups Confirmed candidates from Unclear/Missing decisions, shows exact quotations and impact-linked questions, and derives a brief/checklist and two selectable copy previews from current local state.
- `backend/app/`: Python, FastAPI, Pydantic and the official Groq SDK. Only `GET /health` and `POST /analyze` are application routes. A normal analysis attempt makes one `openai/gpt-oss-120b` strict structured-output call, with SDK retries disabled. The backend owns input limits, source snapshot, IDs, quote occurrence/spans, reference checks, warnings, error mapping and initial views. The browser owns inspection, acceptance, edits, question controls and copied text. There is no database or account system.
- `shared/analysis-contract.md` and `shared/analysis.fixture.json`: one implementation contract and one clearly synthetic fixture. The fixture is used by tests; the live Analyze button never substitutes it for AI output.

**Copy invariant:** Only a valid, unchanged, individually inspected and human-accepted `Source + Confirmed` record enters the source-backed copied section. Editing and then reverting a source row clears earlier acceptance. User edits/additions stay labeled **client confirmation needed**. A material open decision remains **To be confirmed** after its question is removed. Invalid evidence and its dependent question are quarantined.

## Exact local startup

Copy the root `.env.example` to `backend/.env`, replace the placeholder with a Groq **Free** key, and keep both `.env` locations ignored. In this workspace, the participant already placed a key in root `.env`; it was copied to ignored `backend/.env` without showing the value. No key is needed in the frontend.

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

In another PowerShell terminal:

```powershell
cd frontend
npm install
npm run dev -- --host 127.0.0.1
```

Open `http://127.0.0.1:5173/`. The Vite development proxy forwards `/analyze` and `/health` to `http://127.0.0.1:8000`. `GET /health` confirms process liveness only. The environment running these checks needed authorized outbound HTTPS; a restricted shell returned a connectivity error before the provider could be reached.

## Observed acceptance checks

| Check | Result observed |
|---|---|
| Backend health/OpenAPI | `GET /health` returned `200 {"status":"ok"}`; OpenAPI exposed `/health` and `/analyze`. |
| Real provider path | The final browser run sent the approved three-page synthetic request to the local API and returned a live Groq result. The exact source was preserved. It showed **4 Confirmed candidates, 2 Unclear terms, 1 Missing third-page decision and 3 questions**. These are observations of one run, not measured accuracy or guaranteed future outputs. |
| Evidence and acceptance | Browser source inspection highlighted the exact phrase. The draft had no source-backed claim before acceptance; one inspected, accepted website claim then appeared there. |
| Editing and copy | Adding “About page” appeared as **User added — client confirmation needed**. Editing an accepted three-page row to five pages removed it from source-backed scope and labeled the replacement **User edited — client confirmation needed**. Both copy buttons reported success; the selected previews contained the origin and unresolved labels. The preview and copy controls use the same projection functions, but browser clipboard readback was unavailable, so exact clipboard bytes were not independently observed. |
| Open decisions | Removing the third-page question reduced the question count while the third-page decision remained in the draft. |
| Failure recovery | With the local backend unavailable, the browser retained the exact input, offered a retry and opened **Manual draft — no AI analysis performed**, with no source-backed claims. An intermittent live provider `400` was surfaced as sanitized, retryable `502`, not a fabricated analysis. |
| Mobile | At 390px viewport width, source and review remained accessible and `document.documentElement.scrollWidth` stayed within the viewport. |
| Automated checks | Backend: **36 passed**; Ruff lint and format checks passed; `pip check` found no broken requirements. Frontend: **9 passed**; TypeScript and Vite production build passed. |
| Secret handling | Both `.env` paths are Git-ignored. Source scan found zero Groq key-like prefixes in app code/docs. API errors and tested logs omit key, raw request and provider body. |

An independent final read-only audit reran the 36 backend and 9 frontend tests and found **no remaining Stage 1 blocker** after the recorded fixes. It retained the general same-project contradiction limit below for Stage 2.

Screenshots from actual browser checks: [complete live analysis](stage1-live-analysis.png), [edited handoff example](stage1-workspace.png), [mobile viewport](stage1-mobile.png). The edited screenshot captures a separate partial live response and is not the final provider result. The local development URL is available while both terminals remain running; no public website exists yet.

## Tests and repo history

```powershell
cd backend
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe -m pytest -q
.\.venv\Scripts\python.exe -m ruff check app tests
.\.venv\Scripts\python.exe -m ruff format --check app tests
.\.venv\Scripts\python.exe -m pip check

cd ..\frontend
npm test
npm run build
```

Git history preserves the Round 1 research/PDF and records the Stage 1 contract, backend and frontend separately. The backend implementation commit is `4637e6b`; the frontend implementation commit is `3f02824`. Future commits should use the configured participant name and supplied institutional email. Codex agents assisted; see [the change log](09-implementation-change-log.md) for actual changes and deviations.

## Tools and delegation actually used

Read the `codex-multi-agent`, `python-coding-standards`, `fastapi`, PDF and Playwright CLI skills. Context7 supplied current Groq SDK, FastAPI, Pydantic, React and Vite API details; official Groq documentation verified the model ID, strict output support and published free limits. PowerShell ran environment, test and Git commands. The Playwright MCP exercised the real browser. The Shadcn + Magic UI plugin's component audit checklist guided imports/dependencies/TypeScript/browser checks; no Shadcn, Magic UI or Aceternity UI runtime component was added. A read-only contract agent fixed the shared shape; backend and frontend coding agents owned separate folders; an independent read-only audit found safety cases that were corrected. The main agent integrated, tested live, reviewed screenshots, kept scope and wrote the handoff.

## Remaining limits and Stage 2 prerequisites

- Groq proposals vary between calls. One browser call returned a partial result after invalid evidence; another provider request returned a retryable structured-output failure. The app quarantines those results and offers recovery, but exact quotes do not prove semantic support. Human review remains necessary.
- General conflict detection still depends on model conflict links and a limited quantity/qualifier guard. In a synthetic mocked case, two different page counts without model conflict links remained separate pending Confirmed candidates. Stage 2 should add a narrowly scoped same-project contradiction check without falsely linking counts for distinct sites.
- The missing-page supplement is intentionally conservative; it requires a clear page total and separately evidenced named pages. Other missing decisions still depend on the model and human review.
- Stage 2 should extend the failure-mode fixture matrix, keyboard/contrast checks and question relevance review while preserving the single-call architecture. Public hosting, signed-out judge access and updated submission materials belong to the later planned stages. Gemini stays disabled.
- The CSS names Inter and Source Serif 4 with system fallbacks. Font loading on a judge's device has not yet been guaranteed or optimized; visual polish can be handled after the core path remains stable.

**Stop point:** Stage 1 local acceptance is complete. Do not start Stage 2 from this handoff without the next user instruction.
