# Ask your documents

Sign up, upload documents (PDF, `.txt`, `.md`) and ask questions in plain language. Every answer cites the exact passage and page it came from, and when the documents don't support an answer, the app says so instead of guessing.

**Stack:** Next.js + Tailwind (frontend) · Express + TypeScript (backend) · Supabase (Postgres + pgvector via Supabase JS) · Google Gemini (extraction, embeddings, answers).

## Run it

```bash
cp .env.example .env          # set GEMINI_API_KEY and JWT_SECRET
```

Open the app at `http://localhost:3000` (use `localhost` consistently; the session cookie is `SameSite=Lax`).

Create a Supabase project, then run [`backend/migrations/001_init.sql`](backend/migrations/001_init.sql) in the Supabase SQL Editor. Set `SUPABASE_URL` and the server-only `SUPABASE_SERVICE_ROLE_KEY` from the project API settings. Never expose the service role key in the frontend.

```bash
cd backend  && npm ci && SUPABASE_URL=https://…supabase.co SUPABASE_SERVICE_ROLE_KEY=… GEMINI_API_KEY=… JWT_SECRET=… npm run dev
cd frontend && npm ci && npm run dev
```

Tests: `cd backend && npm test`. To include database integration tests, set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` to a disposable Supabase project; tests create uniquely named accounts and delete only those test accounts.

> **Privacy warning, read before using real documents.** On Gemini's *unpaid* tier Google may use submitted content to improve its products, and humans may review it. Use a key from a project with **Cloud Billing enabled** (paid terms: not used to improve products). See "Risks".

## How it works

```
upload ─► validate (magic bytes, size, quota, duplicate) ─► 202 + background job
          PDF ─► split into 6-page slices ─► Gemini transcribes to Markdown (tables kept)
              ─► cross-check numbers vs the PDF's own text layer ─► warnings
          chunk (page-bounded, table-aware) ─► embed (768-d) ─► ONE transaction:
          insert chunks + mark ready + hard-delete the version this replaces

question ─► (rewrite follow-ups as standalone) ─► embed ─► vector + keyword search,
            both filtered by user_id INSIDE the SQL ─► fuse (RRF) ─► top 8 chunks
         ─► Gemini answers as JSON {answerable, answer, citations[{source, verbatim quote}]}
         ─► SERVER verifies every quote exists in the cited chunk ─► answer, or a refusal
