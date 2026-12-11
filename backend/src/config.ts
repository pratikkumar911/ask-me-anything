import { z } from 'zod';

/** Embedding size is fixed by the DB schema (vector(768)); changing it needs a migration. */
export const EMBEDDING_DIMS = 768;

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(4000),
  SUPABASE_URL: z.string().url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  GEMINI_API_KEY: z.string().min(1, 'GEMINI_API_KEY is required'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters (openssl rand -hex 32)'),
  CORS_ORIGIN: z.string().default('http://localhost:3000'),
  COOKIE_SECURE: bool.optional(),

  GEMINI_GENERATION_MODEL: z.string().default('gemini-3.6-flash'),
  GEMINI_EXTRACTION_MODEL: z.string().default('gemini-3.6-flash'),
  GEMINI_EMBEDDING_MODEL: z.string().default('gemini-embedding-001'),

  MAX_UPLOAD_MB: z.coerce.number().positive().default(20),
  MAX_PAGES: z.coerce.number().int().positive().default(300),
  PAGES_PER_EXTRACTION_CALL: z.coerce.number().int().positive().default(6),
  EXTRACTION_CONCURRENCY: z.coerce.number().int().positive().default(3),
  MAX_DOCS_PER_USER: z.coerce.number().int().positive().default(50),

  RETRIEVAL_TOP_K: z.coerce.number().int().positive().default(8),
  /** Cheap pre-filter: below this best cosine similarity (and no keyword hit) we skip the LLM. */
  MIN_SIMILARITY: z.coerce.number().min(0).max(1).default(0.4),
});

export type Config = Omit<z.infer<typeof schema>, 'COOKIE_SECURE'> & { COOKIE_SECURE: boolean };

let cached: Config | undefined;

export function getConfig(env: NodeJS.ProcessEnv = process.env): Config {
  if (cached && env === process.env) return cached;
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid configuration:\n${lines.join('\n')}`);
  }
  const cfg: Config = {
    ...parsed.data,
    COOKIE_SECURE: parsed.data.COOKIE_SECURE ?? parsed.data.NODE_ENV === 'production',
  };
  if (env === process.env) cached = cfg;
  return cfg;
}
