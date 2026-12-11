import { HttpError } from '../errors.js';
import { type Pool, toVector, withTx } from '../db.js';

export interface DocumentRow {
  id: string;
  filename: string;
  status: 'processing' | 'ready' | 'failed';
  error: string | null;
  pageCount: number | null;
  warnings: string[];
  createdAt: string;
  /** Filename of the older version this one is replacing, while it is being processed. */
  replacing: string | null;
}

/** Superseded documents are hidden: they are about to be deleted and must never be shown or searched. */
export async function listDocuments(pool: Pool, userId: string): Promise<DocumentRow[]> {
  const { rows } = await pool.query(
    `SELECT d.id, d.filename, d.status, d.error, d.page_count AS "pageCount", d.warnings,
            d.created_at AS "createdAt",
            (SELECT o.filename FROM documents o WHERE o.superseded_by = d.id AND o.user_id = $1 LIMIT 1) AS replacing
       FROM documents d
      WHERE d.user_id = $1 AND d.superseded_by IS NULL
      ORDER BY d.created_at DESC`,
    [userId],
  );
  return rows;
}

export interface CreateInput {
  userId: string;
  filename: string;
  contentHash: string;
  replaceId?: string;
  maxDocs: number;
}

/**
 * Registers an upload. If it replaces an existing document (explicitly, or by identical filename),
 * the old one is marked superseded in the same transaction, so from this instant no answer can come
 * from it. An advisory lock per user serialises concurrent uploads.
 */
export async function createDocument(pool: Pool, input: CreateInput): Promise<{ id: string; replaced: { id: string; filename: string } | null }> {
  return withTx(pool, async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [input.userId]);
    const { rows: live } = await c.query<{ id: string; filename: string; status: string; content_hash: string }>(
      'SELECT id, filename, status, content_hash FROM documents WHERE user_id = $1 AND superseded_by IS NULL',
      [input.userId],
    );

    const dup = live.find((d) => d.content_hash === input.contentHash && d.status !== 'failed');
    if (dup) throw new HttpError(409, 'This exact file is already uploaded.', { documentId: dup.id });

    let target = input.replaceId ? live.find((d) => d.id === input.replaceId) : undefined;
    if (input.replaceId && !target) throw new HttpError(404, 'The document to replace was not found.');
    target ??= live.find((d) => d.filename.toLowerCase() === input.filename.toLowerCase());
    if (target?.status === 'processing') {
      throw new HttpError(409, `"${target.filename}" is still being processed. Try again when it finishes.`);
    }
    if (!target && live.length >= input.maxDocs) {
      throw new HttpError(403, `You can store up to ${input.maxDocs} documents. Delete one to add another.`);
    }

    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO documents (user_id, filename, content_hash, status) VALUES ($1, $2, $3, 'processing') RETURNING id`,
      [input.userId, input.filename, input.contentHash],
    );
    const id = rows[0]!.id;
    if (target) await c.query('UPDATE documents SET superseded_by = $1 WHERE id = $2 AND user_id = $3', [id, target.id, input.userId]);
    return { id, replaced: target ? { id: target.id, filename: target.filename } : null };
  });
}

export interface NewChunk {
  page: number | null;
  position: number;
  content: string;
}

/**
 * Atomically publishes a new document: inserts chunks, marks it ready and hard-deletes the version it
 * replaces. Returns false if the document was deleted while it was processing (nothing is written).
 */
export async function finalizeDocument(
  pool: Pool,
  p: { docId: string; userId: string; pageCount: number | null; warnings: string[]; chunks: NewChunk[]; embeddings: number[][] },
): Promise<boolean> {
  return withTx(pool, async (c) => {
    const lock = await c.query('SELECT 1 FROM documents WHERE id = $1 AND user_id = $2 FOR UPDATE', [p.docId, p.userId]);
    if (!lock.rowCount) return false;

    const BATCH = 100;
    for (let i = 0; i < p.chunks.length; i += BATCH) {
      const slice = p.chunks.slice(i, i + BATCH);
      const values: unknown[] = [];
      const tuples = slice.map((ch, k) => {
        const o = k * 6;
        values.push(p.docId, p.userId, ch.page, ch.position, ch.content, toVector(p.embeddings[i + k]!));
        return `($${o + 1}, $${o + 2}, $${o + 3}, $${o + 4}, $${o + 5}, $${o + 6}::vector)`;
      });
      await c.query(
        `INSERT INTO chunks (document_id, user_id, page, position, content, embedding) VALUES ${tuples.join(', ')}`,
        values,
      );
    }
    await c.query(
      `UPDATE documents SET status = 'ready', error = NULL, page_count = $3, warnings = $4::jsonb WHERE id = $1 AND user_id = $2`,
      [p.docId, p.userId, p.pageCount, JSON.stringify(p.warnings)],
    );
    await c.query('DELETE FROM documents WHERE superseded_by = $1 AND user_id = $2', [p.docId, p.userId]);
    return true;
  });
}

/** Marks a document failed and brings back the version it was going to replace. */
export async function failDocument(pool: Pool, docId: string, userId: string, message: string): Promise<void> {
  await withTx(pool, async (c) => {
    await c.query(`UPDATE documents SET status = 'failed', error = $3 WHERE id = $1 AND user_id = $2`, [docId, userId, message]);
    await c.query('UPDATE documents SET superseded_by = NULL WHERE superseded_by = $1 AND user_id = $2', [docId, userId]);
  });
}

/** On boot, anything still "processing" was interrupted by a restart. */
export async function failStaleProcessing(pool: Pool): Promise<void> {
  await withTx(pool, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `UPDATE documents SET status = 'failed', error = 'Processing was interrupted. Upload the file again.'
        WHERE status = 'processing' RETURNING id`,
    );
    if (rows.length) await c.query('UPDATE documents SET superseded_by = NULL WHERE superseded_by = ANY($1::uuid[])', [rows.map((r) => r.id)]);
  });
}

/** Hard delete. Chunks (text + embeddings) go with it via ON DELETE CASCADE. */
export async function deleteDocument(pool: Pool, docId: string, userId: string): Promise<boolean> {
  const { rowCount } = await pool.query('DELETE FROM documents WHERE id = $1 AND user_id = $2', [docId, userId]);
  return (rowCount ?? 0) > 0;
}
