/**
 * Test-only fixtures: small code-drawn "AI images" (a blocky creature on a flat background) as
 * RGBA, so the real codixel pipeline can run in unit and component tests without a canvas.
 */
import type { RgbaImage } from './pixelate';

type Rgb = [number, number, number];

export interface CreatureOptions {
  /** Square image side, px. */
  size?: number;
  bodyW: number;
  bodyH: number;
  /** Horizontal shift of the body from the centre, px. */
  offsetX?: number;
  body?: Rgb;
  shade?: Rgb;
  eye?: Rgb;
  background?: Rgb;
}

export function solidImage(width: number, height: number, color: Rgb, alpha = 255): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    data[i * 4] = color[0];
    data[i * 4 + 1] = color[1];
    data[i * 4 + 2] = color[2];
    data[i * 4 + 3] = alpha;
  }
  return { width, height, data };
}

export function fillRect(img: RgbaImage, x: number, y: number, w: number, h: number, color: Rgb, alpha = 255): void {
  for (let j = Math.max(0, y); j < Math.min(img.height, y + h); j += 1) {
    for (let i = Math.max(0, x); i < Math.min(img.width, x + w); i += 1) {
      const k = (j * img.width + i) * 4;
      img.data[k] = color[0];
      img.data[k + 1] = color[1];
      img.data[k + 2] = color[2];
      img.data[k + 3] = alpha;
    }
  }
}

/** A blocky creature (body, darker belly, eye, feet) standing on the bottom margin of a white square. */
export function creatureImage(opts: CreatureOptions): RgbaImage {
  const size = opts.size ?? 120;
  const img = solidImage(size, size, opts.background ?? [255, 255, 255]);
  const body = opts.body ?? [70, 140, 60];
  const shade = opts.shade ?? [40, 90, 40];
  const eye = opts.eye ?? [250, 210, 40];
  const margin = Math.round(size * 0.1);
  const x = Math.round((size - opts.bodyW) / 2) + (opts.offsetX ?? 0);
  const y = size - margin - opts.bodyH;
  fillRect(img, x, y, opts.bodyW, opts.bodyH, body);
  fillRect(img, x, y + Math.round(opts.bodyH * 0.6), opts.bodyW, Math.round(opts.bodyH * 0.4), shade);
  const eyeSize = Math.max(2, Math.round(opts.bodyW * 0.18));
  fillRect(img, x + Math.round(opts.bodyW * 0.15), y + Math.round(opts.bodyH * 0.2), eyeSize, eyeSize, eye);
  return img;
}

/** Opaque-pixel bounds of an RGBA image (`null` when empty). */
export function rgbaBounds(img: RgbaImage): { x: number; y: number; w: number; h: number } | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < img.height; y += 1) {
    for (let x = 0; x < img.width; x += 1) {
      if (img.data[(y * img.width + x) * 4 + 3]) {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** Pixels of the `col`, `row` 32×32 cell of a sheet, as `[r, g, b, a]` per pixel. */
export function sheetCell(sheet: RgbaImage, col: number, row: number, frame = 32): Array<[number, number, number, number]> {
  const out: Array<[number, number, number, number]> = [];
  for (let y = 0; y < frame; y += 1) {
    for (let x = 0; x < frame; x += 1) {
      const k = ((row * frame + y) * sheet.width + col * frame + x) * 4;
      out.push([sheet.data[k]!, sheet.data[k + 1]!, sheet.data[k + 2]!, sheet.data[k + 3]!]);
    }
  }
  return out;
}
