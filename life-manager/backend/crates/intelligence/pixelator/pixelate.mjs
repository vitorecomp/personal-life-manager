/**
 * Character gallery pixelator (intelligence service, `hermes_intelligence::pixelator`).
 *
 * Turns the raw AI images of a guild character (the reference, the portrait bust, the poses) into
 * the guild's sprite sheet (288×384: 48×48 frames, 6 columns × 8 rows, rows as in
 * packages/ui/src/assets/sprites/guild/character-layout.json) and its 96×96 portrait, with the
 * codixel core (./pixel.js, MIT) and the steps of the web monster wizard
 * (apps/web/src/features/config/game/generator/pixelate.ts) at the character sizes:
 *
 *   base     shrink to 512 px → removeBg (tolerance, erode) → trim → quantize (colors, dither) →
 *            resize mode:true to fit the base box → cleanup (tol 20) → smoothEdge → outline? →
 *            feet on the anchor (bottom row = anchor.y + foot_drop, centred on anchor.x)
 *   poses    the same, quantized to the BASE palette and shrunk by the base's scale
 *   portrait the same with the base palette, fitted into 96×96 (bottom-centred); without a
 *            portrait image, the head and shoulders of the reference
 *
 * Frames: idle from the base (breathing), each multi-frame row from its AI pose (and the base for
 * the walk's passing frame) with 1-3 px offsets / bobs so the animations play, slump from kneel.
 * A pose without an image yet uses the base, so a sheet is always complete.
 *
 * Protocol: one JSON request on stdin, one JSON reply on stdout; exit code 0 for both answers.
 *   {"op":"ping"}                                   → {"ok":true,"node":"v24…"}
 *   {"op":"blank","width":288,"height":384}         → {"ok":true,"png":"<base64>"}
 *   {"op":"character","params":{colors,outline,tolerance,erode},"layout":{…}?,
 *    "reference":"<b64 png>","portrait":"<b64 png>"?,"poses":{"walk_se":"<b64 png>",…}?}
 *     → {"ok":true,"sheet":"<b64>","portrait":"<b64>","portrait_from":"portrait"|"reference",
 *        "palette":[[r,g,b],…],"params":{…},"poses_used":[…],"pose_errors":{name:message},
 *        "portrait_error":message|null}
 *   failures → {"ok":false,"error":"…","failed":"reference"|…}
 * Images are base64 PNGs (8/16-bit, any colour type, not interlaced: the codixel decoder).
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));

/** The codixel core, evaluated as a function body: works whatever module type the folder has. */
function loadCore() {
  const source = readFileSync(path.join(here, 'pixel.js'), 'utf8');
  const run = new Function('module', 'require', `${source}\n;return P;`);
  return run({ exports: {} }, require);
}

const P = loadCore();

/** Long side the pipeline works at (the result is at most 96 px; more only costs time). */
const WORK_MAX_SIDE = 512;
/** Largest image side accepted before decoding (the decoder allocates w×h words). */
const MAX_INPUT_SIDE = 4096;
const CLEANUP_TOL = 20;

export const DEFAULT_PARAMS = { colors: 16, outline: false, tolerance: 48, erode: 0 };
export const LIMITS = { colors: [4, 24], tolerance: [0, 160], erode: [0, 2] };

export const POSES = ['walk_se', 'walk_ne', 'work', 'kneel', 'sleep', 'victory'];

export const DEFAULT_LAYOUT = {
  frame: 48,
  cols: 6,
  anchor: { x: 24, y: 45 },
  /** The lowest pixel row sits this far below the anchor (the anchor is between the feet). */
  foot_drop: 1,
  /** Box the base (standing) subject is fitted into, outline included. */
  fit: { w: 40, h: 40 },
  /** Rows kept free above a pose for the bob / jump offsets. */
  headroom: 3,
  portrait: 96,
  /** Rows kept free above the portrait bust. */
  portrait_top: 6,
};

/** Row order and frame counts of the character sheet (character-layout.json). */
export const ROWS = [
  ['idle', 4],
  ['walk_se', 6],
  ['walk_ne', 6],
  ['work', 4],
  ['kneel', 2],
  ['sleep', 2],
  ['slump', 2],
  ['victory', 4],
];

class PixelError extends Error {
  constructor(message, failed) {
    super(message);
    this.failed = failed;
  }
}

