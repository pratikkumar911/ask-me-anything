import { callRpc, type Database } from '../db.js';

export interface RetrievedChunk {
  id: string;
  documentId: string;
  filename: string;
  page: number | null;
  content: string;
  similarity: number;
}

/** OR-query of the question's words (only letters/digits, so it cannot inject tsquery syntax). */
export function keywordQuery(question: string): string | null {
  const tokens = [...new Set(question.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])].filter((t) => t.length >= 2).slice(0, 30);
  return tokens.length ? tokens.join(' | ') : null;
}

/** Reciprocal Rank Fusion: merges rankings without having to compare incompatible scores. */
export function fuse(rankings: string[][], k = 60): string[] {
  const score = new Map<string, number>();
  for (const ranking of rankings) ranking.forEach((id, i) => score.set(id, (score.get(id) ?? 0) + 1 / (k + i + 1)));
  return [...score.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

export async function retrieve(
  database: Database,
  userId: string,
  question: string,
  queryEmbedding: number[],
  opts: { topK: number; minSimilarity: number },
): Promise<RetrievedChunk[]> {
  // The SQL RPCs apply user_id before ranking or returning any rows.
  const candidates = opts.topK * 3;
  const tsq = keywordQuery(question);

  const [semantic, keyword] = await Promise.all([
    callRpc<RetrievedChunk[]>(database, 'app_retrieve_semantic', {
      p_user_id: userId,
      p_embedding: queryEmbedding,
      p_limit: candidates,
    }),
    tsq
      ? callRpc<RetrievedChunk[]>(database, 'app_retrieve_keyword', {
          p_user_id: userId,
          p_query: tsq,
          p_embedding: queryEmbedding,
          p_limit: candidates,
        })
      : Promise.resolve([] as RetrievedChunk[]),
  ]);

  const best = semantic[0]?.similarity ?? 0;
  if (best < opts.minSimilarity && keyword.length === 0) return [];

  const byId = new Map([...semantic, ...keyword].map((c) => [c.id, c]));
  return fuse([semantic.map((c) => c.id), keyword.map((c) => c.id)])
    .slice(0, opts.topK)
    .map((id) => byId.get(id)!);
}
