import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import type { Config } from '../config.js';
import type { Database } from '../db.js';
import { HttpError } from '../errors.js';
import { requireAuth, uid } from './middleware.js';
import { DUMMY_HASH, hashPassword, verifyPassword } from './password.js';
import { clearSession, issueSession } from './session.js';

const credentials = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  password: z.string().min(10, 'Password must be at least 10 characters').max(200),
});

export function authRouter(cfg: Config, database: Database): Router {
  const r = Router();
  const limiter = rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false });

  r.post('/signup', limiter, async (req, res) => {
    const parsed = credentials.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? 'Invalid input');
    const { email, password } = parsed.data;
    try {
      const { data, error } = await database.from('users').insert({
        email,
        password_hash: await hashPassword(password),
      }).select('id').single();
      if (error) throw error;
      const id = data.id;
      issueSession(res, cfg, id);
      res.status(201).json({ user: { id, email } });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw new HttpError(409, 'An account with this email already exists');
      throw err;
    }
  });

  r.post('/login', limiter, async (req, res) => {
    const parsed = credentials.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'Enter a valid email and password');
    const { email, password } = parsed.data;
    const { data: user, error } = await database.from('users').select('id, password_hash').eq('email', email).maybeSingle();
    if (error) throw error;
    const ok = await verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
    if (!user || !ok) throw new HttpError(401, 'Wrong email or password');
    issueSession(res, cfg, user.id);
    res.json({ user: { id: user.id, email } });
  });

  r.post('/logout', (_req, res) => {
    clearSession(res, cfg);
    res.status(204).end();
  });

  r.get('/me', requireAuth(cfg, database), async (req, res) => {
    const { data, error } = await database.from('users').select('id, email').eq('id', uid(req)).single();
    if (error) throw error;
    res.json({ user: data });
  });

  return r;
}
