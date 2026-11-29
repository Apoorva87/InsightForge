import { parseClock } from './time';

// Restricted Markdown for lesson summaries: paragraphs, *em*, **strong**, "-" and "1." lists,
// and [mm:ss] cue references. Anything else, including HTML, stays literal text.
export type Inline =
  | { type: 'text'; text: string }
  | { type: 'em'; text: string }
  | { type: 'strong'; text: string }
  | { type: 'cue'; seconds: number; label: string };

export type Block =
  | { type: 'paragraph'; inlines: Inline[] }
  | { type: 'list'; ordered: boolean; items: Inline[][] };

export interface ParsedSummary {
  keyIdea: Inline[] | null;
  body: Block[];
}

const TOKEN = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[(?:\d+:)?[0-5]?\d:[0-5]\d\])/g;

export function parseInlines(text: string): Inline[] {
  const out: Inline[] = [];
  const pushText = (t: string) => {
    if (!t) return;
    const last = out[out.length - 1];
    if (last?.type === 'text') last.text += t;
    else out.push({ type: 'text', text: t });
  };
  let last = 0;
  for (const match of text.matchAll(TOKEN)) {
    const token = match[0];
    pushText(text.slice(last, match.index));
    if (token.startsWith('**')) out.push({ type: 'strong', text: token.slice(2, -2) });
    else if (token.startsWith('*')) out.push({ type: 'em', text: token.slice(1, -1) });
    else {
      const label = token.slice(1, -1);
      const seconds = parseClock(label);
      if (seconds === null) pushText(token);
      else out.push({ type: 'cue', seconds, label });
    }
    last = match.index! + token.length;
  }
  pushText(text.slice(last));
  return out;
}

const LIST_ITEM = /^\s*(?:([-*])|(\d+)\.)\s+(.*)$/;

function parseBlocks(source: string): Array<Block | { type: 'heading'; text: string }> {
  const blocks: Array<Block | { type: 'heading'; text: string }> = [];
  for (const chunk of source.replace(/\r\n?/g, '\n').split(/\n\s*\n/)) {
    const lines = chunk.split('\n').filter((line) => line.trim() !== '');
    if (lines.length === 0) continue;
    const heading = /^#{1,6}\s+(.*)$/.exec(lines[0]);
    if (heading && lines.length === 1) {
      blocks.push({ type: 'heading', text: heading[1].trim() });
      continue;
    }
    const items = lines.map((line) => LIST_ITEM.exec(line));
    if (items.every(Boolean)) {
      blocks.push({
        type: 'list',
        ordered: Boolean(items[0]![2]),
        items: items.map((m) => parseInlines(m![3].trim())),
      });
      continue;
    }
    blocks.push({ type: 'paragraph', inlines: parseInlines(lines.map((l) => l.trim()).join(' ')) });
  }
  return blocks;
}

/**
 * Splits a summary into the key idea (its first paragraph) and the body (everything after).
 * A leading "# Title" line is the summary's own title and is not shown in the notes panel;
 * any later heading is kept as a plain paragraph so no text is lost.
 */
export function parseSummary(source: string): ParsedSummary {
  const blocks = parseBlocks(source);
  if (blocks[0]?.type === 'heading') blocks.shift();
  const normalised: Block[] = blocks.map((block) =>
    block.type === 'heading' ? { type: 'paragraph', inlines: [{ type: 'text', text: block.text }] } : block);
  const first = normalised.findIndex((block) => block.type === 'paragraph');
  if (first < 0) return { keyIdea: null, body: normalised };
  const keyIdea = (normalised[first] as Extract<Block, { type: 'paragraph' }>).inlines;
  return { keyIdea, body: normalised.filter((_, i) => i !== first) };
}
