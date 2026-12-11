import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type ErrorRequestHandler } from 'express';
import { authRouter } from './auth/routes.js';
import { CSRF_HEADER, requireCsrfHeader } from './auth/middleware.js';
import { chatRouter } from './chat/routes.js';
import type { Config } from './config.js';
import type { Database } from './db.js';
import { documentsRouter } from './documents/routes.js';
import { HttpError } from './errors.js';
import type { Llm } from './llm/types.js';

export function createApp(deps: { cfg: Config; database: Database; llm: Llm }): express.Express {
  const { cfg, database } = deps;
  const app = express();
  app.disable('x-powered-by');
  app.use(cors({ origin: cfg.CORS_ORIGIN, credentials: true, allowedHeaders: ['Content-Type', CSRF_HEADER] }));
  app.use(express.json({ limit: '64kb' }));
  app.use(cookieParser());
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store'); // responses contain private document text
    next();
  });
  app.use(requireCsrfHeader);

  app.get('/health', (_req, res) => res.json({ ok: true }));
  app.use('/auth', authRouter(cfg, database));
  app.use('/documents', documentsRouter(deps));
  app.use('/chat', chatRouter(deps));

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message, ...err.extra });
      return;
    }
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'Invalid JSON' });
      return;
    }
    console.error('unhandled error', (err as Error).name); // never log messages: they may echo user content
    res.status(500).json({ error: 'Something went wrong. Try again.' });
  };
  app.use(onError);
  return app;
}
