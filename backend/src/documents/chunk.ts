export interface PageText {
  /** 1-based PDF page, or null for plain-text documents. */
  page: number | null;
  markdown: string;
}

export interface Chunk {
  page: number | null;
  position: number;
  content: string;
  /** Nearest preceding heading; used only to give the embedding context, never shown as evidence. */
  heading: string;
}

export const MAX_CHUNK_CHARS = 1500;

const HEADING = /^#{1,6}\s/;
const TABLE_SEPARATOR = /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/;

const hardSlice = (s: string, max: number): string[] => {
  const out: string[] = [];
  for (let i = 0; i < s.length; i += max) out.push(s.slice(i, i + max));
  return out;
};

function splitTable(lines: string[], max: number): string[] {
  const hasHeader = lines.length > 2 && TABLE_SEPARATOR.test(lines[1]!.trim());
  const header = hasHeader ? lines.slice(0, 2) : [];
  const rows = hasHeader ? lines.slice(2) : lines;
  const pieces: string[] = [];
  let cur = [...header];
  let len = header.join('\n').length;
  for (const row of rows) {
    if (cur.length > header.length && len + row.length + 1 > max) {
      pieces.push(cur.join('\n'));
      cur = [...header]; // repeat the header so every piece is self-describing
      len = header.join('\n').length;
    }
    cur.push(row);
    len += row.length + 1;
  }
  if (cur.length > header.length) pieces.push(cur.join('\n'));
  return pieces.flatMap((p) => (p.length > max ? hardSlice(p, max) : [p]));
}

function splitProse(block: string, max: number): string[] {
  const sentences = block.split(/(?<=[.!?])\s+|\n/).filter(Boolean);
  const pieces: string[] = [];
  let cur = '';
  for (const s of sentences) {
    if (cur && cur.length + s.length + 1 > max) {
      pieces.push(cur);
      cur = '';
    }
    cur = cur ? `${cur} ${s}` : s;
  }
  if (cur) pieces.push(cur);
  return pieces.flatMap((p) => (p.length > max ? hardSlice(p, max) : [p]));
}

/** Splits one block so no piece exceeds `max`. Tables are split by row, never mid-row. */
function fit(block: string, max: number): string[] {
  if (block.length <= max) return [block];
  const lines = block.split('\n');
  return lines.every((l) => l.trim().startsWith('|')) ? splitTable(lines, max) : splitProse(block, max);
}

/**
 * Structure-aware chunking. A chunk never spans pages (so a citation's page number is exact), tables
 * stay whole where they fit, and a heading is never left stranded at the end of a chunk.
 */
export function chunkPages(pages: PageText[], maxChars = MAX_CHUNK_CHARS): Chunk[] {
  const out: Chunk[] = [];
  let heading = '';
  let position = 0;

  for (const p of pages) {
    const blocks = p.markdown.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
    let buf: string[] = [];
    let len = 0;
    let bufHeading = heading;

    const flush = () => {
      if (!buf.length) return;
      out.push({ page: p.page, position: position++, content: buf.join('\n\n'), heading: bufHeading });
      buf = [];
      len = 0;
    };

    for (const block of blocks) {
      const isHeading = HEADING.test(block);
      const headingText = isHeading ? block.split('\n')[0]!.replace(/^#+\s*/, '') : '';
      for (const piece of fit(block, maxChars)) {
        if (buf.length && len + piece.length + 2 > maxChars) {
          const last = buf[buf.length - 1]!;
          const stranded = buf.length > 1 && HEADING.test(last) ? buf.pop() : undefined;
          flush();
          if (stranded) {
            buf.push(stranded);
            len = stranded.length + 2;
            bufHeading = stranded.replace(/^#+\s*/, '');
          }
        }
        if (!buf.length) bufHeading = isHeading ? headingText : heading;
        buf.push(piece);
        len += piece.length + 2;
      }
      if (isHeading) heading = headingText;
    }
    flush();
  }
  return out;
}

/** What gets embedded: the chunk plus light context. The stored/cited text stays the raw chunk. */
export function embeddingText(title: string, c: Chunk): string {
  const ctx = c.heading ? `${title} — ${c.heading}` : title;
  return `${ctx}\n\n${c.content}`;
}
