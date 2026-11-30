import { describe, expect, it } from 'vitest';
import { codixel } from '../../codixel';
import {
  bufToRgba,
  clampParams,
  colorsOf,
  DEFAULT_PIXELATE_PARAMS,
  fitSize,
  FRAME_PX,
  frameOffset,
  outlineColorFor,
  pixelateBase,
  PixelateError,
  pixelatePose,
  placeInFrame,
  rgbaToBuf,
} from './pixelate';
import { creatureImage, rgbaBounds, solidImage } from './testImages';

const P = codixel();

describe('codixel core in the browser build', () => {
  it('evaluates pixel.js once, typed, without a global P', () => {
    expect(typeof P.removeBg).toBe('function');
    expect(typeof P.quantize).toBe('function');
    expect(typeof P.pack).toBe('function');
    expect(codixel()).toBe(P);
    expect((globalThis as { P?: unknown }).P).toBeUndefined();
    const b = new P.Buf(2, 1);
    expect(b.px).toBeInstanceOf(Uint32Array);
  });
});

describe('ImageData <-> P.Buf', () => {
  it('packs RGBA bytes into 0xAABBGGRR words like P.rgb, and back', () => {
    const img = solidImage(2, 2, [10, 20, 30]);
    img.data.set([200, 100, 50, 128], 4); // pixel 1: half transparent
    img.data.set([9, 9, 9, 0], 8); // pixel 2: transparent with colour bytes
    const buf = rgbaToBuf(img);
    expect(buf.w).toBe(2);
    expect(buf.h).toBe(2);
    expect(buf.px[0]).toBe(P.rgb(10, 20, 30));
    expect(buf.px[0]).toBe(0xff1e140a);
    expect(buf.px[1]! >>> 24).toBe(128);
    expect(P.unpack(buf.px[1]!)).toEqual([200, 100, 50]);
    expect(buf.px[2]).toBe(0);

    const back = bufToRgba(buf);
    expect(Array.from(back.data.slice(0, 4))).toEqual([10, 20, 30, 255]);
    expect(Array.from(back.data.slice(4, 8))).toEqual([200, 100, 50, 128]);
    expect(Array.from(back.data.slice(8, 12))).toEqual([0, 0, 0, 0]);
  });
});

describe('fit and alignment math', () => {
  it('fits inside the frame keeping the aspect ratio', () => {
    expect(fitSize(64, 32, 32)).toMatchObject({ w: 32, h: 16, scale: 0.5 });
    expect(fitSize(10, 40, 32)).toMatchObject({ w: 8, h: 32 });
    expect(fitSize(40, 60, 32)).toMatchObject({ w: 21, h: 32 });
    // A requested scale wins when smaller, never when the result would not fit.
    expect(fitSize(64, 64, 32, 0.25)).toMatchObject({ w: 16, h: 16, scale: 0.25 });
    expect(fitSize(100, 50, 32, 1)).toMatchObject({ w: 32, h: 16 });
    // Never below 1 px.
    expect(fitSize(1, 1000, 32)).toMatchObject({ w: 1, h: 32 });
  });

  it('centres horizontally with the feet on the bottom row', () => {
    expect(frameOffset(10, 20)).toEqual({ x: 11, y: 12 });
    expect(frameOffset(32, 32)).toEqual({ x: 0, y: 0 });
    expect(frameOffset(11, 5)).toEqual({ x: 10, y: 27 });
  });

  it('places the opaque part of a buffer on a transparent 32x32 frame', () => {
    const src = new P.Buf(10, 10);
    for (let y = 4; y < 6; y += 1) for (let x = 2; x < 5; x += 1) src.px[y * 10 + x] = P.rgb(255, 0, 0);
    const frame = placeInFrame(src);
    expect(frame.w).toBe(FRAME_PX);
    expect(frame.h).toBe(FRAME_PX);
    expect(P.bounds(frame)).toEqual({ x: 14, y: 30, w: 3, h: 2 });
    expect(P.bounds(placeInFrame(new P.Buf(4, 4)))).toBeNull();
  });
});

