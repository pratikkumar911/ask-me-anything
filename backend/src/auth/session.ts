import type { Response } from 'express';
import jwt from 'jsonwebtoken';
import type { Config } from '../config.js';

export const COOKIE = 'session';
const MAX_AGE_S = 7 * 24 * 3600;

export function issueSession(res: Response, cfg: Config, userId: string): void {
  const token = jwt.sign({}, cfg.JWT_SECRET, { subject: userId, expiresIn: MAX_AGE_S, algorithm: 'HS256' });
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: cfg.COOKIE_SECURE,
    maxAge: MAX_AGE_S * 1000,
    path: '/',
  });
}

export function clearSession(res: Response, cfg: Config): void {
  res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'lax', secure: cfg.COOKIE_SECURE, path: '/' });
}

export function readSession(token: string | undefined, cfg: Config): string | null {
  if (!token) return null;
  try {
    const payload = jwt.verify(token, cfg.JWT_SECRET, { algorithms: ['HS256'] });
    return typeof payload === 'object' && typeof payload.sub === 'string' ? payload.sub : null;
  } catch {
    return null;
  }
}
