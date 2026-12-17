# BriefReady 2.0

**Clarity before commitment.** Review a client request, compare follow-up replies and download a brief that distinguishes client wording, open decisions and your own suggestions.

[Open the live workspace](https://briefready-39ui.onrender.com/) · [Round 2 baseline](https://github.com/9553943884pavan-alt/briefready/tree/c9c1e88ca99d84a0d15f4f6ea0394ff1cea4fb02) · [API contract](shared/analysis-contract.md)

**Team_Sharingan** · Thunuguntla Venkata Pavan Kumar · Solo participant, TryHackingMe. Earlier reports and screenshots describe their respective rounds.

## Try BriefReady

For a temporary library, open [Log in](https://briefready-39ui.onrender.com/#/login) and select **Log in as demo** or use the public demo details displayed there. Each visit starts a separate in-memory workspace with up to ten saves. Reloading or exiting clears the demo. Download a PDF first to keep a copy. Demo access never signs in to Firebase. Use a verified personal account to test persistent cloud storage.

The first visit may take a minute while Render wakes up. Reload if the host shows a temporary error. Use synthetic or redacted text. The application sends your request to Groq for analysis.

1. Paste **हमें तीन पेज की वेबसाइट चाहिए। Home और Contact रखें। Design modern हो। जल्दी लॉन्च करें।** Choose English output and **Analyze request**.
2. In **Evidence Map**, inspect each source quote. Accept only claims the words actually support. In **Scope X-ray**, check the unnamed page, timing and what “modern” means. AI proposals can vary or miss a gap.
3. Add a draft line such as “Suggest a print stylesheet for review.” Select **Review client reply**. Check which project details will accompany the next message. Paste **तीसरा पेज About रखो। Launch by 28 December 2026.** Choose **Analyze reply**.
4. Inspect each answer against its own message. Accept supported answers individually. If the comparison is wrong, reject it or leave the question open. A conflict needs an explicit choice. Your added line still requires client confirmation.
5. Open **Safe Handoff**. Check the brief, checklist and questions. Choose **Export PDF → PDF text preview → Generate PDF preview → Download PDF**. Review private excerpts before sharing.

## What changed in Round 3

| Round 2 | Round 3 |
| --- | --- |
| One request | Up to eight replies, each with its own evidence. Partial answers stay open. Replacements retain history. |
| English focus | English, Hindi, Romanized Hindi and mixed input. Choose the language of new analysis without rewriting original quotes. |
| Two copy previews | The same reviewed records drive the PDF. PDFKit, fontkit and locally served Noto fonts render the download in the browser. |

Accounts are optional. Email verification or supported Google sign-in unlocks explicit private saves. **My Briefs** can reopen, rename and delete a review. Unsaved changes disappear on reload or logout. Sign out on shared devices.

## Run locally

Use Python 3.12, Node 24 and a Groq Free key. Copy [the example](.env.example) to `backend/.env` and set `GROQ_API_KEY` there. Keep it out of frontend variables, commits, logs and screenshots.

In PowerShell from the repository root

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

In a second terminal from the root

```powershell
cd frontend
npm ci
npm run dev
```

Open the URL Vite prints, normally http://localhost:5173. The proxy forwards analysis and replies to FastAPI. No Firebase configuration is required for guest mode. Without a Groq key, a manual draft is available after the error. The running site never passes off test fixtures as live inference.

### Test accounts locally

With Java 25 and Node 24, run `npx firebase-tools@16.0.0 emulators:start --only auth,firestore --project demo-briefready` from the root. In the frontend terminal set `$env:VITE_FIREBASE_EMULATORS='true'` before starting Vite on loopback. Use synthetic accounts. Open the verification URL shown by the emulator. With both emulators running, run `node --test tests/firestore.emulator.mjs` in frontend. This tests local rules, including denied cross-account access.

## Architecture and privacy

- React, TypeScript, Vite and CSS power the review. One FastAPI process serves the built site and API over HTTPS on Render Free. The Docker entry point is `deploy/railway_app.py`. The filename is historical.
- Each normal analysis or reply attempt sends one structured request to Groq `openai/gpt-oss-120b`. Pydantic and browser checks validate records, message identity and Unicode code-point spans. Only unchanged, inspected and individually accepted claims with valid evidence enter accepted scope. Exact words can still be misunderstood.
- A reply sends the reply plus active target descriptions and excerpts. The API keeps no project history. Review actions, copy and PDF generation do not call the model. Guest sessions are in memory.
- A verified user's explicit save goes directly to Firestore at `users/{uid}/savedBriefs/{briefId}`. Firebase checks identity. [Rules](firestore.rules) enforce expiry, verification, ownership, revision, field and size constraints. Reopening validates the snapshot again. Deletion through the app removes briefs before the account and retains a UID lock to block delayed writes. Console deletion alone bypasses cleanup.
- For this deployment Render supplies the public Firebase web identifiers in [frontend/.env.example](frontend/.env.example) at Docker build time. The Groq credential stays on the server. For another deployment, use your own Firebase project, rules, authorized domain and OAuth settings. Replace project and origin constants in `cloud.ts`, `Account.tsx` and the backend content security policy before enabling accounts. Never ship a service credential.

## Verification and limits

```powershell
cd backend
.\.venv\Scripts\python.exe -m pytest -q
.\.venv\Scripts\python.exe -m ruff check app tests ../deploy/railway_app.py
.\.venv\Scripts\python.exe -m ruff format --check app tests ../deploy/railway_app.py
.\.venv\Scripts\python.exe -m pip check
cd ..\frontend
npm test
npm run build
npm audit
```

The release candidate passed 143 Python and 49 frontend tests. A separate Firestore rules test ran with emulators. These checks cover selected cases and do not establish model accuracy. A live synthetic mixed-language test surfaced a page name mistaken for a change in total. The release adds page-list checks and holds back a mislinked ordinal answer for review.

Shared process limits are two simultaneous calls, eight attempts per minute and 80 per rolling day. Restart resets counters. Groq may throttle earlier or return an invalid response. Keep the request and retry after the indicated wait. The health endpoint only tests liveness. PDF limits include 12 A4 pages and 32,000 UTF-16 units. Unsupported scripts or missing fonts can prevent export. Text copy remains available.

Next priorities are broader tests for conditional language and page names, keyboard and screen-reader checks of exported documents, and better recovery from shared quota limits.

## Contribution and reuse

The solo participant directed product scope, review and integration. OpenAI Codex and scoped agents provided substantial implementation, design, testing, deployment and documentation assistance. The repository builds on the team's Round 2 application. The public history preserves selected implementation milestones with GitHub no-reply contact metadata. Fixtures are synthetic. No custom training or external dataset was used. Dependency versions are in the manifests and lockfile. Font licences are in [frontend/public/fonts](frontend/public/fonts).
