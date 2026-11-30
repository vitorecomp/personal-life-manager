import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { galleryErrorMessage, galleryListQuery, type GalleryAsset } from './galleryApi';
import { GalleryPortrait } from './GalleryArt';
import { knightLookOptions, variantLabel } from './galleryModel';
import './gallery.css';

/** Approved knight looks, the forge's source (one query shared with Config › GALLERY's cache). */
export const approvedKnightLooksQuery = galleryListQuery({ kind: 'knight', status: 'approved' });

/** Other knights already wearing `asset` (the knight being edited excluded). */
export function otherWearers(asset: Pick<GalleryAsset, 'used_by'> | null | undefined, agentId: string | null): string[] {
  if (!asset) return [];
  return asset.used_by.filter((u) => u.id !== agentId).map((u) => u.name);
}

/**
 * The forge's look picker: the crest-tinted placeholder (no gallery look) plus the approved AI
 * knight looks matching the archetype and gender, as portrait buttons. The built-in gallery entries
 * are that same placeholder art, so they show as the placeholder option. Warns when the picked look
 * is already worn by another knight.
 */
export function GalleryLookPicker({
  archetype,
  gender,
  selectedId,
  agentId,
  placeholderPortraitUrl,
  onSelect,
}: {
  archetype: string;
  gender: string;
  /** The picked asset (null: the placeholder). */
  selectedId: string | null;
  /** The knight being edited (null while commissioning a new one). */
  agentId: string | null;
  /** The crest-tinted placeholder bust for the placeholder option. */
  placeholderPortraitUrl: string;
  onSelect: (asset: GalleryAsset | null) => void;
}): React.ReactElement {
  const query = useQuery(approvedKnightLooksQuery);
  const all = query.data ?? [];
  const options = knightLookOptions(all, archetype, gender).filter((a) => !a.built_in);
  const selected = all.find((a) => a.id === selectedId) ?? null;
  const onPlaceholder = selectedId === null || Boolean(selected?.built_in);
  const wearers = selected && !selected.built_in ? otherWearers(selected, agentId) : [];
  const mismatch = selectedId !== null && !onPlaceholder && !options.some((o) => o.id === selectedId);

  return (
    <div className="plm-gallery-picker" data-testid="forge-look-picker" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div className="plm-gallery-looks" role="group" aria-label="Looks">
        <button
          type="button"
          className="plm-gallery-look"
          aria-pressed={onPlaceholder}
          title="The code-drawn look of this archetype and gender, in the crest colour"
          data-testid="forge-look-option-placeholder"
          onClick={() => onSelect(null)}
        >
          <span className="plm-gallery-portrait" style={{ width: 56, height: 56 }}>
            <img src={placeholderPortraitUrl} alt="" width={56} height={56} style={{ objectFit: 'none', objectPosition: '50% 18%' }} draggable={false} />
          </span>
          <span>DEFAULT</span>
        </button>
        {options.map((a) => (
          <button
            key={a.id}
            type="button"
            className="plm-gallery-look"
            aria-pressed={a.id === selectedId}
            title={`${a.name}${a.used_by.length ? ` · worn by ${a.used_by.map((u) => u.name).join(', ')}` : ''}`}
            data-testid={`forge-look-option-${a.id}`}
            onClick={() => onSelect(a)}
          >
            <GalleryPortrait asset={a} crop={56} alt="" />
            <span>{a.name}</span>
          </button>
        ))}
      </div>
      {query.isLoading && <span className="plm-gallery-note">Loading the gallery…</span>}
      {query.isError && (
        <span className="plm-gallery-error" role="alert">
          Gallery unreachable ({galleryErrorMessage(query.error)}): the knight keeps its current look.
        </span>
      )}
      {!query.isLoading && !query.isError && options.length === 0 && (
        <span className="plm-gallery-note" data-testid="forge-look-empty">
          No approved AI look for {variantLabel(archetype).toLowerCase()} · {gender} yet: generate one below, then approve it in Config › GALLERY.
        </span>
      )}
      {mismatch && (
        <span className="plm-gallery-note" data-testid="forge-look-mismatch">
          The current look ({selected?.name ?? 'a gallery look'}) is for another archetype or gender: pick one above to change it.
        </span>
      )}
      {wearers.length > 0 && (
        <span className="plm-gallery-warning" role="status" data-testid="forge-look-shared-warning">
          Already worn by {wearers.join(', ')}: both knights will look the same in the hall.
        </span>
      )}
    </div>
  );
}
