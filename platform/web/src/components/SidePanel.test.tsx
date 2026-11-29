import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SidePanel } from './SidePanel';
import { chapterRanges } from '../lib/lesson';
import lesson from '../fixtures/lesson.json';
import type { Lesson } from '../api/types';

const chapters = chapterRanges(lesson as Lesson);

describe('SidePanel notes', () => {
  it('renders restricted Markdown with [mm:ss] references as seek buttons and no raw HTML', () => {
    const onCueRef = vi.fn();
    render(<SidePanel state="notes" duration={320} chapters={chapters} chapterIndex={1} onCueRef={onCueRef}
      summary={'# T\n\nKey idea.\n\nRevisit [02:35] and *why*.\n\n- one\n- <script>alert(1)</script>'} />);
    fireEvent.click(screen.getByRole('button', { name: 'Go to 02:35' }));
    expect(onCueRef).toHaveBeenCalledWith(155);
    expect(screen.getByText('why').tagName).toBe('EM');
    expect(document.querySelector('script')).toBeNull();
    expect(screen.getByText('<script>alert(1)</script>')).toBeInTheDocument();
  });

  it('keeps out-of-range references as plain text', () => {
    render(<SidePanel state="notes" duration={320} chapters={chapters} chapterIndex={0} onCueRef={() => {}}
      summary={'Key.\n\nLater at [09:00].'} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText(/Later at \[09:00\]/)).toBeInTheDocument();
  });

  it('renders no notes content in the M3 states', () => {
    render(<SidePanel state="review" duration={320} chapters={chapters} chapterIndex={0} onCueRef={() => {}} summary="Key." />);
    expect(screen.getByTestId('side-panel')).toHaveAttribute('data-state', 'review');
    expect(screen.queryByText('Key.')).toBeNull();
  });
});
