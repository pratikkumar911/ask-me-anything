import { type Config, EMBEDDING_DIMS, getConfig } from '../src/config.js';
import type { GenerateJsonOptions, Llm } from '../src/llm/types.js';
import type { z } from 'zod';

export function testConfig(overrides: Record<string, string> = {}): Config {
  return getConfig({
    NODE_ENV: 'test',
    SUPABASE_URL: process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321',
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY ?? 'test-service-role-key',
    GEMINI_API_KEY: 'test',
    JWT_SECRET: 'x'.repeat(32),
    MIN_SIMILARITY: '0',
    ...overrides,
  } as NodeJS.ProcessEnv);
}

/** Deterministic bag-of-words embedding: texts sharing words are close. No network. */
export function fakeEmbed(text: string): number[] {
  const v = new Array<number>(EMBEDDING_DIMS).fill(0);
  for (const w of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    let h = 2166136261;
    for (const ch of w) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
    v[h % EMBEDDING_DIMS]! += 1;
  }
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}

export interface FakeLlmCalls {
  prompts: string[];
}

export function fakeLlm(respond?: (opts: GenerateJsonOptions<z.ZodType>) => unknown): Llm & { calls: FakeLlmCalls } {
  const calls: FakeLlmCalls = { prompts: [] };
  return {
    calls,
    async embed(texts) {
      return texts.map(fakeEmbed);
    },
    async generateJson(opts) {
      calls.prompts.push(opts.parts.map((p) => ('text' in p ? p.text : '[pdf]')).join('\n'));
      if (!respond) throw new Error('unexpected LLM call');
      return opts.schema.parse(respond(opts as GenerateJsonOptions<z.ZodType>)) as never;
    },
  };
}
