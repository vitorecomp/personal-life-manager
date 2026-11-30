import React, { useEffect, useState } from 'react';
import {
  KNIGHT_PLACEHOLDERS,
  PixelSprite,
  VISITOR_PLACEHOLDERS,
  characterSheetDescriptor,
  type GuildCharacterPlaceholder,
} from '@hermes/ui';
import type { GalleryAsset } from './galleryApi';

/** Every character sheet (placeholder or generated) shares the 288×384, 48×48-frame layout. */
export const CHARACTER_DESCRIPTOR = characterSheetDescriptor('character.png');

type ArtAsset = Pick<GalleryAsset, 'kind' | 'archetype' | 'look' | 'gender'>;

/** The code-drawn placeholder closest to an asset (the fallback when its art fails to load). */
export function placeholderFor(asset: ArtAsset): GuildCharacterPlaceholder {
  const gender = asset.gender === 'female' ? 'female' : 'male';
  if (asset.kind === 'visitor') {
    const looks = VISITOR_PLACEHOLDERS[(asset.look ?? 'traveler') as keyof typeof VISITOR_PLACEHOLDERS] ?? VISITOR_PLACEHOLDERS.traveler;
    return looks[gender];
  }
  const arch = KNIGHT_PLACEHOLDERS[(asset.archetype ?? 'paladin') as keyof typeof KNIGHT_PLACEHOLDERS] ?? KNIGHT_PLACEHOLDERS.paladin;
  return arch[gender];
}

/**
 * An animated row of a character sheet at an integer zoom (nearest-neighbour), falling back to the
 * matching placeholder when the sheet is missing or the wrong size.
 */
export function GallerySprite({
  asset,
  sheetUrl,
  animation = 'idle',
  scale = 2,
  alt,
  testId,
}: {
  asset: ArtAsset & Pick<GalleryAsset, 'sheet_url'>;
  /** Overrides the asset's sheet (a dry-run preview, a crest-tinted copy). */
  sheetUrl?: string | null;
  animation?: string;
  scale?: number;
  alt: string;
  testId?: string;
}): React.ReactElement {
  const fallback = placeholderFor(asset);
  const url = sheetUrl ?? asset.sheet_url ?? fallback.sheetUrl;
  return (
    <PixelSprite
      descriptor={CHARACTER_DESCRIPTOR}
      sheetUrl={url}
      fallback={{ descriptor: fallback.descriptor, sheetUrl: fallback.sheetUrl }}
      animation={animation}
      scale={Math.max(1, Math.round(scale))}
      alt={alt}
      data-testid={testId}
    />
  );
}

/** The 96×96 portrait at an integer zoom; the placeholder bust when it fails to load. */
export function GalleryPortrait({
  asset,
  url,
  scale = 1,
  crop,
  alt,
  testId,
}: {
  asset: ArtAsset & Pick<GalleryAsset, 'portrait_url'>;
  url?: string | null;
  scale?: number;
  /** A smaller square window around the face (the image is never resampled to fit). */
  crop?: number;
  alt: string;
  testId?: string;
}): React.ReactElement {
  const fallback = placeholderFor(asset).portraitUrl;
  const wanted = url ?? asset.portrait_url ?? fallback;
  const [src, setSrc] = useState(wanted);
  useEffect(() => setSrc(wanted), [wanted]);
  const size = 96 * Math.max(1, Math.round(scale));
  const box = crop && crop < size ? crop : size;
  return (
    <span className="plm-gallery-portrait" style={{ width: box, height: box }} data-testid={testId}>
      <img
        src={src}
        alt={alt}
        width={size}
        height={size}
        style={box < size ? { objectFit: 'none', objectPosition: '50% 18%', width: box, height: box } : undefined}
        draggable={false}
        onError={() => {
          if (src !== fallback) setSrc(fallback);
        }}
      />
    </span>
  );
}
