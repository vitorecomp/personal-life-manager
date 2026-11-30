import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { usePrivacyMask } from '@hermes/ui';
import {
  DEFAULT_PIXELATION,
  GALLERY_CREDITS_QUERY_KEY,
  GALLERY_JOBS_QUERY_KEY,
  GALLERY_QUERY_KEY,
  PIXELATION_LIMITS,
  deleteGalleryAsset,
  galleryDetailKey,
  galleryErrorMessage,
  getGalleryAsset,
  parseTags,
  regenerateGalleryPose,
  repixelateGalleryAsset,
  reviewGalleryAsset,
  updateGalleryAsset,
  type GalleryAsset,
  type GalleryAssetDetail,
  type GalleryRegenTarget,
  type GallerySource,
  type GalleryReviewAction,
  type PixelationParams,
  type RepixelatePreview,
} from './galleryApi';
import { GalleryPortrait, GallerySprite } from './GalleryArt';
import { OriginBadge, StatusBadge } from './GalleryGrid';
import { POSE_ROWS, assetVariant, canDelete, isAiAsset, reviewActions, variantLabel } from './galleryModel';

const ACTION_LABEL: Record<GalleryReviewAction, string> = {
  approve: '[✓ APPROVE]',
  reject: '[✕ REJECT]',
  retire: '[RETIRE]',
};

const ACTION_DONE: Record<GalleryReviewAction, string> = {
  approve: 'Approved: knights and the tavern can use it now.',
  reject: 'Rejected.',
  retire: 'Retired: no longer offered; knights wearing it are drawn with their placeholder again.',
};

function samePixelation(a: PixelationParams, b: PixelationParams): boolean {
  return a.colors === b.colors && a.outline === b.outline && a.tolerance === b.tolerance && a.erode === b.erode;
}

