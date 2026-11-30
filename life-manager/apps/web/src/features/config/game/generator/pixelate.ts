/**
 * The generator's pixel pipeline (codixel method, SKILL.md §2), on plain typed arrays only: no
 * canvas here, so all of it runs (and is tested) in Node. `./canvas` turns images into
 * `RgbaImage`s and back.
 *
 * Base:  removeBg → trim → quantize (n colors, dither) at full size → resize with `mode` to fit
 *        the 32×32 frame (aspect kept) → cleanup (tol 20) → smoothEdge → optional outline →
 *        centred on a transparent 32×32 frame with the feet on the bottom row.
 * Poses: the same, but quantized to the BASE palette and shrunk by the base's scale (so a
 *        crouch stays smaller than the standing base instead of being blown up to 32 px).
 */
import { codixel, type CodixelBuf, type Rgb } from '../../codixel';

export const FRAME_PX = 32;
/** Pixels the outline adds on each side (the subject is fitted 2 px smaller to leave room). */
const OUTLINE_PX = 1;
const CLEANUP_TOL = 20;

/** Straight (non-premultiplied) RGBA bytes, like `ImageData`. */
export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface PixelateParams {
  /** Palette size for the base (4–24). */
  colors: number;
  outline: boolean;
  /** How far a color may be from the background color and still be removed (`P.removeBg` tol). */
  tolerance: number;
  /** Pixels cut off the cut-out's outer edge (0–2) to drop a halo of the old background. */
  erode: number;
}

export const DEFAULT_PIXELATE_PARAMS: PixelateParams = { colors: 12, outline: false, tolerance: 48, erode: 0 };

export const PIXELATE_LIMITS = {
  colors: { min: 4, max: 24 },
  tolerance: { min: 0, max: 160 },
  erode: { min: 0, max: 2 },
} as const;

export function clampParams(p: PixelateParams): PixelateParams {
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(Number.isFinite(v) ? v : lo)));
  return {
    colors: clamp(p.colors, PIXELATE_LIMITS.colors.min, PIXELATE_LIMITS.colors.max),
    outline: Boolean(p.outline),
    tolerance: clamp(p.tolerance, PIXELATE_LIMITS.tolerance.min, PIXELATE_LIMITS.tolerance.max),
    erode: clamp(p.erode, PIXELATE_LIMITS.erode.min, PIXELATE_LIMITS.erode.max),
  };
}

// ---------------------------------------------------------------------------
// ImageData <-> P.Buf
// ---------------------------------------------------------------------------

/** RGBA bytes → `P.Buf` (`0xAABBGGRR` words; any fully transparent pixel becomes 0). */
export function rgbaToBuf(img: RgbaImage): CodixelBuf {
  const P = codixel();
  const buf = new P.Buf(img.width, img.height);
  const d = img.data;
  for (let i = 0, j = 0; i < buf.px.length; i += 1, j += 4) {
    const a = d[j + 3]!;
    buf.px[i] = a ? ((a << 24) | (d[j + 2]! << 16) | (d[j + 1]! << 8) | d[j]!) >>> 0 : 0;
  }
  return buf;
}

/** `P.Buf` → RGBA bytes (endianness-independent, unlike `buf.rgba()`). */
export function bufToRgba(buf: CodixelBuf): RgbaImage {
  const data = new Uint8ClampedArray(buf.w * buf.h * 4);
  for (let i = 0, j = 0; i < buf.px.length; i += 1, j += 4) {
    const c = buf.px[i]!;
    const a = c >>> 24;
    if (!a) continue;
    data[j] = c & 255;
    data[j + 1] = (c >>> 8) & 255;
    data[j + 2] = (c >>> 16) & 255;
    data[j + 3] = a;
  }
  return { width: buf.w, height: buf.h, data };
}

// ---------------------------------------------------------------------------
// Fit & alignment math
// ---------------------------------------------------------------------------

/**
 * The size of a `w`×`h` subject scaled by `scale` (default: as large as fits), never larger than
 * `max` on either side and at least 1 px. Returns the scale actually used.
 */
export function fitSize(w: number, h: number, max: number, scale?: number): { w: number; h: number; scale: number } {
  const fit = Math.min(max / Math.max(1, w), max / Math.max(1, h));
  const s = Math.min(fit, scale ?? fit);
  return {
    w: Math.max(1, Math.min(max, Math.round(w * s))),
    h: Math.max(1, Math.min(max, Math.round(h * s))),
    scale: s,
  };
}

/** Top-left at which a `w`×`h` subject sits centred horizontally on the bottom row of a frame. */
export function frameOffset(w: number, h: number, size = FRAME_PX): { x: number; y: number } {
  return { x: Math.floor((size - w) / 2), y: size - h };
}

