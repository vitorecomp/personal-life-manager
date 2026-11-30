import React, { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  FUI_TOKENS,
  FuiButton,
  FuiInput,
  FuiSelect,
  GAME_MONSTER_FALLBACKS,
  PixelSprite,
  type SpriteSheetDescriptor,
} from '@hermes/ui';
import {
  createGameAsset,
  GAME_ASSET_ENERGIES,
  GAME_ASSET_TIERS,
  GAME_ASSETS_QUERY_KEY,
  gameAssetErrorMessage,
  updateGameAsset,
  type GameAsset,
  type GameAssetEnergy,
  type GameAssetTier,
  type UpdateGameAssetPayload,
} from '../../companion';
import {
  ANIMATION_NAMES,
  animationsPatch,
  bytesToBase64,
  checkSheet,
  clampAnimationsToColumns,
  DEFAULT_ANIMATION_FORM,
  FPS_MAX,
  FPS_MIN,
  hasErrors,
  readFileBytes,
  SHEET_FRAME_PX,
  SHEET_HEIGHT_PX,
  validateAssetForm,
  type AnimationForm,
} from './sheetFile';

interface PickedSheet {
  fileName: string;
  base64: string;
  dataUrl: string;
  width: number;
  height: number;
  columns: number;
}

const PREVIEW_SCALE = 2;
const PREVIEW_FALLBACK = {
  descriptor: GAME_MONSTER_FALLBACKS.slime.descriptor,
  sheetUrl: GAME_MONSTER_FALLBACKS.slime.sheetUrl,
};

function animationFormOf(asset?: GameAsset): AnimationForm {
  if (!asset?.animations) return DEFAULT_ANIMATION_FORM;
  const out = { ...DEFAULT_ANIMATION_FORM };
  for (const name of ANIMATION_NAMES) {
    const a = asset.animations[name];
    if (a) out[name] = { frames: a.frames, fps: a.fps };
  }
  return out;
}

/** A looping preview descriptor (frames clamped to the sheet so a typo never breaks the preview). */
function previewDescriptor(width: number, height: number, form: AnimationForm): SpriteSheetDescriptor {
  const columns = Math.max(1, Math.floor(width / SHEET_FRAME_PX));
  const anim = (row: number, v: { frames: number; fps: number }) => ({
    row,
    frames: Math.max(1, Math.min(columns, Math.floor(v.frames) || 1)),
    fps: Math.max(FPS_MIN, Math.min(FPS_MAX, Math.floor(v.fps) || FPS_MIN)),
    loop: true,
  });
  return {
    meta: {
      app: 'hermes-game-asset-preview',
      image: 'preview.png',
      format: 'RGBA8888',
      size: { w: width, h: height },
      frameSize: { w: SHEET_FRAME_PX, h: SHEET_FRAME_PX },
      scale: PREVIEW_SCALE,
    },
    animations: {
      idle: anim(0, form.idle),
      hurt: anim(1, form.hurt),
      death: anim(2, form.death),
    },
  };
}

const sectionStyle: React.CSSProperties = {
  padding: '12px',
  backgroundColor: FUI_TOKENS.bgCarbon,
  border: `1px solid ${FUI_TOKENS.borderHairline}`,
  display: 'flex',
  flexDirection: 'column',
  gap: '10px',
  borderRadius: '0px',
};

const errorStyle: React.CSSProperties = {
  color: FUI_TOKENS.accentVermilion,
  fontSize: '12px',
  borderRadius: '0px',
};

export interface GameAssetFormProps {
  /** The asset being edited; omitted when adding. */
  asset?: GameAsset;
  onDone: () => void;
  onCancel: () => void;
}

/**
 * Add / edit a monster: name, energy, tier, enabled, the PNG sheet (checked here like the server
 * does) with a preview of its three rows, and frames / fps per animation. Built-ins keep their
 * name, energy and tier: only their art, animations and enabled flag change.
 */
