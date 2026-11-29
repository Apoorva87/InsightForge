import { describe, expect, it } from 'vitest';
import { findMatches, normalizeForSearch } from './search';

describe('search', () => {
  it('matches case- and diacritic-insensitively', () => {
    expect(normalizeForSearch('Éléve CAFÉ')).toBe('eleve cafe');
    expect(findMatches('Le café est noir', 'CAFE')).toEqual([[3, 7]]);
  });

  it('maps match ranges back to the original text', () => {
    const text = 'Crème brûlée, then crème again';
    const ranges = findMatches(text, 'creme');
    expect(ranges.map(([s, e]) => text.slice(s, e))).toEqual(['Crème', 'crème']);
  });

  it('handles decomposed input and returns nothing for a blank query', () => {
    const decomposed = 'café au lait';
    expect(findMatches(decomposed, 'café').map(([s, e]) => decomposed.slice(s, e))).toEqual(['café']);
    expect(findMatches('anything', '   ')).toEqual([]);
  });
});
