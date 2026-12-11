# AI setup

**Tool:** Claude, working in an agentic session with a shell, Postgres and the repo.
**Rules file:** [`CLAUDE.md`](../CLAUDE.md) at the repo root: the five non-negotiables (tenant isolation, verified evidence, one live version, hard delete, untrusted documents) and the conventions.

## Main prompt (verbatim intent)

> Write me code for this like a senior engineer should, let's use Google Gemini API key, with proper documentation and complete proper commits, and only follow the requirements and no scope outside the requirements.

(plus the take-home brief as an attachment)

## How the work was driven

1. Turned each of the six user quotes into a testable rule before writing code (see README table).
2. Built backend first, in small conventional commits, each with the reason in the message.
3. Wrote integration tests for the rules (privacy, versioning, deletion) against real Postgres, then mutation-checked one (removed the tenant filter; the test failed).
4. Checked facts that go stale (Gemini model names, data-use terms) against Google's pages instead of memory.

## One place the AI was wrong, and how it was caught

The first version of `extractPdf` wrapped only `PDFDocument.load()` in a try/catch and called `getPageCount()` after it. `pdf-lib` parses leniently, so a truncated file that starts with `%PDF-` *loads* and then throws a raw `TypeError` on `getPageCount()`. A user would have seen a generic failure instead of "this PDF could not be opened".

It was caught by a test written for exactly this input (`extractPdf` → "gives a clear error for damaged files"), which failed with `TypeError: Cannot read properties of undefined`. Fix: do both calls inside the guarded block (commit `fix(ingest): report damaged PDFs as a user error`).

A smaller one: my first keyword-query test expectation included single-character tokens that the code deliberately drops, so that test failed. The code was right and the test was wrong, which is why the fix was in the test.