export function clampParams(raw = {}) {
  const pick = (v, d) => (v === undefined || v === null ? d : v);
  const clamp = (v, [lo, hi]) => {
    const n = Number(v);
    return Math.min(hi, Math.max(lo, Math.round(Number.isFinite(n) ? n : lo)));
  };
  return {
    colors: clamp(pick(raw.colors, DEFAULT_PARAMS.colors), LIMITS.colors),
    outline: Boolean(pick(raw.outline, DEFAULT_PARAMS.outline)),
    tolerance: clamp(pick(raw.tolerance, DEFAULT_PARAMS.tolerance), LIMITS.tolerance),
    erode: clamp(pick(raw.erode, DEFAULT_PARAMS.erode), LIMITS.erode),
  };
}

function layoutFrom(raw = {}) {
  const l = { ...DEFAULT_LAYOUT, ...raw };
  l.anchor = { ...DEFAULT_LAYOUT.anchor, ...(raw.anchor || {}) };
  l.fit = { ...DEFAULT_LAYOUT.fit, ...(raw.fit || {}) };
  return l;
}

// ---------------------------------------------------------------------------
// Image I/O
// ---------------------------------------------------------------------------

/** A base64 PNG decoded to a `P.Buf`, shrunk to `WORK_MAX_SIDE` on its long side. */
export function decodeImage(b64, what) {
  if (typeof b64 !== 'string' || b64.length === 0) throw new PixelError(`${what}: no image`, what);
  const bytes = Buffer.from(b64, 'base64');
  if (bytes.length >= 24 && bytes.toString('latin1', 12, 16) === 'IHDR') {
    const w = bytes.readUInt32BE(16);
    const h = bytes.readUInt32BE(20);
    if (w > MAX_INPUT_SIDE || h > MAX_INPUT_SIDE) {
      throw new PixelError(`${what}: the image is ${w}×${h}; at most ${MAX_INPUT_SIDE} px a side`, what);
    }
  }
  let buf;
  try {
    buf = P.unpng(bytes);
  } catch (e) {
    throw new PixelError(`${what}: ${e && e.message ? e.message : e}`, what);
  }
  if (!buf.w || !buf.h) throw new PixelError(`${what}: empty image`, what);
  const k = Math.min(1, WORK_MAX_SIDE / Math.max(buf.w, buf.h));
  if (k >= 1) return buf;
  return P.resize(buf, Math.max(1, Math.round(buf.w * k)), Math.max(1, Math.round(buf.h * k)));
}

const toB64 = (buf) => P.png(buf).toString('base64');

// ---------------------------------------------------------------------------
// Pipeline (pixelate.ts, generalised to a w×h box and an anchor)
// ---------------------------------------------------------------------------

/** Size of a w×h subject scaled to fit maxW×maxH (and never above `scale` when given). */
export function fitSize(w, h, maxW, maxH, scale) {
  const fit = Math.min(maxW / Math.max(1, w), maxH / Math.max(1, h));
  const s = Math.min(fit, scale ?? fit);
  return {
    w: Math.max(1, Math.min(maxW, Math.round(w * s))),
    h: Math.max(1, Math.min(maxH, Math.round(h * s))),
    scale: s,
  };
}

const luma = (c) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];

function outlineColorFor(palette) {
  if (palette.length === 0) return P.rgb(16, 14, 20);
  let darkest = palette[0];
  for (const c of palette) if (luma(c) < luma(darkest)) darkest = c;
  const k = 0.45;
  return P.rgb(Math.round(darkest[0] * k), Math.round(darkest[1] * k), Math.round(darkest[2] * k));
}

/** Background removed and trimmed; throws when (almost) nothing is left. */
function cutOut(src, params, what) {
  const removed = P.removeBg(src, { tol: params.tolerance, erode: params.erode });
  const box = P.bounds(removed);
  if (!box || box.w * box.h < 16) {
    throw new PixelError(`${what}: nothing is left after removing the background (lower the tolerance)`, what);
  }
  return P.crop(removed, box.x, box.y, box.w, box.h);
}

/** Shrink (mode resize), clean up on a 1 px margin, smooth, outline; trimmed. */
function finish(quantized, size, outline) {
  const small = P.resize(quantized, size.w, size.h, { mode: true });
  let work = P.crop(small, -1, -1, small.w + 2, small.h + 2);
  work = P.cleanup(work, { tol: CLEANUP_TOL });
  work = P.smoothEdge(work);
  if (outline !== null) work = P.outline(work, outline);
  return P.trim(work);
}