describe('base pixelation (removeBg → trim → quantize → resize mode → cleanup → smoothEdge)', () => {
  const reference = creatureImage({ bodyW: 40, bodyH: 60 });

  it('turns the reference into a clean 32x32 frame, centred, feet on the bottom row', () => {
    const base = pixelateBase(rgbaToBuf(reference), DEFAULT_PIXELATE_PARAMS);
    const frame = bufToRgba(base.frame);
    expect(frame.width).toBe(32);
    expect(frame.height).toBe(32);
    const box = rgbaBounds(frame)!;
    expect(box.y + box.h).toBe(32);
    expect(box.h).toBe(32);
    expect(Math.abs(box.x + box.w / 2 - 16)).toBeLessThanOrEqual(1);
    // The white background is gone.
    expect(frame.data[3]).toBe(0);
    expect(colorsOf(base.frame).some((c) => c[0] > 240 && c[1] > 240 && c[2] > 240)).toBe(false);
    expect(base.outlineColor).toBeNull();
    // The eye survives as its own colour.
    expect(colorsOf(base.frame).some((c) => c[0] > 200 && c[1] > 150 && c[2] < 100)).toBe(true);
  });

  it('keeps at most the requested number of colours', () => {
    const many = creatureImage({ bodyW: 40, bodyH: 60 });
    // A gradient band adds many colours.
    for (let x = 0; x < 120; x += 1) {
      for (let y = 70; y < 90; y += 1) {
        const k = (y * 120 + x) * 4;
        if (many.data[k] !== 255) many.data.set([x * 2, 255 - x, 60 + x], k);
      }
    }
    for (const colors of [4, 6]) {
      const base = pixelateBase(rgbaToBuf(many), { ...DEFAULT_PIXELATE_PARAMS, colors });
      expect(base.palette.length).toBeLessThanOrEqual(colors);
      expect(colorsOf(base.frame).length).toBeLessThanOrEqual(colors);
    }
  });

  it('adds a dark outline inside the 32x32 frame when asked', () => {
    const base = pixelateBase(rgbaToBuf(reference), { ...DEFAULT_PIXELATE_PARAMS, outline: true });
    expect(base.outlineColor).toBe(outlineColorFor(base.palette));
    const box = P.bounds(base.frame)!;
    expect(box.y + box.h).toBe(32);
    expect(box.h).toBeLessThanOrEqual(32);
    // The silhouette's edge is the outline colour.
    const edge = base.frame.px[(box.y + box.h - 1) * 32 + box.x + Math.floor(box.w / 2)];
    expect(edge).toBe(base.outlineColor);
    // Darker than every palette colour.
    const [r, g, b] = P.unpack(base.outlineColor!);
    for (const c of base.palette) expect(r + g + b).toBeLessThan(c[0] + c[1] + c[2]);
  });

  it('erode trims the cut-out edge', () => {
    const plain = pixelateBase(rgbaToBuf(creatureImage({ bodyW: 30, bodyH: 30, size: 60 })), DEFAULT_PIXELATE_PARAMS);
    const eroded = pixelateBase(rgbaToBuf(creatureImage({ bodyW: 30, bodyH: 30, size: 60 })), {
      ...DEFAULT_PIXELATE_PARAMS,
      erode: 2,
    });
    // Same 32 px fit either way (it is a square), but the eroded one came from a smaller cut-out.
    expect(eroded.pxPerImage).toBeGreaterThan(plain.pxPerImage);
  });

  it('explains when the background tolerance removes everything', () => {
    const faint = creatureImage({ bodyW: 40, bodyH: 40, body: [235, 235, 235], shade: [230, 230, 230], eye: [240, 240, 240] });
    expect(() => pixelateBase(rgbaToBuf(faint), { ...DEFAULT_PIXELATE_PARAMS, tolerance: 120 })).toThrow(PixelateError);
    expect(() => pixelateBase(rgbaToBuf(faint), { ...DEFAULT_PIXELATE_PARAMS, tolerance: 120 })).toThrow(/tolerance/);
  });

  it('clamps the controls to their ranges', () => {
    expect(clampParams({ colors: 99, outline: true, tolerance: -5, erode: 7 })).toEqual({
      colors: 24,
      outline: true,
      tolerance: 0,
      erode: 2,
    });
    expect(clampParams({ colors: 2, outline: false, tolerance: 48.6, erode: Number.NaN })).toEqual({
      colors: 4,
      outline: false,
      tolerance: 49,
      erode: 0,
    });
  });
});

describe('pose pixelation (base palette, base scale)', () => {
  const base = pixelateBase(rgbaToBuf(creatureImage({ bodyW: 40, bodyH: 60 })), DEFAULT_PIXELATE_PARAMS);

  it('maps every pose colour onto the base palette', () => {
    const red = creatureImage({ bodyW: 44, bodyH: 54, body: [200, 40, 40], shade: [120, 20, 20], eye: [20, 20, 220] });
    const pose = pixelatePose(rgbaToBuf(red), base, DEFAULT_PIXELATE_PARAMS);
    const palette = new Set(base.palette.map((c) => P.rgb(c[0], c[1], c[2])));
    for (const c of colorsOf(pose)) expect(palette.has(P.rgb(c[0], c[1], c[2]))).toBe(true);
  });

  it('keeps the base scale: a lying pose stays small instead of being blown up to 32 px', () => {
    const lying = pixelatePose(rgbaToBuf(creatureImage({ bodyW: 60, bodyH: 20 })), base, DEFAULT_PIXELATE_PARAMS);
    const box = P.bounds(lying)!;
    // 60×20 source px at the base's 32/60 scale ≈ 32×11.
    expect(box.h).toBeGreaterThanOrEqual(10);
    expect(box.h).toBeLessThanOrEqual(12);
    expect(box.y + box.h).toBe(32);
    expect(Math.abs(box.x + box.w / 2 - 16)).toBeLessThanOrEqual(1);
  });

  it('normalises by image size: the same creature at twice the resolution gives the same frame size', () => {
    const big = pixelatePose(rgbaToBuf(creatureImage({ size: 240, bodyW: 80, bodyH: 120 })), base, DEFAULT_PIXELATE_PARAMS);
    expect(P.bounds(big)!.h).toBe(P.bounds(base.frame)!.h);
  });

  it('never overflows the frame when a pose is bigger than the base', () => {
    const huge = pixelatePose(rgbaToBuf(creatureImage({ bodyW: 100, bodyH: 90 })), base, DEFAULT_PIXELATE_PARAMS);
    const box = P.bounds(huge)!;
    expect(box.w).toBeLessThanOrEqual(32);
    expect(box.h).toBeLessThanOrEqual(32);
  });

  it('uses the base outline colour on poses', () => {
    const outlined = pixelateBase(rgbaToBuf(creatureImage({ bodyW: 40, bodyH: 60 })), {
      ...DEFAULT_PIXELATE_PARAMS,
      outline: true,
    });
    const pose = pixelatePose(rgbaToBuf(creatureImage({ bodyW: 44, bodyH: 54 })), outlined, {
      ...DEFAULT_PIXELATE_PARAMS,
      outline: true,
    });
    expect(Array.from(pose.px)).toContain(outlined.outlineColor);
  });
});