function Slider({
  label,
  value,
  min,
  max,
  onChange,
  testId,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
  testId: string;
}): React.ReactElement {
  return (
    <label className="plm-gallery-label">
      <span className="plm-gallery-row" style={{ justifyContent: 'space-between' }}>
        <span>{label}</span>
        <span style={{ color: '#f6f6f4' }}>{value}</span>
      </span>
      <input className="plm-gallery-range" type="range" min={min} max={max} step={1} value={value} data-testid={testId} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

/**
 * Review / edit drawer of one character: approve / reject / retire, rename and tags, per-pose
 * regeneration (16 generations per credit), server re-pixelation with a dry-run preview before
 * saving, delete (unused, not built-in) and the raw AI sources the pixel art was made from.
 * Opens from a card (`initial`) or by id alone (a finished job, the credit log).
 */
export function ReviewDrawer({
  assetId,
  initial,
  balance,
  onClose,
}: {
  assetId: string;
  initial: GalleryAsset | null;
  balance: number | null;
  onClose: () => void;
}): React.ReactElement {
  const detail = useQuery({ queryKey: galleryDetailKey(assetId), queryFn: () => getGalleryAsset(assetId) });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // The detail adds the sources; keep the list's `used_by` if the detail leaves it out.
  const current: GalleryAssetDetail | GalleryAsset | null = detail.data
    ? { ...detail.data, used_by: detail.data.used_by.length > 0 ? detail.data.used_by : (initial?.used_by ?? []) }
    : initial;
  return (
    <>
      <div className="plm-gallery-drawer-backdrop" onClick={onClose} aria-hidden="true" />
      <aside className="plm-gallery-drawer" role="dialog" aria-modal="true" aria-label={`Review ${current?.name ?? 'character'}`} data-testid="char-gallery-drawer">
        {current ? (
          <DrawerBody key={current.id} current={current} sources={detail.data?.sources ?? null} detailState={detail} balance={balance} onClose={onClose} />
        ) : (
          <>
            <div className="plm-gallery-drawer__head">
              <span style={{ fontWeight: 700, color: '#f87c18', letterSpacing: '0.06em' }}>CHARACTER // REVIEW</span>
              <button type="button" className="plm-gallery-btn" data-testid="char-gallery-drawer-close" onClick={onClose}>
                [✕ CLOSE]
              </button>
            </div>
            {detail.isError ? (
              <div className="plm-gallery-error" role="alert">
                Could not load this character: {galleryErrorMessage(detail.error)}
              </div>
            ) : (
              <span className="plm-gallery-note">Loading…</span>
            )}
          </>
        )}
      </aside>
    </>
  );
}

function DrawerBody({
  current,
  sources,
  detailState,
  balance,
  onClose,
}: {
  current: GalleryAsset;
  sources: GallerySource[] | null;
  detailState: { isLoading: boolean; isError: boolean; error: unknown };
  balance: number | null;
  onClose: () => void;
}): React.ReactElement {
  const queryClient = useQueryClient();
  const { isMasked } = usePrivacyMask();
  const asset = current;
  const ai = isAiAsset(current);

  const [animation, setAnimation] = useState('idle');
  const [name, setName] = useState(asset.name);
  const [tags, setTags] = useState(asset.tags.join(', '));
  const [params, setParams] = useState<PixelationParams>(asset.pixelation ?? DEFAULT_PIXELATION);
  const [preview, setPreview] = useState<{ params: PixelationParams; result: RepixelatePreview } | null>(null);
  const [confirmPose, setConfirmPose] = useState<GalleryRegenTarget | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(null);
  const [regenNotes, setRegenNotes] = useState('');

  const refresh = (alsoJobs = false) => {
    void queryClient.invalidateQueries({ queryKey: GALLERY_QUERY_KEY });
    if (alsoJobs) {
      void queryClient.invalidateQueries({ queryKey: GALLERY_JOBS_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: GALLERY_CREDITS_QUERY_KEY });
    }
  };
  const fail = (e: unknown) => setStatus({ text: galleryErrorMessage(e), error: true });

  const review = useMutation({
    mutationFn: (action: GalleryReviewAction) => reviewGalleryAsset(asset.id, action),
    onSuccess: (_a, action) => {
      setStatus({ text: ACTION_DONE[action], error: false });
      refresh();
      // Knights wearing it and the visitors drawn from approved looks change with the status.
      void queryClient.invalidateQueries({ queryKey: ['guild-state'] });
    },
    onError: fail,
  });

  const save = useMutation({
    mutationFn: () => updateGalleryAsset(asset.id, { name: name.trim(), tags: parseTags(tags) }),
    onSuccess: () => {
      setStatus({ text: 'Saved.', error: false });
      refresh();
    },
    onError: fail,
  });

  const regenerate = useMutation({
    mutationFn: (pose: GalleryRegenTarget) => regenerateGalleryPose(asset.id, pose, regenNotes),
    onSuccess: (_r, pose) => {
      setConfirmPose(null);
      setStatus({ text: `${variantLabel(pose)} redrawn and re-pixelated.`, error: false });
      refresh(true);
      void queryClient.invalidateQueries({ queryKey: ['guild-state'] });
    },
    onError: (e) => {
      setConfirmPose(null);
      fail(e);
    },
  });

  const repixelate = useMutation({
    mutationFn: ({ p, dryRun }: { p: PixelationParams; dryRun: boolean }) => repixelateGalleryAsset(asset.id, p, dryRun),
    onSuccess: (result, { p, dryRun }) => {
      if (dryRun) {
        setPreview({ params: p, result });
        setStatus(null);
        return;
      }
      setPreview(null);
      setStatus({ text: 'Re-pixelated and saved.', error: false });
      refresh();
      void queryClient.invalidateQueries({ queryKey: ['guild-state'] });
    },
    onError: fail,
  });

  const remove = useMutation({
    mutationFn: () => deleteGalleryAsset(asset.id),
    onSuccess: () => {
      refresh();
      onClose();
    },
    onError: (e) => {
      setConfirmDelete(false);
      fail(e);
    },
  });

  const dirtyIdentity = name.trim() !== current.name || parseTags(tags).join('|') !== current.tags.join('|');
  const previewFresh = preview !== null && samePixelation(preview.params, params);
  const variant = assetVariant(current);
  const busy = review.isPending || save.isPending || regenerate.isPending || repixelate.isPending || remove.isPending;
  // A job is still drawing it: nothing to review, regenerate or re-pixelate yet.
  const locked = current.generating;
  const poseCostsCredit = current.poses_left <= 0;

  const drawing = regenerate.isPending ? regenerate.variables : null;
  const askRegenerate = (pose: GalleryRegenTarget) => {
    setStatus(null);
    if (poseCostsCredit) setConfirmPose(pose);
    else regenerate.mutate(pose);
  };

  return (
    <>
        <div className="plm-gallery-drawer__head">
          <div style={{ minWidth: 0 }}>
            <span style={{ fontWeight: 700, color: '#f87c18', letterSpacing: '0.06em' }}>CHARACTER // REVIEW</span>
            <h2>{current.name}</h2>
            <span className="plm-gallery-row" style={{ gap: 4 }}>
              <StatusBadge status={current.status} />
              <OriginBadge asset={current} />
              <span className="plm-gallery-note">
                {current.kind.toUpperCase()} · {variant ? variantLabel(variant) : 'ANY'} · {(current.gender ?? '—').toUpperCase()}
              </span>
            </span>
          </div>
          <button type="button" className="plm-gallery-btn" data-testid="char-gallery-drawer-close" onClick={onClose}>
            [✕ CLOSE]
          </button>
        </div>

        {drawing && (
          <div role="status" className="plm-gallery-note" data-testid="char-gallery-drawing" style={{ color: '#2ce5f2' }}>
            Redrawing {variantLabel(drawing)} with the image model, then re-pixelating… this can take a minute.
          </div>
        )}
        {status && (
          <div role="status" className={status.error ? 'plm-gallery-error' : 'plm-gallery-ok'} data-testid="char-gallery-drawer-status">
            {status.text}
          </div>
        )}

        <div className="plm-gallery-stage" data-testid="char-gallery-stage">
          <GalleryPortrait asset={current} alt={`${current.name} portrait`} testId="char-gallery-drawer-portrait" />
          <GallerySprite asset={current} animation={animation} scale={3} alt={`${current.name} ${animation}`} testId="char-gallery-drawer-sprite" />
          <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6, alignSelf: 'stretch', marginLeft: 'auto' }}>
            <span className="plm-gallery-note">{animation.toUpperCase()} · 48×48 frames at 3×</span>
            {ai && (
              <button
                type="button"
                className="plm-gallery-btn plm-gallery-btn--small"
                style={{ marginTop: 'auto' }}
                data-testid="char-gallery-regen-portrait"
                disabled={busy || locked}
                onClick={() => askRegenerate('portrait')}
              >
                {drawing === 'portrait' ? '[DRAWING…]' : '[REGENERATE PORTRAIT]'}
              </button>
            )}
          </span>
        </div>

        <fieldset className="plm-gallery-section" data-testid="char-gallery-review">
          <legend>REVIEW</legend>
          <span className="plm-gallery-note">
            {locked
              ? 'Still being drawn: follow its job in the list, review it once it is done.'
              : current.status === 'pending'
              ? 'New art waits here until you approve it; only approved looks are offered in the forge and the tavern.'
              : current.status === 'approved'
                ? 'Approved. Retiring takes it out of the forge and the tavern, and off the knights wearing it.'
                : 'Not offered anywhere. Approve to bring it back.'}
          </span>
          <div className="plm-gallery-row">
            {reviewActions(current.status).map((action) => (
              <button
                key={action}
                type="button"
                className={`plm-gallery-btn ${action === 'approve' ? 'plm-gallery-btn--ok' : action === 'reject' ? 'plm-gallery-btn--danger' : ''}`}
                data-testid={`char-gallery-${action}`}
                disabled={busy || locked}
                onClick={() => review.mutate(action)}
              >
                {ACTION_LABEL[action]}
              </button>
            ))}
          </div>
          <span className="plm-gallery-note" data-testid="char-gallery-drawer-used-by">
            {current.used_by.length > 0
              ? `Worn by ${current.used_by.map((u) => u.name).join(', ')}.`
              : current.kind === 'visitor'
                ? 'Visitors draw from every approved visitor look.'
                : 'No knight wears it yet (pick it in the forge).'}
          </span>
        </fieldset>

        <fieldset className="plm-gallery-section">
          <legend>NAME & TAGS</legend>
          <label className="plm-gallery-label">
            NAME
            <input className="plm-gallery-input" data-testid="char-gallery-name-input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="plm-gallery-label">
            TAGS (comma separated)
            <input className="plm-gallery-input" data-testid="char-gallery-tags-input" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="e.g. teal, scholar, night" />
          </label>
          {current.style_notes && (
            <span className="plm-gallery-note">
              STYLE NOTES: <span data-testid="char-gallery-style-notes">{isMasked ? '•••• ••••' : current.style_notes}</span>
            </span>
          )}
          <div className="plm-gallery-row">
            <button
              type="button"
              className="plm-gallery-btn plm-gallery-btn--primary"
              data-testid="char-gallery-save-identity"
              disabled={!dirtyIdentity || !name.trim() || busy}
              onClick={() => save.mutate()}
            >
              [SAVE]
            </button>
          </div>
        </fieldset>

        <fieldset className="plm-gallery-section" data-testid="char-gallery-poses">
          <legend>POSES</legend>
          {ai ? (
            <span className="plm-gallery-note" data-testid="char-gallery-poses-left">
              POSES LEFT <strong style={{ color: poseCostsCredit ? '#eb4511' : '#f6f6f4' }}>{current.poses_left}</strong> / {current.pose_allowance}
              {poseCostsCredit ? ' · the next regeneration spends 1 credit (+16)' : ' · free redraws of a pose or the portrait'}
            </span>
          ) : (
            <span className="plm-gallery-note">Code-drawn built-in: nothing to regenerate.</span>
          )}
          <div className="plm-gallery-poses">
            {POSE_ROWS.map((row) => (
              <div key={row.animation} className="plm-gallery-pose" data-testid={`char-gallery-pose-${row.animation}`}>
                <button
                  type="button"
                  className="plm-gallery-btn plm-gallery-btn--ghost"
                  style={{ padding: 0, minHeight: 0 }}
                  aria-label={`Show ${row.label}`}
                  aria-pressed={animation === row.animation}
                  onClick={() => setAnimation(row.animation)}
                >
                  <GallerySprite asset={current} animation={row.animation} scale={2} alt={`${current.name} ${row.label}`} />
                </button>
                <span className="plm-gallery-pose__label">{row.label}</span>
                {row.pose && ai ? (
                  <button
                    type="button"
                    className="plm-gallery-btn plm-gallery-btn--small"
                    data-testid={`char-gallery-regen-${row.pose}`}
                    disabled={busy || locked}
                    onClick={() => askRegenerate(row.pose!)}
                  >
                    {drawing === row.pose ? '[DRAWING…]' : '[REGENERATE]'}
                  </button>
                ) : (
                  <span className="plm-gallery-note">{row.note ?? '—'}</span>
                )}
              </div>
            ))}
          </div>
          {ai && (
            <label className="plm-gallery-label">
              REGENERATION NOTES (optional, sent with the next regeneration)
              <input
                className="plm-gallery-input"
                data-testid="char-gallery-regen-notes"
                maxLength={500}
                value={regenNotes}
                onChange={(e) => setRegenNotes(e.target.value)}
                placeholder="e.g. sword in the right hand, cape flowing"
              />
            </label>
          )}
          {confirmPose && (
            <div className="plm-gallery-confirm" data-testid="char-gallery-regen-confirm">
              No free pose generations left: regenerating {variantLabel(confirmPose)} spends 1 credit, which adds 16 more (balance {balance ?? '—'}).
              <div className="plm-gallery-row">
                <button type="button" className="plm-gallery-btn plm-gallery-btn--primary" data-testid="char-gallery-regen-confirm-btn" disabled={busy} onClick={() => regenerate.mutate(confirmPose)}>
                  [SPEND 1 CREDIT]
                </button>
                <button type="button" className="plm-gallery-btn" onClick={() => setConfirmPose(null)}>
                  [BACK]
                </button>
              </div>
            </div>
          )}
        </fieldset>

        {ai && (
          <fieldset className="plm-gallery-section" data-testid="char-gallery-repixelate">
            <legend>RE-PIXELATE</legend>
            <span className="plm-gallery-note">Free: the server re-runs the pixelation on the kept AI images. Preview first, then save.</span>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 }}>
              <Slider label="COLORS" value={params.colors} min={PIXELATION_LIMITS.colors.min} max={PIXELATION_LIMITS.colors.max} testId="char-gallery-px-colors" onChange={(colors) => setParams({ ...params, colors })} />
              <Slider
                label="BG TOLERANCE"
                value={params.tolerance}
                min={PIXELATION_LIMITS.tolerance.min}
                max={PIXELATION_LIMITS.tolerance.max}
                testId="char-gallery-px-tolerance"
                onChange={(tolerance) => setParams({ ...params, tolerance })}
              />
              <Slider label="ERODE" value={params.erode} min={PIXELATION_LIMITS.erode.min} max={PIXELATION_LIMITS.erode.max} testId="char-gallery-px-erode" onChange={(erode) => setParams({ ...params, erode })} />
            </div>
            <label className="plm-gallery-label" style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <input type="checkbox" data-testid="char-gallery-px-outline" checked={params.outline} onChange={(e) => setParams({ ...params, outline: e.target.checked })} />
              DARK OUTLINE
            </label>
            <div className="plm-gallery-row">
              <button
                type="button"
                className="plm-gallery-btn"
                data-testid="char-gallery-px-preview"
                disabled={busy || locked}
                onClick={() => repixelate.mutate({ p: params, dryRun: true })}
              >
                {repixelate.isPending && repixelate.variables?.dryRun ? '[PIXELATING…]' : '[PREVIEW]'}
              </button>
              <button
                type="button"
                className="plm-gallery-btn plm-gallery-btn--primary"
                data-testid="char-gallery-px-save"
                disabled={busy || locked || !previewFresh}
                title={previewFresh ? undefined : 'Preview these settings first'}
                onClick={() => repixelate.mutate({ p: params, dryRun: false })}
              >
                [SAVE]
              </button>
              <button
                type="button"
                className="plm-gallery-btn plm-gallery-btn--ghost"
                onClick={() => {
                  setParams(current.pixelation ?? DEFAULT_PIXELATION);
                  setPreview(null);
                }}
              >
                [RESET]
              </button>
              {preview && !previewFresh && <span className="plm-gallery-note">Settings changed since the preview.</span>}
            </div>
            {preview && preview.result.warnings.length > 0 && (
              <span className="plm-gallery-warning" data-testid="char-gallery-px-warnings">
                Could not pixelate {preview.result.warnings.map((w) => variantLabel(w).toLowerCase()).join(', ')} with these settings: the base stands in.
              </span>
            )}
            {preview && (
              <div className="plm-gallery-compare" data-testid="char-gallery-px-compare">
                <div>
                  <span className="plm-gallery-note">CURRENT</span>
                  <GalleryPortrait asset={current} alt="Current portrait" />
                  <GallerySprite asset={current} animation={animation} scale={2} alt="Current sprite" />
                </div>
                <div>
                  <span className="plm-gallery-note" style={{ color: '#2ce5f2' }}>
                    PREVIEW (not saved)
                  </span>
                  <GalleryPortrait asset={current} url={preview.result.portrait_url ?? current.portrait_url} alt="Preview portrait" testId="char-gallery-px-preview-portrait" />
                  <GallerySprite
                    asset={current}
                    sheetUrl={preview.result.sheet_url ?? current.sheet_url}
                    animation={animation}
                    scale={2}
                    alt="Preview sprite"
                    testId="char-gallery-px-preview-sprite"
                  />
                </div>
              </div>
            )}
          </fieldset>
        )}

        {ai && (
          <fieldset className="plm-gallery-section" data-testid="char-gallery-sources">
            <legend>RAW SOURCES</legend>
            {detailState.isLoading && <span className="plm-gallery-note">Loading…</span>}
            {detailState.isError && <span className="plm-gallery-error">Could not load the sources: {galleryErrorMessage(detailState.error)}</span>}
            {sources && sources.length === 0 && <span className="plm-gallery-note">No raw images kept.</span>}
            <div className="plm-gallery-sources">
              {(sources ?? []).map((s) => (
                <a key={s.role} className="plm-gallery-source" href={s.url} target="_blank" rel="noreferrer" data-testid={`char-gallery-source-${s.role}`}>
                  <img src={s.url} alt={`${s.role} source`} loading="lazy" />
                  <span>{variantLabel(s.role.replace(/^pose:/, 'pose '))}</span>
                </a>
              ))}
            </div>
          </fieldset>
        )}

        <fieldset className="plm-gallery-section">
          <legend>DELETE</legend>
          {canDelete(current) ? (
            confirmDelete ? (
              <div className="plm-gallery-confirm" data-testid="char-gallery-delete-confirm">
                Delete {current.name} and its raw images? This cannot be undone.
                <div className="plm-gallery-row">
                  <button type="button" className="plm-gallery-btn plm-gallery-btn--danger" data-testid="char-gallery-delete-confirm-btn" disabled={busy} onClick={() => remove.mutate()}>
                    [DELETE FOREVER]
                  </button>
                  <button type="button" className="plm-gallery-btn" onClick={() => setConfirmDelete(false)}>
                    [BACK]
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" className="plm-gallery-btn plm-gallery-btn--danger" data-testid="char-gallery-delete" onClick={() => setConfirmDelete(true)}>
                [DELETE]
              </button>
            )
          ) : (
            <span className="plm-gallery-note" data-testid="char-gallery-delete-blocked">
              {current.built_in
                ? 'Built-in characters cannot be deleted (retire it instead).'
                : current.generating
                  ? 'Still being drawn: cancel or wait for its job first.'
                  : 'In use by a knight: give it another look first, or retire this one.'}
            </span>
          )}
        </fieldset>
    </>
  );
}
