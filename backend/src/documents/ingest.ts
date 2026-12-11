import type { Config } from '../config.js';
import type { Database } from '../db.js';
import { UserError } from '../errors.js';
import type { Llm } from '../llm/types.js';
import { chunkPages, embeddingText } from './chunk.js';
import { extractPdf, extractPlainText } from './extract.js';
import { failDocument, finalizeDocument } from './repo.js';
import { scanWarnings } from './scan.js';

export interface IngestJob {
  docId: string;
  userId: string;
  filename: string;
  kind: 'pdf' | 'text';
  /** Held in memory only for the duration of the job. The original file is never written to disk. */
  buffer: Buffer;
}

/** Runs in the background after the upload request has returned. Never throws. */
export async function ingestDocument(deps: { database: Database; llm: Llm; cfg: Config }, job: IngestJob): Promise<void> {
  const { database, llm, cfg } = deps;
  try {
    const extracted = job.kind === 'pdf' ? await extractPdf(job.buffer, llm, cfg) : extractPlainText(job.buffer);
    const chunks = chunkPages(extracted.pages);
    if (!chunks.length) throw new UserError('No readable text was found in this file.');

    const title = job.filename.replace(/\.[^.]+$/, '');
    const embeddings = await llm.embed(chunks.map((c) => embeddingText(title, c)), 'document');

    await finalizeDocument(database, {
      docId: job.docId,
      userId: job.userId,
      pageCount: job.kind === 'pdf' ? extracted.pageCount : null,
      warnings: [...extracted.warnings, ...scanWarnings(extracted.pages)],
      chunks: chunks.map(({ page, position, content }) => ({ page, position, content })),
      embeddings,
    });
  } catch (err) {
    const message = err instanceof UserError ? err.message : 'Processing failed. Try uploading the file again.';
    // Log the error type only: messages from upstream could echo document content.
    if (!(err instanceof UserError)) console.error(`ingest failed doc=${job.docId} ${(err as Error).name}`);
    await failDocument(database, job.docId, job.userId, message).catch((e) => console.error('failDocument failed', (e as Error).name));
  }
}
