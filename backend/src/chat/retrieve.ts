import { type Pool, toVector } from '../db.js';

export interface RetrievedChunk {
  id: string;
  documentId: string;
  filename: string;
  page: number | null;
  content: string;
  similarity: number;
}

/**
 * The tenant boundary. Both retrieval queries use this predicate INSIDE the SQL, so other users'
 * rows are never fetched, scored or held in memory. Superseded and unfinished documents are excluded.
 */
const VISIBLE = `c.user_id = $1 AND d.user_id = $1 AND d.status = 'ready' AND d.superseded_by IS NULL`;
const COLUMNS = `c.id, c.document_id AS "documentId", d.filename, c.page, c.content, 1 - (c.embedding <=> $2::vector) AS similarity`;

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
  pool: Pool,
  userId: string,
  question: string,
  queryEmbedding: number[],
  opts: { topK: number; minSimilarity: number },
): Promise<RetrievedChunk[]> {
  const candidates = opts.topK * 3;
  const vec = toVector(queryEmbedding);
  const tsq = keywordQuery(question);

  const [semantic, keyword] = await Promise.all([
    pool.query<RetrievedChunk>(
      `SELECT ${COLUMNS} FROM chunks c JOIN documents d ON d.id = c.document_id
        WHERE ${VISIBLE} ORDER BY c.embedding <=> $2::vector LIMIT $3`,
      [userId, vec, candidates],
    ),
    tsq
      ? pool.query<RetrievedChunk>(
          `SELECT ${COLUMNS} FROM chunks c JOIN documents d ON d.id = c.document_id, to_tsquery('english', $4) q
            WHERE ${VISIBLE} AND c.tsv @@ q ORDER BY ts_rank_cd(c.tsv, q) DESC LIMIT $3`,
          [userId, vec, candidates, tsq],
        )
      : Promise.resolve({ rows: [] as RetrievedChunk[] }),
  ]);

  const best = semantic.rows[0]?.similarity ?? 0;
  if (best < opts.minSimilarity && keyword.rows.length === 0) return [];

  const byId = new Map([...semantic.rows, ...keyword.rows].map((c) => [c.id, c]));
  return fuse([semantic.rows.map((c) => c.id), keyword.rows.map((c) => c.id)])
    .slice(0, opts.topK)
    .map((id) => byId.get(id)!);
}