function pixelateBase(src, params, layout) {
  const cut = cutOut(src, params, 'reference');
  const { buf: quantized, palette } = P.quantize(cut, params.colors, { dither: true });
  const outline = params.outline ? outlineColorFor(palette) : null;
  const ol = outline !== null ? 2 : 0;
  const size = fitSize(quantized.w, quantized.h, layout.fit.w - ol, layout.fit.h - ol);
  return {
    sprite: finish(quantized, size, outline),
    cut,
    palette,
    outline,
    pxPerImage: size.scale * Math.max(src.w, src.h),
  };
}

function poseBox(layout, base) {
  const ol = base.outline !== null ? 2 : 0;
  const rows = layout.anchor.y + layout.foot_drop + 1;
  return { w: layout.frame - ol, h: Math.max(1, rows - layout.headroom - ol) };
}

function pixelatePose(src, base, params, layout, name) {
  const cut = cutOut(src, params, name);
  const { buf: quantized } = P.quantize(cut, base.palette.length, { palette: base.palette, dither: true });
  const scale = base.pxPerImage / Math.max(1, Math.max(src.w, src.h));
  const box = poseBox(layout, base);
  return finish(quantized, fitSize(quantized.w, quantized.h, box.w, box.h, scale), base.outline);
}

function pixelatePortrait(cut, base, layout) {
  const { buf: quantized } = P.quantize(cut, base.palette.length, { palette: base.palette, dither: true });
  const ol = base.outline !== null ? 2 : 0;
  const size = fitSize(quantized.w, quantized.h, layout.portrait - 4 - ol, layout.portrait - layout.portrait_top - ol);
  const sprite = finish(quantized, size, base.outline);
  const out = new P.Buf(layout.portrait, layout.portrait);
  blit(out, sprite, Math.floor(layout.portrait / 2) - Math.floor(sprite.w / 2), layout.portrait - sprite.h);
  return out;
}

// ---------------------------------------------------------------------------
// Frames
// ---------------------------------------------------------------------------

/** Opaque pixels of `src` drawn onto `dst` at (x0, y0), clipped. */
function blit(dst, src, x0, y0) {
  for (let j = 0; j < src.h; j += 1) {
    const y = y0 + j;
    if (y < 0 || y >= dst.h) continue;
    for (let i = 0; i < src.w; i += 1) {
      const x = x0 + i;
      if (x < 0 || x >= dst.w) continue;
      const c = src.px[j * src.w + i];
      if (c >>> 24) dst.px[y * dst.w + x] = c;
    }
  }
}

/** A trimmed sprite on a frame: bottom row on anchor.y + foot_drop, centred on anchor.x. */
export function placeOnAnchor(sprite, layout) {
  const out = new P.Buf(layout.frame, layout.frame);
  const bottom = layout.anchor.y + layout.foot_drop;
  blit(out, sprite, layout.anchor.x - Math.floor(sprite.w / 2), bottom - sprite.h + 1);
  return out;
}

/** The whole frame moved by `dy` px (+ down). */
function shifted(frame, dy) {
  if (!dy) return frame;
  const out = new P.Buf(frame.w, frame.h);
  blit(out, frame, 0, dy);
  return out;
}

/**
 * The part of the figure above `frac` of its height moved by `dy` px (+ down: squash / slump,
 * − up: stretch, the seam row repeated) while the feet stay planted.
 */
function shiftedUpper(frame, dy, frac) {
  const b = P.bounds(frame);
  if (!b || !dy) return frame;
  const split = b.y + Math.max(1, Math.round(b.h * frac));
  const out = new P.Buf(frame.w, frame.h);
  const W = frame.w;
  const copyRow = (from, to) => {
    if (to < 0 || to >= frame.h || from < 0 || from >= frame.h) return;
    for (let x = 0; x < W; x += 1) {
      const c = frame.px[from * W + x];
      if (c >>> 24) out.px[to * W + x] = c;
    }
  };
  for (let y = split; y < frame.h; y += 1) copyRow(y, y);
  if (dy < 0) for (let y = split + dy; y < split; y += 1) copyRow(split - 1, y);
  for (let y = 0; y < split; y += 1) copyRow(y, y + dy);
  return out;
}

