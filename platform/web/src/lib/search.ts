const MARKS = /\p{M}/gu;

const fold = (text: string) => text.normalize('NFD').replace(MARKS, '').toLowerCase();

export function normalizeForSearch(text: string): string {
  return fold(text);
}

/**
 * Case- and diacritic-insensitive matches of query in text, as [start, end) ranges into the
 * original string. Each original code point is folded on its own, so ranges map back exactly.
 */
export function findMatches(text: string, query: string): Array<[number, number]> {
  const needle = fold(query.trim());
  if (!needle) return [];
  let folded = '';
  const origin: number[] = []; // origin[i] = index in text of the code point that produced folded[i]
  let offset = 0;
  for (const char of text) {
    const piece = fold(char);
    for (let k = 0; k < piece.length; k += 1) origin.push(offset);
    folded += piece;
    offset += char.length;
  }
  origin.push(text.length);
  const ranges: Array<[number, number]> = [];
  let from = 0;
  for (;;) {
    const at = folded.indexOf(needle, from);
    if (at < 0) break;
    const start = origin[at];
    const lastOrigin = origin[at + needle.length - 1];
    // Extend to the end of the last matched code point, including any combining marks folded away.
    let end = lastOrigin + (text.codePointAt(lastOrigin)! > 0xffff ? 2 : 1);
    while (end < text.length && /\p{M}/u.test(text[end])) end += 1;
    ranges.push([start, end]);
    from = at + needle.length;
  }
  return ranges;
}
