import { createHash } from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { requireAuth, uid } from '../auth/middleware.js';
import type { Config } from '../config.js';
import type { Database } from '../db.js';
import { HttpError } from '../errors.js';
import type { Llm } from '../llm/types.js';
import { ingestDocument } from './ingest.js';
import { createDocument, deleteDocument, listDocuments } from './repo.js';

const TEXT_EXT = /\.(txt|md|markdown)$/i;

/** Decide the file type from its content, not from the client-supplied MIME type. */
export function detectKind(filename: string, buf: Buffer): 'pdf' | 'text' | null {
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (TEXT_EXT.test(filename) && !buf.includes(0)) {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(buf);
      return 'text';
    } catch {
      return null;
    }
  }
  return null;
}

/** multer decodes names as latin1; restore UTF-8 and strip anything path-like or invisible. */
export function cleanFilename(raw: string): string {
  const name = Buffer.from(raw, 'latin1').toString('utf8');
  return name.replace(/[\\/]/g, '_').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200) || 'untitled';
}

export function documentsRouter(deps: { cfg: Config; database: Database; llm: Llm }): Router {
  const { cfg, database, llm } = deps;
  const r = Router();
  r.use(requireAuth(cfg, database));

  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: cfg.MAX_UPLOAD_MB * 1024 * 1024, files: 1, fields: 4 } });

  r.get('/', async (req, res) => {
    res.json({ documents: await listDocuments(database, uid(req)) });
  });

  r.post(
    '/',
    (req, res, next) =>
      upload.single('file')(req, res, (err: unknown) => {
        if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
          return next(new HttpError(413, `File is larger than ${cfg.MAX_UPLOAD_MB} MB.`));
        }
        next(err);
      }),
    async (req, res) => {
      const userId = uid(req);
      if (!req.file) throw new HttpError(400, 'Attach a file in the "file" field.');
      const replaceId = z.uuid().optional().safeParse(req.body?.replaceId || undefined);
      if (!replaceId.success) throw new HttpError(400, 'Invalid replaceId.');

      const filename = cleanFilename(req.file.originalname);
      const buffer = req.file.buffer;
      const kind = detectKind(filename, buffer);
      if (!kind) throw new HttpError(415, 'Only PDF, .txt and .md files are supported.');

      const created = await createDocument(database, {
        userId,
        filename,
        contentHash: createHash('sha256').update(buffer).digest('hex'),
        replaceId: replaceId.data,
        maxDocs: cfg.MAX_DOCS_PER_USER,
      });

      void ingestDocument({ database, llm, cfg }, { docId: created.id, userId, filename, kind, buffer });
      res.status(202).json({ id: created.id, filename, status: 'processing', replaced: created.replaced });
    },
  );

  r.delete('/:id', async (req, res) => {
    const id = z.uuid().safeParse(req.params.id);
    if (!id.success || !(await deleteDocument(database, id.data, uid(req)))) throw new HttpError(404, 'Document not found.');
    res.status(204).end();
  });

  return r;
}
