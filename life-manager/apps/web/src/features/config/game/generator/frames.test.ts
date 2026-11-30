import { describe, expect, it } from 'vitest';
import { codixel, type CodixelBuf } from '../../codixel';
import {
  buildAnimationFrames,
  composeSheet,
  fade,
  flashWhite,
  GENERATED_ANIMATIONS,
  hurtFlash,
  meanLuminance,
  generatedSheetDescriptor,
  numberedFrames,
  SHEET_HEIGHT,
  SHEET_WIDTH,
  type PoseFrames,
} from './frames';
import { bufToRgba } from './pixelate';
import { sheetCell } from './testImages';

const P = codixel();

/** A 32×32 frame with a `w`×`h` block of `color` on the bottom row. */
function block(color: number, w = 8, h = 8): CodixelBuf {
  const b = new P.Buf(32, 32);
  for (let y = 32 - h; y < 32; y += 1) for (let x = 12; x < 12 + w; x += 1) b.px[y * 32 + x] = color;
  return b;
}

const RED = P.rgb(200, 30, 30);
const GREEN = P.rgb(30, 200, 30);
const BLUE = P.rgb(30, 30, 200);
const GREY = P.rgb(120, 120, 120);
const BROWN = P.rgb(120, 80, 40);

const poses = (): PoseFrames => ({
  idle_alt: block(GREEN, 10, 7),
  hurt: block(RED),
  death_fall: block(BLUE, 12, 5),
  death_down: block(BROWN, 14, 3),
});

describe('generated frames', () => {
  it('flashWhite turns opaque pixels near-white and keeps alpha', () => {
    const src = block(RED);
    src.px[0] = ((128 << 24) | (RED & 0xffffff)) >>> 0;
    const white = flashWhite(src);
    expect(P.unpack(white.px[31 * 32 + 12]!)).toEqual([246, 246, 244]);
    expect(white.px[31 * 32 + 12]! >>> 24).toBe(255);
    expect(white.px[0]! >>> 24).toBe(128);
    expect(P.unpack(white.px[0]!)).toEqual([246, 246, 244]);
    expect(white.px[1]).toBe(0);
    // The source is untouched.
    expect(src.px[31 * 32 + 12]).toBe(RED);
  });

  it('hurtFlash flashes white on a dark monster and red on a light one', () => {
    const dark = block(BROWN);
    const light = block(P.rgb(240, 240, 236));
    expect(meanLuminance(dark)).toBeLessThan(0.62);
    expect(meanLuminance(light)).toBeGreaterThan(0.62);
    expect(meanLuminance(new P.Buf(32, 32))).toBe(0);
    const at = 31 * 32 + 12;
    expect(P.unpack(hurtFlash(dark).px[at]!)).toEqual([246, 246, 244]);
    expect(P.unpack(hurtFlash(light).px[at]!)).toEqual([232, 64, 56]);
    expect(hurtFlash(light).px[at]! >>> 24).toBe(255);
    expect(hurtFlash(light).px[0]).toBe(0);
  });

  it('fade multiplies alpha and keeps the colour', () => {
    const src = block(BROWN);
    const half = fade(src, 0.5);
    const ghost = fade(src, 0.15);
    const at = 31 * 32 + 12;
    expect(half.px[at]! >>> 24).toBe(128);
    expect(ghost.px[at]! >>> 24).toBe(38);
    expect(P.unpack(half.px[at]!)).toEqual(P.unpack(BROWN));
    expect(half.px[0]).toBe(0);
    expect(fade(src, 0).px.every((c) => c === 0)).toBe(true);
  });

  it('builds idle / hurt / death from the base and the four poses', () => {
    const base = block(GREY, 10, 9);
    const p = poses();
    const f = buildAnimationFrames(base, p);
    expect(f.idle).toEqual([base, p.idle_alt, base, p.idle_alt]);
    expect(f.idle[0]).toBe(base);
    expect(f.idle[1]).toBe(p.idle_alt);
    expect(f.hurt).toHaveLength(2);
    expect(f.hurt[0]).toBe(p.hurt);
    expect(Array.from(f.hurt[1]!.px)).toEqual(Array.from(hurtFlash(p.hurt).px));
    expect(f.death).toHaveLength(4);
    expect(f.death[0]).toBe(p.death_fall);
    expect(f.death[1]).toBe(p.death_down);
    expect(f.death[2]!.px[31 * 32 + 12]! >>> 24).toBe(128);
    expect(f.death[3]!.px[31 * 32 + 12]! >>> 24).toBe(38);
  });

  it('composes the 128x96 sheet: rows idle, hurt (cols 0-1), death', () => {
    const base = block(GREY, 10, 9);
    const p = poses();
    const sheet = composeSheet(buildAnimationFrames(base, p));
    expect(sheet.w).toBe(SHEET_WIDTH);
    expect(sheet.h).toBe(SHEET_HEIGHT);
    expect([sheet.w, sheet.h]).toEqual([128, 96]);
    expect(sheet.frame).toMatchObject({ w: 32, h: 32, cols: 4, rows: 3, count: 12 });

    const rgba = bufToRgba(sheet);
    const opaque = (col: number, row: number) => sheetCell(rgba, col, row).filter((px) => px[3] > 0);
    const color = (col: number, row: number) => opaque(col, row)[0]!.slice(0, 3);
    expect(color(0, 0)).toEqual(P.unpack(GREY));
    expect(color(1, 0)).toEqual(P.unpack(GREEN));
    expect(color(2, 0)).toEqual(P.unpack(GREY));
    expect(color(3, 0)).toEqual(P.unpack(GREEN));
    expect(color(0, 1)).toEqual(P.unpack(RED));
    expect(color(1, 1)).toEqual([246, 246, 244]);
    expect(opaque(2, 1)).toHaveLength(0);
    expect(opaque(3, 1)).toHaveLength(0);
    expect(color(0, 2)).toEqual(P.unpack(BLUE));
    expect(color(1, 2)).toEqual(P.unpack(BROWN));
    expect(opaque(2, 2).every((px) => px[3] === 128)).toBe(true);
    expect(opaque(3, 2).every((px) => px[3] === 38)).toBe(true);
    // Frames keep their bottom-row alignment inside their cells.
    expect(sheetCell(rgba, 1, 2)[31 * 32 + 12]![3]).toBe(255);
  });

  it('numbers the frames in sheet order for the frame sheet', () => {
    const list = numberedFrames(buildAnimationFrames(block(GREY), poses()));
    expect(list.map((f) => f.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(list.map((f) => f.animation)).toEqual([
      'idle', 'idle', 'idle', 'idle', 'hurt', 'hurt', 'death', 'death', 'death', 'death',
    ]);
  });

  it('describes the generated sheet for PixelSprite (looping previews)', () => {
    const d = generatedSheetDescriptor(3);
    expect(d.meta.size).toEqual({ w: 128, h: 96 });
    expect(d.meta.frameSize).toEqual({ w: 32, h: 32 });
    expect(d.meta.scale).toBe(3);
    expect(d.animations).toEqual({
      idle: { row: 0, frames: 4, fps: 6, loop: true },
      hurt: { row: 1, frames: 2, fps: 8, loop: true },
      death: { row: 2, frames: 4, fps: 8, loop: true },
    });
    expect(GENERATED_ANIMATIONS.death.loop).toBe(false);
  });
});
