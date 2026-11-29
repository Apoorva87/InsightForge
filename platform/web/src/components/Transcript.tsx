import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { Cue, Interval } from '../api/types';
import { isCueWatched, type ChapterRange } from '../lib/lesson';
import { findMatches } from '../lib/search';
import { formatClock } from '../lib/time';
import { prefersReducedMotion } from '../lib/useMediaQuery';

interface Props {
  cues: Cue[];
  chapters: ChapterRange[];
  intervals: Interval[];
  activeIndex: number;
  highlightIndex: number;
  /** Seek when the player works; highlight only after an embed error. */
  onActivate: (index: number) => void;
}

const ANNOUNCE_EVERY_MS = 5000;
const SCROLL_KEYS = new Set(['PageUp', 'PageDown']);

interface Group {
  chapter: ChapterRange | null;
  cueIndices: number[];
}

function groupCues(cues: Cue[], chapters: ChapterRange[]): Group[] {
  const groups: Group[] = [];
  const starts = new Map(chapters.map((c) => [c.firstCueIndex, c]));
  cues.forEach((_, i) => {
    const chapter = starts.get(i);
    if (chapter || groups.length === 0) groups.push({ chapter: chapter ?? null, cueIndices: [] });
    groups[groups.length - 1].cueIndices.push(i);
  });
  return groups;
}

function isEditable(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  return !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
}

