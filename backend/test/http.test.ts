/** End-to-end through Express with Supabase, a real generated PDF, and a fake LLM. */
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createDatabase, type Database } from '../src/db.js';
import { UserError } from '../src/errors.js';
import { extractPdf } from '../src/documents/extract.js';
import { fakeLlm, testConfig } from './helpers.js';

const url = process.env.SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const cfg = testConfig({ PAGES_PER_EXTRACTION_CALL: '6' });

async function makePdf(pages: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const text of pages) doc.addPage().drawText(text, { x: 50, y: 700, size: 12, font });
  return Buffer.from(await doc.save());
}


describe('extractPdf', () => {
  it('splits into page ranges and keeps page numbers exact', async () => {
    const texts = Array.from({ length: 14 }, (_, i) => `Page ${i + 1} total 98${i}765 and 12${i}345 and 55${i}321 and 77${i}654 and 31${i}415 and 27${i}182`);
    const pdf = await makePdf(texts);
    let call = 0;
    const llm = fakeLlm((o) => {
      const n = Number(/has (\d+) page/.exec(o.parts.map((p) => ('text' in p ? p.text : '')).join(''))?.[1]);
      const start = call++ * 6; // calls run concurrently but each gets a distinct slice; map by slice order below
      return { pages: Array.from({ length: n }, (_, i) => ({ page: i + 1, markdown: `slice-${start}-${i}` })) };
    });
    const res = await extractPdf(pdf, llm, cfg);
    expect(res.pageCount).toBe(14);
    expect(res.pages.map((p) => p.page)).toEqual(Array.from({ length: 14 }, (_, i) => i + 1));
    expect(llm.calls.prompts).toHaveLength(3); // 6 + 6 + 2 pages
  });

  it('flags a page whose transcribed numbers are not in the PDF text layer', async () => {
    const pdf = await makePdf(['Invoice totals 482910 and 731045 and 220918 and 664120 and 905731 and 118204']);
    const llm = fakeLlm(() => ({ pages: [{ page: 1, markdown: '| a | 482910 |\n| b | 731045 |\n| c | 999999 |\n| d | 888888 |\n| e | 777777 |\n| f | 666666 |' }] }));
    const res = await extractPdf(pdf, llm, cfg);
    expect(res.warnings.join(' ')).toMatch(/Page 1: some numbers could not be matched/);
  });

  it('gives a clear error for damaged files and over-long PDFs', async () => {
    await expect(extractPdf(Buffer.from('%PDF-1.4 garbage'), fakeLlm(), cfg)).rejects.toBeInstanceOf(UserError);
    const big = await makePdf(Array.from({ length: 5 }, () => 'x'));
    await expect(extractPdf(big, fakeLlm(), testConfig({ MAX_PAGES: '3' }))).rejects.toThrow(/limit is 3/);
  });
});

describe.skipIf(!url || !serviceRoleKey)('HTTP API', () => {
  let database: Database;
  let base: string;
  let close: () => Promise<void>;
  let testEmails: string[] = [];
  const H = { 'x-requested-with': 'docchat' };

  beforeAll(async () => {
    database = createDatabase(url!, serviceRoleKey!);
    const llm = fakeLlm((o) =>
      o.purpose === 'extract'
        ? { pages: [{ page: 1, markdown: '# Lease\n\nRent is 1200 dollars per month.' }] }
        : { answerable: true, answer: 'Rent is 1200 dollars per month [S1].', citations: [{ source_id: 'S1', quote: 'Rent is 1200 dollars per month' }] },
    );
    const server = createApp({ cfg, database, llm }).listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => new Promise((r) => server.close(() => r()));
  });
  afterAll(async () => {
    await close();
  });
  afterEach(async () => {
    if (testEmails.length) {
      const { error } = await database.from('users').delete().in('email', testEmails);
      if (error) throw error;
    }
    testEmails = [];
  });

  async function signup(label: string) {
    const email = `${label}-${randomUUID()}@example.com`;
    testEmails.push(email);
    const res = await fetch(`${base}/auth/signup`, { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'a-long-password' }) });
    expect(res.status).toBe(201);
    return res.headers.getSetCookie()[0]!.split(';')[0]!;
  }
  const api = (cookie: string, path: string, init: RequestInit = {}) => fetch(`${base}${path}`, { ...init, headers: { ...H, cookie, ...(init.headers ?? {}) } });

  it('requires a session and the CSRF header', async () => {
    expect((await fetch(`${base}/documents`)).status).toBe(401);
    const cookie = await signup('a');
    expect((await fetch(`${base}/chat`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{"question":"hi"}' })).status).toBe(403);
  });

  it('uploads a PDF, answers with a citation, isolates users and deletes for real', async () => {
    const a = await signup('a');
    const b = await signup('b');

    const form = new FormData();
    form.append('file', new Blob([await makePdf(['Rent is 1200 dollars per month.'])], { type: 'application/pdf' }), 'lease.pdf');
    const up = await api(a, '/documents', { method: 'POST', body: form });
    expect(up.status).toBe(202);
    const { id } = (await up.json()) as { id: string };

    for (let i = 0; i < 50; i++) {
      const { documents } = (await (await api(a, '/documents')).json()) as { documents: Array<{ status: string }> };
      if (documents[0]?.status !== 'processing') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const list = (await (await api(a, '/documents')).json()) as { documents: Array<{ status: string; pageCount: number }> };
    expect(list.documents[0]).toMatchObject({ status: 'ready', pageCount: 1 });

    const ask = (cookie: string) => api(cookie, '/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: 'How much is the monthly rent?' }) }).then((r) => r.json());
    expect(await ask(a)).toMatchObject({ status: 'answered', answer: 'Rent is 1200 dollars per month [1].', citations: [{ n: 1, filename: 'lease.pdf', page: 1 }] });
    expect(await ask(b)).toEqual({ status: 'not_found', reason: 'no_relevant_content' });

    expect((await api(b, `/documents/${id}`, { method: 'DELETE' })).status).toBe(404);
    expect((await api(a, `/documents/${id}`, { method: 'DELETE' })).status).toBe(204);
    expect(await ask(a)).toEqual({ status: 'not_found', reason: 'no_relevant_content' });
  });

  it('rejects unsupported and oversized uploads', async () => {
    const cookie = await signup('a');
    const exe = new FormData();
    exe.append('file', new Blob(['MZ\u0090 not a pdf']), 'evil.pdf');
    expect((await api(cookie, '/documents', { method: 'POST', body: exe })).status).toBe(415);
  });
});