/** The opaque part of `buf`, centred on a transparent `size`×`size` frame with its feet on the bottom row. */
export function placeInFrame(buf: CodixelBuf, size = FRAME_PX): CodixelBuf {
  const P = codixel();
  const out = new P.Buf(size, size);
  const b = P.bounds(buf);
  if (!b) return out;
  const w = Math.min(size, b.w);
  const h = Math.min(size, b.h);
  // Wider or taller than the frame (never expected): keep the middle and the feet.
  const sx = b.x + Math.floor((b.w - w) / 2);
  const sy = b.y + (b.h - h);
  const { x, y } = frameOffset(w, h, size);
  for (let j = 0; j < h; j += 1) {
    for (let i = 0; i < w; i += 1) {
      out.px[(y + j) * size + x + i] = buf.px[(sy + j) * buf.w + sx + i]!;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Palette helpers
// ---------------------------------------------------------------------------

const luma = (c: Rgb) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];

/** A dark outline color from the palette: its darkest entry, darkened further (keeps the hue). */
export function outlineColorFor(palette: readonly Rgb[]): number {
  const P = codixel();
  if (palette.length === 0) return P.rgb(16, 14, 20);
  let darkest = palette[0]!;
  for (const c of palette) if (luma(c) < luma(darkest)) darkest = c;
  const k = 0.45;
  return P.rgb(Math.round(darkest[0] * k), Math.round(darkest[1] * k), Math.round(darkest[2] * k));
}

/** Every distinct opaque color of `buf` as `[r, g, b]`. */
export function colorsOf(buf: CodixelBuf): Rgb[] {
  const P = codixel();
  const seen = new Set<number>();
  for (const c of buf.px) if (c >>> 24) seen.add((c | 0xff000000) >>> 0);
  return [...seen].map((c) => P.unpack(c));
}

// ---------------------------------------------------------------------------
// Pipeline
// ---------------------------------------------------------------------------

export class PixelateError extends Error {}

/** Background removed and trimmed; throws when nothing is left. */
export function cutOut(src: CodixelBuf, params: PixelateParams): CodixelBuf {
  const P = codixel();
  const removed = P.removeBg(src, { tol: params.tolerance, erode: params.erode });
  const box = P.bounds(removed);
  if (!box || box.w * box.h < 4) {
    throw new PixelateError('Nothing is left after removing the background: lower the background tolerance.');
  }
  return P.crop(removed, box.x, box.y, box.w, box.h);
}

/** Shrink (mode resize), clean up on a 1 px transparent margin, smooth, outline, place in the frame. */
function finishFrame(quantized: CodixelBuf, scale: number | undefined, outline: number | null): { frame: CodixelBuf; scale: number } {
  const P = codixel();
  const max = FRAME_PX - (outline !== null ? OUTLINE_PX * 2 : 0);
  const size = fitSize(quantized.w, quantized.h, max, scale);
  const small = P.resize(quantized, size.w, size.h, { mode: true });
  // A transparent margin so cleanup / smoothEdge treat the edges like any other pixel.
  let work = P.crop(small, -1, -1, small.w + 2, small.h + 2);
  work = P.cleanup(work, { tol: CLEANUP_TOL });
  work = P.smoothEdge(work);
  if (outline !== null) work = P.outline(work, outline);
  return { frame: placeInFrame(work), scale: size.scale };
}

export interface PixelatedBase {
  /** The 32×32 base frame. */
  frame: CodixelBuf;
  /** The base palette (reused for every pose). */
  palette: Rgb[];
  /** The outline color (also used on the poses), `null` without an outline. */
  outlineColor: number | null;
  /**
   * Frame px per px of the source image's long side × that long side: a pose image of long side
   * L is shrunk by `pxPerImage / L`, so a pose keeps the base's scale even at another resolution.
   */
  pxPerImage: number;
}

/** The base frame from the approved reference. */
export function pixelateBase(src: CodixelBuf, params: PixelateParams): PixelatedBase {
  const P = codixel();
  const p = clampParams(params);
  const cut = cutOut(src, p);
  const { buf: quantized, palette } = P.quantize(cut, p.colors, { dither: true });
  const outlineColor = p.outline ? outlineColorFor(palette) : null;
  const { frame, scale } = finishFrame(quantized, undefined, outlineColor);
  return { frame, palette, outlineColor, pxPerImage: scale * Math.max(src.w, src.h) };
}

/** A pose frame: mapped onto the base palette, at the base's scale (smaller if it would not fit). */
export function pixelatePose(src: CodixelBuf, base: PixelatedBase, params: PixelateParams): CodixelBuf {
  const P = codixel();
  const p = clampParams(params);
  const cut = cutOut(src, p);
  const { buf: quantized } = P.quantize(cut, base.palette.length, { palette: base.palette, dither: true });
  const scale = base.pxPerImage / Math.max(1, Math.max(src.w, src.h));
  return finishFrame(quantized, scale, base.outlineColor).frame;
}
