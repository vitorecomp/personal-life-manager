/**
 * The codixel core (`./pixel.js`, MIT, vendored verbatim) as a typed ES module.
 *
 * pixel.js is written for Node (`module.exports = P`) and for a plain script tag (a global `P`).
 * A file under `src/` gets neither from Vite, so its source is imported as text (`?raw`) and run
 * once inside a function that receives a stand-in `module`: `P` comes back as the result and
 * nothing lands on `globalThis`. This behaves the same in the dev server, the production bundle
 * and Vitest. `P.load` / `P.save` / `P.png` / `P.unpng` need Node's fs and zlib: never call them
 * here (canvas adapters in the generator do the image I/O).
 *
 * Only the part of the API the monster generator uses is typed below.
 */
import pixelSource from './pixel.js?raw';

export type Rgb = [number, number, number];

/** Pixels as `Uint32Array` words `0xAABBGGRR` (what `P.rgb` builds); 0 is fully transparent. */
export interface CodixelBuf {
  w: number;
  h: number;
  px: Uint32Array;
  ox: number;
  oy: number;
}

export interface CodixelPacked extends CodixelBuf {
  frame: { w: number; h: number; cols: number; rows: number; count: number; pad: number };
}

export interface CodixelCore {
  Buf: new (w: number, h: number) => CodixelBuf;
  rgb(r: number, g: number, b: number): number;
  unpack(color: number): Rgb;
  removeBg(
    buf: CodixelBuf,
    opt?: { tol?: number; erode?: number; flood?: boolean; color?: Rgb; seeds?: Array<[number, number]> },
  ): CodixelBuf;
  erode(buf: CodixelBuf, n?: number): CodixelBuf;
  trim(buf: CodixelBuf, pad?: number): CodixelBuf;
  crop(buf: CodixelBuf, x: number, y: number, w: number, h: number): CodixelBuf;
  bounds(buf: CodixelBuf): { x: number; y: number; w: number; h: number } | null;
  resize(buf: CodixelBuf, w: number, h?: number, opt?: { mode?: boolean; alpha?: number }): CodixelBuf;
  quantize(
    buf: CodixelBuf,
    n?: number,
    opt?: { palette?: Array<Rgb | number>; dither?: boolean | number },
  ): { buf: CodixelBuf; palette: Rgb[] };
  cleanup(buf: CodixelBuf, opt?: { tol?: number; keepLone?: boolean }): CodixelBuf;
  smoothEdge(buf: CodixelBuf, opt?: { fill?: boolean; passes?: number }): CodixelBuf;
  outline(buf: CodixelBuf, color: number | Rgb, opt?: { corners?: boolean }): CodixelBuf;
  pack(frames: CodixelBuf[], opt?: { cols?: number; pad?: number }): CodixelPacked;
}

let core: CodixelCore | null = null;

function evaluateCore(): CodixelCore {
  const stubModule: { exports: unknown } = { exports: {} };
  // The source ends with `if (typeof module !== "undefined") module.exports = P;`: with the stub
  // that assigns to the stub (not to globalThis), and the appended `return P` hands it back.
  const run = new Function('module', 'require', `${pixelSource}\n;return P;`) as (
    module: { exports: unknown },
    require: undefined,
  ) => CodixelCore;
  return run(stubModule, undefined);
}

/** The codixel core `P` (evaluated on first use, then cached). */
export function codixel(): CodixelCore {
  if (!core) core = evaluateCore();
  return core;
}
