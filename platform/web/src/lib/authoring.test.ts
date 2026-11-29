import { describe, expect, it } from 'vitest';
import type { AuthoringIndex, Collection } from '../api/types';
import {
  collectionStatus, joinNames, moveItem, outOf, parseClockInput, parseYouTubeId, reachesCopy, slugify, visibilitySummary, vttSummary, whereUsed,
} from './authoring';

describe('slugify', () => {
  it('makes an address from a title', () => {
    expect(slugify('Reading gauges')).toBe('reading-gauges');
    expect(slugify("  Tomás' río: part 2!  ")).toBe('tomas-rio-part-2');
    expect(slugify('***')).toBe('');
    expect(slugify('a'.repeat(100))).toHaveLength(80);
  });
});

describe('parseYouTubeId', () => {
  it.each([
    ['M7lc1UVf-VE', 'M7lc1UVf-VE'],
    ['https://www.youtube.com/watch?v=M7lc1UVf-VE&t=30s', 'M7lc1UVf-VE'],
    ['https://youtu.be/M7lc1UVf-VE?si=abc', 'M7lc1UVf-VE'],
    ['youtube.com/embed/M7lc1UVf-VE', 'M7lc1UVf-VE'],
    ['https://www.youtube-nocookie.com/embed/M7lc1UVf-VE', 'M7lc1UVf-VE'],
    ['https://m.youtube.com/shorts/M7lc1UVf-VE', 'M7lc1UVf-VE'],
  ])('reads %s', (input, id) => expect(parseYouTubeId(input)).toBe(id));

  it.each(['', 'short', 'https://vimeo.com/123456', 'https://www.youtube.com/watch?v=tooshort'])('rejects %s', (input) => {
    expect(parseYouTubeId(input)).toBeNull();
  });
});

describe('parseClockInput', () => {
  it('reads seconds, m:ss and h:mm:ss', () => {
    expect(parseClockInput('75')).toBe(75);
    expect(parseClockInput('1:05')).toBe(65);
    expect(parseClockInput('01:02:03')).toBe(3723);
    expect(parseClockInput(' 0:00 ')).toBe(0);
  });
  it('rejects anything else', () => {
    for (const bad of ['', '1:5', '1:60', 'abc', '-3']) expect(parseClockInput(bad)).toBeNull();
  });
});

describe('vttSummary', () => {
  it('counts cues and finds the last end', () => {
    expect(vttSummary('WEBVTT\n\n00:01.000 --> 00:04.000\nA\n\n00:00:05.000 --> 00:01:09.500\nB\n')).toEqual({ cues: 2, last_end_s: 69.5 });
    expect(vttSummary('1\n00:00:01,000 --> 00:00:02,000\nSRT\n')).toBeNull();
  });
});

describe('moveItem', () => {
  it('moves within bounds and leaves the input alone', () => {
    const list = ['a', 'b', 'c'];
    expect(moveItem(list, 0, 1)).toEqual(['b', 'a', 'c']);
    expect(moveItem(list, 2, 1)).toEqual(list);
    expect(moveItem(list, 0, -1)).toEqual(list);
    expect(list).toEqual(['a', 'b', 'c']);
  });
});

const collection = (slug: string, title: string, lessonIds: string[], published = 1): Collection => ({
  slug, title, published_revision: published, has_unpublished_changes: false, visibility: { everyone: false, learner_ids: [], group_ids: [] },
  lessons: lessonIds.map((lesson_id) => ({ lesson_id, revision: 1, title: lesson_id, required: true })),
});

