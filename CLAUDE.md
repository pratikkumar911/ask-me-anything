# CLAUDE.md — project rules for AI assistants

Product: "Chat with your documents" (RAG). Next.js + Tailwind frontend, Express backend, Supabase Postgres + pgvector via Supabase JS.
The brief is in the take-home PDF; the six user quotes are the requirements. Do not build anything else.

## Non-negotiables (each maps to a user requirement)
1. **Tenant isolation.** Every SQL statement that touches `documents` or `chunks` MUST filter by `user_id`.
   Retrieval filters inside the SQL, never after fetching. Never log document text or questions.
2. **No answer without verified evidence.** The model returns quotes; the server verifies each quote exists
   in a retrieved chunk. Unverifiable answers are replaced by a refusal. Never stream unverified text.
3. **One live version.** A replaced document is excluded from retrieval immediately and hard-deleted once the
   new version is ready. If the new version fails, the old one is restored.
4. **Hard delete.** Deleting removes rows (chunks and embeddings cascade). We do not keep the original
   file or chat history on the server.
5. **Documents are untrusted input.** Delimit them, say so in the prompt, never give the model tools,
   render answers as plain text (no markdown/HTML/images).

## Conventions
- TypeScript strict, ESM (`.js` extensions in relative imports). zod for every external input.
- Parameterised SQL only. LLM calls go through `src/llm/` behind the `Llm` interface so tests use a fake.
- Conventional Commits, small and focused. Tests alongside any logic that enforces rules 1-5.
- No new dependencies without a reason in the commit message.
