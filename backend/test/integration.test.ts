/**
 * Integration tests against a real Postgres + pgvector (set DATABASE_URL; skipped otherwise).
 * They exercise the rules the users asked for: privacy, one live version, hard delete.
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { chat } from '../src/chat/answer.js';
import { createPool, migrate, type Pool } from '../src/db.js';
import { HttpError } from '../src/errors.js';
import { ingestDocument } from '../src/documents/ingest.js';
import { createDocument, deleteDocument, failDocument, listDocuments } from '../src/documents/repo.js';
import { fakeLlm, testConfig } from './helpers.js';

const url = process.env.DATABASE_URL;
const cfg = testConfig();

describe.skipIf(!url)('database rules', () => {
  let pool: Pool;
  let alice: string;
  let bob: string;

  beforeAll(async () => {
    pool = createPool(url!);
    await migrate(pool);
  });
  afterAll(async () => pool.end());
  beforeEach(async () => {
    await pool.query('TRUNCATE users CASCADE');
    const ids = await Promise.all(
      ['alice@example.com', 'bob@example.com'].map(async (e) => (await pool.query<{ id: string }>('INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id', [e, 'x'])).rows[0]!.id),
    );
    [alice, bob] = ids as [string, string];
  });

  const hash = (s: string) => createHash('sha256').update(s).digest('hex');
  /** Upload + wait for ingestion, like the HTTP route does. */
  async function upload(userId: string, filename: string, text: string, llm = fakeLlm(), replaceId?: string) {
    const created = await createDocument(pool, { userId, filename, contentHash: hash(text), replaceId, maxDocs: 50 });
    await ingestDocument({ pool, llm, cfg }, { docId: created.id, userId, filename, kind: 'text', buffer: Buffer.from(text) });
    return created;
  }
  const answerFromFirstSource = (quote: string) =>
    fakeLlm((o) => (o.system.includes('Rewrite') ? { question: 'x' } : { answerable: true, answer: 'Found it [S1].', citations: [{ source_id: 'S1', quote }] }));

  it("never lets one user's question reach another user's documents", async () => {
    await upload(alice, 'secret.txt', 'The launch code for project Falcon is 4471.');
    await upload(bob, 'lunch.txt', 'The cafeteria lunch menu is soup on Tuesday.');

    const llm = answerFromFirstSource('lunch menu is soup');
    const res = await chat({ pool, llm, cfg }, bob, 'What is the launch code for project Falcon?', []);
    for (const p of llm.calls.prompts) expect(p).not.toContain('4471'); // Alice's text was never even sent to the model
    expect(JSON.stringify(res)).not.toContain('4471');

    const none = await chat({ pool, llm: fakeLlm(), cfg: testConfig({ MIN_SIMILARITY: '0.99' }) }, bob, 'launch code Falcon', []);
    expect(none).toEqual({ status: 'not_found', reason: 'no_relevant_content' });
    expect(await listDocuments(pool, bob)).toHaveLength(1);
  });

  it("cannot delete or replace another user's document", async () => {
    const a = await upload(alice, 'a.txt', 'Alice private text about invoices.');
    expect(await deleteDocument(pool, a.id, bob)).toBe(false);
    await expect(createDocument(pool, { userId: bob, filename: 'b.txt', contentHash: hash('b'), replaceId: a.id, maxDocs: 50 })).rejects.toMatchObject({ status: 404 });
    expect(await listDocuments(pool, alice)).toHaveLength(1);
  });

  it('stops answering from the old version the moment a new one is uploaded, then deletes it', async () => {
    const v1 = await upload(alice, 'policy.txt', 'Refund window is 14 days for all purchases.');
    const v2 = await createDocument(pool, { userId: alice, filename: 'policy.txt', contentHash: hash('v2'), maxDocs: 50 });
    expect(v2.replaced?.id).toBe(v1.id);

    // v2 is still processing: v1 must already be unreachable.
    const during = await chat({ pool, llm: fakeLlm(), cfg }, alice, 'What is the refund window?', []);
    expect(during).toEqual({ status: 'not_found', reason: 'no_relevant_content' });

    await ingestDocument({ pool, llm: fakeLlm(), cfg }, { docId: v2.id, userId: alice, filename: 'policy.txt', kind: 'text', buffer: Buffer.from('Refund window is 30 days for all purchases.') });
    const { rows } = await pool.query('SELECT id FROM documents WHERE user_id = $1', [alice]);
    expect(rows.map((r) => r.id)).toEqual([v2.id]); // v1 hard-deleted
    expect((await pool.query('SELECT 1 FROM chunks WHERE document_id = $1', [v1.id])).rowCount).toBe(0);

    const llm = answerFromFirstSource('Refund window is 30 days');
    const res = await chat({ pool, llm, cfg }, alice, 'What is the refund window?', []);
    expect(res.status).toBe('answered');
    expect(llm.calls.prompts.join()).not.toContain('14 days');
  });

  it('restores the old version if the new one fails', async () => {
    const v1 = await upload(alice, 'policy.txt', 'Refund window is 14 days for all purchases.');
    const v2 = await createDocument(pool, { userId: alice, filename: 'policy.txt', contentHash: hash('bad'), maxDocs: 50 });
    await failDocument(pool, v2.id, alice, 'boom');
    const docs = await listDocuments(pool, alice);
    expect(docs.map((d) => [d.id, d.status])).toContainEqual([v1.id, 'ready']);
    const res = await chat({ pool, llm: answerFromFirstSource('Refund window is 14 days'), cfg }, alice, 'refund window days', []);
    expect(res.status).toBe('answered');
  });

  it('removes text and embeddings when a document is deleted', async () => {
    const d = await upload(alice, 'gone.txt', 'Confidential merger terms with Contoso.');
    expect((await pool.query('SELECT 1 FROM chunks WHERE document_id = $1', [d.id])).rowCount).toBeGreaterThan(0);
    expect(await deleteDocument(pool, d.id, alice)).toBe(true);
    expect((await pool.query('SELECT 1 FROM chunks WHERE user_id = $1', [alice])).rowCount).toBe(0);
    expect((await pool.query('SELECT 1 FROM documents WHERE user_id = $1', [alice])).rowCount).toBe(0);
  });

  it('rejects exact duplicates and replacing a document that is still processing', async () => {
    await upload(alice, 'a.txt', 'same content here');
    await expect(createDocument(pool, { userId: alice, filename: 'copy.txt', contentHash: hash('same content here'), maxDocs: 50 })).rejects.toBeInstanceOf(HttpError);
    const pending = await createDocument(pool, { userId: alice, filename: 'b.txt', contentHash: hash('b'), maxDocs: 50 });
    await expect(createDocument(pool, { userId: alice, filename: 'B.TXT', contentHash: hash('b2'), maxDocs: 50 })).rejects.toMatchObject({ status: 409 });
    await deleteDocument(pool, pending.id, alice);
  });

  it('does not resurrect or write anything if a document is deleted while processing', async () => {
    const created = await createDocument(pool, { userId: alice, filename: 'x.txt', contentHash: hash('x'), maxDocs: 50 });
    await deleteDocument(pool, created.id, alice);
    await ingestDocument({ pool, llm: fakeLlm(), cfg }, { docId: created.id, userId: alice, filename: 'x.txt', kind: 'text', buffer: Buffer.from('late result') });
    expect((await pool.query('SELECT 1 FROM chunks')).rowCount).toBe(0);
  });

  it('refuses when the model cites a quote that is not in the sources', async () => {
    await upload(alice, 'a.txt', 'The notice period is 90 days.');
    const liar = fakeLlm(() => ({ answerable: true, answer: 'It is 30 days [S1].', citations: [{ source_id: 'S1', quote: 'The notice period is 30 days.' }] }));
    expect(await chat({ pool, llm: liar, cfg }, alice, 'notice period days', [])).toEqual({ status: 'not_found', reason: 'unverified' });
  });
});
