/**
 * Integration tests against Supabase (set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY; skipped otherwise).
 * They exercise the rules the users asked for: privacy, one live version, hard delete.
 */
import { createHash, randomUUID } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { chat } from '../src/chat/answer.js';
import { createDatabase, type Database } from '../src/db.js';
import { HttpError } from '../src/errors.js';
import { ingestDocument } from '../src/documents/ingest.js';
import { createDocument, deleteDocument, failDocument, listDocuments } from '../src/documents/repo.js';
import { fakeLlm, testConfig } from './helpers.js';

const url = process.env.SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const cfg = testConfig();

describe.skipIf(!url || !serviceRoleKey)('database rules', () => {
  let database: Database;
  let alice: string;
  let bob: string;

  beforeAll(() => {
    database = createDatabase(url!, serviceRoleKey!);
  });
  beforeEach(async () => {
    const ids = await Promise.all(['alice', 'bob'].map(async (name) => {
      const { data, error } = await database.from('users').insert({
        email: `${name}-${randomUUID()}@example.com`,
        password_hash: 'x',
      }).select('id').single();
      if (error) throw error;
      return data.id;
    }));
    [alice, bob] = ids;
  });
  afterEach(async () => {
    const { error } = await database.from('users').delete().in('id', [alice, bob]);
    if (error) throw error;
  });

  const hash = (s: string) => createHash('sha256').update(s).digest('hex');
  async function upload(userId: string, filename: string, text: string, llm = fakeLlm(), replaceId?: string) {
    const created = await createDocument(database, { userId, filename, contentHash: hash(text), replaceId, maxDocs: 50 });
    await ingestDocument({ database, llm, cfg }, { docId: created.id, userId, filename, kind: 'text', buffer: Buffer.from(text) });
    return created;
  }
  const answerFromFirstSource = (quote: string) =>
    fakeLlm((o) => (o.system.includes('Rewrite') ? { question: 'x' } : { answerable: true, answer: 'Found it [S1].', citations: [{ source_id: 'S1', quote }] }));

  it("never lets one user's question reach another user's documents", async () => {
    await upload(alice, 'secret.txt', 'The launch code for project Falcon is 4471.');
    await upload(bob, 'lunch.txt', 'The cafeteria lunch menu is soup on Tuesday.');

    const llm = answerFromFirstSource('lunch menu is soup');
    const res = await chat({ database, llm, cfg }, bob, 'What is the launch code for project Falcon?', []);
    for (const p of llm.calls.prompts) expect(p).not.toContain('4471');
    expect(JSON.stringify(res)).not.toContain('4471');

    const none = await chat({ database, llm: fakeLlm(), cfg: testConfig({ MIN_SIMILARITY: '0.99' }) }, bob, 'launch code Falcon', []);
    expect(none).toEqual({ status: 'not_found', reason: 'no_relevant_content' });
    expect(await listDocuments(database, bob)).toHaveLength(1);
  });

  it("cannot delete or replace another user's document", async () => {
    const a = await upload(alice, 'a.txt', 'Alice private text about invoices.');
    expect(await deleteDocument(database, a.id, bob)).toBe(false);
    await expect(createDocument(database, { userId: bob, filename: 'b.txt', contentHash: hash('b'), replaceId: a.id, maxDocs: 50 })).rejects.toMatchObject({ status: 404 });
    expect(await listDocuments(database, alice)).toHaveLength(1);
  });

  it('stops answering from the old version the moment a new one is uploaded, then deletes it', async () => {
    const v1 = await upload(alice, 'policy.txt', 'Refund window is 14 days for all purchases.');
    const v2 = await createDocument(database, { userId: alice, filename: 'policy.txt', contentHash: hash('v2'), maxDocs: 50 });
    expect(v2.replaced?.id).toBe(v1.id);

    const during = await chat({ database, llm: fakeLlm(), cfg }, alice, 'What is the refund window?', []);
    expect(during).toEqual({ status: 'not_found', reason: 'no_relevant_content' });

    await ingestDocument({ database, llm: fakeLlm(), cfg }, { docId: v2.id, userId: alice, filename: 'policy.txt', kind: 'text', buffer: Buffer.from('Refund window is 30 days for all purchases.') });
    const { data: rows, error } = await database.from('documents').select('id').eq('user_id', alice);
    if (error) throw error;
    expect(rows.map((r) => r.id)).toEqual([v2.id]);
    const { data: oldChunks, error: oldChunksError } = await database.from('chunks').select('id').eq('document_id', v1.id).eq('user_id', alice);
    if (oldChunksError) throw oldChunksError;
    expect(oldChunks).toHaveLength(0);

    const llm = answerFromFirstSource('Refund window is 30 days');
    const res = await chat({ database, llm, cfg }, alice, 'What is the refund window?', []);
    expect(res.status).toBe('answered');
    expect(llm.calls.prompts.join()).not.toContain('14 days');
  });

  it('restores the old version if the new one fails', async () => {
    const v1 = await upload(alice, 'policy.txt', 'Refund window is 14 days for all purchases.');
    const v2 = await createDocument(database, { userId: alice, filename: 'policy.txt', contentHash: hash('bad'), maxDocs: 50 });
    await failDocument(database, v2.id, alice, 'boom');
    const docs = await listDocuments(database, alice);
    expect(docs.map((d) => [d.id, d.status])).toContainEqual([v1.id, 'ready']);
    const res = await chat({ database, llm: answerFromFirstSource('Refund window is 14 days'), cfg }, alice, 'refund window days', []);
    expect(res.status).toBe('answered');
  });

  it('removes text and embeddings when a document is deleted', async () => {
    const d = await upload(alice, 'gone.txt', 'Confidential merger terms with Contoso.');
    const { data: existingChunks, error: existingError } = await database.from('chunks').select('id').eq('document_id', d.id).eq('user_id', alice);
    if (existingError) throw existingError;
    expect(existingChunks.length).toBeGreaterThan(0);
    expect(await deleteDocument(database, d.id, alice)).toBe(true);
    const { data: remainingChunks, error: chunksError } = await database.from('chunks').select('id').eq('user_id', alice);
    if (chunksError) throw chunksError;
    const { data: remainingDocs, error: docsError } = await database.from('documents').select('id').eq('user_id', alice);
    if (docsError) throw docsError;
    expect(remainingChunks).toHaveLength(0);
    expect(remainingDocs).toHaveLength(0);
  });

  it('rejects exact duplicates and replacing a document that is still processing', async () => {
    await upload(alice, 'a.txt', 'same content here');
    await expect(createDocument(database, { userId: alice, filename: 'copy.txt', contentHash: hash('same content here'), maxDocs: 50 })).rejects.toBeInstanceOf(HttpError);
    const pending = await createDocument(database, { userId: alice, filename: 'b.txt', contentHash: hash('b'), maxDocs: 50 });
    await expect(createDocument(database, { userId: alice, filename: 'B.TXT', contentHash: hash('b2'), maxDocs: 50 })).rejects.toMatchObject({ status: 409 });
    await deleteDocument(database, pending.id, alice);
  });

  it('does not resurrect or write anything if a document is deleted while processing', async () => {
    const created = await createDocument(database, { userId: alice, filename: 'x.txt', contentHash: hash('x'), maxDocs: 50 });
    await deleteDocument(database, created.id, alice);
    await ingestDocument({ database, llm: fakeLlm(), cfg }, { docId: created.id, userId: alice, filename: 'x.txt', kind: 'text', buffer: Buffer.from('late result') });
    const { data: chunks, error } = await database.from('chunks').select('id').eq('user_id', alice);
    if (error) throw error;
    expect(chunks).toHaveLength(0);
  });

  it('refuses when the model cites a quote that is not in the sources', async () => {
    await upload(alice, 'a.txt', 'The notice period is 90 days.');
    const liar = fakeLlm(() => ({ answerable: true, answer: 'It is 30 days [S1].', citations: [{ source_id: 'S1', quote: 'The notice period is 30 days.' }] }));
    expect(await chat({ database, llm: liar, cfg }, alice, 'notice period days', [])).toEqual({ status: 'not_found', reason: 'unverified' });
  });
});
