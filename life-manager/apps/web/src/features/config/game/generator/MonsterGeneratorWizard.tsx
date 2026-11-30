/**
 * Config > GAME > [✦ GENERATE WITH AI]: a monster made with Nano Banana (Gemini image) and the
 * codixel method, one approved step at a time:
 *
 * 1 REFERENCE  describe the monster (and/or upload an image) → generate → regenerate or use it.
 *              An upload with no description is used as it is (no generation).
 * 2 PIXELATE   codixel in the browser with live controls; the reference next to 1× and 4×.
 * 3 POSES      4 generations from the approved reference (idle_alt, hurt, death_fall,
 *              death_down), pixelated with the base palette; animations + numbered frame sheet.
 * 4 SAVE       name / energy / tier → the 128×96 sheet → POST /api/game/assets.
 *
 * The pixel work is in `./pixelate` and `./frames` (pure); `./canvas` is the DOM image I/O.
 */
import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  FUI_TOKENS,
  FuiButton,
  FuiInput,
  FuiSelect,
  GAME_MONSTER_FALLBACKS,
  PixelSprite,
} from '@hermes/ui';
import {
  createGameAsset,
  GAME_ASSET_ENERGIES,
  GAME_ASSET_TIERS,
  GAME_ASSETS_QUERY_KEY,
  gameAssetErrorMessage,
  type GameAssetEnergy,
  type GameAssetTier,
} from '../../../companion';
import type { CodixelBuf } from '../../codixel';
import { bytesToBase64, checkSheet, readFileBytes } from '../sheetFile';
import { describeGenerateError, generateImage } from './api';
import { decodeImage, encodePng, pngBlobUrl, revokeBlobUrl, rgbaToDataUrl, toPngBase64 } from './canvas';
import {
  buildAnimationFrames,
  composeSheet,
  GENERATED_ANIMATION_NAMES,
  generatedSheetDescriptor,
  numberedFrames,
  POSE_LABELS,
  POSES,
  SHEET_HEIGHT,
  SHEET_WIDTH,
  type PoseFrames,
  type PoseKey,
} from './frames';
import {
  dataUrlOf,
  generatedAnimationsPatch,
  nameError,
  PROMPT_MAX_CHARS,
  sniffImageMime,
  suggestName,
  UPLOAD_MAX_BYTES,
  WIZARD_STEPS,
  type WizardStep,
} from './model';
import {
  bufToRgba,
  DEFAULT_PIXELATE_PARAMS,
  FRAME_PX,
  PIXELATE_LIMITS,
  pixelateBase,
  pixelatePose,
  rgbaToBuf,
  type PixelatedBase,
  type PixelateParams,
  type RgbaImage,
} from './pixelate';
import './generator.css';

interface Picture {
  base64: string;
  mime: string;
  dataUrl: string;
  origin: 'ai' | 'upload';
  /** Caption under the image ("AI · <model>", the file name). */
  label: string;
}

interface Upload extends Picture {
  /** The upload re-encoded as a PNG (≤ 768 px), what the generator receives. */
  pngBase64: string;
}

interface ApprovedReference {
  picture: Picture;
  /** Decoded at working size for the pixel pipeline. */
  work: RgbaImage;
  /** PNG sent with every pose request. */
  pngBase64: string;
}

interface PoseSource {
  picture: Picture;
  work: RgbaImage;
}

type PoseState = { status: 'idle' } | { status: 'loading' } | { status: 'done' } | { status: 'error'; message: string };

const IDLE_POSES: Record<PoseKey, PoseState> = {
  idle_alt: { status: 'idle' },
  hurt: { status: 'idle' },
  death_fall: { status: 'idle' },
  death_down: { status: 'idle' },
};

const ANIM_PREVIEW_SCALE = 3;
const ZOOM = 4;

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const sectionStyle: React.CSSProperties = {
  padding: '12px',
  backgroundColor: FUI_TOKENS.bgCarbon,
  border: `1px solid ${FUI_TOKENS.borderHairline}`,
  display: 'flex',
  flexDirection: 'column',
  gap: '10px',
  borderRadius: '0px',
};

const labelStyle: React.CSSProperties = {
  fontSize: '12px',
  fontWeight: 600,
  letterSpacing: '0.05em',
  color: FUI_TOKENS.inkMuted,
};

const hintStyle: React.CSSProperties = { fontSize: '12px', color: FUI_TOKENS.inkMuted, lineHeight: 1.5 };