describe('where a lesson is used, and what publishing reaches', () => {
  const index = {
    courses: [{ ...collection('foundations', 'Foundations', ['a', 'b']), level: 'foundation' as const }],
    playlists: [collection('week-1', 'Week 1', ['b']), collection('later', 'Later', ['c'])],
  } as unknown as AuthoringIndex;

  it('lists the courses and playlists whose outline has the lesson', () => {
    expect(whereUsed(index, 'b')).toEqual({ courses: ['Foundations'], playlists: ['Week 1'] });
    expect(whereUsed(index, 'z')).toEqual({ courses: [], playlists: [] });
  });

  it('counts reach in words', () => {
    expect(reachesCopy({ courses: 1, playlists: 0, learners: 4 })).toBe('It reaches 1 course, no playlists and 4 learners.');
    expect(reachesCopy({ courses: 2, playlists: 1, learners: 1 })).toBe('It reaches 2 courses, 1 playlist and 1 learner.');
    expect(reachesCopy({ courses: 0, playlists: 0, learners: 0 })).toBe('It isn’t in any published course or playlist yet.');
  });

  it('joins names as a sentence', () => {
    expect(joinNames([])).toBe('');
    expect(joinNames(['A'])).toBe('A');
    expect(joinNames(['A', 'B'])).toBe('A and B');
    expect(joinNames(['A', 'B', 'C'])).toBe('A, B and C');
  });
});

describe('collection status and visibility', () => {
  it('names the publish state', () => {
    expect(collectionStatus({ published_revision: null, has_unpublished_changes: true })).toBe('Not published yet');
    expect(collectionStatus({ published_revision: 2, has_unpublished_changes: false })).toBe('Published revision 2');
    expect(collectionStatus({ published_revision: 2, has_unpublished_changes: true })).toBe('Published revision 2 · unpublished changes');
  });

  it('summarises who can see an item', () => {
    const groups = [{ id: 'g1', name: 'Morning cohort', learner_ids: [], educator_ids: [] }];
    const learners = [{ id: 'l1', display_name: 'Sam', group_ids: [] }, { id: 'l2', display_name: 'Ada', group_ids: [] }];
    expect(visibilitySummary({ everyone: true, learner_ids: ['l1'], group_ids: [] }, groups, learners, 'North Academy')).toBe('Everyone in North Academy');
    expect(visibilitySummary({ everyone: false, learner_ids: ['l1', 'l2'], group_ids: ['g1'] }, groups, learners, 'North Academy')).toBe('Morning cohort, Sam and Ada');
    expect(visibilitySummary({ everyone: false, learner_ids: [], group_ids: [] }, groups, learners, 'North Academy')).toBe('Nobody yet');
  });
});

describe('publishConsequence', () => {
  it('says a correction replaces the live revision wherever the lesson is used', async () => {
    const { publishConsequence } = await import('./authoring');
    expect(publishConsequence({ revision: 2, liveRevision: 1, places: ['Foundations', 'Week 1'] })).toBe(
      'Revision 2 replaces revision 1 in Foundations and Week 1. Learners get it right away and keep their place. If the video changed, their progress for this lesson starts again.');
    expect(publishConsequence({ revision: 2, liveRevision: 1, places: [] })).toBe(
      'Revision 2 replaces revision 1. It isn’t in any course or playlist yet.');
  });

  it('says where a first revision will appear', async () => {
    const { publishConsequence } = await import('./authoring');
    expect(publishConsequence({ revision: 1, liveRevision: null, places: ['Foundations'] })).toBe(
      'Learners who can see Foundations get this lesson once that course or playlist is published.');
    expect(publishConsequence({ revision: 1, liveRevision: null, places: [] })).toBe(
      'It isn’t in any course or playlist yet. Add it to one so learners can find it.');
  });
});

describe('outOf', () => {
  it('agrees with the total', () => {
    expect(outOf(0, 1, 'lesson', 'lessons')).toBe('0 of 1 lesson');
    expect(outOf(1, 1, 'learner', 'learners')).toBe('1 of 1 learner');
    expect(outOf(2, 4, 'learner', 'learners')).toBe('2 of 4 learners');
    expect(outOf(0, 0, 'lesson', 'lessons')).toBe('0 of 0 lessons');
  });
});
