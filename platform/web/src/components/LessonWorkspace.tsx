import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Course, Lesson, Progress } from '../api/types';
import { PlaybackClock, type ClockSnapshot } from '../clock/PlaybackClock';
import { ProgressQueue, type ProgressQueueOptions } from '../clock/progress';
import { activeCueIndex, chapterAt, chapterRanges } from '../lib/lesson';
import { formatClock } from '../lib/time';
import { useMediaQuery } from '../lib/useMediaQuery';
import type { PlayerFactory } from '../player/createPlayer';
import type { Player } from '../player/Player';
import { EmbedError } from './EmbedError';
import { Rail } from './Rail';
import { SidePanel, type PanelState } from './SidePanel';
import { TimeRuler } from './TimeRuler';
import { Transcript } from './Transcript';

export interface LessonWorkspaceProps {
  academy: { slug: string; name: string };
  /** Null in the draft preview when the lesson isn't in a published course yet. */
  course: Course | null;
  lesson: Lesson;
  playerFactory: PlayerFactory;
  send: ProgressQueueOptions['send'];
  panelState?: PanelState;
  /** False in the admin draft preview: the clock runs but nothing is written. */
  writesEnabled?: boolean;
  onProgress?: (progress: Progress) => void;
  /** 409 on a progress write: the video changed under this tab. Reload the lesson (it carries the notice). */
  onVideoChanged?: () => void;
  /** A progress response named a newer revision: reload the lesson; the player and clock stay as they are. */
  onCorrection?: (revision: number) => void;
  onUnavailable?: () => void;
}

interface Engine {
  player: Player;
  clock: PlaybackClock;
}

const IDLE: ClockSnapshot = { time: 0, state: 'unstarted', rate: 1, ready: false, error: null, intervals: [] };
const idleStore = { subscribe: () => () => {}, getSnapshot: () => IDLE };

export function LessonWorkspace(props: LessonWorkspaceProps) {
  const { academy, course, lesson, playerFactory, panelState = 'notes', writesEnabled = true } = props;
  const hostRef = useRef<HTMLDivElement>(null);
  const callbacks = useRef(props);
  callbacks.current = props;
  const [engine, setEngine] = useState<Engine | null>(null);
  const [highlightIndex, setHighlightIndex] = useState(-1);
  const wide = useMediaQuery('(min-width: 1440px)');
  const [outlineOverride, setOutlineOverride] = useState<boolean | null>(null);
  const expanded = outlineOverride ?? wide;

  useEffect(() => {
    const host = hostRef.current!;
    const player = playerFactory.create(host, lesson);
    const queue = new ProgressQueue({
      send: (event, options) => callbacks.current.send(event, options),
      onProgress: (progress) => {
        clock.adoptServerIntervals(progress.watched_intervals);
        callbacks.current.onProgress?.(progress);
      },
      onVideoChanged: () => callbacks.current.onVideoChanged?.(),
      onCorrection: (revision) => callbacks.current.onCorrection?.(revision),
      heldRevision: () => callbacks.current.lesson.revision,
      onUnavailable: () => callbacks.current.onUnavailable?.(),
    });
    const clock = new PlaybackClock({
      player,
      lesson: { mediaEpoch: lesson.media_epoch, duration: lesson.duration_s },
      initialIntervals: lesson.progress?.watched_intervals ?? [],
      initialResume: lesson.progress?.resume_s,
      write: (event, options) => queue.enqueue(event, options),
      writesEnabled,
    });
    player.load(lesson.youtube_id);
    setEngine({ player, clock });
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') clock.flushHidden();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      clock.flushHidden();
      clock.destroy();
      player.destroy();
      setEngine(null);
    };
    // A new lesson or a new video (media epoch) gets a new player and clock. A correction that keeps the video
    // only changes the transcript, chapters and notes, so the learner keeps their place (work order rule 1).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lesson.lesson_id, lesson.media_epoch, playerFactory]);

  const store = engine?.clock ?? idleStore;
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const chapters = useMemo(() => chapterRanges(lesson), [lesson]);
  const failed = snapshot.error !== null;
  // After an embed error nothing plays: no cue is "Now playing", and the ruler and notes follow the
  // highlighted cue, or the learner's saved position until they pick one.
  const displayTime = failed
    ? (highlightIndex >= 0 ? lesson.cues[highlightIndex].start_s : lesson.progress?.resume_s ?? 0)
    : snapshot.time;
  const activeIndex = failed ? -1 : activeCueIndex(lesson.cues, snapshot.time);
  const chapterIndex = chapterAt(chapters, displayTime);

  const seek = useCallback((seconds: number) => {
    engine?.clock.seek(seconds);
  }, [engine]);

  // After an embed error, choosing a cue only highlights it.
  const activateCue = useCallback((index: number) => {
    if (failed) setHighlightIndex(index);
    else seek(lesson.cues[index].start_s);
  }, [failed, seek, lesson.cues]);

  const onCueRef = useCallback((seconds: number) => {
    if (!failed) return seek(seconds);
    const index = activeCueIndex(lesson.cues, seconds);
    if (index >= 0) setHighlightIndex(index);
  }, [failed, seek, lesson.cues]);

  return (
    <div className="em-workspace" data-outline={expanded ? 'open' : 'closed'} data-outline-overlay={(!wide && expanded) || undefined}>
      <Rail academy={academy.slug} course={course} lessonId={lesson.lesson_id} lessonTitle={lesson.title} chapters={chapters} chapterIndex={chapterIndex}
        expanded={expanded} onToggle={() => setOutlineOverride(!expanded)} onChapter={seek} />
      <section className="em-center" aria-label="Lesson player and transcript">
        <div className="em-stage">
          {lesson.notice?.kind === 'video-changed' && (
            <p className="em-notice" role="note">
              This lesson has a new video, so it starts from the beginning. The transcript and notes match the new video.
            </p>
          )}
          <div className="em-video" data-player={playerFactory.mode}>
            <div ref={hostRef} className="em-video-host" hidden={failed} />
            {playerFactory.mode === 'fake' && !failed && (
              <div className="em-fake-screen" aria-hidden="true">
                <span className="em-fake-label">Fixture clock, no video</span>
                <span className="em-fake-time em-tnum">{formatClock(snapshot.time)}</span>
              </div>
            )}
            {failed && <EmbedError code={snapshot.error!} youtubeId={lesson.youtube_id} />}
          </div>
          <TimeRuler time={displayTime} duration={lesson.duration_s} intervals={snapshot.intervals} chapters={chapters}
            chapterIndex={chapterIndex} disabled={failed || !snapshot.ready} onSeek={seek} />
        </div>
        <Transcript cues={lesson.cues} chapters={chapters} intervals={snapshot.intervals} activeIndex={activeIndex}
          highlightIndex={highlightIndex} onActivate={activateCue} />
      </section>
      <SidePanel state={panelState} summary={lesson.summary} chapters={chapters} chapterIndex={chapterIndex}
        duration={lesson.duration_s} onCueRef={onCueRef} />
    </div>
  );
}
