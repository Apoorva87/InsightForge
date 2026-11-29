import { sha256, stableId } from '../server/bundles.js';

const timingLine = /^(\S+)[ \t]+-->[ \t]+(\S+)(?:[ \t]+.*)?$/;
const timestamp = /^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/;
const entities = { amp: '&', lt: '<', gt: '>', lrm: '\u200e', rlm: '\u200f', nbsp: '\u00a0' };

function seconds(value) {
  const match = timestamp.exec(value);
  if (!match) return null;
  const [, hours = '0', minutes, whole, milliseconds] = match;
  const total = Number(hours) * 3600 + Number(minutes) * 60 + Number(whole) + Number(milliseconds) / 1000;
  return Number.isFinite(total) ? total : null;
}

function plainText(text) {
  return text.replace(/<\/?[a-z][^<>]*>|<\d[\d:.]*>/gi, '')
    .replace(/&(amp|lt|gt|lrm|rlm|nbsp|#[0-9]+|#[xX][0-9a-fA-F]+);/g, (_, name) => {
      if (!name.startsWith('#')) return entities[name];
      const hex = /^#[xX]/.test(name);
      const codePoint = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (codePoint === 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
        return '\uFFFD';
      }
      return String.fromCodePoint(codePoint);
    })
    .trim();
}

export function parseWebVtt(source) {
  const lines = source.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  const cues = [];
  const errors = {};
  if (!/^WEBVTT(?:[ \t][^\r\n]*)?$/.test(lines[0]) || lines[0].includes('-->')) {
    return { cues, errors: { 'vtt.line.1': 'Expected a WEBVTT header.' } };
  }

  const isBlank = (line) => line.trim() === '';
  let cursor = 1;
  while (cursor < lines.length && !isBlank(lines[cursor])) {
    if (lines[cursor].includes('-->')) {
      return { cues, errors: { ['vtt.line.' + (cursor + 1)]: 'Expected a blank line after the WEBVTT header.' } };
    }
    cursor++;
  }

  while (cursor < lines.length) {
    if (isBlank(lines[cursor])) {
      cursor++;
      continue;
    }

    const start = cursor;
    while (cursor < lines.length && !isBlank(lines[cursor])) cursor++;
    const block = lines.slice(start, cursor);
    if (/^NOTE(?:[ \t]|$)/.test(block[0])
      || (/^(STYLE|REGION)[ \t]*$/.test(block[0]) && !block[1]?.includes('-->'))) continue;

    const timingIndex = block[0].includes('-->') ? 0 : 1;
    const match = timingLine.exec(block[timingIndex]?.trim() ?? '');
    const start_s = match ? seconds(match[1]) : null;
    const end_s = match ? seconds(match[2]) : null;
    if (start_s === null || end_s === null) {
      const line = start + Math.min(timingIndex, block.length - 1) + 1;
      errors['vtt.line.' + line] = 'Expected cue start and end in MM:SS.mmm or HH:MM:SS.mmm format.';
      continue;
    }

    const textLines = block.slice(timingIndex + 1);
    const unexpectedArrow = textLines.findIndex((line) => line.includes('-->'));
    if (unexpectedArrow >= 0) {
      errors['vtt.line.' + (start + timingIndex + unexpectedArrow + 2)] = 'Expected a blank line between cues.';
    }
    const identifier = timingIndex === 1 ? block[0] : null;
    const id = identifier && (stableId.test(identifier) ? identifier : 'vtt-' + sha256(identifier).slice(0, 32));
    cues.push({ id, start_s, end_s, text: plainText(textLines.join('\n')) });
  }

  const allocated = new Set(cues.map(({ id }) => id));
  let number = 1;
  for (const [index, cue] of cues.entries()) {
    if (cue.id) continue;
    number = Math.max(number, index + 1);
    while (allocated.has('cue-' + number)) number++;
    cue.id = 'cue-' + number;
    number++;
  }
  return { cues, errors };
}