const errorStyle: React.CSSProperties = {
  padding: '6px 8px',
  fontSize: '12px',
  color: FUI_TOKENS.accentVermilion,
  border: `1px solid ${FUI_TOKENS.accentVermilion}`,
  borderRadius: '0px',
};

const checker: React.CSSProperties = {
  backgroundColor: FUI_TOKENS.bgPanel,
  backgroundImage:
    'linear-gradient(45deg, rgba(38,40,48,0.9) 25%, transparent 25%, transparent 75%, rgba(38,40,48,0.9) 75%), linear-gradient(45deg, rgba(38,40,48,0.9) 25%, transparent 25%, transparent 75%, rgba(38,40,48,0.9) 75%)',
  backgroundSize: '8px 8px',
  backgroundPosition: '0 0, 4px 4px',
};

function PixelImage({
  src,
  size,
  zoom,
  alt,
  testId,
}: {
  src: string;
  size: { w: number; h: number };
  zoom: number;
  alt: string;
  testId?: string;
}) {
  return (
    <img
      src={src}
      alt={alt}
      data-testid={testId}
      data-zoom={zoom}
      width={size.w * zoom}
      height={size.h * zoom}
      style={{ display: 'block', imageRendering: 'pixelated', ...checker, borderRadius: '0px' }}
    />
  );
}

function Range({
  label,
  value,
  min,
  max,
  testId,
  onChange,
  disabled,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  testId: string;
  onChange: (v: number) => void;
  disabled?: boolean;
}) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', ...labelStyle }}>
      <span style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
        <span>{label}</span>
        <span style={{ color: FUI_TOKENS.inkStark }} data-testid={`${testId}-value`}>
          {value}
        </span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={1}
        value={value}
        disabled={disabled}
        data-testid={testId}
        className="hermes-gen-range"
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ width: '100%', borderRadius: '0px' }}
      />
    </label>
  );
}

function StepNav({ step }: { step: WizardStep }) {
  return (
    <ol
      aria-label="Generator steps"
      style={{ display: 'flex', gap: '4px', listStyle: 'none', margin: 0, padding: 0, flexWrap: 'wrap' }}
    >
      {WIZARD_STEPS.map((s) => {
        const current = s.step === step;
        const done = s.step < step;
        return (
          <li
            key={s.step}
            aria-current={current ? 'step' : undefined}
            data-testid={`generator-step-${s.step}`}
            style={{
              padding: '2px 8px',
              fontSize: '12px',
              letterSpacing: '0.05em',
              border: `1px solid ${current ? FUI_TOKENS.accentOrange : FUI_TOKENS.borderHairline}`,
              color: current ? FUI_TOKENS.bgCarbon : done ? FUI_TOKENS.accentPhosphor : FUI_TOKENS.inkMuted,
              backgroundColor: current ? FUI_TOKENS.accentOrange : 'transparent',
              fontWeight: current ? 700 : 500,
              borderRadius: '0px',
            }}
          >
            {s.step} {s.label}
          </li>
        );
      })}
    </ol>
  );
}

// ---------------------------------------------------------------------------
// Wizard
// ---------------------------------------------------------------------------

export interface MonsterGeneratorWizardProps {
  /** Called after the monster is saved (the list is already being refreshed). */
  onDone: () => void;
  onCancel: () => void;
}

