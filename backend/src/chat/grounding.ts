import type { RetrievedChunk } from './retrieve.js';

export interface ModelAnswer {
  answerable: boolean;
  answer: string;
  citations: Array<{ source_id: string; quote: string }>;
}

export interface Citation {
  n: number;
  chunkId: string;
  documentId: string;
  filename: string;
  page: number | null;
  /** Verbatim excerpts the server confirmed exist in the chunk. */
  quotes: string[];
  /** The full retrieved passage, so the user can read the evidence in context. */
  excerpt: string;
}

export type Verification =
  | { ok: true; answer: string; citations: Citation[] }
  | { ok: false; reason: 'insufficient' | 'unverified' };

/** Case/punctuation/whitespace-insensitive form used to compare a quote with its source. */
export const norm = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const MARKER = /\[(S\d+(?:\s*[,;]\s*S\d+)*)\]/g;
const MIN_QUOTE_CHARS = 4;

/**
 * "A wrong answer is worse than no answer." The model must cite; we do not take its word for it.
 * Every [S#] marker must point at a retrieved source AND be backed by a quote that really occurs in
 * that source. Any failure rejects the whole answer. Note the limit: this proves the evidence exists,
 * not that it entails the claim (see README, risks).
 */
export function verifyAnswer(raw: ModelAnswer, sources: Map<string, RetrievedChunk>): Verification {
  if (!raw.answerable || !raw.answer.trim()) return { ok: false, reason: 'insufficient' };

  const quotesBySource = new Map<string, string[]>();
  for (const { source_id, quote } of raw.citations) {
    const chunk = sources.get(source_id);
    const q = norm(quote);
    if (!chunk || q.length < MIN_QUOTE_CHARS || !norm(chunk.content).includes(q)) continue;
    const list = quotesBySource.get(source_id) ?? [];
    if (!list.includes(quote.trim())) list.push(quote.trim());
    quotesBySource.set(source_id, list);
  }

  const order: string[] = [];
  for (const m of raw.answer.matchAll(MARKER)) {
    for (const id of m[1]!.split(/[,;]/).map((s) => s.trim())) {
      if (!quotesBySource.has(id)) return { ok: false, reason: 'unverified' };
      if (!order.includes(id)) order.push(id);
    }
  }
  if (!order.length) return { ok: false, reason: 'unverified' };

  const number = new Map(order.map((id, i) => [id, i + 1]));
  const answer = raw.answer
    .replace(MARKER, (_m, ids: string) => ids.split(/[,;]/).map((s) => `[${number.get(s.trim())}]`).join(''))
    .trim();
  const citations: Citation[] = order.map((id) => {
    const c = sources.get(id)!;
    return {
      n: number.get(id)!,
      chunkId: c.id,
      documentId: c.documentId,
      filename: c.filename,
      page: c.page,
      quotes: quotesBySource.get(id)!,
      excerpt: c.content,
    };
  });
  return { ok: true, answer, citations };
}

/** Keeps document text from closing our <source> delimiter. Uses look-alike glyphs (no letters added). */
export const escapeForPrompt = (s: string): string => s.replace(/</g, '‹').replace(/>/g, '›');
