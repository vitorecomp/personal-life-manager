import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KNIGHT_PLACEHOLDERS, PixelSprite, characterSheetDescriptor } from '@hermes/ui';
import {
  GALLERY_CREDITS_QUERY_KEY,
  GALLERY_JOBS_QUERY_KEY,
  GalleryLookPicker,
  approvedKnightLooksQuery,
  createGalleryJobs,
  galleryCreditsQuery,
  galleryErrorMessage,
  type GalleryAsset,
} from '../../config';
import { normalizeGender, normalizeKnightArchetype } from '../api';
import type { GuildGender, KnightArchetype } from '../guildTypes';
import { placeholderLook, validHex, type CharacterLook } from '../guildModel';
import { useTintedImage } from '../hooks/useLiveStreams';
import { Portrait } from './Portrait';

const SHEET_DESCRIPTOR = characterSheetDescriptor('character.png');

/** The Gallery tab with pending knight looks (an SPA navigation the router picks up). */
export const GALLERY_PENDING_HREF = '/config?tab=gallery&kind=knight&status=pending';

function openGallery(e: React.MouseEvent<HTMLAnchorElement>) {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  window.history.pushState(null, '', GALLERY_PENDING_HREF);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

/** Gallery asset → what the preview / hall draws (built-ins keep the crest tint). */
export function assetLook(asset: GalleryAsset, archetype: KnightArchetype, gender: GuildGender, crest: string): CharacterLook {
  const base = placeholderLook(archetype, gender, crest);
  return {
    sheetUrl: asset.sheet_url ?? base.sheetUrl,
    portraitUrl: asset.portrait_url ?? base.portraitUrl,
    crest: asset.built_in ? base.crest : null,
    fallback: base,
  };
}

function LookPreview({ look, archetype, gender, name, assetId }: { look: CharacterLook; archetype: KnightArchetype; gender: GuildGender; name: string; assetId: string | null }) {
  const placeholder = KNIGHT_PLACEHOLDERS[archetype][gender];
  const sheet = useTintedImage(look.sheetUrl, look.crest);
  const fallback = { descriptor: placeholder.descriptor, sheetUrl: placeholder.sheetUrl };
  return (
    <div className="guild-look" data-testid="forge-look-preview" data-archetype={archetype} data-look-asset={assetId ?? 'placeholder'} data-knight-sprite="forge-preview">
      <Portrait look={look} size={96} alt={`${name || 'New knight'} portrait`} />
      <PixelSprite descriptor={SHEET_DESCRIPTOR} sheetUrl={sheet} fallback={fallback} animation="idle" scale={2} alt={`${name || 'New knight'} sprite`} />
      <PixelSprite descriptor={SHEET_DESCRIPTOR} sheetUrl={sheet} fallback={fallback} animation="work" scale={2} alt="" />
    </div>
  );
}

export interface ForgeLookSectionProps {
  mode: 'create' | 'edit';
  knightId: string | null;
  name: string;
  archetype: KnightArchetype;
  gender: GuildGender;
  crest: string;
  /** The picked gallery asset id (null: the code-drawn placeholder). */
  lookAssetId: string | null;
  /** The look the knight wears now (edit mode, from the hall snapshot). */
  currentLook: CharacterLook | null;
  onPickLook: (assetId: string | null) => void;
  /** Create mode: queue a look generation right after the knight is forged. */
  generateAfterForge: boolean;
  onGenerateAfterForge: (on: boolean) => void;
}

/**
 * The forge's LOOK: the preview, approved looks for this archetype + gender from the gallery, and
 * [GENERATE NEW LOOK] (a 1-credit gallery job tied to the knight; the art waits for review in the
 * Gallery before the knight wears it).
 */
export function ForgeLookSection(props: ForgeLookSectionProps): React.ReactElement {
  const { mode, knightId, name, archetype, gender, crest, lookAssetId, currentLook } = props;
  const queryClient = useQueryClient();
  const looks = useQuery(approvedKnightLooksQuery);
  const credits = useQuery(galleryCreditsQuery);
  const [queued, setQueued] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const crestOk = validHex(crest);
  const arch = normalizeKnightArchetype(archetype);
  const gen = normalizeGender(gender);
  const found = (looks.data ?? []).find((a) => a.id === lookAssetId) ?? null;
  // Built-in gallery entries are the placeholder art itself.
  const picked = found && !found.built_in ? found : null;
  const placeholder = placeholderLook(arch, gen, crestOk);
  const placeholderPortrait = useTintedImage(placeholder.portraitUrl, placeholder.crest);
  const look: CharacterLook = picked
    ? assetLook(picked, arch, gen, crestOk)
    : lookAssetId && !found?.built_in && currentLook?.fallback
      ? { ...currentLook, crest: currentLook.crest ? crestOk : null }
      : placeholder;

  const balance = credits.data?.balance ?? null;
  const noCredit = balance !== null && balance < 1;

  const generate = useMutation({
    mutationFn: () => createGalleryJobs({ count: 1, kind: 'knight', archetype: arch, gender: gen, assign_to_agent_id: knightId! }),
    onSuccess: () => {
      setProblem(null);
      setQueued(`Queued (1 credit): ${name || 'the knight'}'s new look is pending review in the Gallery. Once you approve it there, the knight wears it.`);
      void queryClient.invalidateQueries({ queryKey: GALLERY_JOBS_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: GALLERY_CREDITS_QUERY_KEY });
    },
    onError: (e) => setProblem(galleryErrorMessage(e)),
  });

  return (
    <fieldset className="guild-fieldset" data-testid="forge-look-section">
      <legend>LOOK</legend>
      <LookPreview look={look} archetype={arch} gender={gen} name={name} assetId={picked ? picked.id : lookAssetId && !found?.built_in ? lookAssetId : null} />
      <span className="guild-note">
        {picked ? `Gallery look “${picked.name}”.` : lookAssetId && !found?.built_in ? 'Current gallery look.' : 'Code-drawn default in the crest colour.'} Pick
        DEFAULT or an approved look for this archetype and gender:
      </span>
      <GalleryLookPicker
        archetype={arch}
        gender={gen}
        selectedId={lookAssetId}
        agentId={knightId}
        placeholderPortraitUrl={placeholderPortrait}
        onSelect={(a) => props.onPickLook(a ? a.id : null)}
      />
      <div className="guild-row">
        {mode === 'edit' ? (
          <button
            type="button"
            className="guild-btn guild-btn--cyan"
            data-testid="forge-generate-look-btn"
            disabled={!knightId || generate.isPending || noCredit}
            onClick={() => generate.mutate()}
          >
            {generate.isPending ? '[QUEUEING…]' : '[✦ GENERATE NEW LOOK]'}
          </button>
        ) : (
          <button
            type="button"
            className="guild-btn guild-btn--cyan"
            data-testid="forge-generate-look-btn"
            aria-pressed={props.generateAfterForge}
            disabled={noCredit && !props.generateAfterForge}
            onClick={() => props.onGenerateAfterForge(!props.generateAfterForge)}
          >
            {props.generateAfterForge ? '[✓ NEW LOOK AFTER FORGING]' : '[✦ GENERATE NEW LOOK]'}
          </button>
        )}
        <span className="guild-note" data-testid="forge-look-cost">
          1 credit · balance {balance ?? '—'}
        </span>
      </div>
      {mode === 'create' && props.generateAfterForge && (
        <span className="guild-note" data-testid="forge-look-after-note" style={{ color: '#2ce5f2' }}>
          A {arch.replace('_', ' ')} · {gen} look is generated right after forging; it is pending review in the Gallery until you approve it.
        </span>
      )}
      {noCredit && !queued && (
        <span className="guild-note" style={{ color: '#f59e0b' }}>
          No credits left: add characters in{' '}
          <a className="guild-link" href={GALLERY_PENDING_HREF} onClick={openGallery}>
            Config › GALLERY
          </a>
          .
        </span>
      )}
      {queued && (
        <span className="guild-note" role="status" data-testid="forge-look-queued" style={{ color: '#a8f040' }}>
          {queued}{' '}
          <a className="guild-link" href={GALLERY_PENDING_HREF} onClick={openGallery}>
            Open the Gallery →
          </a>
        </span>
      )}
      {problem && (
        <span className="guild-banner guild-banner--error" role="alert" data-testid="forge-look-error">
          {problem}
        </span>
      )}
    </fieldset>
  );
}
