import { Fragment, useMemo } from 'react';
import type { Inline } from '../lib/markdown';
import { parseSummary } from '../lib/markdown';
import type { ChapterRange } from '../lib/lesson';
import { formatClock } from '../lib/time';

/** M1 ships notes only; practice and review arrive in M3 (see the mockup). */
export type PanelState = 'notes' | 'practice' | 'review';

interface Props {
  state: PanelState;
  summary: string;
  chapters: ChapterRange[];
  chapterIndex: number;
  duration: number;
  onCueRef: (seconds: number) => void;
}

const LABELS: Record<PanelState, string> = { notes: 'Chapter notes', practice: 'Practice', review: 'Review' };

export function SidePanel({ state, summary, chapters, chapterIndex, duration, onCueRef }: Props) {
  return (
    <aside className="em-side" data-testid="side-panel" data-state={state} aria-label={LABELS[state]}>
      {state === 'notes' && chapterIndex >= 0 && (
        <NotesPanel key={chapters[chapterIndex].id} summary={summary} chapters={chapters} chapterIndex={chapterIndex}
          duration={duration} onCueRef={onCueRef} />
      )}
    </aside>
  );
}

function NotesPanel({ summary, chapters, chapterIndex, duration, onCueRef }: Omit<Props, 'state'>) {
  const parsed = useMemo(() => parseSummary(summary), [summary]);
  const chapter = chapters[chapterIndex];
  const renderInlines = (inlines: Inline[]) => inlines.map((inline, i) => {
    switch (inline.type) {
      case 'text':
        return <Fragment key={i}>{inline.text}</Fragment>;
      case 'em':
        return <em key={i}>{inline.text}</em>;
      case 'strong':
        return <strong key={i}>{inline.text}</strong>;
      case 'cue':
        return inline.seconds <= duration ? (
          <button key={i} type="button" className="em-cueref em-tnum" aria-label={`Go to ${inline.label}`}
            onClick={() => onCueRef(inline.seconds)}>
            {inline.label}
          </button>
        ) : (
          <Fragment key={i}>[{inline.label}]</Fragment>
        );
      default:
        return null;
    }
  });

  return (
    <div className="em-notes">
      <span className="em-kicker em-tnum">
        Chapter {chapterIndex + 1} of {chapters.length}, {formatClock(chapter.start_s)}–{formatClock(chapter.end_s)}
      </span>
      <h2 className="em-panel-title">{chapter.heading}</h2>
      {parsed.keyIdea && <p className="em-keyidea">{renderInlines(parsed.keyIdea)}</p>}
      {parsed.body.map((block, i) => (block.type === 'paragraph'
        ? <p key={i}>{renderInlines(block.inlines)}</p>
        : block.ordered
          ? <ol key={i}>{block.items.map((item, j) => <li key={j}>{renderInlines(item)}</li>)}</ol>
          : <ul key={i}>{block.items.map((item, j) => <li key={j}>{renderInlines(item)}</li>)}</ul>))}
    </div>
  );
}