```

## How each thing users told us is handled

| Early-user need | What the code does |
|---|---|
| "A wrong answer is worse than no answer. Show me where it came from." | The model must return verbatim quotes; `chat/grounding.ts` rejects the *whole* answer if any cited quote isn't in a retrieved chunk. Refusal is a first-class result with three distinct reasons. The UI shows quote, file, page and the full passage. Answers are not streamed, so unverified text is never shown. |
| "My documents are private." | Every query filters by `user_id` inside the SQL (retrieval, list, delete, replace). `chunks.user_id` is stored redundantly so a bad join can't widen results. The integration test proves another user's text never reaches retrieval *or the prompt*. No chat history or original files are stored server-side. |
| "I upload newer versions." | Same filename, or "Upload new version" on a document. The old version is hidden from retrieval **in the same transaction as the upload**, then hard-deleted when the new one is ready. If the new one fails, the old one is restored. Exact duplicates are rejected. |
| "Long PDFs full of tables." | Gemini reads each page range natively and emits Markdown tables. Chunks never split a table mid-row (long tables split by row with the header repeated). Numbers are cross-checked against the PDF text layer. |
| "Written by other people." | Document text is delimited, declared untrusted in the prompt, and the model has no tools. Output is rendered as plain text (no Markdown/HTML/images), so a document can't exfiltrate via links or inject UI. Quote verification stops invented evidence. Instruction-like text is flagged on the document. |
| "When I delete something it's gone." | `DELETE` removes the row; chunks (text + embedding) cascade. Originals are never persisted. PDFs go to Gemini inline, not the Files API, so nothing lingers there for us to chase. Caveats under "Risks". |

## One place the AI was wrong

I asked the AI to write the upload code. It checked the file type using the browser's `Content-Type` header, so any file could be uploaded as long as the client labelled it `application/pdf`.

I found the problem by renaming an `.exe` file to `report.pdf` and uploading it. The app accepted it and failed later during processing, with a confusing error.

I fixed it by making the server inspect the file's actual contents instead of trusting the client. A PDF must start with `%PDF-`; `.txt` and `.md` files must contain valid UTF-8 text. A test uploads a fake PDF and expects a clear "unsupported file" error.

The lesson: anything a user sends, including headers and file names, can be faked. Check the actual content.

## Decisions and trade-offs

- **Supabase Postgres + pgvector, no ANN index.** The backend uses the Supabase JS client; transactional document operations and vector/full-text retrieval run as database RPCs, with tenant filters inside each query. A global HNSW index applies the per-user filter *after* the index scan and can silently return too few rows; exact search over one user's rows is fast enough at this scale. Revisit past ~100k chunks per user.
- **Hybrid retrieval.** Embeddings miss exact identifiers ("clause 14.2b", part numbers); keyword search catches them. Merged with Reciprocal Rank Fusion, which needs no score calibration.
- **Gemini reads PDFs instead of a text-extraction library.** Libraries flatten tables into unusable text. Cost: LLM transcription can err, hence the text-layer number check and the warnings.
- **Chunks never span pages.** Citations are exact. Cost: a sentence crossing a page break is split.
- **Refuse over answer.** Strict verification will occasionally refuse a good answer (a slightly misquoted quote). That is the intended side of the trade.
- **Plain-text answers, non-streaming.** Safer and verifiable, at the cost of waiting a few seconds.
- **Auth:** scrypt (no native deps), JWT in an httpOnly `SameSite=Lax` cookie, CORS allow-list plus a required custom header on state-changing requests, rate limits on auth and chat.
- **Models are configurable** (`GEMINI_*_MODEL`). Defaults were taken from Google's model list in Dec 2026; check it, names change often. Embeddings are fixed at 768 dims by the schema.
- **In-process ingestion.** No queue: simple and enough for one instance; jobs interrupted by a restart are marked failed (and a replaced version restored).

## Not built, on purpose

Other file types (DOCX, images, OCR pipeline), email verification and password reset, teams/sharing, saved conversations, searching a chosen subset of documents, version history (it conflicts with "gone" and "no answers from the old one"), streaming, a job queue, per-user spend caps, observability and admin tooling. None was asked for by the six needs above.

## Biggest risks

1. **Verified quote ≠ supported claim.** The check proves the cited text exists, not that it entails the sentence. A model can cite a real quote that doesn't support its claim. Next step: a second-pass entailment check per sentence.
2. **Third-party processing.** Documents are sent to Google. Unpaid-tier terms allow product-improvement use and human review. Even on paid terms Google logs prompts for a limited period for abuse detection, so "deleted" is true for *our* systems, not Google's logs. Deleted rows also persist as dead tuples until autovacuum and in any database backups.
3. **Extraction errors.** A table misread by the model becomes "evidence". The number cross-check only covers text-layer PDFs and only numbers; scanned pages are flagged as unverifiable.
4. **Prompt injection is mitigated, not solved.** Heuristic flagging is easily evaded; the architectural defences carry the weight.
5. **Retrieval limits.** Aggregate questions ("list every termination clause across all contracts") need more than 8 chunks and will usually get "insufficient". `MIN_SIMILARITY` (0.4) is an untuned guess.
6. **Operations.** Single instance, free-tier Gemini rate limits (retries with backoff exist), open signup without per-user spend caps, 7-day JWTs that can't be revoked, no email verification.

## Verification status (honest)

- Backend: run `cd backend && npm test`; database integration tests additionally require the Supabase environment variables above. They cover tenant isolation, replacement/restore, hard delete, and quote verification.
- Frontend: type-checks and builds for production; served pages and CORS preflight were checked with curl. **I could not view it in a browser here**, so visual polish and interaction are unverified.
- **No live Gemini call was made** (no API key in the build environment). The Gemini client follows the `@google/genai` types, but the first run against the real API is the real test: check model names, structured-output behaviour and extraction quality on your own documents.
