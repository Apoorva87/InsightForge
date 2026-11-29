import { describe, expect, it } from 'vitest';
import { parseSummary } from './markdown';

describe('parseSummary', () => {
  it('takes the first paragraph as the key idea and skips a leading title', () => {
    const parsed = parseSummary('# Reading a river gauge\n\nChoose a baseline.\n\nThen compare.\n');
    expect(parsed.keyIdea).toEqual([{ type: 'text', text: 'Choose a baseline.' }]);
    expect(parsed.body).toEqual([{ type: 'paragraph', inlines: [{ type: 'text', text: 'Then compare.' }] }]);
  });

  it('parses emphasis, strong, lists and [mm:ss] cue references', () => {
    const parsed = parseSummary('Key.\n\nSee *this* and **that** at [02:35].\n\n- one\n- two [1:02:03]\n\n1. first\n2. second');
    expect(parsed.body[0]).toEqual({ type: 'paragraph', inlines: [
      { type: 'text', text: 'See ' }, { type: 'em', text: 'this' }, { type: 'text', text: ' and ' },
      { type: 'strong', text: 'that' }, { type: 'text', text: ' at ' }, { type: 'cue', seconds: 155, label: '02:35' },
      { type: 'text', text: '.' },
    ] });
    expect(parsed.body[1]).toEqual({ type: 'list', ordered: false, items: [
      [{ type: 'text', text: 'one' }],
      [{ type: 'text', text: 'two ' }, { type: 'cue', seconds: 3723, label: '1:02:03' }],
    ] });
    expect(parsed.body[2]).toMatchObject({ type: 'list', ordered: true });
  });

  it('keeps raw HTML as literal text', () => {
    const parsed = parseSummary('Key.\n\n<img src=x onerror=alert(1)> <b>bold</b>');
    expect(parsed.body).toEqual([{ type: 'paragraph', inlines: [
      { type: 'text', text: '<img src=x onerror=alert(1)> <b>bold</b>' },
    ] }]);
  });

  it('joins soft-wrapped lines inside a paragraph', () => {
    expect(parseSummary('Line one\nline two').keyIdea).toEqual([{ type: 'text', text: 'Line one line two' }]);
  });
});
