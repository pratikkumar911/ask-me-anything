import type { z } from 'zod';

export type Part = { text: string } | { pdfBase64: string };
export type EmbedTask = 'document' | 'query';
export type LlmPurpose = 'extract' | 'answer';

export interface GenerateJsonOptions<S extends z.ZodType> {
  purpose: LlmPurpose;
  system: string;
  parts: Part[];
  /** JSON Schema sent to the model to constrain the output. */
  jsonSchema: object;
  /** Zod schema the response is validated against. Never trust model output unvalidated. */
  schema: S;
}

/** Everything the app needs from an LLM provider. Tests inject a fake. */
export interface Llm {
  embed(texts: string[], task: EmbedTask): Promise<number[][]>;
  generateJson<S extends z.ZodType>(opts: GenerateJsonOptions<S>): Promise<z.infer<S>>;
}
