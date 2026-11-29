import { describe, expect, it } from 'vitest';
import { formatClock, spokenTime } from './time';

describe('formatClock', () => {
  it('uses mm:ss below an hour and h:mm:ss above', () => {
    expect(formatClock(0)).toBe('00:00');
    expect(formatClock(132.5)).toBe('02:12');
    expect(formatClock(760)).toBe('12:40');
    expect(formatClock(3600)).toBe('1:00:00');
    expect(formatClock(3725.9)).toBe('1:02:05');
  });
});

describe('spokenTime', () => {
  it('spells out minutes and seconds for aria-valuetext', () => {
    expect(spokenTime(271)).toBe('4 minutes 31 seconds');
    expect(spokenTime(760)).toBe('12 minutes 40 seconds');
    expect(spokenTime(61)).toBe('1 minute 1 second');
    expect(spokenTime(31)).toBe('31 seconds');
    expect(spokenTime(0)).toBe('0 seconds');
    expect(spokenTime(3660)).toBe('1 hour 1 minute');
  });
});
