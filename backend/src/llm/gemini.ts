import { ApiError, GoogleGenAI } from '@google/genai';
import { type Config, EMBEDDING_DIMS } from '../config.js';
import type { EmbedTask, GenerateJsonOptions, Llm } from './types.js';
import type { z } from 'zod';

const EMBED_BATCH = 100; // API limit per request
const MAX_ATTEMPTS = 5;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function isRetryable(err: unknown): boolean {
  if (err instanceof ApiError) return err.status === 429 || err.status >= 500;
  const code = (err as { code?: string; cause?: { code?: string } }).code ?? (err as { cause?: { code?: string } }).cause?.code;
  return ['ECONNRESET', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'ECONNREFUSED'].includes(code ?? '');
}

/** Exponential backoff with jitter for rate limits and transient failures (the free tier 429s often). */
async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= MAX_ATTEMPTS || !isRetryable(err)) throw err;
      await sleep(Math.min(30_000, 1000 * 2 ** (attempt - 1)) * (0.5 + Math.random() / 2));
    }
  }
}

function normalize(v: number[]): number[] {
  // Truncated (Matryoshka) embeddings are not unit length; cosine distance needs them to be.
  const norm = Math.hypot(...v) || 1;
  return v.map((x) => x / norm);
}

export function createGeminiLlm(cfg: Config): Llm {
  const ai = new GoogleGenAI({ apiKey: cfg.GEMINI_API_KEY, httpOptions: { timeout: 180_000 } });

  return {
    async embed(texts: string[], task: EmbedTask): Promise<number[][]> {
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += EMBED_BATCH) {
        const batch = texts.slice(i, i + EMBED_BATCH);
        const res = await withRetry(() =>
          ai.models.embedContent({
            model: cfg.GEMINI_EMBEDDING_MODEL,
            contents: batch,
            config: {
              taskType: task === 'document' ? 'RETRIEVAL_DOCUMENT' : 'RETRIEVAL_QUERY',
              outputDimensionality: EMBEDDING_DIMS,
            },
          }),
        );
        const vectors = res.embeddings?.map((e) => e.values);
        if (!vectors || vectors.length !== batch.length || vectors.some((v) => v?.length !== EMBEDDING_DIMS)) {
          throw new Error('Embedding response had an unexpected shape');
        }
        out.push(...vectors.map((v) => normalize(v as number[])));
      }
      return out;
    },

    async generateJson<S extends z.ZodType>(opts: GenerateJsonOptions<S>): Promise<z.infer<S>> {
      const model = opts.purpose === 'extract' ? cfg.GEMINI_EXTRACTION_MODEL : cfg.GEMINI_GENERATION_MODEL;
      const parts = opts.parts.map((p) =>
        'text' in p ? { text: p.text } : { inlineData: { mimeType: 'application/pdf', data: p.pdfBase64 } },
      );
      // Inline data (not the Files API): nothing is left stored on Google's side for us to delete later.
      const res = await withRetry(() =>
        ai.models.generateContent({
          model,
          contents: [{ role: 'user', parts }],
          config: {
            systemInstruction: opts.system,
            temperature: 0,
            responseMimeType: 'application/json',
            responseJsonSchema: opts.jsonSchema,
          },
        }),
      );
      const text = res.text;
      if (!text) throw new Error('Model returned an empty response');
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error('Model returned invalid JSON');
      }
      return opts.schema.parse(json);
    },
  };
}
