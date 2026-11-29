import { describe, expect, it } from 'vitest';
import { formatPublishedAt, publishFailure } from './publish';

describe('publish copy', () => {
  it('formats the published time as "28 Nov 2026, 16:20"', () => {
    expect(formatPublishedAt('2026-11-28T16:20:05.123Z', 'UTC')).toBe('28 Nov 2026, 16:20');
    expect(formatPublishedAt('2026-01-03T09:05:00.000Z', 'UTC')).toBe('3 Jan 2026, 09:05');
  });

  it('states the failure and what still holds, with the server message', () => {
    expect(publishFailure(1, 'The course already uses a newer lesson revision.')).toEqual([
      "Couldn't publish. Revision 1 wasn't published, and learners still see what they saw before.",
      'The course already uses a newer lesson revision.',
    ]);
    expect(publishFailure(3, null)).toEqual([
      "Couldn't publish. Revision 3 wasn't published, and learners still see what they saw before.",
    ]);
  });
});
