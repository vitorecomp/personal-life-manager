import React, { useEffect, useRef } from 'react';
import type { TranscriptEntry } from '../live/transcript';

/** Streamed lines of a run or a chat; sticks to the bottom while new text arrives. */
export function TranscriptView({
  entries,
  empty,
  testId,
  masked = false,
}: {
  entries: readonly TranscriptEntry[];
  empty: string;
  testId?: string;
  masked?: boolean;
}): React.ReactElement {
  const ref = useRef<HTMLDivElement | null>(null);
  const tail = entries.length > 0 ? `${entries.length}:${entries[entries.length - 1]!.text.length}` : '';
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [tail]);
  return (
    <div className="guild-transcript" ref={ref} data-testid={testId} aria-live="polite">
      {entries.length === 0 && <span className="guild-line guild-line--status">{empty}</span>}
      {masked && entries.length > 0 && <span className="guild-line guild-line--status">Transcript hidden (privacy mask).</span>}
      {!masked &&
        entries.map((e) => (
          <span
            key={e.id}
            className={`guild-line guild-line--${e.kind}`}
            data-done={e.done ? 'true' : undefined}
            data-failed={e.failed ? 'true' : undefined}
          >
            {e.kind === 'tool' ? (e.tool && !e.text.startsWith(e.tool) ? e.tool : e.text) : e.text}
            {e.kind === 'tool' && e.tool && !e.text.startsWith(e.tool) && <span className="guild-line__detail"> {e.text}</span>}
            {e.detail && <span className="guild-line__detail"> — {e.detail}</span>}
          </span>
        ))}
    </div>
  );
}
