import type { NextFunction, Request, Response } from 'express';
import type { Config } from '../config.js';
import type { Pool } from '../db.js';
import { HttpError } from '../errors.js';
import { COOKIE, readSession } from './session.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Set by requireAuth. Every data query must be scoped by this. */
      userId?: string;
    }
  }
}

export const CSRF_HEADER = 'x-requested-with';
export const CSRF_VALUE = 'docchat';

/**
 * CSRF defence in depth (cookies are already SameSite=Lax and CORS is an allow-list):
 * state-changing requests must carry a custom header, which a cross-site HTML form cannot set.
 */
export function requireCsrfHeader(req: Request, _res: Response, next: NextFunction): void {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get(CSRF_HEADER) !== CSRF_VALUE) return next(new HttpError(403, 'Missing request header'));
  next();
}

export function requireAuth(cfg: Config, pool: Pool) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const userId = readSession(req.cookies?.[COOKIE], cfg);
    if (!userId) return next(new HttpError(401, 'Not signed in'));
    const { rowCount } = await pool.query('SELECT 1 FROM users WHERE id = $1', [userId]);
    if (!rowCount) return next(new HttpError(401, 'Not signed in'));
    req.userId = userId;
    next();
  };
}

/** Returns the authenticated user id or throws. Avoids non-null assertions in handlers. */
export function uid(req: Request): string {
  if (!req.userId) throw new HttpError(401, 'Not signed in');
  return req.userId;
}
