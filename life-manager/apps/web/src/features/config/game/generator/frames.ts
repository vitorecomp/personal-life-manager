/**
 * Animation frames and the sprite sheet of a generated monster (pure, typed arrays only).
 *
 * idle  = [base, idle_alt, base, idle_alt]
 * hurt  = [hurt, hurt flashed: near-white, or red for a light monster so the flash still reads]
 * death = [death_fall, death_down, death_down at 50 % alpha, death_down at 15 % alpha]
 *
 * The sheet is the game's format (`P.pack` of 32×32 frames, 4 columns): 128×96, rows idle / hurt /
 * death; the hurt row uses columns 0-1 and leaves the rest transparent.
 */
import type { SpriteSheetDescriptor } from '@hermes/ui';
import { codixel, type CodixelBuf, type CodixelPacked } from '../../codixel';
import { FRAME_PX } from './pixelate';

export const POSES = ['idle_alt', 'hurt', 'death_fall', 'death_down'] as const;
export type PoseKey = (typeof POSES)[number];

export const POSE_LABELS: Record<PoseKey, string> = {
  idle_alt: 'IDLE (BREATHE)',
  hurt: 'HURT',
  death_fall: 'DEATH (FALL)',
  death_down: 'DEATH (DOWN)',
};

export const SHEET_COLUMNS = 4;
export const SHEET_WIDTH = FRAME_PX * SHEET_COLUMNS;
export const SHEET_HEIGHT = FRAME_PX * 3;

/** Frame counts / fps the generated sheet is saved with (the API's defaults). */
export const GENERATED_ANIMATIONS = {
  idle: { row: 0, frames: 4, fps: 6, loop: true },
  hurt: { row: 1, frames: 2, fps: 8, loop: false },
  death: { row: 2, frames: 4, fps: 8, loop: false },
} as const;

export type GeneratedAnimationName = keyof typeof GENERATED_ANIMATIONS;
export const GENERATED_ANIMATION_NAMES: readonly GeneratedAnimationName[] = ['idle', 'hurt', 'death'];

/** The near-white of the hurt flash (the FUI ink). */
const FLASH_RGB: [number, number, number] = [246, 246, 244];
/** The hurt flash of a light monster: a white flash on a white body would not read. */
const FLASH_RED_RGB: [number, number, number] = [232, 64, 56];
/** Mean luminance (0..1) above which a monster counts as light and flashes red. */
export const LIGHT_MONSTER_LUMINANCE = 0.62;

/** Every opaque pixel turned to `rgb`, alpha kept. */
function flashWith(buf: CodixelBuf, color: [number, number, number]): CodixelBuf {
  const P = codixel();
  const out = new P.Buf(buf.w, buf.h);
  const rgb = P.rgb(color[0], color[1], color[2]) & 0x00ffffff;
  for (let i = 0; i < buf.px.length; i += 1) {
    const a = buf.px[i]! >>> 24;
    out.px[i] = a ? ((a << 24) | rgb) >>> 0 : 0;
  }
  return out;
}

/** Every opaque pixel turned near-white, alpha kept. */
export function flashWhite(buf: CodixelBuf): CodixelBuf {
  return flashWith(buf, FLASH_RGB);
}

/** Mean luminance (0..1, Rec. 709) of the opaque pixels; 0 for an empty frame. */
export function meanLuminance(buf: CodixelBuf): number {
  let sum = 0;
  let n = 0;
  for (let i = 0; i < buf.px.length; i += 1) {
    const c = buf.px[i]!;
    if (c >>> 24 === 0) continue;
    const r = c & 0xff;
    const g = (c >>> 8) & 0xff;
    const b = (c >>> 16) & 0xff;
    sum += (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    n += 1;
  }
  return n ? sum / n : 0;
}

/** The hurt flash: near-white, or red when the monster itself is light (so the flash reads). */
export function hurtFlash(buf: CodixelBuf): CodixelBuf {
  return meanLuminance(buf) > LIGHT_MONSTER_LUMINANCE ? flashWith(buf, FLASH_RED_RGB) : flashWhite(buf);
}

/** The frame with its alpha multiplied by `alpha` (0..1); pixels that fade to 0 become empty. */
export function fade(buf: CodixelBuf, alpha: number): CodixelBuf {
  const P = codixel();
  const k = Math.min(1, Math.max(0, alpha));
  const out = new P.Buf(buf.w, buf.h);
  for (let i = 0; i < buf.px.length; i += 1) {
    const c = buf.px[i]!;
    const a = Math.round((c >>> 24) * k);
    out.px[i] = a ? ((a << 24) | (c & 0x00ffffff)) >>> 0 : 0;
  }
  return out;
}

export type PoseFrames = Record<PoseKey, CodixelBuf>;

export interface AnimationFrames {
  idle: CodixelBuf[];
  hurt: CodixelBuf[];
  death: CodixelBuf[];
}

export function buildAnimationFrames(base: CodixelBuf, poses: PoseFrames): AnimationFrames {
  return {
    idle: [base, poses.idle_alt, base, poses.idle_alt],
    hurt: [poses.hurt, hurtFlash(poses.hurt)],
    death: [poses.death_fall, poses.death_down, fade(poses.death_down, 0.5), fade(poses.death_down, 0.15)],
  };
}

/** The 128×96 sheet (`P.pack`, 4 columns): rows idle, hurt (cols 0-1), death. */
export function composeSheet(frames: AnimationFrames): CodixelPacked {
  const P = codixel();
  const row = (list: CodixelBuf[]) => {
    const cells = list.slice(0, SHEET_COLUMNS);
    while (cells.length < SHEET_COLUMNS) cells.push(new P.Buf(FRAME_PX, FRAME_PX));
    return cells;
  };
  return P.pack([...row(frames.idle), ...row(frames.hurt), ...row(frames.death)], { cols: SHEET_COLUMNS });
}

/** Frames in sheet order with a 1-based number and their animation, for the numbered frame sheet. */
export function numberedFrames(frames: AnimationFrames): Array<{ n: number; animation: GeneratedAnimationName; frame: CodixelBuf }> {
  const out: Array<{ n: number; animation: GeneratedAnimationName; frame: CodixelBuf }> = [];
  for (const animation of GENERATED_ANIMATION_NAMES) {
    for (const frame of frames[animation]) out.push({ n: out.length + 1, animation, frame });
  }
  return out;
}

/** A PixelSprite descriptor for the generated sheet; every animation loops for the preview. */
export function generatedSheetDescriptor(scale = 2): SpriteSheetDescriptor {
  const loop = (a: { row: number; frames: number; fps: number }) => ({ row: a.row, frames: a.frames, fps: a.fps, loop: true });
  return {
    meta: {
      app: 'hermes-monster-generator',
      image: 'generated.png',
      format: 'RGBA8888',
      size: { w: SHEET_WIDTH, h: SHEET_HEIGHT },
      frameSize: { w: FRAME_PX, h: FRAME_PX },
      scale,
    },
    animations: {
      idle: loop(GENERATED_ANIMATIONS.idle),
      hurt: loop(GENERATED_ANIMATIONS.hurt),
      death: loop(GENERATED_ANIMATIONS.death),
    },
  };
}
