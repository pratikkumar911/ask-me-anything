import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { requireAuth, uid } from '../auth/middleware.js';
import type { Config } from '../config.js';
import type { Database } from '../db.js';
import { HttpError } from '../errors.js';
import type { Llm } from '../llm/types.js';
import { chat } from './answer.js';

const body = z.object({
  question: z.string().trim().min(1).max(2000),
  // Chat history lives in the browser only; the server stores no conversations.
  history: z
    .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(4000) }))
    .max(6)
    .default([]),
});

export function chatRouter(deps: { cfg: Config; database: Database; llm: Llm }): Router {
  const { cfg, database, llm } = deps;
  const r = Router();
  r.use(requireAuth(cfg, database));
  r.use(rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false, keyGenerator: (req) => req.userId ?? 'anon' }));

  r.post('/', async (req, res) => {
    const parsed = body.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'Ask a question of 1 to 2000 characters.');
    res.json(await chat({ database, llm, cfg }, uid(req), parsed.data.question, parsed.data.history));
  });

  return r;
}
