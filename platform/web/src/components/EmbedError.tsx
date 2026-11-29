import { OFFSITE_ERROR_CODES } from '../player/Player';

/** Replaces the player area when the embed can't play (onError 2, 5, 100, 101, 150, or no API script). */
export function EmbedError({ code, youtubeId }: { code: number; youtubeId: string }) {
  const offsite = (OFFSITE_ERROR_CODES as readonly number[]).includes(code);
  return (
    <div className="em-embed-error" role="status" data-code={code}>
      <p>
        <strong>This video can't play here.</strong>{' '}
        <span>The transcript and notes are still available.</span>
      </p>
      {offsite && (
        <a className="em-button em-button-stage" href={`https://www.youtube.com/watch?v=${encodeURIComponent(youtubeId)}`}
          target="_blank" rel="noopener noreferrer">
          Watch on YouTube
        </a>
      )}
    </div>
  );
}
