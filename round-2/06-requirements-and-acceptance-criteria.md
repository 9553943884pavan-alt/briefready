# Round 2 requirements and acceptance criteria

**Source of truth:** [MVP F1–F8](../product/03-mvp-product-specification.md), [corrected data contract](../ml-research/03-ai-pipeline-and-data-contract.md), [backend API](../backend/02-api-and-data-contract.md), [design handoff](../design/05-frontend-handoff.md), and the latest organizer Round 2 instruction. This is an implementation checklist, not an assertion of test results.

| ID | Required outcome | Observable acceptance gate |
|---|---|---|
| F1 | Paste/analyze one request | Nonempty request reaches a **real Groq call**; immutable original remains visible. Empty/oversized/errors retain input. |
| F2 | Atomic extraction | Separate deliverables, features, constraints, dates and owners where explicitly present; no merged invented commitment. |
| F3 | Confirmed/Unclear/Missing | Vague and conflicting source statements remain Unclear; material absent decisions are Missing and unanswered. |
| F4 / Evidence Map | Exact evidence and source review | Each candidate quote matches its exact source occurrence; click/focus highlights it; only one individually inspected, human-accepted eligible claim becomes source-backed copy. Bad/repeated ambiguous quotes are quarantined. |
| F5 / Scope X-ray | Questions linked to impact | Zero to five nonredundant questions link to existing unresolved items and say which deliverable, owner or date could change. Removing a question does not answer its gap. |
| F6 | Brief + checklist | Record-derived draft/checklist include accepted source facts and `To be confirmed` for material open fields; no guessed third page or date. |
| F7 / Safe Handoff | Origin-preserving edits | Source description/evidence change clears acceptance; edit creates `User edited`, new line `User added`, each labeled `client confirmation needed` in preview and copy. Original source can be compared. |
| F8 | Copy | Exact on-screen preview equals copied draft/checklist; separate client-question copy; clipboard failure leaves selectable text. |

**Cross-cutting acceptance:** one FastAPI `POST /analyze` plus `GET /health`; one Groq call per attempt; Pydantic/JSON validation; stable cross references; zero-based occurrence and Unicode code-point spans, with JS highlight conversion; the original source remains visible in the frontend, but raw source is excluded from error logs and API keys from frontend code; prompt-injection text is treated as data; responsive source access and keyboard focus/return; timeout/429/invalid-output recovery with labeled manual draft. Manual mode is explicitly **no AI analysis performed**.

**Fixed synthetic examples:** complete request; approved three-page example with missing third page, `modern`/`ASAP` and future copy; real conflicting page counts; explicit correction; negation (`no payments`); conditional requirement; repeated quote; emoji/combining mark/CRLF before quote; invalid reference/quote; API timeout/429; prompt injection; user-added About page. Run deterministic fixture tests without quota, then a few separately recorded live Groq probes. Never report a conceptual walkthrough as measured performance.

**Public acceptance:** the deployed URL opens signed out; a judge can paste a new request and finish the workflow without guidance; repository opens signed out and contains setup, env-var placeholders and contribution/AI/reuse disclosure; updated PDF matches observed features. Record failures as well as passes.
