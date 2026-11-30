import React, { useEffect, useState } from 'react';
import type { CharacterLook } from '../guildModel';
import { useTintedImage } from '../hooks/useLiveStreams';

/**
 * A 96×96 portrait drawn at 1× (never resampled): a smaller box crops around the face instead of
 * scaling, so pixels stay square. A gallery portrait that fails to load falls back to the placeholder.
 */
export function Portrait({
  look,
  size = 64,
  alt,
  testId,
}: {
  look: CharacterLook;
  size?: number;
  alt: string;
  testId?: string;
}): React.ReactElement {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [look.portraitUrl]);
  const active = failed && look.fallback ? look.fallback : look;
  const src = useTintedImage(active.portraitUrl, active.crest);
  return (
    <span className="guild-portrait" style={{ width: size, height: size }} data-knight-sprite="portrait" data-testid={testId}>
      <img
        src={src}
        alt={alt}
        width={size}
        height={size}
        style={{ objectPosition: size >= 96 ? '50% 50%' : '50% 18%' }}
        draggable={false}
        onError={() => {
          if (look.fallback) setFailed(true);
        }}
      />
    </span>
  );
}
