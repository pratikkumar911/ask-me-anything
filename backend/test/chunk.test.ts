import { describe, expect, it } from 'vitest';
import { chunkPages, embeddingText } from '../src/documents/chunk.js';

const table = (rows: number) =>
  ['| Item | Cost |', '| --- | --- |', ...Array.from({ length: rows }, (_, i) => `| Widget number ${i} | ${1000 + i} |`)].join('\n');

describe('chunkPages', () => {
  it('keeps a small table whole and never mixes pages', () => {
    const chunks = chunkPages([
      { page: 1, markdown: `# Pricing\n\nIntro text.\n\n${table(3)}` },
      { page: 2, markdown: 'Second page text.' },
    ]);
    expect(chunks.map((c) => c.page)).toEqual([1, 2]);
    expect(chunks[0]!.content).toContain(table(3));
  });

  it('splits a long table by row and repeats the header in every piece', () => {
    const chunks = chunkPages([{ page: 4, markdown: table(120) }], 600);
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) {
      expect(c.content.startsWith('| Item | Cost |\n| --- | --- |')).toBe(true);
      expect(c.content.length).toBeLessThanOrEqual(600);
      for (const line of c.content.split('\n').slice(2)) expect(line).toMatch(/^\| Widget number \d+ \| \d+ \|$/); // no cut rows
    }
    expect(chunks.map((c) => c.content).join('\n')).toContain('| Widget number 119 | 1119 |');
  });

  it('does not leave a heading stranded at the end of a chunk', () => {
    const para = 'word '.repeat(60).trim() + '.';
    const chunks = chunkPages([{ page: 1, markdown: `${para}\n\n${para}\n\n## Termination\n\n${para}` }], 700);
    for (const c of chunks) expect(c.content.trimEnd().split('\n').pop()).not.toMatch(/^#{1,6}\s/);
  });

  it('carries the nearest heading as embedding context across pages', () => {
    const chunks = chunkPages([
      { page: 1, markdown: '## Refund policy\n\nShort.' },
      { page: 2, markdown: 'Continues on the next page.' },
    ]);
    expect(chunks[1]!.heading).toBe('Refund policy');
    expect(embeddingText('Terms', chunks[1]!)).toContain('Terms — Refund policy');
  });

  it('hard-splits oversized unbroken text and handles plain-text docs (null page)', () => {
    const chunks = chunkPages([{ page: null, markdown: 'x'.repeat(2500) }], 1000);
    expect(chunks).toHaveLength(3);
    expect(chunks.every((c) => c.page === null && c.content.length <= 1000)).toBe(true);
  });
});