/** Every animation's frames, in row order (character-layout.json). */
export function buildFrames(F) {
  const { base: B, walk_se: S, walk_ne: N, work: W, kneel: K, sleep: Z, victory: V } = F;
  return {
    idle: [B, B, shiftedUpper(B, 1, 0.55), shiftedUpper(B, 1, 0.55)],
    walk_se: [S, shifted(S, 1), shifted(B, -1), S, shifted(S, 1), shifted(B, -1)],
    walk_ne: [N, shifted(N, 1), shifted(N, -1), N, shifted(N, 1), shifted(N, -1)],
    work: [W, shiftedUpper(W, 1, 0.5), W, shiftedUpper(W, -1, 0.5)],
    kneel: [K, shiftedUpper(K, 1, 0.5)],
    sleep: [Z, shiftedUpper(Z, -1, 0.5)],
    slump: [shiftedUpper(K, 2, 0.45), shiftedUpper(K, 3, 0.45)],
    victory: [V, shifted(V, -2), shifted(V, -3), V],
  };
}

export function composeSheet(frames, layout) {
  const cells = [];
  for (const [name] of ROWS) {
    const row = frames[name].slice(0, layout.cols);
    while (row.length < layout.cols) row.push(new P.Buf(layout.frame, layout.frame));
    cells.push(...row);
  }
  return P.pack(cells, { cols: layout.cols });
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

export function character(req) {
  const params = clampParams(req.params);
  const layout = layoutFrom(req.layout);
  const src = decodeImage(req.reference, 'reference');
  const base = pixelateBase(src, params, layout);
  const frames = { base: placeOnAnchor(base.sprite, layout) };
  const posesUsed = [];
  const poseErrors = {};
  const poses = req.poses || {};
  for (const name of POSES) {
    frames[name] = frames.base;
    if (!poses[name]) continue;
    try {
      frames[name] = placeOnAnchor(pixelatePose(decodeImage(poses[name], name), base, params, layout, name), layout);
      posesUsed.push(name);
    } catch (e) {
      poseErrors[name] = e && e.message ? e.message : String(e);
    }
  }
  const sheet = composeSheet(buildFrames(frames), layout);

  let portrait = null;
  let portraitFrom = 'reference';
  let portraitError = null;
  if (req.portrait) {
    try {
      portrait = pixelatePortrait(cutOut(decodeImage(req.portrait, 'portrait'), params, 'portrait'), base, layout);
      portraitFrom = 'portrait';
    } catch (e) {
      portraitError = e && e.message ? e.message : String(e);
    }
  }
  if (!portrait) {
    // Head and shoulders of the reference.
    const bust = P.trim(P.crop(base.cut, 0, 0, base.cut.w, Math.max(4, Math.round(base.cut.h * 0.42))));
    portrait = pixelatePortrait(bust, base, layout);
  }

  return {
    ok: true,
    sheet: toB64(sheet),
    sheet_width: sheet.w,
    sheet_height: sheet.h,
    portrait: toB64(portrait),
    portrait_from: portraitFrom,
    palette: base.palette,
    params,
    poses_used: posesUsed,
    pose_errors: poseErrors,
    portrait_error: portraitError,
  };
}

export function handle(req) {
  try {
    switch (req && req.op) {
      case 'ping':
        return { ok: true, node: process.version };
      case 'blank': {
        const w = Math.round(Number(req.width));
        const h = Math.round(Number(req.height));
        if (!(w >= 1 && h >= 1 && w <= 4096 && h <= 4096)) return { ok: false, error: 'blank: width/height must be 1-4096' };
        return { ok: true, png: toB64(new P.Buf(w, h)) };
      }
      case 'character':
        return character(req);
      default:
        return { ok: false, error: `unknown op ${JSON.stringify(req && req.op)}` };
    }
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e), failed: e && e.failed ? e.failed : null };
  }
}

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  let req;
  try {
    req = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (e) {
    process.stdout.write(JSON.stringify({ ok: false, error: `invalid JSON request: ${e.message}` }));
    return;
  }
  process.stdout.write(JSON.stringify(handle(req)));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    process.stdout.write(JSON.stringify({ ok: false, error: `pixelator crashed: ${e && e.stack ? e.stack : e}` }));
    process.exitCode = 1;
  });
}

export { P };