export function GameAssetForm({ asset, onDone, onCancel }: GameAssetFormProps) {
  const queryClient = useQueryClient();
  const editing = Boolean(asset);
  const builtIn = Boolean(asset?.built_in);

  const [name, setName] = useState(asset?.name ?? '');
  const [energy, setEnergy] = useState<GameAssetEnergy>(asset?.energy ?? 'quick');
  const [tier, setTier] = useState<GameAssetTier>(asset?.tier ?? 'normal');
  const [enabled, setEnabled] = useState(asset?.enabled ?? true);
  const [animations, setAnimations] = useState<AnimationForm>(() => animationFormOf(asset));
  const [sheet, setSheet] = useState<PickedSheet | null>(null);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);

  const columns = sheet ? sheet.columns : asset ? Math.floor(asset.sheet_width / SHEET_FRAME_PX) : null;
  const errors = validateAssetForm({
    name,
    animations,
    columns,
    sheetRequired: !editing,
    sheetError,
  });
  const showErrors = submitted;

  const previewUrl = sheet?.dataUrl ?? asset?.sheet_url ?? null;
  const previewWidth = sheet?.width ?? asset?.sheet_width ?? 0;
  const previewHeight = sheet?.height ?? asset?.sheet_height ?? SHEET_HEIGHT_PX;
  const animationsKey = JSON.stringify(animations);
  const descriptor = useMemo(
    () => (previewUrl && previewWidth > 0 ? previewDescriptor(previewWidth, previewHeight, animations) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [previewUrl, previewWidth, previewHeight, animationsKey],
  );

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!asset) {
        return createGameAsset({
          name: name.trim(),
          energy,
          tier,
          enabled,
          animations: animationsPatch(animations),
          sheet_png_base64: sheet!.base64,
        });
      }
      const patch: UpdateGameAssetPayload = { enabled, animations: animationsPatch(animations) };
      if (!builtIn) {
        patch.name = name.trim();
        patch.energy = energy;
        patch.tier = tier;
      }
      if (sheet) patch.sheet_png_base64 = sheet.base64;
      return updateGameAsset(asset.id, patch);
    },
    onSuccess: () => {
      setApiError(null);
      queryClient.invalidateQueries({ queryKey: GAME_ASSETS_QUERY_KEY });
      onDone();
    },
    onError: (err: unknown) => setApiError(gameAssetErrorMessage(err)),
  });

  const onPickFile = async (file: File | undefined) => {
    setApiError(null);
    if (!file) {
      setSheet(null);
      setSheetError(null);
      return;
    }
    let bytes: Uint8Array;
    try {
      bytes = await readFileBytes(file);
    } catch {
      setSheet(null);
      setSheetError('Could not read the file.');
      return;
    }
    const check = checkSheet(bytes);
    if (!check.ok) {
      setSheet(null);
      setSheetError(check.error);
      return;
    }
    const base64 = bytesToBase64(bytes);
    setSheetError(null);
    setSheet({
      fileName: file.name,
      base64,
      dataUrl: `data:image/png;base64,${base64}`,
      width: check.width,
      height: check.height,
      columns: check.columns,
    });
    // A narrower sheet than the current frame counts: shrink them to fit.
    setAnimations((form) => clampAnimationsToColumns(form, check.columns));
  };

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    if (hasErrors(errors)) return;
    saveMutation.mutate();
  };

  const setAnim = (anim: (typeof ANIMATION_NAMES)[number], field: 'frames' | 'fps', raw: string) => {
    const value = raw === '' ? Number.NaN : Number(raw);
    setAnimations((form) => ({ ...form, [anim]: { ...form[anim], [field]: value } }));
  };

  return (
    <form
      data-testid="game-asset-form"
      aria-label={editing ? `Edit monster ${asset!.name}` : 'Add a monster'}
      onSubmit={onSubmit}
      noValidate
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
        padding: '12px',
        backgroundColor: FUI_TOKENS.bgPanel,
        border: `1px solid ${FUI_TOKENS.accentOrange}`,
        borderRadius: '0px',
      }}
    >
      <strong style={{ fontSize: '12px', color: FUI_TOKENS.accentOrange, letterSpacing: '0.06em' }}>
        {editing ? `EDIT // ${asset!.name.toUpperCase()}` : 'ADD // NEW MONSTER'}
      </strong>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px' }}>
        <FuiInput
          label="NAME"
          data-testid="game-asset-name-input"
          value={name}
          maxLength={80}
          disabled={builtIn}
          hint={builtIn ? 'Built-in: name, energy and tier are fixed.' : undefined}
          error={showErrors ? errors.name : undefined}
          onChange={(e) => setName(e.target.value)}
        />
        <FuiSelect
          label="ENERGY"
          data-testid="game-asset-energy-select"
          value={energy}
          disabled={builtIn}
          options={GAME_ASSET_ENERGIES.map((v) => ({ value: v, label: v.toUpperCase() }))}
          onChange={(e) => setEnergy(e.target.value as GameAssetEnergy)}
        />
        <FuiSelect
          label="TIER"
          data-testid="game-asset-tier-select"
          value={tier}
          disabled={builtIn}
          options={GAME_ASSET_TIERS.map((v) => ({ value: v, label: v.toUpperCase() }))}
          onChange={(e) => setTier(e.target.value as GameAssetTier)}
        />
        <label
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            alignSelf: 'end',
            minHeight: '34px',
            fontSize: '12px',
            color: FUI_TOKENS.inkStark,
          }}
        >
          <input
            type="checkbox"
            data-testid="game-asset-enabled-checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            style={{ width: '16px', height: '16px', accentColor: FUI_TOKENS.accentOrange, borderRadius: '0px' }}
          />
          ENABLED (appears in battles)
        </label>
      </div>

      <section style={sectionStyle}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '12px', color: FUI_TOKENS.inkMuted }}>
          <span style={{ fontWeight: 600, letterSpacing: '0.05em' }}>
            {editing ? 'REPLACE SPRITE SHEET (PNG, OPTIONAL)' : 'SPRITE SHEET (PNG)'}
          </span>
          <input
            type="file"
            accept="image/png"
            data-testid="game-asset-file-input"
            onChange={(e) => void onPickFile(e.target.files?.[0])}
            style={{ fontFamily: FUI_TOKENS.fontMono, fontSize: '12px', color: FUI_TOKENS.inkStark }}
          />
          <span>
            32×32 px frames in 3 rows (idle, hurt, death): 96 px tall, a multiple of 32 px wide (up to 1024),
            at most 256 KB. Monsters face left.
          </span>
        </label>
        {(sheetError || (showErrors && errors.sheet)) && (
          <div role="alert" data-testid="game-asset-error-sheet" style={errorStyle}>
            {sheetError ?? errors.sheet}
          </div>
        )}
        {sheet && (
          <div style={{ fontSize: '12px', color: FUI_TOKENS.accentPhosphor }}>
            {sheet.fileName}: {sheet.width}×{sheet.height} px, {sheet.columns} frame
            {sheet.columns === 1 ? '' : 's'} per row
          </div>
        )}

        {previewUrl && descriptor && (
          <div data-testid="game-asset-preview" style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', alignItems: 'flex-start' }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', maxWidth: '100%', overflowX: 'auto' }}>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                {ANIMATION_NAMES.map((anim) => (
                  <span
                    key={anim}
                    style={{
                      height: `${SHEET_FRAME_PX * PREVIEW_SCALE}px`,
                      display: 'flex',
                      alignItems: 'center',
                      paddingRight: '8px',
                      fontSize: '12px',
                      color: FUI_TOKENS.inkMuted,
                    }}
                  >
                    {anim.toUpperCase()}
                  </span>
                ))}
              </div>
              <img
                src={previewUrl}
                alt="Sprite sheet rows: idle, hurt, death"
                data-testid="game-asset-sheet-preview"
                data-scale={PREVIEW_SCALE}
                width={previewWidth * PREVIEW_SCALE}
                height={previewHeight * PREVIEW_SCALE}
                style={{
                  display: 'block',
                  imageRendering: 'pixelated',
                  backgroundColor: FUI_TOKENS.bgPanel,
                  backgroundImage:
                    'linear-gradient(90deg, rgba(38,40,48,0.6) 1px, transparent 1px), linear-gradient(rgba(38,40,48,0.6) 1px, transparent 1px)',
                  backgroundSize: `${SHEET_FRAME_PX * PREVIEW_SCALE}px ${SHEET_FRAME_PX * PREVIEW_SCALE}px`,
                  borderRadius: '0px',
                }}
              />
            </div>
            <div style={{ display: 'flex', gap: '10px' }}>
              {ANIMATION_NAMES.map((anim) => (
                <div key={anim} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px' }}>
                  <PixelSprite
                    descriptor={descriptor}
                    sheetUrl={previewUrl}
                    fallback={PREVIEW_FALLBACK}
                    animation={anim}
                    scale={PREVIEW_SCALE}
                    alt={`${anim} animation preview`}
                    data-testid={`game-asset-anim-preview-${anim}`}
                  />
                  <span style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted }}>{anim.toUpperCase()}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      <section style={sectionStyle} aria-label="Animations">
        <span style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted, fontWeight: 600, letterSpacing: '0.05em' }}>
          ANIMATIONS (FRAMES · FPS {FPS_MIN}-{FPS_MAX})
        </span>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '10px' }}>
          {ANIMATION_NAMES.map((anim) => (
            <div key={anim} style={{ display: 'flex', gap: '8px', alignItems: 'flex-end' }}>
              <FuiInput
                label={`${anim.toUpperCase()} FRAMES`}
                type="number"
                min={1}
                max={columns ?? undefined}
                data-testid={`game-asset-frames-${anim}`}
                value={Number.isNaN(animations[anim].frames) ? '' : String(animations[anim].frames)}
                onChange={(e) => setAnim(anim, 'frames', e.target.value)}
              />
              <FuiInput
                label="FPS"
                type="number"
                min={FPS_MIN}
                max={FPS_MAX}
                data-testid={`game-asset-fps-${anim}`}
                value={Number.isNaN(animations[anim].fps) ? '' : String(animations[anim].fps)}
                onChange={(e) => setAnim(anim, 'fps', e.target.value)}
              />
            </div>
          ))}
        </div>
        {showErrors &&
          errors.animations &&
          ANIMATION_NAMES.filter((a) => errors.animations?.[a]).map((a) => (
            <div key={a} role="alert" data-testid={`game-asset-error-${a}`} style={errorStyle}>
              {errors.animations?.[a]}
            </div>
          ))}
      </section>

      {apiError && (
        <div
          role="alert"
          data-testid="game-asset-api-error"
          style={{ ...errorStyle, padding: '6px 8px', border: `1px solid ${FUI_TOKENS.accentVermilion}` }}
        >
          [API // {apiError}]
        </div>
      )}

      <div style={{ display: 'flex', gap: '8px' }}>
        <FuiButton
          type="submit"
          variant="primary"
          size="sm"
          data-testid="game-asset-submit"
          disabled={saveMutation.isPending}
        >
          {saveMutation.isPending ? 'SAVING…' : editing ? 'SAVE CHANGES' : 'ADD MONSTER'}
        </FuiButton>
        <FuiButton type="button" variant="ghost" size="sm" data-testid="game-asset-cancel" onClick={onCancel}>
          CANCEL
        </FuiButton>
      </div>
    </form>
  );
}