export function Transcript({ cues, chapters, intervals, activeIndex, highlightIndex, onActivate }: Props) {
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const rows = useRef(new Map<number, HTMLDivElement>());
  const expectedScroll = useRef<{ from: number; to: number } | null>(null);
  const lastAnnounce = useRef(-Infinity);
  const [following, setFollowing] = useState(true);
  const [focusIndex, setFocusIndex] = useState(() => Math.max(0, activeIndex));
  const [query, setQuery] = useState('');
  const [announcement, setAnnouncement] = useState('');

  const groups = useMemo(() => groupCues(cues, chapters), [cues, chapters]);
  const matches = useMemo(() => cues.map((cue) => findMatches(cue.text, query)), [cues, query]);
  const matchCount = matches.reduce((n, m) => n + m.length, 0);

  /** Scrolls the list ourselves and records the expected range, so the scroll events it causes are ignored. */
  const scrollListTo = useCallback((top: number) => {
    const list = listRef.current;
    if (!list) return;
    const max = Math.max(0, list.scrollHeight - list.clientHeight);
    const to = Math.min(max, Math.max(0, Math.round(top)));
    const smooth = !prefersReducedMotion() && typeof list.scrollTo === 'function';
    expectedScroll.current = { from: list.scrollTop, to };
    if (smooth) list.scrollTo({ top: to, behavior: 'smooth' });
    else list.scrollTop = to;
  }, []);

  const scrollToActive = useCallback((index: number) => {
    const list = listRef.current;
    const row = rows.current.get(index);
    if (!list || !row) return;
    // Keep the active row about a third of the way down the list.
    scrollListTo(row.offsetTop - list.clientHeight / 3);
  }, [scrollListTo]);

  // Following: track the active cue. In a gap there is no active cue, so the list holds still.
  useEffect(() => {
    if (following && activeIndex >= 0) scrollToActive(activeIndex);
  }, [following, activeIndex, scrollToActive]);

  // While focus is outside the list, the roving tab stop is the active cue. Derived during render, not
  // synced in an effect, so a fast Tab right after a seek can't land on a stale row.
  const [listHasFocus, setListHasFocus] = useState(false);
  const lastActive = useRef(activeIndex);
  if (activeIndex >= 0) lastActive.current = activeIndex; // idempotent, so safe during render
  const tabStop = listHasFocus ? focusIndex : activeIndex >= 0 ? activeIndex : Math.max(0, lastActive.current);

  // One polite announcement, only while following, at most every 5 s.
  useEffect(() => {
    if (!following || activeIndex < 0) return;
    const now = performance.now();
    if (now - lastAnnounce.current < ANNOUNCE_EVERY_MS) return;
    lastAnnounce.current = now;
    setAnnouncement(`Now playing: ${cues[activeIndex].text}`);
  }, [following, activeIndex, cues]);

  // "/" focuses search from anywhere that isn't already a text field.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey || isEditable(event.target)) return;
      event.preventDefault();
      searchRef.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // Any user scroll stops following: wheel, touch, scroll keys and scrollbar presses are caught directly.
  // Our own scrolls are recognised by position, not by a time window: the browser animates a smooth scroll
  // on its own schedule. A scroll event inside the range we started is ours until scrollend or the next
  // scroll we start; one outside it (a scrollbar drag elsewhere) is the learner's.
  const stopFollowing = useCallback(() => {
    expectedScroll.current = null;
    setFollowing(false);
  }, []);
  const onScroll = useCallback(() => {
    const list = listRef.current;
    const expected = expectedScroll.current;
    if (list && expected) {
      const lo = Math.min(expected.from, expected.to) - 2;
      const hi = Math.max(expected.from, expected.to) + 2;
      if (list.scrollTop >= lo && list.scrollTop <= hi) return;
    }
    stopFollowing();
  }, [stopFollowing]);
  useEffect(() => {
    const list = listRef.current;
    if (!list) return undefined;
    const onScrollEnd = () => {
      if (expectedScroll.current && Math.abs(list.scrollTop - expectedScroll.current.to) <= 2) expectedScroll.current = null;
    };
    list.addEventListener('scrollend', onScrollEnd);
    return () => list.removeEventListener('scrollend', onScrollEnd);
  }, []);

  /** Moves the roving focus. Scrolling a row into view is a keyboard scroll, so it stops following. */
  const moveFocus = useCallback((index: number) => {
    const clamped = Math.min(cues.length - 1, Math.max(0, index));
    setFocusIndex(clamped);
    const list = listRef.current;
    const row = rows.current.get(clamped);
    if (!list || !row) return;
    row.focus({ preventScroll: true });
    const top = row.offsetTop;
    const bottom = top + row.offsetHeight;
    if (top < list.scrollTop) {
      setFollowing(false);
      list.scrollTop = Math.max(0, top - 8);
    } else if (bottom > list.scrollTop + list.clientHeight) {
      setFollowing(false);
      list.scrollTop = bottom - list.clientHeight + 8;
    }
  }, [cues.length]);

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (SCROLL_KEYS.has(event.key)) {
      stopFollowing();
      return;
    }
    switch (event.key) {
      case 'ArrowDown':
        moveFocus(tabStop + 1);
        break;
      case 'ArrowUp':
        moveFocus(tabStop - 1);
        break;
      case 'Home':
        moveFocus(0);
        break;
      case 'End':
        moveFocus(cues.length - 1);
        break;
      case 'Enter':
      case ' ':
        onActivate(tabStop);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const withMatches = matches.flatMap((m, i) => (m.length ? [i] : []));
    if (withMatches.length === 0) return;
    const next = withMatches.find((i) => i > tabStop) ?? withMatches[0];
    setFollowing(false);
    moveFocus(next);
    const list = listRef.current;
    const row = rows.current.get(next);
    if (list && row) scrollListTo(row.offsetTop - list.clientHeight / 3);
  };

  const follow = () => {
    setFollowing(true);
    if (activeIndex >= 0) scrollToActive(activeIndex);
  };

  const renderText = (index: number) => {
    const text = cues[index].text;
    const ranges = matches[index];
    if (!ranges.length) return text;
    const parts: JSX.Element[] = [];
    let last = 0;
    ranges.forEach(([s, e], k) => {
      if (s > last) parts.push(<Fragment key={`t${k}`}>{text.slice(last, s)}</Fragment>);
      parts.push(<mark key={`m${k}`}>{text.slice(s, e)}</mark>);
      last = e;
    });
    if (last < text.length) parts.push(<Fragment key="tail">{text.slice(last)}</Fragment>);
    return parts;
  };

  return (
    <section className="em-transcript" aria-label="Transcript">
      <div className="em-tx-head">
        <h2 className="em-tx-label">Transcript</h2>
        <input
          ref={searchRef}
          className="em-search"
          type="search"
          placeholder="Search this lesson"
          aria-label="Search this lesson"
          aria-keyshortcuts="/"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onSearchKeyDown}
        />
        {query.trim() && (
          <span className="em-match-count em-tnum" aria-live="polite">
            {matchCount === 0 ? 'No matches' : matchCount === 1 ? '1 match' : `${matchCount} matches`}
          </span>
        )}
        <button type="button" className="em-follow" aria-pressed={following} onClick={following ? stopFollowing : follow}>
          <span className="em-follow-dot" aria-hidden="true" />
          {following ? 'Following playback' : 'Follow playback'}
        </button>
      </div>
      <div
        ref={listRef}
        className="em-rows em-tnum"
        role="listbox"
        aria-label="Transcript"
        onKeyDown={onListKeyDown}
        onFocus={() => setListHasFocus(true)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setListHasFocus(false);
        }}
        onScroll={onScroll}
        onWheel={stopFollowing}
        onTouchMove={stopFollowing}
        onPointerDown={(event) => {
          if (event.target === event.currentTarget) stopFollowing(); // the scrollbar
        }}
      >
        {groups.map((group, g) => (
          <div key={group.chapter?.id ?? `g${g}`} role="group" aria-labelledby={group.chapter ? `chapter-${group.chapter.id}` : undefined}>
            {group.chapter && (
              <div className="em-chapter-row" role="presentation">
                <span className="em-chapter-time">{formatClock(group.chapter.start_s)}</span>
                <h3 id={`chapter-${group.chapter.id}`} className="em-chapter-heading">{group.chapter.heading}</h3>
              </div>
            )}
            {group.cueIndices.map((i) => {
              const cue = cues[i];
              const active = i === activeIndex;
              const watched = isCueWatched(cue, intervals);
              return (
                <div
                  key={cue.id}
                  id={`cue-row-${cue.id}`}
                  ref={(el) => {
                    if (el) rows.current.set(i, el);
                    else rows.current.delete(i);
                  }}
                  className="em-cue"
                  role="option"
                  tabIndex={i === tabStop ? 0 : -1}
                  aria-selected={i === tabStop}
                  aria-current={active ? 'true' : undefined}
                  data-watched={watched || undefined}
                  data-highlighted={i === highlightIndex ? 'true' : undefined}
                  onFocus={() => setFocusIndex(i)}
                  onClick={() => {
                    setFocusIndex(i);
                    onActivate(i);
                  }}
                >
                  <span className="em-cue-time">{formatClock(cue.start_s)}</span>
                  <span className="em-cue-mark" aria-hidden="true" />
                  <span className="em-cue-text">
                    {renderText(i)}
                    {active && <span className="em-nowtag">Now playing</span>}
                    {watched && <span className="em-sr-only">, watched</span>}
                  </span>
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <div className="em-sr-only" aria-live="polite">{announcement}</div>
    </section>
  );
}
