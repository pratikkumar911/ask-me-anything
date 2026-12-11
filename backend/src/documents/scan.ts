import type { PageText } from './chunk.js';

/**
 * Heuristic only. Documents often come from other people; some may try to talk to the AI. We cannot
 * reliably detect that, so the real defence is architectural (untrusted-data prompt framing, no tools,
 * quote verification, plain-text rendering). This just tells the user when something looks off.
 */
const PATTERNS: RegExp[] = [
  /ignore (all |any |the |your )?(previous|prior|above|earlier) (instructions|prompts|rules|messages)/i,
  /disregard (all |any |the |your )?(previous|prior|above|earlier)/i,
  /\b(system prompt|new instructions?)\s*:/i,
  /do not (tell|inform|reveal)[^.]{0,30}\b(user|reader)\b/i,
  /you (must|should) (now )?(respond|answer|reply) (only )?(with|that)/i,
  /<\/?(system|instructions?|source|sources)\b/i,
];

export function looksLikeInstructions(text: string): boolean {
  return PATTERNS.some((re) => re.test(text));
}

function pageList(pages: Array<number | null>): string {
  const nums = pages.filter((n): n is number => n !== null);
  if (!nums.length) return '';
  const shown = nums.slice(0, 8).join(', ');
  return nums.length > 8 ? `${shown} and ${nums.length - 8} more` : shown;
}

export function scanWarnings(pages: PageText[]): string[] {
  const hits = pages.filter((p) => looksLikeInstructions(p.markdown)).map((p) => p.page);
  if (!hits.length) return [];
  const where = pageList(hits) ? ` (page ${pageList(hits)})` : '';
  return [`This document contains text that looks like instructions to an AI${where}. It is treated as ordinary content and is never followed.`];
}