export function MonsterGeneratorWizard({ onDone, onCancel }: MonsterGeneratorWizardProps) {
  const queryClient = useQueryClient();
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const [step, setStep] = useState<WizardStep>(1);
  const [remaining, setRemaining] = useState<number | null>(null);
  const noteRemaining = useCallback((n: number | null | undefined) => {
    if (typeof n === 'number' && Number.isFinite(n)) setRemaining(n);
  }, []);

  // -- step 1: reference ------------------------------------------------------
  const [prompt, setPrompt] = useState('');
  const [upload, setUpload] = useState<Upload | null>(null);
  const [candidate, setCandidate] = useState<Picture | null>(null);
  const [refBusy, setRefBusy] = useState<'generating' | 'reading' | 'preparing' | null>(null);
  const [refError, setRefError] = useState<string | null>(null);
  const [approved, setApproved] = useState<ApprovedReference | null>(null);

  const onUpload = async (file: File | undefined) => {
    setRefError(null);
    if (!file) return;
    if (file.size > UPLOAD_MAX_BYTES) {
      setRefError(`The image is ${Math.ceil(file.size / 1048576)} MB; upload at most ${UPLOAD_MAX_BYTES / 1048576} MB.`);
      return;
    }
    setRefBusy('reading');
    try {
      const bytes = await readFileBytes(file);
      const mime = sniffImageMime(bytes);
      if (!mime) throw new Error('Upload a PNG or JPEG image.');
      const base64 = bytesToBase64(bytes);
      const dataUrl = dataUrlOf(base64, mime);
      const pngBase64 = await toPngBase64(dataUrl);
      if (!alive.current) return;
      const picture: Upload = { base64, mime, dataUrl, origin: 'upload', label: `YOUR IMAGE · ${file.name}`, pngBase64 };
      setUpload(picture);
      // On its own (no description) the upload is the reference: nothing to generate.
      setCandidate(picture);
    } catch (err) {
      if (alive.current) setRefError(err instanceof Error ? err.message : 'Could not read the image.');
    } finally {
      if (alive.current) setRefBusy(null);
    }
  };

  const generateReference = async () => {
    const text = prompt.trim();
    if (!text || refBusy) return;
    setRefBusy('generating');
    setRefError(null);
    try {
      const res = await generateImage({
        step: 'reference',
        prompt: text,
        ...(upload ? { reference_png_base64: upload.pngBase64 } : {}),
      });
      if (!alive.current) return;
      noteRemaining(res.remaining_today);
      const mime = res.mime || 'image/png';
      setCandidate({
        base64: res.png_base64,
        mime,
        dataUrl: dataUrlOf(res.png_base64, mime),
        origin: 'ai',
        label: res.model ? `AI · ${res.model}` : 'AI',
      });
    } catch (err) {
      if (alive.current) setRefError(describeGenerateError(err).message);
    } finally {
      if (alive.current) setRefBusy(null);
    }
  };

  const [poseSources, setPoseSources] = useState<Partial<Record<PoseKey, PoseSource>>>({});
  const [poseStates, setPoseStates] = useState<Record<PoseKey, PoseState>>(IDLE_POSES);

  const approveReference = async () => {
    if (!candidate || refBusy) return;
    if (approved?.picture === candidate) {
      setStep(2);
      return;
    }
    setRefBusy('preparing');
    setRefError(null);
    try {
      const work = await decodeImage(candidate.dataUrl);
      const pngBase64 =
        candidate.origin === 'upload' && upload?.dataUrl === candidate.dataUrl
          ? upload.pngBase64
          : await toPngBase64(candidate.dataUrl);
      if (!alive.current) return;
      setApproved({ picture: candidate, work, pngBase64 });
      // Poses belong to the reference they were drawn from.
      setPoseSources({});
      setPoseStates(IDLE_POSES);
      setStep(2);
    } catch (err) {
      if (alive.current) setRefError(err instanceof Error ? err.message : 'Could not read the image.');
    } finally {
      if (alive.current) setRefBusy(null);
    }
  };

  // -- step 2: pixelate --------------------------------------------------------
  const [params, setParams] = useState<PixelateParams>(DEFAULT_PIXELATE_PARAMS);
  const liveParams = useDeferredValue(params);
  const setParam = <K extends keyof PixelateParams>(key: K, value: PixelateParams[K]) =>
    setParams((p) => ({ ...p, [key]: value }));

  const referenceBuf = useMemo(() => (approved ? rgbaToBuf(approved.work) : null), [approved]);
  const baseResult = useMemo<{ base: PixelatedBase; url: string } | { error: string } | null>(() => {
    if (!referenceBuf) return null;
    try {
      const base = pixelateBase(referenceBuf, liveParams);
      return { base, url: rgbaToDataUrl(bufToRgba(base.frame)) };
    } catch (err) {
      return { error: err instanceof Error ? err.message : 'Pixelation failed.' };
    }
  }, [referenceBuf, liveParams]);
  const base = baseResult && 'base' in baseResult ? baseResult.base : null;

  // -- step 3: poses -------------------------------------------------------------
  const [posesRunning, setPosesRunning] = useState(false);
  const [posesFatal, setPosesFatal] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ index: number; total: number; pose: PoseKey } | null>(null);

  const setPoseState = (pose: PoseKey, state: PoseState) => setPoseStates((s) => ({ ...s, [pose]: state }));

  const runPoses = async (which: PoseKey[]) => {
    if (!approved || which.length === 0 || posesRunning) return;
    setPosesRunning(true);
    setPosesFatal(null);
    try {
      for (let i = 0; i < which.length; i += 1) {
        const pose = which[i]!;
        setProgress({ index: i + 1, total: which.length, pose });
        setPoseState(pose, { status: 'loading' });
        try {
          const res = await generateImage({ step: 'pose', pose, base_png_base64: approved.pngBase64 });
          if (!alive.current) return;
          noteRemaining(res.remaining_today);
          const mime = res.mime || 'image/png';
          const picture: Picture = {
            base64: res.png_base64,
            mime,
            dataUrl: dataUrlOf(res.png_base64, mime),
            origin: 'ai',
            label: POSE_LABELS[pose],
          };
          const work = await decodeImage(picture.dataUrl);
          if (!alive.current) return;
          setPoseSources((s) => ({ ...s, [pose]: { picture, work } }));
          setPoseState(pose, { status: 'done' });
        } catch (err) {
          if (!alive.current) return;
          const failure = describeGenerateError(err);
          setPoseState(pose, { status: 'error', message: failure.message });
          if (failure.fatal) {
            // Not configured / out of generations: the rest would fail the same way.
            setPosesFatal(failure.message);
            for (const rest of which.slice(i + 1)) setPoseState(rest, { status: 'idle' });
            break;
          }
        }
      }
    } finally {
      if (alive.current) {
        setProgress(null);
        setPosesRunning(false);
      }
    }
  };

  const poseFrames = useMemo(() => {
    const frames: Partial<Record<PoseKey, { buf: CodixelBuf; url: string }>> = {};
    const errors: Partial<Record<PoseKey, string>> = {};
    if (!base) return { frames, errors };
    for (const pose of POSES) {
      const src = poseSources[pose];
      if (!src) continue;
      try {
        const buf = pixelatePose(rgbaToBuf(src.work), base, liveParams);
        frames[pose] = { buf, url: rgbaToDataUrl(bufToRgba(buf)) };
      } catch (err) {
        errors[pose] = err instanceof Error ? err.message : 'Pixelation failed.';
      }
    }
    return { frames, errors };
  }, [poseSources, base, liveParams]);

  const animation = useMemo(() => {
    if (!base) return null;
    const f = poseFrames.frames;
    if (!POSES.every((p) => f[p])) return null;
    const poses = Object.fromEntries(POSES.map((p) => [p, f[p]!.buf])) as PoseFrames;
    const frames = buildAnimationFrames(base.frame, poses);
    const numbered = numberedFrames(frames).map((x) => ({ ...x, url: rgbaToDataUrl(bufToRgba(x.frame)) }));
    return { sheet: bufToRgba(composeSheet(frames)), numbered };
  }, [base, poseFrames]);

  const [sheetUrl, setSheetUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!animation) {
      setSheetUrl(null);
      return undefined;
    }
    let cancelled = false;
    let url: string | null = null;
    encodePng(animation.sheet)
      .then((bytes) => {
        if (cancelled) return;
        url = pngBlobUrl(bytes);
        setSheetUrl(url);
      })
      .catch(() => {
        if (!cancelled) setSheetUrl(rgbaToDataUrl(animation.sheet));
      });
    return () => {
      cancelled = true;
      revokeBlobUrl(url);
    };
  }, [animation]);
  const descriptor = useMemo(() => generatedSheetDescriptor(ANIM_PREVIEW_SCALE), []);

  // -- step 4: save ----------------------------------------------------------------
  const [name, setName] = useState<string | null>(null);
  const [energy, setEnergy] = useState<GameAssetEnergy>('quick');
  const [tier, setTier] = useState<GameAssetTier>('normal');
  const [submitted, setSubmitted] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const nameValue = name ?? suggestName(prompt);
  const nameProblem = nameError(nameValue);

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!animation) throw new Error('The animation is not ready.');
      const bytes = await encodePng(animation.sheet);
      const check = checkSheet(bytes);
      if (!check.ok) throw new Error(check.error);
      return createGameAsset({
        name: nameValue.trim(),
        energy,
        tier,
        enabled: true,
        animations: generatedAnimationsPatch(),
        sheet_png_base64: bytesToBase64(bytes),
      });
    },
    onSuccess: () => {
      setSaveError(null);
      queryClient.invalidateQueries({ queryKey: GAME_ASSETS_QUERY_KEY });
      onDone();
    },
    onError: (err: unknown) => setSaveError(gameAssetErrorMessage(err)),
  });

  const onSave = (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    if (nameProblem || !animation) return;
    saveMutation.mutate();
  };

  // -- render ----------------------------------------------------------------------
  const busyLabel =
    refBusy === 'generating'
      ? 'GENERATING… (can take up to 2 minutes)'
      : refBusy === 'reading'
        ? 'READING THE IMAGE…'
        : refBusy === 'preparing'
          ? 'PREPARING…'
          : null;
  const remainingNote =
    remaining === null ? null : (
      <span data-testid="generator-remaining" style={{ ...hintStyle, color: FUI_TOKENS.accentCyan }}>
        {remaining} GENERATION{remaining === 1 ? '' : 'S'} LEFT TODAY
      </span>
    );
  const missingPoses = POSES.filter((p) => poseStates[p].status !== 'done');

  return (
    <section
      data-testid="monster-generator"
      aria-label="Generate a monster with AI"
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
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
        <strong style={{ fontSize: '12px', color: FUI_TOKENS.accentOrange, letterSpacing: '0.06em' }}>
          ✦ AI // GENERATE MONSTER
        </strong>
        <StepNav step={step} />
        <FuiButton variant="ghost" size="sm" data-testid="generator-close" onClick={onCancel}>
          [✕ CLOSE]
        </FuiButton>
      </div>

      {step === 1 && (
        <div data-testid="generator-step-reference" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '12px' }}>
            <section style={sectionStyle} aria-label="Reference input">
              <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', ...labelStyle }}>
                <span>DESCRIBE THE MONSTER</span>
                <textarea
                  data-testid="generator-prompt"
                  rows={4}
                  maxLength={PROMPT_MAX_CHARS}
                  value={prompt}
                  placeholder="A grumpy moss golem with glowing amber eyes and a stone club"
                  onChange={(e) => setPrompt(e.target.value)}
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    padding: '8px',
                    resize: 'vertical',
                    backgroundColor: FUI_TOKENS.bgPanel,
                    border: `1px solid ${FUI_TOKENS.borderHairline}`,
                    color: FUI_TOKENS.inkStark,
                    fontFamily: FUI_TOKENS.fontMono,
                    fontSize: '12px',
                    fontWeight: 400,
                    letterSpacing: 0,
                    borderRadius: '0px',
                  }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', ...labelStyle }}>
                <span>AND/OR UPLOAD YOUR OWN REFERENCE (PNG / JPEG)</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg"
                  data-testid="generator-upload"
                  onChange={(e) => void onUpload(e.target.files?.[0])}
                  style={{ fontFamily: FUI_TOKENS.fontMono, fontSize: '12px', color: FUI_TOKENS.inkStark }}
                />
              </label>
              <div style={hintStyle}>
                One creature, full body, side view facing left, on a plain background works best. An upload with no
                description is used as it is; with a description the AI redraws it.
              </div>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                <FuiButton
                  variant="primary"
                  size="sm"
                  data-testid="generator-generate"
                  disabled={!prompt.trim() || refBusy !== null}
                  onClick={() => void generateReference()}
                >
                  {candidate?.origin === 'ai' ? '[↻ REGENERATE]' : '[GENERATE]'}
                </FuiButton>
                {remainingNote}
              </div>
              {busyLabel && (
                <div role="status" data-testid="generator-busy" style={{ ...hintStyle, color: FUI_TOKENS.accentAmber }}>
                  {busyLabel}
                </div>
              )}
              {refError && (
                <div role="alert" data-testid="generator-error" style={errorStyle}>
                  {refError}
                </div>
              )}
            </section>

            <section style={{ ...sectionStyle, alignItems: 'flex-start' }} aria-label="Reference image">
              <span style={labelStyle}>REFERENCE</span>
              {candidate ? (
                <>
                  <img
                    src={candidate.dataUrl}
                    alt="Monster reference"
                    data-testid="generator-reference-image"
                    data-origin={candidate.origin}
                    style={{
                      display: 'block',
                      maxWidth: '100%',
                      width: '256px',
                      height: '256px',
                      objectFit: 'contain',
                      backgroundColor: FUI_TOKENS.inkStark,
                      borderRadius: '0px',
                    }}
                  />
                  <span style={hintStyle} data-testid="generator-reference-label">
                    {candidate.label}
                  </span>
                  <FuiButton
                    variant="primary"
                    size="sm"
                    data-testid="generator-use-reference"
                    disabled={refBusy !== null}
                    onClick={() => void approveReference()}
                  >
                    [USE THIS ▸]
                  </FuiButton>
                </>
              ) : (
                <div style={{ ...hintStyle, width: '256px', maxWidth: '100%' }}>
                  No reference yet: describe the monster and press GENERATE, or upload an image.
                </div>
              )}
            </section>
          </div>
        </div>
      )}

      {step === 2 && approved && (
        <div data-testid="generator-step-pixelate" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'stretch' }}>
            <section style={{ ...sectionStyle, alignItems: 'flex-start' }} aria-label="Reference">
              <span style={labelStyle}>REFERENCE</span>
              <img
                src={approved.picture.dataUrl}
                alt="Approved reference"
                data-testid="generator-pixelate-reference"
                style={{
                  display: 'block',
                  width: '160px',
                  height: '160px',
                  objectFit: 'contain',
                  backgroundColor: FUI_TOKENS.inkStark,
                  borderRadius: '0px',
                }}
              />
            </section>
            <section style={{ ...sectionStyle, alignItems: 'flex-start' }} aria-label="Pixel result">
              <span style={labelStyle}>32×32 · 1× AND {ZOOM}×</span>
              {baseResult && 'base' in baseResult ? (
                <div style={{ display: 'flex', gap: '12px', alignItems: 'flex-end' }}>
                  <PixelImage
                    src={baseResult.url}
                    size={{ w: FRAME_PX, h: FRAME_PX }}
                    zoom={1}
                    alt="Pixel base at 1×"
                    testId="generator-base-1x"
                  />
                  <PixelImage
                    src={baseResult.url}
                    size={{ w: FRAME_PX, h: FRAME_PX }}
                    zoom={ZOOM}
                    alt={`Pixel base at ${ZOOM}×`}
                    testId="generator-base-4x"
                  />
                </div>
              ) : (
                <div
                  role="alert"
                  data-testid="generator-pixelate-error"
                  style={{ ...errorStyle, maxWidth: '200px' }}
                >
                  {baseResult && 'error' in baseResult ? baseResult.error : 'Nothing to pixelate.'}
                </div>
              )}
              {base && (
                <span style={hintStyle} data-testid="generator-palette-size">
                  {base.palette.length} COLORS{base.outlineColor !== null ? ' + OUTLINE' : ''}
                </span>
              )}
            </section>
            <section style={{ ...sectionStyle, flex: '1 1 240px', minWidth: '220px' }} aria-label="Pixelation controls">
              <Range
                label="COLORS"
                value={params.colors}
                min={PIXELATE_LIMITS.colors.min}
                max={PIXELATE_LIMITS.colors.max}
                testId="generator-colors"
                onChange={(v) => setParam('colors', v)}
              />
              <Range
                label="BACKGROUND TOLERANCE"
                value={params.tolerance}
                min={PIXELATE_LIMITS.tolerance.min}
                max={PIXELATE_LIMITS.tolerance.max}
                testId="generator-tolerance"
                onChange={(v) => setParam('tolerance', v)}
              />
              <Range
                label="ERODE EDGE (PX)"
                value={params.erode}
                min={PIXELATE_LIMITS.erode.min}
                max={PIXELATE_LIMITS.erode.max}
                testId="generator-erode"
                onChange={(v) => setParam('erode', v)}
              />
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', color: FUI_TOKENS.inkStark }}>
                <input
                  type="checkbox"
                  data-testid="generator-outline"
                  checked={params.outline}
                  onChange={(e) => setParam('outline', e.target.checked)}
                  style={{ width: '16px', height: '16px', accentColor: FUI_TOKENS.accentOrange, borderRadius: '0px' }}
                />
                DARK OUTLINE
              </label>
              <div style={hintStyle}>
                Raise the tolerance if background specks stay, lower it if parts of the monster vanish; erode removes a
                light halo around the edge.
              </div>
              <div>
                <FuiButton
                  variant="ghost"
                  size="sm"
                  data-testid="generator-reset-params"
                  onClick={() => setParams(DEFAULT_PIXELATE_PARAMS)}
                >
                  RESET
                </FuiButton>
              </div>
            </section>
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <FuiButton variant="ghost" size="sm" data-testid="generator-back" onClick={() => setStep(1)}>
              [◂ BACK]
            </FuiButton>
            <FuiButton
              variant="primary"
              size="sm"
              data-testid="generator-approve-base"
              disabled={!base}
              onClick={() => setStep(3)}
            >
              [APPROVE BASE ▸]
            </FuiButton>
          </div>
        </div>
      )}

      {step === 3 && approved && (
        <div data-testid="generator-step-poses" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <section style={sectionStyle} aria-label="Pose generation">
            <div style={{ display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
              <span data-testid="generator-pose-cost" style={{ fontSize: '12px', color: FUI_TOKENS.inkStark }}>
                {missingPoses.length === 0
                  ? `All ${POSES.length} poses are generated: regenerate any you do not like (1 generation each).`
                  : `This makes ${missingPoses.length} image generation${missingPoses.length === 1 ? '' : 's'}${
                      missingPoses.length < POSES.length ? ' (missing poses only)' : ''
                    }.`}
              </span>
              {remainingNote}
            </div>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
              {missingPoses.length > 0 && (
                <FuiButton
                  variant="primary"
                  size="sm"
                  data-testid="generator-generate-poses"
                  disabled={posesRunning}
                  onClick={() => void runPoses(missingPoses)}
                >
                  {missingPoses.length === POSES.length ? '[GENERATE POSES]' : '[GENERATE MISSING POSES]'}
                </FuiButton>
              )}
              {progress && (
                <span role="status" data-testid="generator-pose-progress" style={{ ...hintStyle, color: FUI_TOKENS.accentAmber }}>
                  GENERATING {progress.index}/{progress.total} · {POSE_LABELS[progress.pose]}…
                </span>
              )}
            </div>
            {posesFatal && (
              <div role="alert" data-testid="generator-poses-error" style={errorStyle}>
                {posesFatal}
              </div>
            )}
          </section>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '10px' }}>
            {POSES.map((pose) => {
              const state = poseStates[pose];
              const src = poseSources[pose];
              const frame = poseFrames.frames[pose];
              const pixelError = poseFrames.errors[pose];
              return (
                <section
                  key={pose}
                  data-testid={`generator-pose-${pose}`}
                  data-status={state.status}
                  aria-label={`${POSE_LABELS[pose]} pose`}
                  style={{ ...sectionStyle, gap: '8px' }}
                >
                  <span style={labelStyle}>{POSE_LABELS[pose]}</span>
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-end', minHeight: `${FRAME_PX * ZOOM}px` }}>
                    {src ? (
                      <img
                        src={src.picture.dataUrl}
                        alt={`${POSE_LABELS[pose]} generated image`}
                        style={{
                          width: '64px',
                          height: '64px',
                          objectFit: 'contain',
                          backgroundColor: FUI_TOKENS.inkStark,
                          borderRadius: '0px',
                        }}
                      />
                    ) : null}
                    {frame ? (
                      <PixelImage
                        src={frame.url}
                        size={{ w: FRAME_PX, h: FRAME_PX }}
                        zoom={ZOOM}
                        alt={`${POSE_LABELS[pose]} pixel frame`}
                        testId={`generator-pose-frame-${pose}`}
                      />
                    ) : (
                      <span style={hintStyle}>
                        {state.status === 'loading' ? 'GENERATING…' : state.status === 'error' ? 'FAILED' : 'WAITING'}
                      </span>
                    )}
                  </div>
                  {state.status === 'error' && (
                    <div role="alert" data-testid={`generator-pose-error-${pose}`} style={errorStyle}>
                      {state.message}
                    </div>
                  )}
                  {pixelError && (
                    <div role="alert" style={errorStyle}>
                      {pixelError}
                    </div>
                  )}
                  {(state.status === 'done' || state.status === 'error') && (
                    <div>
                      <FuiButton
                        variant="secondary"
                        size="sm"
                        data-testid={`generator-pose-regenerate-${pose}`}
                        disabled={posesRunning}
                        onClick={() => void runPoses([pose])}
                      >
                        [↻ REGENERATE]
                      </FuiButton>
                    </div>
                  )}
                </section>
              );
            })}
          </div>

          {animation && (
            <section style={sectionStyle} aria-label="Animation preview" data-testid="generator-animation-preview">
              <span style={labelStyle}>ANIMATIONS</span>
              <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                {sheetUrl &&
                  GENERATED_ANIMATION_NAMES.map((anim) => (
                    <div key={anim} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px' }}>
                      <div style={{ lineHeight: 0, ...checker }}>
                        <PixelSprite
                          descriptor={descriptor}
                          sheetUrl={sheetUrl}
                          fallback={{
                            descriptor: GAME_MONSTER_FALLBACKS.slime.descriptor,
                            sheetUrl: GAME_MONSTER_FALLBACKS.slime.sheetUrl,
                          }}
                          animation={anim}
                          scale={ANIM_PREVIEW_SCALE}
                          alt={`${anim} animation preview`}
                          data-testid={`generator-anim-${anim}`}
                        />
                      </div>
                      <span style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted }}>{anim.toUpperCase()}</span>
                    </div>
                  ))}
              </div>
              <span style={labelStyle}>FRAME SHEET</span>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }} data-testid="generator-frame-sheet">
                {GENERATED_ANIMATION_NAMES.map((anim) => (
                  <div key={anim} style={{ display: 'flex', gap: '6px', alignItems: 'flex-end', flexWrap: 'wrap' }}>
                    <span style={{ width: '56px', fontSize: '12px', color: FUI_TOKENS.inkMuted }}>{anim.toUpperCase()}</span>
                    {animation.numbered
                      .filter((f) => f.animation === anim)
                      .map((f) => (
                        <figure key={f.n} style={{ margin: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '2px' }}>
                          <PixelImage
                            src={f.url}
                            size={{ w: FRAME_PX, h: FRAME_PX }}
                            zoom={2}
                            alt={`Frame ${f.n} (${anim})`}
                            testId={`generator-frame-${f.n}`}
                          />
                          <figcaption style={{ fontSize: '12px', color: FUI_TOKENS.inkStark }}>{f.n}</figcaption>
                        </figure>
                      ))}
                  </div>
                ))}
              </div>
            </section>
          )}

          <div style={{ display: 'flex', gap: '8px' }}>
            <FuiButton variant="ghost" size="sm" data-testid="generator-back" disabled={posesRunning} onClick={() => setStep(2)}>
              [◂ BACK]
            </FuiButton>
            <FuiButton
              variant="primary"
              size="sm"
              data-testid="generator-approve-animation"
              disabled={!animation || posesRunning}
              onClick={() => setStep(4)}
            >
              [APPROVE ANIMATION ▸]
            </FuiButton>
          </div>
        </div>
      )}

      {step === 4 && animation && (
        <form
          data-testid="generator-step-save"
          aria-label="Save the generated monster"
          onSubmit={onSave}
          noValidate
          style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}
        >
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px' }}>
            <FuiInput
              label="NAME"
              data-testid="generator-name"
              value={nameValue}
              maxLength={80}
              error={submitted && nameProblem ? nameProblem : undefined}
              onChange={(e) => setName(e.target.value)}
            />
            <FuiSelect
              label="ENERGY"
              data-testid="generator-energy"
              value={energy}
              options={GAME_ASSET_ENERGIES.map((v) => ({ value: v, label: v.toUpperCase() }))}
              onChange={(e) => setEnergy(e.target.value as GameAssetEnergy)}
            />
            <FuiSelect
              label="TIER"
              data-testid="generator-tier"
              value={tier}
              options={GAME_ASSET_TIERS.map((v) => ({ value: v, label: v.toUpperCase() }))}
              onChange={(e) => setTier(e.target.value as GameAssetTier)}
            />
          </div>
          <section style={{ ...sectionStyle, alignItems: 'flex-start' }} aria-label="Sprite sheet">
            <span style={labelStyle}>
              SPRITE SHEET · {SHEET_WIDTH}×{SHEET_HEIGHT} · ROWS IDLE / HURT / DEATH
            </span>
            {sheetUrl && (
              <PixelImage
                src={sheetUrl}
                size={{ w: SHEET_WIDTH, h: SHEET_HEIGHT }}
                zoom={2}
                alt="Generated sprite sheet"
                testId="generator-sheet-preview"
              />
            )}
          </section>
          {saveError && (
            <div role="alert" data-testid="generator-save-error" style={errorStyle}>
              [API // {saveError}]
            </div>
          )}
          <div style={{ display: 'flex', gap: '8px' }}>
            <FuiButton type="button" variant="ghost" size="sm" data-testid="generator-back" onClick={() => setStep(3)}>
              [◂ BACK]
            </FuiButton>
            <FuiButton
              type="submit"
              variant="primary"
              size="sm"
              data-testid="generator-save"
              disabled={saveMutation.isPending}
            >
              {saveMutation.isPending ? 'SAVING…' : '[SAVE MONSTER]'}
            </FuiButton>
          </div>
        </form>
      )}
    </section>
  );
}

export default MonsterGeneratorWizard;
