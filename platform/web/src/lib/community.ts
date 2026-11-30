import type { Badge } from '../api/types';

// Community and badges (M3 slice 3): wording shared by the Community pages and the badge shelf.

/** builder's fixed badge set (platform/server/community.js, badgeDetails), so the shelf can show what's still to earn. */
export const BADGES = [
  { badge: 'first_lesson', title: 'First lesson', criterion: 'Pass your first graded lesson quiz.', mark: '1' },
  { badge: 'perfect_score', title: 'Perfect score', criterion: 'Answer every graded question in a lesson correctly.', mark: '100' },
  { badge: 'five_lessons', title: 'Five lessons', criterion: 'Pass graded quizzes in five different lessons.', mark: '5' },
  { badge: 'course_complete', title: 'Course complete', criterion: 'Pass the graded quiz in every required lesson of a course.', mark: '✓' },
  { badge: 'helpful', title: 'Helpful', criterion: 'Reply five times in the academy forum.', mark: '★' },
] as const;

export const markOf = (badge: Badge['badge']) => BADGES.find((b) => b.badge === badge)?.mark ?? '•';

export const badgeArtPosition: Record<Badge['badge'], string> = {
  first_lesson: '0% 0%',
  perfect_score: '50% 0%',
  five_lessons: '100% 0%',
  course_complete: '0% 100%',
  helpful: '50% 100%',
};

/** builder's limits: titles 120 characters, posts 4,000, a moderation reason 500 (counted as code points, trimmed). */
export const MAX_TITLE = 120;
export const MAX_POST = 4000;
export const MAX_REASON = 500;
export const length = (text: string) => [...text.trim()].length;

/** "just now", "5 minutes ago", "3 hours ago", "yesterday", then the date. */
export function when(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const minutes = Math.floor((now - t) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return minutes === 1 ? '1 minute ago' : `${minutes} minutes ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? '1 hour ago' : `${hours} hours ago`;
  if (hours < 48) return 'yesterday';
  return new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

export const longDate = (iso: string) => new Date(Date.parse(iso)).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

/** The first words of a post, for "Replying to Sam: …". */
export function excerpt(text: string | null, max = 90): string {
  if (!text) return '';
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).replace(/\s+\S*$/, '')}…`;
}
