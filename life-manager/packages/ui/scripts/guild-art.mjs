// Code-drawn art for the Guild (isometric hall, knights, visitors, champion marks).
// Called from generate-sprites.mjs (`node scripts/generate-sprites.mjs [--guild-only]`); never edit the
// PNGs by hand. Drawing uses the codixel core (vendored in ./vendor, MIT): hue-shifted ramps, one light
// from the top left, dither only at band edges, coloured sel-out outlines.
//
// Isometric conventions (shared with src/sprites/guild.ts):
// - 2:1 tiles, 32×16 at 1× (the app draws at 2×). Grid x (gx) runs screen right-down (SE), grid y (gy)
//   runs screen left-down (SW). The floor point of continuous grid coords (u, v) is
//   ((u - v) * 16, (u + v) * 8) from the north corner of tile (0, 0).
// - North edge of a tile = its -gy edge (upper right), west edge = its -gx edge (upper left).
// - Every atlas entry has an `anchor`: the pixel of its rect that sits on the floor point at the centre of
//   its footprint. Characters are 48×48 frames whose anchor (24, 45) is the point between the feet.

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const P = require('./vendor/codixel-pixel.cjs');

// ============================================================================
// Colour + buffer helpers (P.Buf pixels are 0xAABBGGRR)
// ============================================================================

const rgba = (r, g, b, a = 255) => (((a & 255) << 24) | ((b & 255) << 16) | ((g & 255) << 8) | (r & 255)) >>> 0;
const hex = (h, a = 255) => {
  const n = Number.parseInt(h.replace('#', ''), 16);
  return rgba((n >> 16) & 255, (n >> 8) & 255, n & 255, a);
};
const cR = (c) => c & 255;
const cG = (c) => (c >>> 8) & 255;
const cB = (c) => (c >>> 16) & 255;
const cA = (c) => c >>> 24;
const withAlpha = (c, a) => ((c & 0xffffff) | ((a & 255) << 24)) >>> 0;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const grey = (g, a = 255) => rgba(g, g, g, a);

function hslc(h, s, l, a = 255) {
  const [r, g, b] = P.hsl(h, clamp(s, 0, 1), clamp(l, 0, 1));
  return rgba(r, g, b, a);
}

/** Hue-shifted 7-step ramp (dark → light), codixel style. */
function ramp7(hue, sat, l0, l1, shift = 40, satDrop = 0.35) {
  return P.hueRamp(7, { hue, sat, light: [l0, l1], shift, satDrop });
}

/** Darker, cooler version of a colour, for outlines (k = lightness factor). */
function darkOf(c, k) {
  const [h, s, l] = P.toHsl(c);
  const d = ((255 - h + 540) % 360) - 180;
  const h2 = h + Math.sign(d) * Math.min(Math.abs(d), 28);
  return hslc(h2, Math.min(1, s * 1.1 + 0.06), l * k);
}

function mixc(a, b, t) {
  return rgba(
    Math.round(cR(a) + (cR(b) - cR(a)) * t),
    Math.round(cG(a) + (cG(b) - cG(a)) * t),
    Math.round(cB(a) + (cB(b) - cB(a)) * t),
    Math.round(cA(a) + (cA(b) - cA(a)) * t),
  );
}

function newBuf(w, h) {
  return new P.Buf(w, h);
}
function getp(b, x, y) {
  return x < 0 || y < 0 || x >= b.w || y >= b.h ? 0 : b.px[y * b.w + x];
}
function setp(b, x, y, c) {
  x = Math.round(x);
  y = Math.round(y);
  if (x >= 0 && y >= 0 && x < b.w && y < b.h) b.px[y * b.w + x] = c;
}
/** Source-over one pixel. */
function blendp(b, x, y, c) {
  x = Math.round(x);
  y = Math.round(y);
  if (x < 0 || y < 0 || x >= b.w || y >= b.h) return;
  const a = cA(c) / 255;
  if (a <= 0) return;
  const i = y * b.w + x;
  const d = b.px[i];
  const da = cA(d) / 255;
  if (a >= 1 || da === 0) {
    b.px[i] = a >= 1 ? c : c;
    return;
  }
  const oa = a + da * (1 - a);
  const ch = (s, t) => Math.round((s * a + t * da * (1 - a)) / oa);
  b.px[i] = rgba(ch(cR(c), cR(d)), ch(cG(c), cG(d)), ch(cB(c), cB(d)), Math.round(oa * 255));
}
function over(dst, src, dx = 0, dy = 0) {
  for (let y = 0; y < src.h; y++) {
    for (let x = 0; x < src.w; x++) {
      const c = src.px[y * src.w + x];
      if (cA(c)) blendp(dst, x + dx, y + dy, c);
    }
  }
}
function boundsOf(b) {
  let x0 = b.w;
  let y0 = b.h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < b.h; y++) {
    for (let x = 0; x < b.w; x++) {
      if (cA(b.px[y * b.w + x])) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x0, y0, x1: x1 + 1, y1: y1 + 1 };
}
function cropBuf(b, x, y, w, h) {
  const o = newBuf(w, h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) o.px[j * w + i] = getp(b, x + i, y + j);
  return o;
}
function flipX(b) {
  const o = newBuf(b.w, b.h);
  for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) o.px[y * b.w + x] = b.px[y * b.w + (b.w - 1 - x)];
  return o;
}

/**
 * Coloured sel-out: every clear pixel touching the shape gets a darker, cooler copy of its neighbour —
 * milder on the top/left (light) side, darker on the bottom/right. `skip(c)` leaves some colours unoutlined.
 */
function autoOutline(b, { lit = 0.6, shade = 0.42, corners = false } = {}) {
  const src = b.px.slice();
  const at = (x, y) => (x < 0 || y < 0 || x >= b.w || y >= b.h ? 0 : src[y * b.w + x]);
  for (let y = 0; y < b.h; y++) {
    for (let x = 0; x < b.w; x++) {
      if (cA(src[y * b.w + x])) continue;
      const down = at(x, y + 1);
      const right = at(x + 1, y);
      const up = at(x, y - 1);
      const left = at(x - 1, y);
      let c = 0;
      let k = shade;
      if (cA(down) === 255) {
        c = down;
        k = lit;
      } else if (cA(right) === 255) {
        c = right;
        k = lit;
      } else if (cA(up) === 255) c = up;
      else if (cA(left) === 255) c = left;
      else if (corners) {
        const d = [at(x + 1, y + 1), at(x - 1, y + 1), at(x + 1, y - 1), at(x - 1, y - 1)].find((q) => cA(q) === 255);
        if (d) c = d;
      }
      if (c) b.px[y * b.w + x] = darkOf(c, k);
    }
  }
  return b;
}

/** Plain 1px outline in one colour (4-neighbour), on clear pixels only. */
function outlineWith(b, color) {
  const src = b.px.slice();
  const solid = (x, y) => x >= 0 && y >= 0 && x < b.w && y < b.h && cA(src[y * b.w + x]) === 255;
  for (let y = 0; y < b.h; y++) {
    for (let x = 0; x < b.w; x++) {
      if (cA(src[y * b.w + x])) continue;
      if (solid(x - 1, y) || solid(x + 1, y) || solid(x, y - 1) || solid(x, y + 1)) b.px[y * b.w + x] = color;
    }
  }
  return b;
}

/** Paints ASCII rows: each char is a palette key; '.' and unknown chars are clear. */
function stamp(b, x, y, rows, pal, flip = false) {
  rows.forEach((row, dy) => {
    for (let dx = 0; dx < row.length; dx++) {
      const ch = flip ? row[row.length - 1 - dx] : row[dx];
      const c = pal[ch];
      if (c) setp(b, x + dx, y + dy, c);
    }
  });
}

// ============================================================================
// Isometric raytracer — boxes, lathes (round things) and ellipsoids, lit from the top left
// ============================================================================
// Grid (u, v) in tiles, z in pixels. Screen (relative to the origin) = ((u - v) * 16, (u + v) * 8 - z).
// A screen pixel is a ray u - v = a, (u + v) * 8 - z = sy; with s = u + v the camera side is larger s.

const LIGHT = (() => {
  const l = [-0.5, 0.3, 0.81];
  const n = Math.hypot(...l);
  return l.map((v) => v / n);
})();
const Z_PER_TILE = 20;

function dot3(n) {
  return n[0] * LIGHT[0] + n[1] * LIGHT[1] + n[2] * LIGHT[2];
}
function norm3(n) {
  const l = Math.hypot(n[0], n[1], n[2]) || 1;
  return [n[0] / l, n[1] / l, n[2] / l];
}

function boxSpan(a, sy, u0, u1, v0, v1, z0, z1) {
  const hiU = 2 * u1 - a;
  const hiV = 2 * v1 + a;
  const hiZ = (z1 + sy) / 8;
  const lo = Math.max(2 * u0 - a, 2 * v0 + a, (z0 + sy) / 8);
  const hi = Math.min(hiU, hiV, hiZ);
  if (lo > hi) return null;
  const face = hi === hiZ ? 'top' : hi === hiV ? 'v' : 'u';
  return { lo, hi, face };
}

const FACE_N = { top: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] };

class IsoScene {
  constructor() {
    this.prims = [];
  }

  /** Axis-aligned box. `paint(hit)` → colour. */
  box(u0, u1, v0, v1, z0, z1, paint, extra = {}) {
    this.prims.push({
      kind: 'box',
      b: [u0, u1, v0, v1, z0, z1],
      paint,
      ...extra,
      hit(a, sy) {
        const sp = boxSpan(a, sy, u0, u1, v0, v1, z0, z1);
        return sp ? { s: sp.hi, face: sp.face, n: FACE_N[sp.face] } : null;
      },
    });
    return this;
  }

  _march(bb, inside, normal, topFlat) {
    const [u0, u1, v0, v1, z0, z1] = bb;
    return (a, sy) => {
      const sp = boxSpan(a, sy, u0, u1, v0, v1, z0, z1);
      if (!sp) return null;
      const at = (s) => [(s + a) / 2, (s - a) / 2, 8 * s - sy];
      const ds = 1 / 96;
      let prev = sp.hi + ds;
      for (let s = sp.hi; s >= sp.lo - 1e-9; s -= ds) {
        const [u, v, z] = at(s);
        if (inside(u, v, z)) {
          let lo = s;
          let hi = Math.min(prev, sp.hi);
          if (hi > lo) {
            for (let i = 0; i < 10; i++) {
              const m = (lo + hi) / 2;
              const q = at(m);
              if (inside(q[0], q[1], q[2])) lo = m;
              else hi = m;
            }
          }
          const p = at(lo);
          const top = topFlat && p[2] >= z1 - 0.02;
          return { s: lo, face: top ? 'top' : 'side', n: top ? [0, 0, 1] : normal(p[0], p[1], p[2]) };
        }
        prev = s;
      }
      return null;
    };
  }

  /** Round solid around a vertical axis: radius r(z) in tiles (constant number = cylinder). */
  lathe(cu, cv, z0, z1, r, paint, extra = {}) {
    const rf = typeof r === 'number' ? () => r : r;
    let rmax = 0;
    for (let z = z0; z <= z1; z += 0.25) rmax = Math.max(rmax, rf(z));
    const inside = (u, v, z) => z >= z0 && z <= z1 && (u - cu) ** 2 + (v - cv) ** 2 <= rf(z) ** 2;
    const normal = (u, v, z) => {
      const du = u - cu;
      const dv = v - cv;
      const d = Math.hypot(du, dv) || 1e-6;
      const slope = ((rf(Math.min(z1, z + 0.5)) - rf(Math.max(z0, z - 0.5))) / 1) * Z_PER_TILE;
      return norm3([du / d, dv / d, -slope]);
    };
    const bb = [cu - rmax, cu + rmax, cv - rmax, cv + rmax, z0, z1];
    this.prims.push({ kind: 'lathe', b: bb, paint, ...extra, hit: this._march(bb, inside, normal, true) });
    return this;
  }

  cyl(cu, cv, r, z0, z1, paint, extra) {
    return this.lathe(cu, cv, z0, z1, r, paint, extra);
  }

  /** Ellipsoid (rz in px); `extra.zMin` cuts it flat at that height (things resting on a surface). */
  ellipsoid(cu, cv, cz, ru, rv, rz, paint, extra = {}) {
    const zMin = extra.zMin ?? -Infinity;
    const inside = (u, v, z) => z >= zMin && ((u - cu) / ru) ** 2 + ((v - cv) / rv) ** 2 + ((z - cz) / rz) ** 2 <= 1;
    const normal = (u, v, z) => norm3([(u - cu) / ru ** 2, (v - cv) / rv ** 2, ((z - cz) * Z_PER_TILE) / rz ** 2]);
    const bb = [cu - ru, cu + ru, cv - rv, cv + rv, Math.max(cz - rz, zMin), cz + rz];
    this.prims.push({ kind: 'ellipsoid', b: bb, paint, ...extra, hit: this._march(bb, inside, normal, false) });
    return this;
  }

  /**
   * Renders into a w×h buffer; grid (0,0,0) lands at (ox, oy). Returns the buffer and per-pixel
   * prim index / face so post passes can add edge light.
   */
  render(w, h, ox, oy) {
    const buf = newBuf(w, h);
    const ids = new Int16Array(w * h).fill(-1);
    const faces = new Array(w * h);
    const hits = new Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const sx = x + 0.5 - ox;
        const sy = y + 0.5 - oy;
        const a = sx / 16;
        let best = null;
        let bi = -1;
        for (let i = 0; i < this.prims.length; i++) {
          const hit = this.prims[i].hit(a, sy);
          if (hit && (!best || hit.s > best.s + 1e-9)) {
            best = hit;
            bi = i;
          }
        }
        if (!best) continue;
        const u = (best.s + a) / 2;
        const v = (best.s - a) / 2;
        const z = 8 * best.s - sy;
        const d = dot3(best.n);
        const hit = { u, v, z, x, y, face: best.face, n: best.n, dot: d, idxf: clamp(2 + (d + 0.5) * 2.5, 0.6, 6) };
        const c = this.prims[bi].paint(hit);
        if (!c) continue;
        buf.px[y * w + x] = c;
        ids[y * w + x] = bi;
        faces[y * w + x] = best.face;
        hits[y * w + x] = hit;
      }
    }
    return { buf, ids, faces, hits };
  }
}

/** Ramp index for a hit: flat faces get fixed steps (top 5, lit side 4, shade side 2), curves are banded. */
function faceIndex(hit) {
  if (hit.face === 'top') return 5;
  if (hit.face === 'v') return 4;
  if (hit.face === 'u') return 2;
  return P.band(clamp(hit.idxf / 6, 0, 1), 7, hit.x, hit.y, 1 / 3);
}

/** Standard material: a 7-step ramp plus an optional texture returning a step offset. */
function mat(ramp, tex, lift = 0) {
  return (hit) => {
    let k = faceIndex(hit) + lift;
    if (tex) k += tex(hit, k) | 0;
    return ramp[clamp(k, 0, ramp.length - 1)];
  };
}

/** Top-face pixels sitting right above a side face of the same prim get one step of rim light. */
function rimTopEdges(r, ramps) {
  const { buf, ids, faces } = r;
  const out = buf.px.slice();
  for (let y = 0; y < buf.h - 1; y++) {
    for (let x = 0; x < buf.w; x++) {
      const i = y * buf.w + x;
      if (faces[i] !== 'top' || ids[i] < 0) continue;
      const j = i + buf.w;
      if (ids[j] === ids[i] && faces[j] !== 'top' && faces[j]) {
        const rp = ramps.find((rr) => rr.includes(buf.px[i]));
        if (rp) out[i] = rp[Math.min(rp.length - 1, rp.indexOf(buf.px[i]) + 1)];
      }
    }
  }
  buf.px.set(out);
}

// ============================================================================
// Guild palette — soft, warm pastels, readable on the app's dark #08080B
// ============================================================================

const PAL = {
  stone: ramp7(32, 0.3, 0.22, 0.86, 40),
  wallStone: ramp7(18, 0.32, 0.24, 0.88, 40),
  plaster: ramp7(30, 0.38, 0.3, 0.9, 30),
  wood: ramp7(24, 0.46, 0.17, 0.72, 40),
  darkWood: ramp7(16, 0.38, 0.12, 0.58, 40),
  floorWood: ramp7(28, 0.44, 0.2, 0.74, 40),
  iron: ramp7(232, 0.14, 0.1, 0.72, 30),
  gold: ramp7(44, 0.7, 0.24, 0.86, 40),
  marble: ramp7(260, 0.16, 0.3, 0.92, 50),
  linen: ramp7(40, 0.3, 0.4, 0.95, 30),
  red: ramp7(352, 0.5, 0.22, 0.8, 40),
  teal: ramp7(176, 0.32, 0.18, 0.76, 40),
  blue: ramp7(214, 0.38, 0.2, 0.8, 40),
  green: ramp7(120, 0.3, 0.18, 0.74, 40),
  parchment: ramp7(44, 0.55, 0.4, 0.93, 30),
  cork: ramp7(28, 0.42, 0.24, 0.74, 30),
  soot: ramp7(250, 0.12, 0.08, 0.5, 30),
  glass: ramp7(205, 0.45, 0.3, 0.92, 40),
  fire: [hex('#7c2a2a'), hex('#c24a2c'), hex('#ee7a35'), hex('#f8ae4a'), hex('#ffd77a'), hex('#fff1c4'), hex('#fffbea')],
};

/** Crest cloth is painted in these exact neutral greys; the app tints them (see tintCrestPixels in guild.ts). */
export const CREST_NEUTRAL = [56, 88, 122, 153, 186, 216];
const CREST = CREST_NEUTRAL.map((g) => grey(g));


// ============================================================================
// Floors (32×16 diamonds that tessellate exactly: rows 2, 6, … 30, 30, … 2 px wide)
// ============================================================================

const TILE_W = 32;
const TILE_H = 16;

function inDiamond(x, y) {
  return Math.abs(x + 0.5 - 16) / 16 + Math.abs(y + 0.5 - 8) / 8 <= 1;
}
/** Tile-local grid coords (0..1) of a pixel centre. */
function tileUV(x, y) {
  const a = (x + 0.5 - 16) / 16;
  const b = (y + 0.5) / 8;
  return [(a + b) / 2, (b - a) / 2];
}

/** Rasterises a polyline given in tile-local (u, v) into a pixel-perfect 1px mask. */
function uvLineMask(points) {
  const m = new Uint8Array(TILE_W * TILE_H);
  for (let i = 0; i + 1 < points.length; i++) {
    const [u0, v0] = points[i];
    const [u1, v1] = points[i + 1];
    const steps = 64;
    for (let k = 0; k <= steps; k++) {
      const u = u0 + ((u1 - u0) * k) / steps;
      const v = v0 + ((v1 - v0) * k) / steps;
      const x = Math.floor(16 + (u - v) * 16);
      const y = Math.floor((u + v) * 8);
      if (x >= 0 && y >= 0 && x < TILE_W && y < TILE_H) m[y * TILE_W + x] = 1;
    }
  }
  return P.pixelPerfect(m, TILE_W, TILE_H);
}

/**
 * Warm pastel stone slab. `splitU` / `splitV` cut it into smaller stones (grout lines along the grid);
 * each stone gets a lit bevel on its NW/SW edges and a shaded one on its SE/NE edges.
 */
function drawStoneFloor({ seed, splitU = [], splitV = [], tones = [], crack = null }) {
  const b = newBuf(TILE_W, TILE_H);
  const R = PAL.stone;
  const cuts = (t, list) => [0, ...list, 1].findIndex((c, i, arr) => t >= c && t < arr[i + 1]);
  const crackMask = crack ? uvLineMask(crack) : null;
  for (let y = 0; y < TILE_H; y++) {
    for (let x = 0; x < TILE_W; x++) {
      if (!inDiamond(x, y)) continue;
      const [u, v] = tileUV(x, y);
      const uAbove = u - 1 / 16;
      const vAbove = v - 1 / 16;
      // Grout: the tile's own NW + NE edges (its SE/SW edges are the next tiles' grout) and inner cuts.
      if (!inDiamond(x, y - 1) || cuts(u, splitU) !== cuts(uAbove, splitU) || cuts(v, splitV) !== cuts(vAbove, splitV)) {
        b.px[y * TILE_W + x] = R[3];
        continue;
      }
      const iu = cuts(u, splitU);
      const iv = cuts(v, splitV);
      const us = [0, ...splitU, 1];
      const vs = [0, ...splitV, 1];
      const eu0 = (u - us[iu]) * 16;
      const eu1 = (us[iu + 1] - u) * 16;
      const ev0 = (v - vs[iv]) * 16;
      const ev1 = (vs[iv + 1] - v) * 16;
      let k = 5 + (tones[iu * vs.length + iv] ?? 0);
            if (eu0 < 1.6) k += 1;
      else if (ev1 < 1.05) k += 1;
      else if (eu1 < 1.05 || ev0 < 1.6) k -= 1;
      if (crackMask && crackMask[y * TILE_W + x]) k = 3;
      b.px[y * TILE_W + x] = R[clamp(k, 0, 6)];
    }
  }
  return b;
}

/** Tavern planks running along grid x; joints staggered so planks cross tile boundaries. */
function drawWoodFloor({ seed, tones }) {
  const b = newBuf(TILE_W, TILE_H);
  const R = PAL.floorWood;
  const plank = (v) => Math.floor(clamp(v, 0, 0.9999) * 4);
  for (let y = 0; y < TILE_H; y++) {
    for (let x = 0; x < TILE_W; x++) {
      if (!inDiamond(x, y)) continue;
      const [u, v] = tileUV(x, y);
      const p = plank(v);
      const seamAbove = !inDiamond(x, y - 1) ? x >= 16 : plank(v - 1 / 16) !== p;
      if (seamAbove) {
        b.px[y * TILE_W + x] = R[3];
        continue;
      }
      // Butt joints: planks 0/2 end at the tile's NW edge, planks 1/3 halfway along.
      const nwEdge = !inDiamond(x, y - 1) && x < 16;
      const joint = p % 2 === 0 ? nwEdge : Math.floor(u * 2) !== Math.floor((u - 1 / 16) * 2);
      if (joint) {
        b.px[y * TILE_W + x] = R[3];
        continue;
      }
      const half = p % 2 === 0 ? 0 : u < 0.5 ? 0 : 1;
      let k = 5 + (tones[(p * 2 + half) % tones.length] ?? 0);
      // Grain: thin streaks along the plank, one step darker, sparse.
      const g = P.noise(u * 3 + seed, v * 34 + p * 5, seed);
      if (g > 0.78) k -= 1;
      // Lit leading edge just under each seam.
      if (plank(v - 2 / 16) !== p && inDiamond(x, y - 2)) k += 1;
      b.px[y * TILE_W + x] = R[clamp(k, 0, 6)];
    }
  }
  return b;
}

// ============================================================================
// Sprite specs → atlas entries
// ============================================================================

const RW = 224;
const RH = 240;
const ORIGIN = [112, 150];

function project(u, v, z = 0) {
  return [(u - v) * 16, (u + v) * 8 - z];
}

/** Screen position (render canvas) of a grid point. */
function rpt(u, v, z = 0) {
  const [x, y] = project(u, v, z);
  return [ORIGIN[0] + x, ORIGIN[1] + y];
}

function renderScene(scene) {
  return scene.render(RW, RH, ORIGIN[0], ORIGIN[1]);
}

/** A floor tile drawn on the render canvas (tile (0,0) bitmap top-left at ORIGIN - (16, 0)). */
function floorOnCanvas(tile) {
  const c = newBuf(RW, RH);
  over(c, tile, ORIGIN[0] - 16, ORIGIN[1]);
  return c;
}

// ============================================================================
// Walls, door, windows, corner pillar
// ============================================================================

const WALL_H = 52;
const WALL_SHORT_H = 15;
const WALL_T = 0.18;
const WAINSCOT = 13;

/**
 * Face texture of a wall (both the N and W wall): `t` runs along the wall (0..1 per tile), z up.
 * `leftT` is t of the pixel to the left, `base` the face's ramp step.
 */
function wallFaceColor(t, leftT, z, base, H, x, y, extra) {
  if (extra) {
    const c = extra(t, leftT, z, base);
    if (c) return c;
  }
  if (z < 2) return PAL.wood[clamp(base - 2, 0, 6)];
  if (z < WAINSCOT) {
    const board = Math.floor(t * 4);
    if (Math.floor(leftT * 4) !== board) return PAL.wood[clamp(base - 2, 0, 6)];
    return PAL.wood[clamp(base - (board % 2 ? 1 : 0), 0, 6)];
  }
  if (z < WAINSCOT + 2) return PAL.wood[clamp(base + (z >= WAINSCOT + 1 ? 1 : -1), 0, 6)];
  if (z >= H - 6 && z < H - 4) return PAL.plaster[clamp(base - 1, 0, 6)];
  // Plaster over dressed stone: courses 8px high, blocks half a tile long, staggered.
  const zz = z - (WAINSCOT + 2);
  const course = Math.floor(zz / 8);
  const zin = zz - course * 8;
  if (zin < 1) return PAL.wallStone[clamp(base - 1, 0, 6)];
  const off = course % 2 ? 0.25 : 0;
  const block = Math.floor(t * 2 + off * 2);
  if (Math.floor(leftT * 2 + off * 2) !== block) return PAL.wallStone[clamp(base - 1, 0, 6)];
  let k = base;
  if (zin >= 7) k += 1;
  const h = P.hash(block + 7, course * 3 + 1, 5);
  if (h < 0.22) k -= 1;
  return PAL.wallStone[clamp(k, 0, 6)];
}

/** Arch test in face coords: px along the face (0..16) and z. */
function inArch(px, z, cx, w, zBottom, zSpring) {
  const r = w / 2;
  if (px < cx - r || px > cx + r || z < zBottom) return false;
  if (z <= zSpring) return true;
  return (px - cx) ** 2 + (z - zSpring) ** 2 <= r * r;
}

function doorTexture(t, leftT, z, base) {
  const px = t * 16;
  const lpx = leftT * 16;
  if (inArch(px, z, 8, 11, 0, 24)) {
    const insideLeft = inArch(lpx, z, 8, 11, 0, 24);
    const insideAbove = inArch(px, z + 1, 8, 11, 0, 24);
    if (!insideLeft || !insideAbove) return PAL.darkWood[clamp(base - 3, 0, 6)];
    // Iron bands and ring handle.
    if ((z >= 6 && z < 7.5) || (z >= 19 && z < 20.5)) return PAL.iron[clamp(base - 1, 0, 6)];
    if (Math.abs(px - 11.2) < 0.8 && Math.abs(z - 12) < 1.1) return PAL.gold[clamp(base, 0, 6)];
    const board = Math.floor((px - 2.5) / 2.75);
    if (Math.floor((lpx - 2.5) / 2.75) !== board) return PAL.darkWood[clamp(base - 2, 0, 6)];
    return PAL.darkWood[clamp(base - (board % 2), 0, 6)];
  }
  if (inArch(px, z, 8, 14, 0, 24)) return PAL.marble[clamp(base + (z > 24 ? 1 : 0), 0, 6)];
  return 0;
}

function windowTexture(t, leftT, z, base) {
  const px = t * 16;
  const lpx = leftT * 16;
  const W = 7;
  if (inArch(px, z, 8, W, 22, 36)) {
    const insideLeft = inArch(lpx, z, 8, W, 22, 36);
    const insideAbove = inArch(px, z + 1, 8, W, 22, 36);
    if (!insideLeft || !insideAbove) return PAL.blue[1];
    if (Math.abs(px - 8) < 0.5 || (z >= 31 && z < 32)) return PAL.wood[clamp(base - 1, 0, 6)];
    // Daylight streaks across the panes.
    const d = px * 0.5 + z * 0.5;
    return PAL.glass[d % 6 < 1.5 ? 6 : 5];
  }
  if (inArch(px, z, 8, W + 3, 21, 36)) return PAL.marble[clamp(base + 1, 0, 6)];
  return 0;
}

/**
 * One wall segment on the north (side 'n') or west (side 'w') edge of tile (0,0), with a protruding cap.
 * `extra(t, leftT, z, base)` overrides the face texture (door, window).
 */
function wallScene(side, H, extra = null) {
  const s = new IsoScene();
  const face = side === 'n' ? 'v' : 'u';
  const baseOf = (f) => (f === 'top' ? 6 : f === face ? (side === 'n' ? 5 : 4) : side === 'n' ? 3 : 4);
  const paint = (hit) => {
    const base = baseOf(hit.face);
    if (hit.face === 'top') return PAL.plaster[6];
    // t along the wall; left neighbour: N wall t-1/16, W wall t+1/16 (screen-left = +v).
    const along = hit.face === face ? (side === 'n' ? hit.u : hit.v) : side === 'n' ? hit.v + 1 : hit.u + 1;
    const leftT = side === 'n' ? along - 1 / 16 : along + 1 / 16;
    return wallFaceColor(along, leftT, hit.z, base, H, hit.x, hit.y, hit.face === face ? extra : null);
  };
  const capPaint = (hit) => {
    if (hit.face === 'top') return PAL.plaster[6];
    return PAL.plaster[hit.face === face ? 5 : 4];
  };
  const CAP = 3;
  if (side === 'n') {
    s.box(0, 1, -WALL_T, 0, 0, H - CAP, paint);
    s.box(0, 1, -WALL_T - 0.04, 0.08, H - CAP, H, capPaint);
  } else {
    s.box(-WALL_T, 0, 0, 1, 0, H - CAP, paint);
    s.box(-WALL_T - 0.04, 0.08, 0, 1, H - CAP, H, capPaint);
  }
  return renderScene(s).buf;
}

/** Stone pillar hiding the joint where the N and W walls meet (north corner of tile (0,0)). */
function cornerScene(H) {
  const s = new IsoScene();
  const m = mat(PAL.plaster, (hit) => (hit.face !== 'top' && (Math.floor(hit.z) % 10 === 0 || hit.z < 2) ? -1 : 0));
  s.box(-WALL_T - 0.1, 0.1, -WALL_T - 0.1, 0.1, 0, H + 2, m);
  s.box(-WALL_T - 0.14, 0.14, -WALL_T - 0.14, 0.14, H + 2, H + 5, mat(PAL.plaster, null, 1));
  return autoOutline(renderScene(s).buf);
}

/** The visible side of the floor slab along the room's +x (side 'x') or +y (side 'y') edge. */
function floorEdgeScene(side) {
  const s = new IsoScene();
  const R = PAL.wallStone;
  const face = side === 'x' ? 'u' : 'v';
  s.box(0, 1, 0, 1, -7, 0, (hit) => {
    if (hit.face !== face) return 0;
    const t = side === 'x' ? hit.v : hit.u;
    const base = face === 'u' ? 2 : 4;
    if (hit.z > -1) return R[base + 1];
    if (Math.abs(hit.z + 4) < 0.5) return R[base - 1];
    const blk = Math.floor(t * 2 + (hit.z < -4 ? 0.5 : 0));
    const lt = side === 'x' ? t + 1 / 16 : t - 1 / 16;
    if (Math.floor(lt * 2 + (hit.z < -4 ? 0.5 : 0)) !== blk) return R[base - 1];
    return R[base];
  });
  return renderScene(s).buf;
}

// ============================================================================
// Atlas assembly
// ============================================================================

/** Renders every frame of a spec, crops them to one shared rect and computes the anchor. */
function buildEntry(sp) {
  const [fw, fh] = sp.footprint ?? [1, 1];
  const count = sp.frames ?? 1;
  const canvases = Array.from({ length: count }, (_, f) => sp.draw(f));
  let rect = sp.fixedRect;
  if (!rect) {
    let x0 = RW;
    let y0 = RH;
    let x1 = 0;
    let y1 = 0;
    for (const c of canvases) {
      const bb = boundsOf(c);
      if (!bb) continue;
      x0 = Math.min(x0, bb.x0);
      y0 = Math.min(y0, bb.y0);
      x1 = Math.max(x1, bb.x1);
      y1 = Math.max(y1, bb.y1);
    }
    if (x1 <= x0) throw new Error(`guild atlas ${sp.key}: empty sprite`);
    // The anchor always lies inside the rect (wall-mounted things get clear rows down to their tile).
    const [px, py] = sp.anchorAt ? rpt(sp.anchorAt[0], sp.anchorAt[1], 0) : rpt(fw / 2, fh / 2, 0);
    x0 = Math.min(x0, px);
    y0 = Math.min(y0, py);
    x1 = Math.max(x1, px + 1);
    y1 = Math.max(y1, py + 1);
    rect = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  for (const c of canvases) {
    const bb = boundsOf(c);
    if (bb && (bb.x0 <= 0 || bb.y0 <= 0 || bb.x1 >= RW || bb.y1 >= RH)) {
      throw new Error(`guild atlas ${sp.key}: sprite touches the render canvas edge`);
    }
  }
  const crops = canvases.map((c) => cropBuf(c, rect.x, rect.y, rect.w, rect.h));
  const [ax, ay] = sp.anchorAt ? rpt(sp.anchorAt[0], sp.anchorAt[1], 0) : rpt(fw / 2, fh / 2, 0);
  const entry = {
    key: sp.key,
    crops,
    w: rect.w,
    h: rect.h,
    anchor: { x: ax - rect.x, y: ay - rect.y },
    footprint: { w: fw, h: fh },
    zOffset: sp.zOffset ?? 0,
  };
  if (count > 1) {
    entry.frames = count;
    entry.fps = sp.fps;
  }
  if (sp.mount) entry.mount = sp.mount;
  if (sp.tint) entry.tint = 'crest';
  if (sp.tileable) entry.tileable = true;
  if (sp.decal) entry.decal = true;
  if (sp.slots) entry.slots = sp.slots;
  if (sp.occupantBehind) entry.occupantBehind = true;
  if (sp.pins) entry.pins = sp.pins.map(([x, y]) => ({ x: x - rect.x, y: y - rect.y }));
  return entry;
}

/** Shelf-packs entries (tallest first) into one sheet; animated entries keep their frames side by side. */
function packAtlas(entries, sheetW, gap = 1) {
  const order = [...entries].sort((a, b) => b.h - a.h || a.key.localeCompare(b.key));
  let x = 0;
  let y = 0;
  let rowH = 0;
  const placed = new Map();
  for (const e of order) {
    const fullW = e.w * (e.frames ?? 1);
    if (fullW > sheetW) throw new Error(`guild atlas ${e.key} wider than the sheet`);
    if (x + fullW > sheetW) {
      x = 0;
      y += rowH + gap;
      rowH = 0;
    }
    placed.set(e.key, { x, y });
    x += fullW + gap;
    rowH = Math.max(rowH, e.h);
  }
  const H = y + rowH;
  const sheet = newBuf(sheetW, H);
  const json = {};
  for (const e of entries) {
    const at = placed.get(e.key);
    e.crops.forEach((c, f) => over(sheet, c, at.x + f * e.w, at.y));
    const { crops, key, ...rest } = e;
    json[key] = { x: at.x, y: at.y, ...rest };
  }
  return { sheet, json, size: { w: sheetW, h: H } };
}

// ============================================================================
// Light effects: flames and glows (looping, `f` of `n` frames)
// ============================================================================

/**
 * Small flame: a teardrop whose value (hot core → cool rim) is banded into the fire ramp.
 * The tip sways and the height breathes over the loop.
 */
function flame(c, cx, baseY, H, W, f, n, phase = 0) {
  const t = (f / n) * Math.PI * 2 + phase;
  const h = H + Math.round(Math.sin(t) * 1);
  for (let y = Math.floor(baseY - h - 1); y <= baseY; y++) {
    const hh = (baseY - y + 0.5) / h;
    if (hh < 0 || hh > 1) continue;
    const prof = hh < 0.28 ? 0.7 + (hh / 0.28) * 0.3 : Math.pow(1 - (hh - 0.28) / 0.72, 0.9);
    const hw = (W / 2) * prof;
    const sway = Math.sin(t + hh * 2.2) * 1.1 * hh * hh;
    for (let x = Math.floor(cx - W); x <= Math.ceil(cx + W); x++) {
      const dx = Math.abs(x + 0.5 - (cx + sway));
      if (dx > hw) continue;
      const val = (1 - dx / Math.max(hw, 0.6)) * (1 - hh * 0.75);
      const k = 1 + P.band(clamp(val, 0, 1), 5, x, y + f, 0.3);
      setp(c, x, y, PAL.fire[clamp(k, 1, 6)]);
    }
  }
}

/** Soft see-through glow (2 alpha bands, dithered edge), radius breathing with the frame. */
function glow(c, cx, cy, rx, ry, color, alpha, f = 0, n = 1, onlyClear = true) {
  const k = 1 + 0.12 * Math.sin((f / n) * Math.PI * 2);
  const RX = rx * k;
  const RY = ry * k;
  for (let y = Math.floor(cy - RY - 1); y <= cy + RY + 1; y++) {
    for (let x = Math.floor(cx - RX - 1); x <= cx + RX + 1; x++) {
      const d = Math.hypot((x + 0.5 - cx) / RX, (y + 0.5 - cy) / RY);
      if (d > 1) continue;
      if (onlyClear && cA(getp(c, x, y))) continue;
      const band = P.band(clamp(1 - d, 0, 1), 3, x, y, 0.4);
      if (band === 0) continue;
      blendp(c, x, y, withAlpha(color, Math.round(alpha * (band === 2 ? 1 : 0.55))));
    }
  }
}

function lineSS(c, x0, y0, x1, y1, color) {
  x0 = Math.round(x0);
  y0 = Math.round(y0);
  x1 = Math.round(x1);
  y1 = Math.round(y1);
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;
  for (;;) {
    setp(c, x0, y0, color);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 > -dy) {
      err -= dy;
      x0 += sx;
    }
    if (e2 < dx) {
      err += dx;
      y0 += sy;
    }
  }
}

/** Renders a scene, outlines it and returns the canvas (plus optional pre/post painters). */
function solid(scene, { outline = true, rim = null, pre = null, post = null } = {}) {
  const r = renderScene(scene);
  if (rim) rimTopEdges(r, rim);
  let obj = r.buf;
  if (outline) obj = autoOutline(obj);
  const c = newBuf(RW, RH);
  if (pre) pre(c);
  over(c, obj);
  if (post) post(c, r);
  return c;
}

// ============================================================================
// Furniture
// ============================================================================

const W_ = (tex, lift) => mat(PAL.wood, tex, lift);
const DW = (tex, lift) => mat(PAL.darkWood, tex, lift);
const IRON = (tex, lift) => mat(PAL.iron, tex, lift);

/** Plank seams across a face, every `step` px of height. */
const planksZ = (step, phase = 0) => (hit) => (hit.face !== 'top' && Math.floor(hit.z + phase) % step === 0 ? -1 : 0);

function questBoardScene() {
  const s = new IsoScene();
  s.box(0.12, 0.22, 0.48, 0.58, 0, 31, DW());
  s.box(0.78, 0.88, 0.48, 0.58, 0, 31, DW());
  // Board: planks facing the lit side (+y), dark frame around the edge.
  s.box(0.1, 0.9, 0.52, 0.6, 8, 29, (hit) => {
    if (hit.face !== 'v') return PAL.wood[faceIndex(hit) - 1];
    const ex = Math.min(hit.u - 0.1, 0.9 - hit.u) * 16;
    const ez = Math.min(hit.z - 8, 29 - hit.z);
    if (ex < 1 || ez < 1) return PAL.darkWood[3];
    if (ex < 2 || ez < 2) return PAL.cork[3];
    return PAL.cork[4];
  });
  s.box(0.02, 0.98, 0.42, 0.68, 29, 32, DW(null, 1));
  const pins = [];
  for (const z of [26, 18]) for (const u of [0.28, 0.5, 0.72]) pins.push(rpt(u, 0.6, z).map(Math.round));
  const c = solid(s);
  return { c, pins };
}

function questScroll(urgent) {
  // A slanted parchment decal (follows the board face: 2 px right → 1 px down). Anchor = pin.
  const c = newBuf(RW, RH);
  const [px, py] = rpt(0, 0, 0);
  const R = PAL.parchment;
  for (let i = 0; i < 5; i++) {
    for (let j = 0; j < 7; j++) {
      const x = px - 2 + i;
      const y = py + j + Math.floor((i + 1) / 2) - 1;
      let col = R[j === 0 || i === 0 ? 6 : 5];
      if (i === 4 || j === 6) col = R[3];
      if ((j === 2 || j === 4) && i >= 1 && i <= 3) col = R[3];
      setp(c, x, y, col);
    }
  }
  setp(c, px, py, urgent ? PAL.red[3] : PAL.red[2]);
  if (urgent) {
    setp(c, px - 1, py + 5, PAL.red[4]);
    setp(c, px, py + 6, PAL.red[3]);
  }
  return c;
}

function warTableScene() {
  const s = new IsoScene();
  const legs = [
    [0.18, 0.3, 0.24, 0.36],
    [1.7, 1.82, 0.24, 0.36],
    [0.18, 0.3, 1.64, 1.76],
    [1.7, 1.82, 1.64, 1.76],
  ];
  for (const [u0, u1, v0, v1] of legs) s.box(u0, u1, v0, v1, 0, 11, DW());
  s.box(0.24, 1.76, 0.3, 1.7, 3, 4.5, DW());
  s.box(0.1, 1.9, 0.16, 1.84, 11, 14, (hit) => {
    if (hit.face !== 'top') return PAL.darkWood[faceIndex(hit)];
    const inMap = hit.u > 0.34 && hit.u < 1.66 && hit.v > 0.4 && hit.v < 1.6;
    if (inMap) {
      const edge = hit.u < 0.4 || hit.u > 1.6 || hit.v < 0.46 || hit.v > 1.54;
      return PAL.parchment[edge ? 4 : 5];
    }
    return PAL.darkWood[(Math.floor((hit.u - hit.v) * 8) & 3) === 0 ? 4 : 5];
  });
  // Figurines (red, blue, gold).
  const fig = (u, v, ramp) => {
    s.cyl(u, v, 0.05, 14, 17, mat(ramp));
    s.ellipsoid(u, v, 18, 0.05, 0.05, 1.6, mat(ramp, null, 1));
  };
  fig(0.72, 0.8, PAL.red);
  fig(1.3, 1.22, PAL.blue);
  fig(1.12, 0.62, PAL.gold);
  const post = (c) => {
    // River, mountains, route and a red X, drawn on the map in screen space.
    const P0 = (u, v) => rpt(u, v, 14).map(Math.round);
    const river = [P0(0.42, 1.2), P0(0.7, 1.12), P0(0.86, 1.3), P0(1.2, 1.42), P0(1.5, 1.5)];
    for (let i = 0; i + 1 < river.length; i++) lineSS(c, ...river[i], ...river[i + 1], PAL.blue[3]);
    for (const [u, v] of [[0.9, 0.6], [1.0, 0.72]]) {
      const [x, y] = P0(u, v);
      setp(c, x, y - 1, PAL.parchment[2]);
      setp(c, x - 1, y, PAL.parchment[2]);
      setp(c, x + 1, y, PAL.parchment[2]);
    }
    const route = [P0(0.55, 0.62), P0(0.95, 1.0), P0(1.42, 0.96)];
    for (let i = 0; i + 1 < route.length; i++) {
      const [x0, y0] = route[i];
      const [x1, y1] = route[i + 1];
      const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
      for (let k = 0; k <= n; k += 2) setp(c, Math.round(x0 + ((x1 - x0) * k) / n), Math.round(y0 + ((y1 - y0) * k) / n), PAL.red[3]);
    }
    const [xx, xy] = P0(1.45, 0.95);
    for (const [dx, dy] of [[-1, -1], [1, -1], [0, 0], [-1, 1], [1, 1]]) setp(c, xx + dx, xy + dy, PAL.red[2]);
  };
  return solid(s, { post, rim: [PAL.darkWood] });
}

function bedScene() {
  const s = new IsoScene();
  s.box(0.08, 1.92, 0.12, 0.88, 0, 4, DW((hit) => (hit.face !== 'top' && hit.z < 1.5 ? -1 : 0)));
  s.box(0.16, 1.86, 0.18, 0.82, 4, 6, mat(PAL.linen, (hit) => (hit.face === 'top' ? 0 : -1)));
  s.box(0.86, 1.88, 0.15, 0.85, 5, 7, mat(PAL.blue, (hit) => (hit.face === 'top' && Math.abs(hit.u - 1.02) < 0.04 ? 1 : 0)));
  s.ellipsoid(0.36, 0.5, 6, 0.15, 0.25, 2.2, mat(PAL.linen, null, 1), { zMin: 6 });
  s.box(0.02, 0.14, 0.08, 0.92, 0, 16, DW((hit) => (hit.face === 'u' && hit.z > 12 ? 1 : 0)));
  s.box(1.86, 1.96, 0.08, 0.92, 0, 9, DW());
  return solid(s, { rim: [PAL.darkWood, PAL.linen] });
}

function cotScene() {
  const s = new IsoScene();
  for (const [u, v] of [[0.14, 0.2], [1.8, 0.2], [0.14, 0.74], [1.8, 0.74]]) s.box(u, u + 0.06, v, v + 0.06, 0, 4, W_());
  s.box(0.1, 1.9, 0.16, 0.24, 3.5, 5, W_());
  s.box(0.1, 1.9, 0.76, 0.84, 3.5, 5, W_());
  s.box(0.12, 1.88, 0.2, 0.8, 4.5, 6, mat(PAL.linen, (hit) => (hit.face === 'top' && Math.abs(hit.u - 1.0) < 0.03 ? -1 : 0)));
  s.ellipsoid(0.34, 0.5, 6, 0.13, 0.22, 1.6, mat(PAL.linen, null, 1), { zMin: 6 });
  // Folded towel with a red cross at the foot.
  s.box(1.5, 1.8, 0.3, 0.7, 6, 7.5, (hit) => {
    if (hit.face !== 'top') return PAL.linen[faceIndex(hit)];
    const cu = Math.abs(hit.u - 1.65);
    const cv = Math.abs(hit.v - 0.5);
    return (cu < 0.035 && cv < 0.14) || (cv < 0.06 && cu < 0.09) ? PAL.red[4] : PAL.linen[6];
  });
  return solid(s, { rim: [PAL.wood, PAL.linen] });
}

function hearthScene(f, n) {
  const s = new IsoScene();
  const brick = (hit) => {
    const face = hit.face;
    if (face === 'top') return 0;
    const along = face === 'v' ? hit.u : hit.v;
    const course = Math.floor(hit.z / 4);
    const b = Math.floor(along * 5 + (course % 2) * 0.5);
    const left = face === 'v' ? along - 1 / 16 : along + 1 / 16;
    if (hit.z % 4 < 1 || Math.floor(left * 5 + (course % 2) * 0.5) !== b) return -1;
    return P.hash(b, course, 3) < 0.25 ? -1 : 0;
  };
  const MOUTH = (hit) => hit.face === 'v' && hit.z >= 3 && inArch(hit.u * 16, hit.z, 8, 7, 3, 9);
  s.box(0.08, 0.92, 0.1, 0.9, 0, 18, (hit) => {
    if (MOUTH(hit)) {
      // Coals at the bottom, dark fire chamber above, flickering.
      const zz = hit.z - 3;
      if (zz < 3) {
        const h = P.hash(Math.floor(hit.u * 16), Math.floor(zz), f + 1);
        return PAL.fire[clamp(Math.floor(2 + h * 3 + (zz < 1.5 ? 1 : 0)), 1, 6)];
      }
      const rim = !inArch(hit.u * 16 - 1, hit.z, 8, 7, 3, 9) || !inArch(hit.u * 16, hit.z + 1, 8, 7, 3, 9);
      return rim ? PAL.soot[1] : PAL.fire[zz < 4 + (f % 2) ? 1 : 0];
    }
    const k = faceIndex(hit) + brick(hit);
    // Soot above the mouth.
    if (hit.face === 'v' && hit.z > 9 && hit.z < 15 && Math.abs(hit.u - 0.5) < 0.18) return PAL.soot[clamp(k, 0, 6)];
    return PAL.wallStone[clamp(k - 1, 0, 6)];
  });
  s.box(0.04, 0.96, 0.06, 0.94, 18, 21, mat(PAL.wallStone, null, 0));
  s.box(0.22, 0.78, 0.24, 0.76, 21, 30, mat(PAL.wallStone, brick, -1));
  s.box(0.3, 0.7, 0.32, 0.68, 30, 42, mat(PAL.wallStone, brick, -1));
  s.box(0.27, 0.73, 0.29, 0.71, 42, 44, mat(PAL.wallStone, null, 0));
  const fx = rpt(0.5, 1.15, 0);
  return solid(s, {
    rim: [PAL.wallStone],
    pre: (c) => glow(c, fx[0], fx[1], 13, 6, hex('#ffb25e'), 70, f, n, false),
    post: (c) => {
      const [x, y] = rpt(0.5, 0.92, 7);
      glow(c, x, y, 5, 4, hex('#ffcf7a'), 60, f, n, true);
    },
  });
}

function anvilScene() {
  const s = new IsoScene();
  s.cyl(0.5, 0.5, 0.21, 0, 8, W_((hit) => (hit.face === 'top' ? (Math.round(Math.hypot(hit.u - 0.5, hit.v - 0.5) * 30) % 3 === 0 ? -1 : 0) : 0)));
  s.box(0.4, 0.6, 0.43, 0.57, 8, 11, IRON());
  s.box(0.24, 0.74, 0.37, 0.63, 11, 15, IRON(null, 1));
  s.box(0.74, 0.86, 0.43, 0.57, 12, 15, IRON(null, 1));
  s.box(0.86, 0.93, 0.46, 0.54, 13.5, 15, IRON(null, 1));
  // A hammer resting against the stump.
  s.box(0.2, 0.26, 0.74, 0.8, 0, 9, W_());
  s.box(0.16, 0.3, 0.7, 0.84, 9, 12, IRON());
  return solid(s, { rim: [PAL.iron] });
}

function altarScene(f, n) {
  const s = new IsoScene();
  s.box(0.12, 0.88, 0.24, 0.76, 0, 3, mat(PAL.marble, null, -1));
  s.box(0.2, 0.8, 0.3, 0.7, 3, 12, (hit) => {
    // Runner: red cloth with gold trim hanging over the front.
    if (hit.face === 'v' && Math.abs(hit.u - 0.5) < 0.13) {
      if (Math.abs(hit.u - 0.5) > 0.1 || hit.z < 5) return PAL.gold[4];
      return PAL.red[4];
    }
    return PAL.marble[faceIndex(hit)];
  });
  s.box(0.15, 0.85, 0.25, 0.75, 12, 14, (hit) => {
    if (hit.face === 'top' && Math.abs(hit.u - 0.5) < 0.13) return PAL.red[5];
    return PAL.marble[clamp(faceIndex(hit) + 1, 0, 6)];
  });
  // Stele with a gold sun disc.
  s.box(0.41, 0.59, 0.3, 0.38, 14, 31, (hit) => {
    if (hit.face === 'v') {
      const d = Math.hypot((hit.u - 0.5) * 16, hit.z - 26);
      if (d < 2.8) return PAL.gold[d < 1.3 ? 6 : 5];
      if (d < 3.4) return PAL.gold[3];
    }
    return PAL.marble[faceIndex(hit)];
  });
  s.box(0.38, 0.62, 0.27, 0.41, 31, 33, mat(PAL.marble, null, 1));
  const candles = [
    [0.26, 0.56, 4],
    [0.74, 0.5, 5],
    [0.62, 0.66, 3],
  ];
  for (const [u, v, h] of candles) s.cyl(u, v, 0.035, 14, 14 + h, mat(PAL.linen, null, 1));
  return solid(s, {
    rim: [PAL.marble],
    pre: (c) => {
      const [x, y] = rpt(0.5, 0.34, 26);
      glow(c, x, y, 9, 9, hex('#ffe7a0'), 70, f, n, false);
    },
    post: (c) => {
      candles.forEach(([u, v, h], i) => {
        const [x, y] = rpt(u, v, 14 + h);
        glow(c, x + 0.5, y - 1.5, 3, 3, hex('#ffd27a'), 70, f + i, n, true);
        flame(c, x + 0.5, y - 1, 3, 2.2, (f + i) % n, n, i);
      });
    },
  });
}

function tavernTableScene() {
  const s = new IsoScene();
  s.cyl(0.5, 0.5, 0.19, 0, 1.5, DW());
  s.cyl(0.5, 0.5, 0.07, 1.5, 10, DW());
  s.cyl(0.5, 0.5, 0.36, 10, 12, W_((hit) => (hit.face === 'top' ? (Math.round(Math.hypot(hit.u - 0.5, hit.v - 0.5) * 40) % 5 === 0 ? -1 : 0) : 0)));
  const mug = (u, v) => {
    s.cyl(u, v, 0.055, 12, 15, mat(PAL.wood, (hit) => (hit.face === 'top' ? 2 : Math.floor(hit.z) === 13 ? -1 : 0)));
  };
  mug(0.36, 0.44);
  mug(0.6, 0.62);
  s.cyl(0.62, 0.34, 0.09, 12, 12.8, mat(PAL.marble, null, 1));
  return solid(s, { rim: [PAL.wood] });
}

function stoolScene() {
  const s = new IsoScene();
  for (const [u, v] of [[0.38, 0.34], [0.62, 0.42], [0.42, 0.64]]) s.box(u - 0.03, u + 0.03, v - 0.03, v + 0.03, 0, 4.5, DW());
  s.cyl(0.5, 0.5, 0.17, 4.5, 6, W_());
  return solid(s, { rim: [PAL.wood] });
}

function barCounterScene() {
  const s = new IsoScene();
  s.box(0.04, 1.96, 0.24, 0.78, 0, 15, (hit) => {
    if (hit.face === 'v') {
      // Raised panels with dark seams.
      const p = (hit.u - 0.04) * 16;
      const seam = Math.floor(p / 7.6) !== Math.floor((p - 1) / 7.6) || hit.z < 2 || (hit.z > 12.5 && hit.z < 13.5);
      if (seam) return PAL.darkWood[2];
      const pp = p % 7.6;
      if (pp < 1.6 || hit.z > 11.5 || hit.z < 3.5) return PAL.darkWood[4];
      return PAL.darkWood[pp < 2.6 ? 5 : 3];
    }
    return PAL.darkWood[faceIndex(hit)];
  });
  s.box(0, 2, 0.19, 0.84, 15, 17, W_(null, 1));
  const bottle = (u, v, ramp) => {
    s.cyl(u, v, 0.055, 17, 22, mat(ramp, null, 1));
    s.cyl(u, v, 0.022, 22, 25, mat(ramp, null, 1));
  };
  bottle(0.32, 0.42, PAL.green);
  bottle(0.5, 0.36, PAL.red);
  bottle(1.66, 0.4, PAL.gold);
  s.cyl(1.1, 0.56, 0.055, 17, 20, mat(PAL.wood, (hit) => (hit.face === 'top' ? 2 : 0)));
  s.cyl(1.32, 0.5, 0.055, 17, 20, mat(PAL.wood, (hit) => (hit.face === 'top' ? 2 : 0)));
  return solid(s, { rim: [PAL.wood, PAL.darkWood] });
}

function councilTableScene() {
  const s = new IsoScene();
  s.cyl(1, 1, 0.42, 0, 2, DW());
  s.cyl(1, 1, 0.24, 2, 11, DW());
  s.cyl(1, 1, 0.9, 11, 14, (hit) => {
    if (hit.face !== 'top') return PAL.wood[faceIndex(hit)];
    const du = hit.u - 1;
    const dv = hit.v - 1;
    const r = Math.hypot(du, dv);
    if (r > 0.6 && r < 0.66) return PAL.gold[5];
    // Four-point star inlay, arms along the screen axes.
    const sx = Math.abs(du - dv);
    const sy = Math.abs(du + dv);
    const star = (sx < 0.09 && sy < 0.62 - sx * 4) || (sy < 0.09 && sx < 0.62 - sy * 4);
    if (star) return PAL.gold[sx + sy < 0.12 ? 6 : 5];
    return PAL.wood[r > 0.82 ? 5 : 4];
  });
  return solid(s, { rim: [PAL.wood] });
}

function chairScene(facing) {
  const s = new IsoScene();
  for (const [u, v] of [[0.32, 0.32], [0.62, 0.32], [0.32, 0.62], [0.62, 0.62]]) s.box(u, u + 0.06, v, v + 0.06, 0, 4.5, DW());
  s.box(0.3, 0.7, 0.3, 0.7, 4.5, 6, W_(null, 0));
  const back = {
    se: [0.28, 0.35, 0.3, 0.7],
    sw: [0.3, 0.7, 0.28, 0.35],
    ne: [0.3, 0.7, 0.65, 0.72],
    nw: [0.65, 0.72, 0.3, 0.7],
  }[facing];
  s.box(back[0], back[1], back[2], back[3], 6, 16, W_((hit) => (hit.face !== 'top' && hit.z > 9 && hit.z < 13 ? 1 : 0)));
  return solid(s, { rim: [PAL.wood] });
}

function torchScene(side, f, n) {
  const s = new IsoScene();
  const a = (u, v) => (side === 'n' ? [u, v] : [v, u]);
  const box = (u0, u1, v0, v1, z0, z1, p) => {
    const [x0, y0] = a(u0, v0);
    const [x1, y1] = a(u1, v1);
    s.box(Math.min(x0, x1), Math.max(x0, x1), Math.min(y0, y1), Math.max(y0, y1), z0, z1, p);
  };
  box(0.43, 0.57, 0, 0.03, 23, 31, IRON());
  box(0.47, 0.53, 0.02, 0.14, 26, 28, IRON());
  box(0.47, 0.53, 0.08, 0.14, 24, 34, W_());
  const [hu, hv] = a(0.5, 0.11);
  s.cyl(hu, hv, 0.05, 33, 36, mat(PAL.soot, null, 2));
  const [fx, fy] = rpt(hu, hv, 36);
  return solid(s, {
    pre: (c) => glow(c, fx + 0.5, fy - 3, 9, 8, hex('#ffc070'), 55, f, n, false),
    post: (c) => flame(c, fx + 0.5, fy, 7, 4.6, f, n),
  });
}

function bannerScene(side) {
  const s = new IsoScene();
  const face = side === 'n' ? 'v' : 'u';
  const cloth = (hit) => {
    if (hit.face !== face) return CREST[2];
    const t = side === 'n' ? hit.u : hit.v;
    const d = Math.abs(t - 0.5);
    const zb = 17 + (7 * d) / 0.23;
    if (hit.z < zb) return 0;
    const base = face === 'v' ? 3 : 2;
    if (hit.z < zb + 1.2) return PAL.gold[face === 'v' ? 4 : 3];
    // Emblem: a gold diamond with a dark core.
    const ex = d * 16;
    const ez = Math.abs(hit.z - 31);
    if (ex + ez * 0.6 < 3.6) return ex + ez * 0.6 < 1.6 ? CREST[base - 2] : PAL.gold[face === 'v' ? 5 : 4];
    const edge = side === 'n' ? t < 0.3 : t > 0.7;
    if (edge) return CREST[base + 1];
    const fold = Math.abs(t - 0.4) < 0.025 || Math.abs(t - 0.6) < 0.025;
    return CREST[base - (fold ? 1 : 0)];
  };
  if (side === 'n') {
    s.box(0.27, 0.73, 0, 0.025, 15, 44, cloth);
    s.box(0.23, 0.77, 0, 0.05, 44, 46, mat(PAL.gold));
  } else {
    s.box(0, 0.025, 0.27, 0.73, 15, 44, cloth);
    s.box(0, 0.05, 0.23, 0.77, 44, 46, mat(PAL.gold));
  }
  return solid(s);
}

function brazierScene(f, n) {
  const s = new IsoScene();
  s.cyl(0.5, 0.5, 0.17, 0, 2, IRON());
  s.cyl(0.5, 0.5, 0.045, 2, 12, IRON());
  s.lathe(0.5, 0.5, 12, 18, (z) => 0.1 + ((z - 12) / 6) * 0.13, (hit) => {
    if (hit.face === 'top') {
      const h = P.hash(hit.x, hit.y, f + 3);
      return PAL.fire[h < 0.3 ? 4 : h < 0.7 ? 3 : 2];
    }
    return PAL.iron[clamp(faceIndex(hit) + (Math.floor(hit.z) === 17 ? 1 : 0), 0, 6)];
  });
  const [x, y] = rpt(0.5, 0.5, 18);
  return solid(s, {
    rim: [PAL.iron],
    pre: (c) => glow(c, x + 0.5, y - 4, 12, 10, hex('#ffbf6a'), 50, f, n, false),
    post: (c) => flame(c, x + 0.5, y, 9, 6.5, f, n),
  });
}

/** Flat rug (fw × fh tiles), inset from the footprint, red border with a gold stripe and a medallion. */
function rugCanvas(fw, fh) {
  const c = newBuf(RW, RH);
  const inset = 0.12;
  for (let y = 0; y < RH; y++) {
    for (let x = 0; x < RW; x++) {
      const a = (x + 0.5 - ORIGIN[0]) / 16;
      const bb = (y + 0.5 - ORIGIN[1]) / 8;
      const u = (a + bb) / 2;
      const v = (bb - a) / 2;
      const fringe = (v < inset && v > inset - 0.08) || (v > fh - inset && v < fh - inset + 0.08);
      if (u < inset || u > fw - inset || ((v < inset || v > fh - inset) && !fringe)) continue;
      if (fringe) {
        if (u > inset + 0.04 && u < fw - inset - 0.04 && (x + y) % 2 === 0) c.px[y * RW + x] = PAL.parchment[5];
        continue;
      }
      const eu = Math.min(u - inset, fw - inset - u);
      const ev = Math.min(v - inset, fh - inset - v);
      const e = Math.min(eu, ev);
      let col;
      if (e < 0.06) col = PAL.red[2];
      else if (e < 0.2) col = PAL.red[4];
      else if (e < 0.26) col = PAL.gold[4];
      else if (e < 0.32) col = PAL.red[4];
      else {
        // Round medallion (an ellipse on screen) with a diamond core; quiet lattice on the field.
        const du = u - fw / 2;
        const dv = v - fh / 2;
        const rr = Math.hypot(du, dv);
        const sq = Math.max(Math.abs(du), Math.abs(dv));
        const r = Math.min(fw, fh) / 2 - 0.32;
        if (sq < r * 0.2) col = PAL.gold[5];
        else if (rr < r * 0.42) col = PAL.red[4];
        else if (rr < r * 0.5) col = PAL.gold[4];
        else {
          const lu = Math.abs(((u * 2.5) % 1) - 0.5) > 0.45;
          const lv = Math.abs(((v * 2.5) % 1) - 0.5) > 0.45;
          col = PAL.teal[lu || lv ? 3 : 4];
        }
      }
      c.px[y * RW + x] = col;
    }
  }
  return c;
}

function cratesScene() {
  const s = new IsoScene();
  const crate = (u0, u1, v0, v1, z0, z1) =>
    s.box(u0, u1, v0, v1, z0, z1, (hit) => {
      const k = faceIndex(hit);
      const along = hit.face === 'v' ? (hit.u - u0) * 16 : hit.face === 'u' ? (v1 - hit.v) * 16 : null;
      if (along === null) {
        const e = Math.min(hit.u - u0, u1 - hit.u, hit.v - v0, v1 - hit.v) * 16;
        return PAL.wood[e < 1.2 ? k - 1 : k];
      }
      const len = hit.face === 'v' ? (u1 - u0) * 16 : (v1 - v0) * 16;
      const ez = Math.min(hit.z - z0, z1 - hit.z);
      if (along < 1 || along > len - 1 || ez < 1) return PAL.darkWood[clamp(k, 0, 6)];
      if (Math.floor(hit.z - z0) % 4 === 0) return PAL.wood[k - 1];
      return PAL.wood[k];
    });
  crate(0.1, 0.62, 0.32, 0.84, 0, 11);
  crate(0.52, 0.9, 0.12, 0.5, 0, 9);
  crate(0.18, 0.54, 0.4, 0.76, 11, 19);
  return solid(s, { rim: [PAL.wood, PAL.darkWood] });
}

function barrelScene() {
  const s = new IsoScene();
  s.lathe(0.5, 0.5, 0, 15, (z) => 0.2 + 0.035 * Math.sin((Math.PI * z) / 15), (hit) => {
    if (hit.face === 'top') {
      const r = Math.hypot(hit.u - 0.5, hit.v - 0.5);
      return PAL.wood[r > 0.17 ? 3 : 5];
    }
    const hoop = (hit.z > 2 && hit.z < 3.5) || (hit.z > 11.5 && hit.z < 13);
    const k = faceIndex(hit);
    if (hoop) return PAL.iron[clamp(k, 0, 6)];
    const ang = Math.atan2(hit.v - 0.5, hit.u - 0.5);
    const stave = Math.floor((ang + Math.PI) / (Math.PI / 6)) % 2;
    return PAL.wood[clamp(k - stave * 0, 0, 6)];
  });
  return solid(s, { rim: [PAL.wood] });
}

function shadowCanvas() {
  const c = newBuf(RW, RH);
  const [cx, cy] = rpt(0.5, 0.5, 0);
  const col = hex('#1b1020', 90);
  for (let y = cy - 4; y <= cy + 4; y++) {
    for (let x = cx - 10; x <= cx + 10; x++) {
      if (((x + 0.5 - cx) / 9.5) ** 2 + ((y + 0.5 - cy) / 4) ** 2 <= 1) c.px[y * RW + x] = col;
    }
  }
  return c;
}

// ============================================================================
// Characters — 48×48 chibi frames, anchor (24, 45), 6 cols × 8 rows
// ============================================================================
// Every part is painted on its own layer, lit from the top left (banded, dither only at band edges)
// and outlined 1px in a dark plum, so overlapping parts stay separated. Knights' crest cloth uses the
// exact neutral CREST greys; nothing else in a sheet is neutral, so the app can tint the crest alone.

export const CHAR_FRAME = 48;
export const CHAR_ANCHOR = { x: 24, y: 45 };
export const CHAR_ROWS = [
  ['idle', 4, 5, true],
  ['walk_se', 6, 10, true],
  ['walk_ne', 6, 10, true],
  ['work', 4, 8, true],
  ['kneel', 2, 2, true],
  ['sleep', 2, 2, true],
  ['slump', 2, 2, true],
  ['victory', 4, 8, false],
];
const CHAR_COLS = 6;

const OUT = hex('#2b1d31');
const L2 = (() => {
  const l = [-0.55, -0.62, 0.56];
  const n = Math.hypot(...l);
  return l.map((v) => v / n);
})();

function ramp6(hue, sat, l0, l1, shift = 40) {
  return P.hueRamp(6, { hue, sat, light: [l0, l1], shift, satDrop: 0.3 });
}

/** Band index of a normal against the character light. */
function litIdx(n, steps, x, y, bias = 0) {
  const d = n[0] * L2[0] + n[1] * L2[1] + n[2] * L2[2];
  const v = clamp((d + 0.32) / 1.2 + bias, 0, 1);
  return P.band(v, steps, x, y, 0.22);
}

/** Sphere-lit ellipse. `clip(x, y)` limits the fill. */
function ell(L, cx, cy, rx, ry, ramp, { bias = 0, clip = null } = {}) {
  for (let y = Math.floor(cy - ry - 1); y <= Math.ceil(cy + ry); y++) {
    for (let x = Math.floor(cx - rx - 1); x <= Math.ceil(cx + rx); x++) {
      const nx = (x + 0.5 - cx) / rx;
      const ny = (y + 0.5 - cy) / ry;
      const r2 = nx * nx + ny * ny;
      if (r2 > 1 || (clip && !clip(x, y))) continue;
      setp(L, x, y, ramp[litIdx([nx, ny, Math.sqrt(1 - r2)], ramp.length, x, y, bias)]);
    }
  }
}

/** Filled polygon mask (pixel centres). */
function polyMask(pts) {
  const m = newBuf(CHAR_FRAME, CHAR_FRAME);
  m.poly(pts, [255, 255, 255]);
  return (x, y) => cA(getp(m, x, y)) > 0;
}

/** Cylinder-lit fill of a mask: each row is lit across its own width (torso, limbs, robes). */
function cylFill(L, inside, ramp, { bias = 0, x0 = 0, x1 = CHAR_FRAME, y0 = 0, y1 = CHAR_FRAME, tilt = -0.25 } = {}) {
  for (let y = y0; y < y1; y++) {
    let a = -1;
    let b = -1;
    for (let x = x0; x < x1; x++) {
      if (inside(x, y)) {
        if (a < 0) a = x;
        b = x;
      }
    }
    if (a < 0) continue;
    const mid = (a + b + 1) / 2;
    const half = Math.max(1, (b - a + 1) / 2);
    for (let x = a; x <= b; x++) {
      if (!inside(x, y)) continue;
      const nx = clamp((x + 0.5 - mid) / half, -1, 1) * 0.92;
      setp(L, x, y, ramp[litIdx([nx, tilt, Math.sqrt(Math.max(0, 1 - nx * nx - tilt * tilt))], ramp.length, x, y, bias)]);
    }
  }
}

function fillMask(L, inside, color) {
  for (let y = 0; y < CHAR_FRAME; y++) for (let x = 0; x < CHAR_FRAME; x++) if (inside(x, y)) setp(L, x, y, color);
}

/** Thick lit line (limbs, shafts): `w` px wide, lit across its width. */
function rod(L, x0, y0, x1, y1, w, ramp, bias = 0) {
  const len = Math.hypot(x1 - x0, y1 - y0) || 1;
  const ux = (x1 - x0) / len;
  const uy = (y1 - y0) / len;
  const nxp = -uy;
  const nyp = ux;
  const minX = Math.floor(Math.min(x0, x1) - w);
  const maxX = Math.ceil(Math.max(x0, x1) + w);
  const minY = Math.floor(Math.min(y0, y1) - w);
  const maxY = Math.ceil(Math.max(y0, y1) + w);
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5 - x0;
      const py = y + 0.5 - y0;
      const t = px * ux + py * uy;
      if (t < -0.3 || t > len + 0.3) continue;
      const d = px * nxp + py * nyp;
      if (Math.abs(d) > w / 2) continue;
      const s = (d / (w / 2)) * 0.9;
      const n = [s * nxp, s * nyp, Math.sqrt(Math.max(0, 1 - s * s))];
      setp(L, x, y, ramp[litIdx(n, ramp.length, x, y, bias)]);
    }
  }
}

/** 1px line (pixel-perfect Bresenham). */
function pline(L, x0, y0, x1, y1, color) {
  lineSS(L, x0, y0, x1, y1, color);
}

function layered() {
  const frame = newBuf(CHAR_FRAME, CHAR_FRAME);
  const layer = (draw, { outline = true } = {}) => {
    const l = newBuf(CHAR_FRAME, CHAR_FRAME);
    draw(l);
    if (outline) outlineWith(l, OUT);
    over(frame, l);
  };
  return { frame, layer };
}

// ---------------------------------------------------------------------------
// Palettes
// ---------------------------------------------------------------------------

const SKIN = {
  fair: ramp6(24, 0.62, 0.46, 0.93, 30),
  tan: ramp6(22, 0.5, 0.36, 0.84, 30),
  brown: ramp6(18, 0.44, 0.3, 0.72, 30),
};
const HAIR = {
  blonde: ramp6(44, 0.7, 0.34, 0.86, 16),
  brown: ramp6(22, 0.42, 0.16, 0.54, 14),
  black: ramp6(240, 0.28, 0.1, 0.42, 16),
  red: ramp6(8, 0.6, 0.24, 0.66, 14),
  silver: ramp6(255, 0.2, 0.44, 0.92, 16),
  ginger: ramp6(20, 0.72, 0.3, 0.7, 14),
  pink: ramp6(338, 0.46, 0.4, 0.86, 16),
  auburn: ramp6(12, 0.48, 0.2, 0.6, 14),
};
const M = {
  steel: ramp6(222, 0.2, 0.22, 0.86),
  darkSteel: ramp6(232, 0.16, 0.16, 0.7),
  gold: ramp6(44, 0.72, 0.28, 0.88),
  leather: ramp6(16, 0.44, 0.16, 0.58),
  brownLeather: ramp6(26, 0.42, 0.16, 0.56),
  fur: ramp6(34, 0.32, 0.36, 0.84),
  ivory: ramp6(44, 0.35, 0.5, 0.95),
  robeBlue: ramp6(228, 0.36, 0.16, 0.62),
  plum: ramp6(318, 0.26, 0.18, 0.6),
  wine: ramp6(348, 0.45, 0.2, 0.62, 14),
  mustard: ramp6(42, 0.58, 0.32, 0.8),
  brass: ramp6(38, 0.6, 0.26, 0.82),
  cyan: ramp6(186, 0.62, 0.34, 0.92),
  wood: ramp6(24, 0.46, 0.18, 0.66),
  cloakGreen: ramp6(110, 0.28, 0.16, 0.6),
  courierBlue: ramp6(208, 0.42, 0.2, 0.7),
  capRed: ramp6(356, 0.52, 0.24, 0.68, 12),
  ink: ramp6(250, 0.3, 0.14, 0.56),
  maroon: ramp6(340, 0.36, 0.18, 0.58, 14),
  sand: ramp6(38, 0.34, 0.36, 0.88),
  parchment: ramp6(44, 0.55, 0.45, 0.94),
  birdBlue: ramp6(200, 0.6, 0.3, 0.86),
  trouser: ramp6(236, 0.18, 0.16, 0.5),
  boot: ramp6(20, 0.36, 0.12, 0.44),
  crest: CREST,
};
const EYE = { white: hex('#fbf5ec'), mouth: hex('#a8524f'), blush: hex('#f39b92') };

// ---------------------------------------------------------------------------
// Character configs (knights: 5 archetypes × 2 genders; visitors: 4 looks × 2 genders)
// ---------------------------------------------------------------------------

const KNIGHT_DEFS = {
  paladin: {
    male: { skin: 'fair', hair: 'brown', eye: hex('#3f6fb8') },
    female: { skin: 'tan', hair: 'blonde', eye: hex('#3f8f6a') },
    head: 'helm',
    body: 'plate',
    weapon: 'mace',
    offhand: 'kite',
  },
  vanguard: {
    male: { skin: 'tan', hair: 'auburn', eye: hex('#4a7a3c') },
    female: { skin: 'fair', hair: 'red', eye: hex('#5a6fb0') },
    head: 'horned',
    body: 'leather',
    weapon: 'spear',
    offhand: 'round',
  },
  lore_warden: {
    male: { skin: 'brown', hair: 'silver', eye: hex('#6b4a2a') },
    female: { skin: 'fair', hair: 'pink', eye: hex('#7a5ab8') },
    head: 'hood',
    body: 'robe',
    weapon: 'staff',
    offhand: 'book',
  },
  inquisitor: {
    male: { skin: 'fair', hair: 'black', eye: hex('#8a3a3a') },
    female: { skin: 'brown', hair: 'black', eye: hex('#b0453f') },
    head: 'hat',
    body: 'coat',
    weapon: 'sword',
    offhand: 'lantern',
  },
  artificer: {
    male: { skin: 'tan', hair: 'brown', eye: hex('#3c6c8a') },
    female: { skin: 'fair', hair: 'ginger', eye: hex('#3c7a6a') },
    head: 'goggles',
    body: 'apron',
    weapon: 'wrench',
    offhand: 'pack',
  },
};

const VISITOR_DEFS = {
  traveler: {
    male: { skin: 'tan', hair: 'brown', eye: hex('#4a6a3a') },
    female: { skin: 'fair', hair: 'auburn', eye: hex('#4a6a3a') },
    head: 'cowl',
    body: 'cloak',
    weapon: null,
    offhand: 'bedroll',
  },
  courier: {
    male: { skin: 'brown', hair: 'black', eye: hex('#5a3a2a') },
    female: { skin: 'tan', hair: 'brown', eye: hex('#3a5a8a') },
    head: 'cap',
    body: 'tunic',
    weapon: 'letter',
    offhand: 'bird',
  },
  scribe: {
    male: { skin: 'fair', hair: 'silver', eye: hex('#4a5a8a') },
    female: { skin: 'brown', hair: 'black', eye: hex('#6a4a2a') },
    head: 'bare',
    body: 'scholar',
    weapon: 'quill',
    offhand: 'scroll',
  },
  pilgrim: {
    male: { skin: 'fair', hair: 'blonde', eye: hex('#5a7a4a') },
    female: { skin: 'tan', hair: 'brown', eye: hex('#7a5a3a') },
    head: 'pilgrimHood',
    body: 'pilgrimRobe',
    weapon: 'pilgrimStaff',
    offhand: null,
  },
};

// ---------------------------------------------------------------------------
// Body parts (coordinates for the standing SE pose; `b` = body bob, + down)
// ---------------------------------------------------------------------------

const HEAD_RX = 7.6;
const HEAD_RY = 7.0;

function bodyColors(cfg) {
  switch (cfg.body) {
    case 'plate':
      return { torso: M.steel, sleeve: M.steel, hand: M.steel, leg: M.darkSteel, boot: M.darkSteel };
    case 'leather':
      return { torso: M.leather, sleeve: M.leather, hand: SKIN[cfg.look.skin], leg: M.trouser, boot: M.brownLeather };
    case 'robe':
      return { torso: M.robeBlue, sleeve: M.robeBlue, hand: SKIN[cfg.look.skin], leg: M.robeBlue, boot: M.boot, long: true };
    case 'coat':
      return { torso: M.plum, sleeve: M.plum, hand: M.darkSteel, leg: M.trouser, boot: M.boot };
    case 'apron':
      return { torso: M.mustard, sleeve: M.mustard, hand: SKIN[cfg.look.skin], leg: M.brownLeather, boot: M.boot };
    case 'cloak':
      return { torso: M.cloakGreen, sleeve: M.cloakGreen, hand: SKIN[cfg.look.skin], leg: M.trouser, boot: M.brownLeather };
    case 'tunic':
      return { torso: M.courierBlue, sleeve: M.courierBlue, hand: SKIN[cfg.look.skin], leg: M.trouser, boot: M.boot };
    case 'scholar':
      return { torso: cfg.gender === 'female' ? M.maroon : M.ink, sleeve: cfg.gender === 'female' ? M.maroon : M.ink, hand: SKIN[cfg.look.skin], leg: M.ink, boot: M.boot, long: true };
    case 'pilgrimRobe':
      return { torso: M.sand, sleeve: M.sand, hand: SKIN[cfg.look.skin], leg: M.sand, boot: M.brownLeather, long: true };
    default:
      throw new Error(`unknown body ${cfg.body}`);
  }
}

/** Legs + boots. `legs` = { l: [dx, dy, lift], r: [dx, dy, lift] } or 'sit' | 'kneel'. */
function drawLegs(L, cfg, pose) {
  const col = bodyColors(cfg);
  const { legs, b } = pose;
  const long = col.long;
  if (legs === 'sit') {
    // Seated on a 7px seat: thighs forward, shins down, feet on the floor in front.
    const c = long ? col.torso : col.leg;
    rod(L, 21.5, 38.5, 25.5, 39.5, 3, c);
    rod(L, 25.5, 38.5, 29, 39.5, 3, c);
    rod(L, 25.5, 39.5, 26.5, 44, 2.6, c);
    rod(L, 29, 39.5, 30, 45, 2.6, c);
    boot(L, 27, 45, col.boot, 1);
    boot(L, 30, 46, col.boot, 0);
    return;
  }
  if (legs === 'kneel') {
    // Back view, kneeling on the left knee, right foot planted ahead.
    rod(L, 21, 40, 20, 43, 3, long ? col.torso : col.leg);
    rod(L, 20, 43, 16, 44, 2.6, long ? col.torso : col.leg);
    rod(L, 27, 40, 29, 41, 3, long ? col.torso : col.leg);
    rod(L, 29, 41, 29, 44, 2.6, long ? col.torso : col.leg);
    boot(L, 15, 44, col.boot, 0, true);
    boot(L, 29, 44, col.boot, 0);
    return;
  }
  const hipY = 39 + b;
  for (const [side, hipX] of [['l', 21.5], ['r', 26.5]]) {
    const [dx, dy, lift] = legs[side];
    const fx = hipX + dx;
    const fy = 44 + dy - lift;
    if (!long) rod(L, hipX, hipY, fx, fy - 2, 3, col.leg);
    boot(L, Math.round(fx), fy, col.boot, side === 'l' ? 1 : 0);
  }
}

/** A boot whose sole row is y; 3 px wide, toe one px forward on the sole row. */
function boot(L, cx, y, ramp, dark = 0, toeLeft = false) {
  for (let yy = y - 2; yy <= y; yy++) {
    for (let x = cx - 1; x <= cx + 1; x++) setp(L, x, yy, ramp[clamp(3 - dark - (yy === y ? 1 : 0) + (x === cx - 1 ? 1 : 0), 0, 5)]);
  }
  setp(L, toeLeft ? cx - 2 : cx + 2, y, ramp[2 - dark]);
}

/** Torso masks per body type (SE and NE share silhouettes). */
function torsoMask(cfg, b) {
  const y = (v) => v + b;
  switch (cfg.body) {
    case 'robe':
    case 'scholar':
    case 'pilgrimRobe':
      return polyMask([[19, y(30.5)], [30, y(30.5)], [31, y(36)], [32.5, 43.5], [16.5, 43.5], [18, y(36)]]);
    case 'cloak':
      return polyMask([[18.5, y(30.5)], [30.5, y(30.5)], [31.5, y(35)], [31.5, y(41.5)], [17.5, y(41.5)], [17.5, y(35)]]);
    case 'coat':
      return polyMask([[19, y(30.5)], [30, y(30.5)], [30.5, y(37)], [31.5, y(42)], [18, y(42)], [19, y(37)]]);
    default:
      return polyMask([[19, y(30.5)], [30, y(30.5)], [29.5, y(37)], [30, y(40.5)], [19, y(40.5)], [19.5, y(37)]]);
  }
}

function drawTorso(L, cfg, pose) {
  const col = bodyColors(cfg);
  const b = pose.b;
  const ne = pose.facing === 'ne';
  const inside = torsoMask(cfg, b);
  cylFill(L, inside, col.torso);
  const y = (v) => Math.round(v + b);
  const row = (yy, x0, x1, c) => {
    for (let x = x0; x <= x1; x++) if (inside(x, yy)) setp(L, x, yy, c);
  };
  switch (cfg.body) {
    case 'plate': {
      row(y(36), 19, 30, M.gold[2]);
      row(y(37), 19, 30, M.gold[ne ? 2 : 3]);
      if (!ne) {
        // Chest plate highlight ridge.
        for (let yy = y(32); yy < y(36); yy++) setp(L, 23, yy, M.steel[5]);
      }
      break;
    }
    case 'leather':
      row(y(37), 19, 30, M.brownLeather[1]);
      if (!ne) setp(L, 26, y(37), M.gold[4]);
      break;
    case 'robe':
    case 'scholar':
    case 'pilgrimRobe': {
      const sash = cfg.body === 'pilgrimRobe' ? M.wood : M.gold;
      row(y(36), 17, 32, sash[2]);
      row(y(37), 17, 32, sash[3]);
      row(43, 16, 33, (cfg.body === 'robe' ? M.gold : col.torso)[cfg.body === 'robe' ? 3 : 1]);
      if (!ne && cfg.body !== 'pilgrimRobe') {
        // Robe opening: a lighter centre line down the front.
        for (let yy = y(38); yy < 43; yy++) setp(L, 25, yy, col.torso[1]);
      }
      if (cfg.body === 'pilgrimRobe') {
        setp(L, 27, y(38), M.wood[3]);
        setp(L, 27, y(39), M.wood[2]);
      }
      break;
    }
    case 'coat': {
      if (!ne) {
        for (let yy = y(31); yy < y(38); yy++) for (let x = 24; x <= 26; x++) setp(L, x, yy, M.wine[x === 24 ? 4 : 3]);
        for (let yy = y(38); yy <= 42; yy++) for (let x = 24; x <= 26; x++) setp(L, x, yy, 0);
      } else {
        for (let yy = y(38); yy <= 42; yy++) setp(L, 25, yy, M.plum[0]);
      }
      row(y(36), 19, 31, M.darkSteel[1]);
      if (!ne) setp(L, 25, y(36), M.steel[5]);
      break;
    }
    case 'apron':
      row(y(37), 19, 30, M.brownLeather[1]);
      break;
    case 'cloak':
      if (!ne) {
        for (let yy = y(33); yy <= 41; yy++) setp(L, 25, yy, M.cloakGreen[1]);
      }
      break;
    case 'tunic':
      row(y(37), 19, 30, M.brownLeather[2]);
      break;
    default:
      break;
  }
}

/** Front details over the torso (tabard, sashes, aprons, collars). */
function drawTorsoFront(L, cfg, pose) {
  const b = pose.b;
  const ne = pose.facing === 'ne';
  const y = (v) => v + b;
  switch (cfg.body) {
    case 'plate':
      if (!ne) {
        const m = polyMask([[22.5, y(32.5)], [28.5, y(32.5)], [28.5, y(40)], [25.5, y(42.5)], [22.5, y(40)]]);
        cylFill(L, m, M.crest, { bias: 0.08 });
        stamp(L, 24, Math.round(y(34)), ['.y.', 'yYy', '.y.'], { y: M.gold[4], Y: M.gold[5] });
      } else {
        const m = polyMask([[21.5, y(31.5)], [28.5, y(31.5)], [28, y(40.5)], [22, y(40.5)]]);
        cylFill(L, m, M.crest);
      }
      break;
    case 'leather': {
      // Crest sash from the near shoulder to the far hip.
      const m = ne
        ? polyMask([[19.5, y(31)], [22.5, y(31)], [30, y(38)], [27, y(38)]])
        : polyMask([[26.5, y(31)], [29.5, y(31)], [22, y(38.5)], [19.5, y(38.5)]]);
      cylFill(L, m, M.crest, { bias: 0.05 });
      break;
    }
    case 'robe': {
      const m = polyMask([[18, y(30)], [31, y(30)], [32, y(33.5)], [29, y(35.5)], [25, y(34.2)], [21, y(35.5)], [17.5, y(33.5)]]);
      cylFill(L, m, M.crest, { bias: 0.06 });
      setp(L, 25, Math.round(y(31)), M.gold[5]);
      break;
    }
    case 'coat': {
      // One-shoulder crest cape on the left shoulder.
      const m = polyMask([[17.5, y(30.5)], [24, y(30.5)], [23.5, y(34)], [21, y(38.5)], [17, y(37.5)]]);
      cylFill(L, m, M.crest, { bias: 0.04 });
      break;
    }
    case 'apron': {
      if (!ne) {
        const m = polyMask([[21.5, y(32.5)], [28.5, y(32.5)], [28.5, y(41)], [21.5, y(41)]]);
        cylFill(L, m, M.brownLeather, { bias: 0.1 });
        for (let x = 23; x <= 26; x++) setp(L, x, Math.round(y(38)), M.brownLeather[2]);
        setp(L, 27, Math.round(y(37)), M.steel[5]);
        setp(L, 22, Math.round(y(37)), M.brass[4]);
      }
      // Crest scarf around the neck.
      const s = polyMask([[19.5, y(29.8)], [29.5, y(29.8)], [29.5, y(32.3)], [19.5, y(32.3)]]);
      cylFill(L, s, M.crest, { bias: 0.08 });
      break;
    }
    case 'tunic': {
      const m = ne
        ? polyMask([[19.5, y(31)], [21.5, y(31)], [29.5, y(38)], [27.5, y(38)]])
        : polyMask([[27.5, y(31)], [29.5, y(31)], [21.5, y(38.5)], [19.5, y(38.5)]]);
      fillMask(L, m, M.brownLeather[3]);
      break;
    }
    case 'cloak':
      if (!ne) {
        setp(L, 24, Math.round(y(31)), M.gold[4]);
        setp(L, 25, Math.round(y(31)), M.gold[3]);
      }
      break;
    case 'scholar':
      if (!ne) {
        const m = polyMask([[22, y(30)], [28, y(30)], [26.5, y(33)], [23.5, y(33)]]);
        fillMask(L, m, M.parchment[5]);
      }
      break;
    default:
      break;
  }
}

/** Shoulder pads / fur collars drawn above the torso. */
function drawShoulders(L, cfg, pose) {
  const b = pose.b;
  if (cfg.body === 'plate') {
    ell(L, 19.5, 32.5 + b, 3.4, 2.8, M.steel);
    ell(L, 29.8, 32.5 + b, 3.4, 2.8, M.steel);
  } else if (cfg.body === 'leather') {
    ell(L, 24.5, 31 + b, 6.4, 2.3, M.fur);
    ell(L, 19.5, 32.5 + b, 3.2, 2.6, M.steel);
  }
}

function drawArm(L, cfg, pose, side) {
  const col = bodyColors(cfg);
  const b = pose.b;
  const sh = side === 'back' ? [19.5, 32.5 + b] : [29.5, 32.5 + b];
  const hand = side === 'back' ? pose.handBack : pose.handFront;
  rod(L, sh[0], sh[1], hand[0], hand[1], 3, col.sleeve);
  const hx = Math.round(hand[0] - 1);
  const hy = Math.round(hand[1] - 0.5);
  setp(L, hx, hy, col.hand[4]);
  setp(L, hx + 1, hy, col.hand[3]);
  setp(L, hx, hy + 1, col.hand[3]);
  setp(L, hx + 1, hy + 1, col.hand[2]);
}

// ---------------------------------------------------------------------------
// Heads
// ---------------------------------------------------------------------------

/** Eyes + mouth for the SE view. `eyes`: open | blink | happy | down. */
function drawFace(L, cfg, hx, hy, eyes, mouth) {
  const ey = Math.round(hy + 0.5);
  const iris = cfg.look.eye;
  const dark = darkOf(iris, 0.45);
  const fem = cfg.gender === 'female';
  for (const ex of [Math.round(hx - 2.5), Math.round(hx + 2.5)]) {
    if (eyes === 'open') {
      setp(L, ex, ey, OUT);
      setp(L, ex + 1, ey, OUT);
      setp(L, ex, ey + 1, EYE.white);
      setp(L, ex + 1, ey + 1, iris);
      setp(L, ex, ey + 2, dark);
      setp(L, ex + 1, ey + 2, iris);
      if (fem) setp(L, ex + 2, ey - 1 + (ex > hx ? 0 : 0), OUT);
    } else if (eyes === 'happy') {
      setp(L, ex, ey + 1, OUT);
      setp(L, ex + 1, ey, OUT);
      setp(L, ex + 2, ey + 1, OUT);
    } else if (eyes === 'down') {
      setp(L, ex, ey + 2, OUT);
      setp(L, ex + 1, ey + 2, OUT);
    } else {
      setp(L, ex, ey + 1, OUT);
      setp(L, ex + 1, ey + 1, OUT);
    }
  }
  const mx = Math.round(hx + 1);
  const my = ey + 4;
  if (mouth === 'open') {
    setp(L, mx, my, OUT);
    setp(L, mx + 1, my, EYE.mouth);
  } else if (mouth === 'frown') {
    setp(L, mx, my + 1, EYE.mouth);
    setp(L, mx + 1, my, EYE.mouth);
    setp(L, mx - 1, my + 1, EYE.mouth);
  } else if (mouth === 'smile') {
    setp(L, mx - 1, my, EYE.mouth);
    setp(L, mx, my + 1, EYE.mouth);
    setp(L, mx + 1, my, EYE.mouth);
  } else setp(L, mx, my, EYE.mouth);
  if (fem || mouth === 'smile') {
    setp(L, Math.round(hx + 5), ey + 3, EYE.blush);
    setp(L, Math.round(hx - 4), ey + 3, EYE.blush);
  }
}

function faceClip(hx, hy) {
  return (x, y) => ((x + 0.5 - (hx + 1.7)) / 5.9) ** 2 + ((y + 0.5 - (hy + 2.2)) / 5.0) ** 2 <= 1;
}
function headClip(hx, hy, grow = 0) {
  return (x, y) => ((x + 0.5 - hx) / (HEAD_RX + grow)) ** 2 + ((y + 0.5 - hy) / (HEAD_RY + grow)) ** 2 <= 1;
}

/** Hair cap + fringe for bare heads (SE) or the full back of the head (NE). */
function drawHair(L, cfg, hx, hy, ne, style) {
  const H = HAIR[cfg.look.hair];
  const head = headClip(hx, hy, 0.5);
  if (ne) {
    ell(L, hx, hy, HEAD_RX + 0.5, HEAD_RY + 0.5, H);
    return;
  }
  const face = faceClip(hx, hy);
  // Hair everywhere on the head except the face; the fringe dips into the face top in points.
  ell(L, hx, hy, HEAD_RX + 0.5, HEAD_RY + 0.5, H, {
    clip: (x, y) => {
      if (!face(x, y)) return true;
      const fringe = hy - 1.5 + ((x * 7) % 3 === 0 ? 1.4 : 0) + (style === 'spiky' ? 0.6 : 0);
      return y + 0.5 < fringe;
    },
  });
  void head;
}

/** Faces are lit as a gentle dome (not the head sphere) so they stay bright and readable. */
function faceFill(L, cfg, hx, hy, clip) {
  const R = SKIN[cfg.look.skin];
  const cx = hx + 1.7;
  const cy = hy + 2.2;
  for (let y = Math.floor(hy - HEAD_RY); y <= hy + HEAD_RY; y++) {
    for (let x = Math.floor(hx - HEAD_RX); x <= hx + HEAD_RX; x++) {
      if (!clip(x, y)) continue;
      const nx = (x + 0.5 - cx) / 10;
      const ny = (y + 0.5 - cy) / 9;
      setp(L, x, y, R[litIdx([nx, ny, Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny))], R.length, x, y, 0.12)]);
    }
  }
}

function skinFace(L, cfg, hx, hy) {
  faceFill(L, cfg, hx, hy, faceClip(hx, hy));
}

/** Paints the head (and returns extra layers: `behind` for hair/braids behind the body, `top` for plumes/horns). */
function drawHead(cfg, pose) {
  const hx = 24.5 + (pose.headDx ?? 0);
  const hy = 23.5 + pose.b + (pose.headDy ?? 0);
  const ne = pose.facing === 'ne';
  const fem = cfg.gender === 'female';
  const H = HAIR[cfg.look.hair];
  const sway = pose.sway ?? 0;
  const head = newBuf(CHAR_FRAME, CHAR_FRAME);
  const behind = newBuf(CHAR_FRAME, CHAR_FRAME);
  const top = newBuf(CHAR_FRAME, CHAR_FRAME);
  const longHair = (len, side = 'back') => {
    // Long hair falling behind the shoulders.
    const xb = ne ? hx : hx - 3;
    ell(behind, xb, hy + 3 + len / 2, 6.6, 4 + len / 2, H, { bias: -0.05 });
    if (side === 'both' && !ne) ell(behind, hx + 4, hy + 4 + len / 3, 3.5, 3 + len / 3, H, { bias: -0.1 });
  };
  const braid = (L, x, y0, len) => {
    for (let i = 0; i < len; i++) {
      const xx = Math.round(x + (i > len - 3 ? sway : 0));
      ell(L, xx + 0.5, y0 + i + 0.5, 1.6, 1.0, H, { bias: i % 2 ? -0.1 : 0.05 });
    }
    setp(L, Math.round(x + sway), y0 + len, M.capRed[3]);
  };
  switch (cfg.head) {
    case 'helm': {
      ell(head, hx, hy, HEAD_RX + 0.4, HEAD_RY + 0.3, M.steel);
      if (!ne) {
        const open = (x, y) => x >= hx - 3.5 && x <= hx + 5.5 && y >= hy - 1.5 && y <= hy + 5.5 && !(y >= hy + 4.5 && (x < hx - 2.5 || x > hx + 4.5));
        const rim = (x, y) => !open(x, y) && open(x - 1, y) + open(x + 1, y) + open(x, y - 1) + open(x, y + 1) > 0 && headClip(hx, hy)(x, y);
        for (let y = Math.floor(hy - 3); y <= hy + 7; y++) for (let x = Math.floor(hx - 5); x <= hx + 7; x++) if (rim(x, y)) setp(head, x, y, M.steel[1]);
        faceFill(head, cfg, hx, hy, open);
        for (let x = Math.round(hx - 3.5); x <= Math.round(hx + 5.5); x++) setp(head, x, Math.round(hy - 1.5), H[x % 2 ? 3 : 2]);
        drawFace(head, cfg, hx, hy, pose.eyes, pose.mouth);
        for (let x = Math.round(hx - 6); x <= Math.round(hx + 7); x++) if (headClip(hx, hy, 0.4)(x, Math.round(hy - 3))) setp(head, x, Math.round(hy - 3), M.gold[x < hx ? 3 : 4]);
      } else {
        for (let x = Math.round(hx - 7); x <= Math.round(hx + 7); x++) if (headClip(hx, hy, 0.4)(x, Math.round(hy - 2))) setp(head, x, Math.round(hy - 2), M.gold[3]);
      }
      // Crest plume sweeping back from the crown.
      const pts = ne
        ? [[hx + 1, hy - 7], [hx + 1, hy - 10], [hx + 3 + sway, hy - 12], [hx + 6 + sway, hy - 11]]
        : [[hx + 1, hy - 7], [hx, hy - 10], [hx - 2 + sway, hy - 12], [hx - 5 + sway, hy - 11]];
      for (let i = 0; i + 1 < pts.length; i++) rod(top, ...pts[i], ...pts[i + 1], 3.4 - i * 0.6, M.crest, 0.05);
      ell(top, hx + 0.5, hy - 7.5, 1.8, 1.2, M.gold);
      if (fem) braid(behind, ne ? hx + 0.5 : hx - 5.5, Math.round(hy + 3), 9);
      break;
    }
    case 'horned': {
      const cap = (x, y) => y + 0.5 < hy - 0.8 || (x + 0.5 < hx - 3.5 && y < hy + 3) || ne;
      if (!ne) {
        skinFace(head, cfg, hx, hy);
        ell(head, hx, hy, HEAD_RX, HEAD_RY, HAIR[cfg.look.hair], { bias: 0, clip: (x, y) => !faceClip(hx, hy)(x, y) && !cap(x, y) });
      }
      ell(head, hx, hy, HEAD_RX + 0.4, HEAD_RY + 0.3, M.steel, { clip: cap });
      const by = Math.round(hy - 1);
      for (let x = Math.round(hx - 7); x <= Math.round(hx + 7); x++) if (headClip(hx, hy, 0.4)(x, by)) setp(head, x, by, M.steel[1]);
      if (!ne) {
        drawFace(head, cfg, hx, hy, pose.eyes, pose.mouth);
        for (let yy = by; yy <= by + 3; yy++) setp(head, Math.round(hx + 0.5), yy, M.steel[yy === by ? 5 : 4]);
        if (!fem) {
          const beard = (x, y) => faceClip(hx, hy)(x, y) && y + 0.5 > hy + 3.6;
          ell(head, hx, hy, HEAD_RX, HEAD_RY, H, { clip: beard });
          const my = Math.round(hy + 0.5) + 4;
          setp(head, Math.round(hx + 1), my, EYE.mouth);
        }
      }
      const horn = (x0, y0, dir) => {
        rod(top, x0, y0, x0 + dir * 2.2, y0 - 2.6, 2.6, M.ivory);
        rod(top, x0 + dir * 2.2, y0 - 2.6, x0 + dir * 2.6, y0 - 5.6, 2, M.ivory);
        rod(top, x0 + dir * 2.6, y0 - 5.6, x0 + dir * 1.8, y0 - 7.4, 1.2, M.ivory, 0.1);
      };
      horn(hx - 6.5, hy - 2.5, -1);
      horn(hx + 6.8, hy - 2.5, 1);
      if (fem) {
        braid(behind, ne ? hx - 4.5 : hx - 6, Math.round(hy + 1), 10);
        if (!ne) braid(top, hx + 6, Math.round(hy + 2), 8);
        else braid(behind, hx + 4.5, Math.round(hy + 1), 10);
      }
      break;
    }
    case 'hood':
    case 'cowl':
    case 'pilgrimHood': {
      const ramp = cfg.head === 'hood' ? M.crest : cfg.head === 'cowl' ? M.cloakGreen : M.sand;
      if (fem && cfg.head !== 'pilgrimHood') longHair(6);
      ell(head, hx, hy + 0.3, HEAD_RX + 0.8, HEAD_RY + 0.7, ramp, { bias: 0.08 });
      if (cfg.head === 'hood') {
        // Pointed tip falling back.
        const tip = ne ? [[hx + 2, hy - 6], [hx + 5 + sway, hy - 8.5]] : [[hx - 2, hy - 6], [hx - 6 + sway, hy - 8]];
        rod(head, ...tip[0], ...tip[1], 3, ramp, 0.08);
      }
      if (cfg.head === 'pilgrimHood') {
        // Wide sun hat over the hood.
        ell(top, hx + 0.5, hy - 4, 10.5, 2.6, M.parchment, { bias: -0.05 });
        ell(top, hx + 0.5, hy - 6.5, 5, 3.4, M.parchment, { clip: (x, y) => y + 0.5 < hy - 4.5 });
        for (let x = Math.round(hx - 4); x <= Math.round(hx + 5); x++) setp(top, x, Math.round(hy - 5), M.wood[2]);
      }
      if (!ne) {
        const fc = (x, y) => ((x + 0.5 - (hx + 1.8)) / 5.9) ** 2 + ((y + 0.5 - (hy + 2.2)) / 5.2) ** 2 <= 1;
        faceFill(head, cfg, hx, hy, fc);
        // Hood rim shadow and hair framing.
        for (let x = Math.round(hx - 3); x <= Math.round(hx + 6); x++) {
          const yy = Math.round(hy - 2.2 + Math.abs(x - hx - 1.5) * 0.25);
          if (!fc(x, yy)) continue;
          if (fem) {
            // Pointed bangs under the hood.
            if (x % 3 !== 0) setp(head, x, yy, H[3]);
            if (x % 3 === 1 && fc(x, yy + 1)) setp(head, x, yy + 1, H[2]);
          } else setp(head, x, yy, SKIN[cfg.look.skin][1]);
        }
        if (fem) {
          for (let yy = Math.round(hy); yy <= Math.round(hy + 5); yy++) setp(head, Math.round(hx - 3.4), yy, H[2]);
        }
        drawFace(head, cfg, hx, hy, pose.eyes, pose.mouth);
        if (!fem) {
          const beard = (x, y) => fc(x, y) && y + 0.5 > hy + 4.2;
          ell(head, hx, hy, HEAD_RX, HEAD_RY, H, { clip: beard });
          setp(head, Math.round(hx + 1), Math.round(hy + 0.5) + 4, EYE.mouth);
        }
      }
      break;
    }
    case 'hat': {
      if (fem) longHair(8);
      drawHair(head, cfg, hx, hy, ne, 'short');
      if (!ne) {
        skinFace(head, cfg, hx, hy);
        for (let x = Math.round(hx - 3); x <= Math.round(hx + 7); x++) {
          const yy = Math.round(hy - 1.6);
          if (faceClip(hx, hy)(x, yy)) setp(head, x, yy, SKIN[cfg.look.skin][1]);
        }
        drawFace(head, cfg, hx, hy, pose.eyes, pose.mouth);
      }
      // Wide brim + crown with a crest band and a feather.
      ell(top, hx + 0.5, hy - 2.6, 11.2, 2.8, M.plum, { bias: 0.05 });
      const crown = polyMask([[hx - 4.5, hy - 3], [hx + 5.5, hy - 3], [hx + 4.5, hy - 10.5], [hx - 3.5, hy - 10.5]]);
      cylFill(top, crown, M.plum, { bias: 0.08 });
      const band = polyMask([[hx - 4.6, hy - 3.1], [hx + 5.6, hy - 3.1], [hx + 5.2, hy - 5.6], [hx - 4.2, hy - 5.6]]);
      cylFill(top, band, M.crest, { bias: 0.1 });
      const fx = ne ? hx + 5 : hx - 4.5;
      const dir = ne ? 1 : -1;
      rod(top, fx, hy - 5, fx + dir * 3 + sway, hy - 12, 1.6, M.wine, 0.1);
      setp(top, Math.round(fx + dir * 3 + sway), Math.round(hy - 12.5), M.wine[5]);
      break;
    }
    case 'goggles':
    case 'bare':
    case 'cap': {
      if (cfg.head === 'goggles' && fem) {
        ell(behind, ne ? hx + 1 : hx - 4.5, hy - 6, 3.6, 3.2, H);
      }
      if (cfg.head === 'cap' && fem) {
        rod(behind, ne ? hx + 1 : hx - 5, hy + 1, ne ? hx + 2 + sway : hx - 8 + sway, hy + 8, 3.2, H);
      }
      if (cfg.head === 'bare' && fem) ell(behind, ne ? hx : hx - 2, hy - 6.5, 4, 3, H);
      if (cfg.head === 'bare' && !fem) longHair(-1);
      if (cfg.head === 'goggles' && !fem) {
        // Three spikes swept back, drawn first so they merge with the hair silhouette.
        const spikes = ne
          ? [
              [[hx + 6, hy - 3], [hx + 2, hy - 5.5], [hx + 9.5, hy - 6.5]],
              [[hx + 3, hy - 5.5], [hx - 1, hy - 6], [hx + 6.5, hy - 10]],
            ]
          : [
              [[hx - 6, hy - 2], [hx - 3, hy - 5.5], [hx - 10, hy - 5]],
              [[hx - 3, hy - 5.5], [hx + 1.5, hy - 6], [hx - 7, hy - 9.5]],
              [[hx + 1, hy - 6], [hx + 4.5, hy - 5], [hx - 1.5, hy - 9.5]],
            ];
        for (const tri of spikes) ell(head, hx, hy - 4, 9, 7, H, { clip: polyMask(tri) });
      }
      drawHair(head, cfg, hx, hy, ne, 'short');
      if (!ne) {
        skinFace(head, cfg, hx, hy);
        drawHair(head, cfg, hx, hy, false, 'fringe-only');
        drawFace(head, cfg, hx, hy, pose.eyes, pose.mouth);
      }
      if (cfg.head === 'goggles') {
        const gy = Math.round(hy - 3.5);
        for (let x = Math.round(hx - 8); x <= Math.round(hx + 8); x++) {
          if (headClip(hx, hy, 0.5)(x, gy)) setp(head, x, gy, M.brownLeather[1]);
          if (headClip(hx, hy, 0.5)(x, gy + 1)) setp(head, x, gy + 1, M.brownLeather[2]);
        }
        const lenses = ne ? [hx + 5] : [hx - 1.5, hx + 3.5];
        for (const lx of lenses) {
          const x0 = Math.round(lx - 1.5);
          stamp(head, x0, gy - 1, ['.dd.', 'dcCd', 'dCCd', '.dd.'], { d: M.brass[1], c: M.cyan[5], C: M.cyan[3] });
        }
      }
      if (cfg.head === 'cap') {
        ell(head, hx - 0.3, hy - 1.5, HEAD_RX + 0.6, HEAD_RY + 0.4, M.capRed, { clip: (x, y) => y + 0.5 < hy - 1.6 });
        const by = Math.round(hy - 2);
        for (let x = Math.round(hx - 7); x <= Math.round(hx + 7); x++) if (headClip(hx, hy, 0.6)(x, by)) setp(head, x, by, M.capRed[1]);
        if (!ne) ell(top, hx + 5.2, hy - 1.6, 4, 1.3, M.capRed, { bias: -0.15 });
        else ell(top, hx + 6, hy - 2.6, 2.8, 1.1, M.capRed, { bias: -0.15 });
        setp(head, Math.round(hx - 0.5), Math.round(hy - HEAD_RY - 1.6), M.capRed[4]);
      }
      if (cfg.head === 'bare' && !ne) {
        // Round spectacles.
        const ey = Math.round(hy + 0.5);
        for (const ex of [Math.round(hx - 2.5), Math.round(hx + 2.5)]) {
          for (const [dx, dy] of [[-1, 1], [-1, 2], [2, 1], [2, 2], [0, 3], [1, 3]]) setp(head, ex + dx, ey + dy, M.gold[1]);
        }
      }
      break;
    }
    default:
      throw new Error(`unknown head ${cfg.head}`);
  }
  return { head, behind, top };
}

// ---------------------------------------------------------------------------
// Weapons, off-hand items, back items
// ---------------------------------------------------------------------------

const REST_ANGLE = {
  mace: 70,
  spear: -90,
  staff: -90,
  sword: 100,
  wrench: -128,
  letter: 20,
  quill: -60,
  pilgrimStaff: -90,
};
const deg = (d) => (d * Math.PI) / 180;

function drawWeapon(L, cfg, pose) {
  if (!cfg.weapon) return;
  const [hx, hy] = pose.handFront;
  const a = deg(pose.wAngle);
  const dx = Math.cos(a);
  const dy = Math.sin(a);
  const at = (t) => [hx + dx * t, hy + dy * t];
  switch (cfg.weapon) {
    case 'mace': {
      rod(L, ...at(-2), ...at(6), 1.6, M.wood);
      const [mx, my] = at(7.6);
      ell(L, mx, my, 2.4, 2.4, M.steel);
      setp(L, Math.round(mx - 0.5), Math.round(my - 0.5), M.steel[5]);
      for (const t of [-1, 1]) setp(L, Math.round(mx + dy * 2.6 * t), Math.round(my - dx * 2.6 * t), M.gold[4]);
      break;
    }
    case 'spear': {
      rod(L, ...at(-7), ...at(22), 1.5, M.wood);
      rod(L, ...at(21.5), ...at(24.2), 2.8, M.steel, 0.1);
      rod(L, ...at(24), ...at(26.2), 1.5, M.steel, 0.15);
      const [px, py] = at(20);
      setp(L, Math.round(px), Math.round(py), M.gold[4]);
      break;
    }
    case 'staff': {
      rod(L, ...at(-7), ...at(17.5), 1.6, M.wood);
      const [ox, oy] = at(19.6);
      for (const t of [-1, 1]) rod(L, ox + dy * 1.8 * t, oy - dx * 1.8 * t, ...at(17.6), 1, M.gold);
      ell(L, ox, oy, 2.3, 2.3, M.cyan, { bias: 0.1 });
      setp(L, Math.round(ox - 1), Math.round(oy - 1), M.cyan[5]);
      break;
    }
    case 'sword': {
      const px = -dy;
      const py = dx;
      rod(L, hx - px * 2.4, hy - py * 2.4, hx + px * 2.4, hy + py * 2.4, 1.4, M.gold);
      rod(L, ...at(-2.6), ...at(-0.6), 1.5, M.plum);
      rod(L, ...at(1), ...at(10.5), 1.8, M.steel, 0.1);
      rod(L, ...at(10.5), ...at(12), 1, M.steel, 0.2);
      const [qx, qy] = at(-3);
      setp(L, Math.round(qx), Math.round(qy), M.gold[4]);
      break;
    }
    case 'wrench': {
      rod(L, ...at(-2), ...at(7), 2, M.steel);
      const [wx, wy] = at(9);
      for (let yy = Math.floor(wy - 3); yy <= wy + 3; yy++) {
        for (let xx = Math.floor(wx - 3); xx <= wx + 3; xx++) {
          const d = Math.hypot(xx + 0.5 - wx, yy + 0.5 - wy);
          const along = (xx + 0.5 - wx) * dx + (yy + 0.5 - wy) * dy;
          const across = Math.abs(-(xx + 0.5 - wx) * dy + (yy + 0.5 - wy) * dx);
          if (d <= 2.8 && !(along > 0 && across < 1.1)) setp(L, xx, yy, M.steel[litIdx([0, 0, 1], 6, xx, yy, d < 1.6 ? 0.1 : -0.1)]);
        }
      }
      break;
    }
    case 'letter': {
      const x = Math.round(hx - 1);
      const y = Math.round(hy - 3);
      stamp(L, x, y, ['pppp', 'pPPp', 'pprp'], { p: M.parchment[5], P: M.parchment[3], r: M.capRed[3] });
      break;
    }
    case 'quill': {
      rod(L, hx, hy, ...at(5.5), 1, M.parchment, 0.2);
      const [qx, qy] = at(4);
      setp(L, Math.round(qx + 1), Math.round(qy), M.parchment[4]);
      break;
    }
    case 'pilgrimStaff': {
      rod(L, ...at(-7), ...at(19), 1.6, M.wood);
      const [tx, ty] = at(19.5);
      rod(L, tx, ty, tx + 2, ty + 1.5, 1.4, M.wood);
      ell(L, tx + 2.5, ty + 3.4, 1.4, 1.5, M.gold, { bias: 0.1 });
      break;
    }
    default:
      break;
  }
}

/** Items held by the back hand (shields, books, lanterns, scrolls). `back` = seen from behind. */
function drawOffhand(L, cfg, pose, back) {
  const [hx, hy] = pose.handBack;
  switch (cfg.offhand) {
    case 'kite': {
      const cx = hx - 1;
      const cy = hy - 1;
      const m = polyMask([[cx - 4.5, cy - 6], [cx + 4.5, cy - 6], [cx + 4.5, cy + 1.5], [cx, cy + 6.8], [cx - 4.5, cy + 1.5]]);
      if (back) {
        cylFill(L, m, M.wood);
        break;
      }
      cylFill(L, m, M.gold, { bias: 0.05 });
      const inner = polyMask([[cx - 3.5, cy - 5], [cx + 3.5, cy - 5], [cx + 3.5, cy + 1], [cx, cy + 5.4], [cx - 3.5, cy + 1]]);
      cylFill(L, inner, M.crest, { bias: 0.05 });
      for (let yy = Math.round(cy - 4); yy <= Math.round(cy + 3); yy++) setp(L, Math.round(cx), yy, M.gold[4]);
      for (let xx = Math.round(cx - 2); xx <= Math.round(cx + 2); xx++) setp(L, xx, Math.round(cy - 2), M.gold[4]);
      break;
    }
    case 'round': {
      const cx = hx - 1.5;
      const cy = hy - 1.5;
      if (back) {
        ell(L, cx, cy, 5.2, 5.4, M.wood);
        break;
      }
      ell(L, cx, cy, 5.2, 5.4, M.steel);
      ell(L, cx, cy, 4.1, 4.3, M.crest, { bias: 0.05 });
      ell(L, cx, cy, 1.5, 1.5, M.steel, { bias: 0.15 });
      break;
    }
    case 'book': {
      const x = Math.round(hx - 3);
      const y = Math.round(hy - 6);
      if (back) {
        stamp(L, x, y, ['wwwww', 'wWWWw', 'wWWWw', 'wWWWw', 'wwwww'], { w: M.wine[2], W: M.wine[3] });
        break;
      }
      stamp(L, x, y, ['gwwwwp', 'wWWWWp', 'wWyWWp', 'wWWWWp', 'wWWWWp', 'gwwwwp'], {
        w: M.wine[2],
        W: M.wine[3],
        g: M.gold[4],
        y: M.gold[5],
        p: M.parchment[5],
      });
      break;
    }
    case 'lantern': {
      const x = Math.round(hx - 1);
      const y = Math.round(hy + 1);
      pline(L, x + 1, y - 1, x + 1, y, M.darkSteel[2]);
      stamp(L, x, y + 1, ['ddd', 'dfd', 'dFd', 'ddd'], { d: M.darkSteel[2], f: PAL.fire[4], F: PAL.fire[5] });
      break;
    }
    case 'scroll': {
      const x = Math.round(hx - 3);
      const y = Math.round(hy - 7);
      stamp(L, x, y, ['bpppb', '.ppp.', '.pPp.', '.ppp.', '.pPp.', '.ppp.', 'bpppb'], { p: M.parchment[5], P: M.parchment[3], b: M.wood[3] });
      break;
    }
    default:
      break;
  }
}

/** Things worn on the back (artificer pack, traveler bedroll). `front` = seen from behind (NE). */
function drawBackItem(L, cfg, pose, ne) {
  const b = pose.b;
  if (cfg.offhand === 'pack') {
    const m = ne ? polyMask([[19, 29.5 + b], [30, 29.5 + b], [30, 39 + b], [19, 39 + b]]) : polyMask([[13.5, 29 + b], [20.5, 29 + b], [20.5, 39.5 + b], [13.5, 39.5 + b]]);
    cylFill(L, m, M.brownLeather, { bias: 0.05 });
    const gx = ne ? 24.5 : 16.5;
    const gy = 33.5 + b;
    ell(L, gx, gy, 2.4, 2.4, M.brass, { bias: 0.1 });
    setp(L, Math.round(gx - 0.5), Math.round(gy - 0.5), M.brownLeather[1]);
    const px = ne ? 21 : 15;
    rod(L, px, 29 + b, px, 25 + b, 1.8, M.darkSteel);
    ell(L, px, 24.6 + b, 1.6, 1, M.darkSteel, { bias: 0.15 });
  } else if (cfg.offhand === 'bedroll') {
    const m = ne ? polyMask([[19.5, 31 + b], [29.5, 31 + b], [29.5, 40 + b], [19.5, 40 + b]]) : polyMask([[15, 31 + b], [20.5, 31 + b], [20.5, 39.5 + b], [15, 39.5 + b]]);
    cylFill(L, m, M.brownLeather);
    if (ne) rod(L, 18.5, 30 + b, 30.5, 30 + b, 3.2, M.wine);
    else rod(L, 13.5, 30 + b, 21, 29 + b, 3.2, M.wine);
  }
}

/** Little messenger bird (faces the way the courier walks): perched on the shoulder or flying. */
function drawBird(L, pose, ne) {
  const b = pose.b;
  const fly = pose.birdFly;
  const x = Math.round(fly ? fly[0] : ne ? 31 : 17);
  const y = Math.round(fly ? fly[1] : 29 + b);
  const B = M.birdBlue;
  const rows = pose.wingUp
    ? ['..bb...', '.bBBb..', '..bbbHo', 'tbWBBb.', 't.bwb..']
    : ['.......', '.......', '..bbbHo', 'tbbBBb.', 't.bwwb.'];
  const pal = { b: B[2], B: B[3], H: B[4], W: B[1], w: M.parchment[5], o: M.gold[4], t: B[1] };
  stamp(L, x - 3, y - 3, rows, pal, ne);
  if (!ne) setp(L, x + 2, y - 1, OUT);
}

// ---------------------------------------------------------------------------
// Effects (no outline)
// ---------------------------------------------------------------------------

const FX = {
  spark: hex('#fff3b0'),
  sparkHot: hex('#ffc65a'),
  gold: hex('#ffe08a'),
  magic: hex('#9ef3ff'),
  sweat: hex('#9cd6ff'),
  sweatDk: hex('#5f9fd6'),
  zzz: hex('#c8c0ff'),
  gloom: hex('#7d86a8'),
};

function sparkle(L, x, y, size, color) {
  x = Math.round(x);
  y = Math.round(y);
  setp(L, x, y, color);
  for (let d = 1; d <= size; d++) {
    setp(L, x - d, y, color);
    setp(L, x + d, y, color);
    setp(L, x, y - d, color);
    setp(L, x, y + d, color);
  }
}

function drawFx(L, list) {
  for (const fx of list) {
    const [kind, x, y, s] = fx;
    if (kind === 'spark') {
      sparkle(L, x, y, s ?? 2, FX.spark);
      setp(L, Math.round(x), Math.round(y), FX.sparkHot);
    } else if (kind === 'gold') sparkle(L, x, y, s ?? 1, FX.gold);
    else if (kind === 'magic') sparkle(L, x, y, s ?? 1, FX.magic);
    else if (kind === 'sweat') stamp(L, Math.round(x), Math.round(y), ['.s.', 'sSs', '.s.'].slice(0, 3), { s: FX.sweat, S: FX.sweatDk });
    else if (kind === 'z') stamp(L, Math.round(x), Math.round(y), s === 2 ? ['zzz', '.z.', 'zzz'] : ['zz', 'zz'], { z: FX.zzz });
    else if (kind === 'gloom') {
      stamp(L, Math.round(x), Math.round(y), ['.gg.g.', 'gggggg', '.gggg.'], { g: FX.gloom });
      setp(L, Math.round(x + 1), Math.round(y + 3), FX.sweatDk);
      setp(L, Math.round(x + 4), Math.round(y + 4), FX.sweatDk);
    }
  }
}

// ---------------------------------------------------------------------------
// Poses
// ---------------------------------------------------------------------------

const STAND = { l: [0, 0, 0], r: [0, 0, 0] };
const LONG_WEAPONS = new Set(['spear', 'staff', 'pilgrimStaff']);

function poseFor(cfg, anim, f) {
  const rest = REST_ANGLE[cfg.weapon] ?? 0;
  const p = {
    facing: 'se',
    b: 0,
    oy: 0,
    legs: STAND,
    handBack: [18.5, 37.5],
    handFront: [30.5, 37.5],
    wAngle: rest,
    eyes: 'open',
    mouth: 'neutral',
    sway: 0,
    fx: [],
    wingUp: false,
  };
  const withBob = () => {
    p.handBack = [p.handBack[0], p.handBack[1] + p.b];
    p.handFront = [p.handFront[0], p.handFront[1] + p.b];
  };
  const visitor = !!cfg.visitor;
  switch (anim) {
    case 'idle': {
      const fr = [
        { b: 0, sway: 0 },
        { b: 1, sway: 1 },
        { b: 1, sway: 1, eyes: 'blink' },
        { b: 0, sway: -1 },
      ][f];
      Object.assign(p, fr);
      p.wingUp = f === 2;
      withBob();
      break;
    }
    case 'walk_se':
    case 'walk_ne': {
      const ph = (f / 6) * Math.PI * 2;
      const s = Math.sin(ph);
      const c = Math.cos(ph);
      const dx = Math.round(2.2 * s);
      const ne = anim === 'walk_ne';
      const dyF = ne ? -Math.round(0.8 * s) : Math.round(0.5 * s);
      p.facing = ne ? 'ne' : 'se';
      const lift = (v) => (v > 0.8 ? 2 : v > 0.25 ? 1 : 0);
      p.legs = { l: [dx, dyF, lift(c)], r: [-dx, -dyF, lift(-c)] };
      p.b = f % 3 === 0 ? -1 : 0;
      const arm = Math.round(1.6 * s);
      p.handFront = [30.5 - arm, 37.5];
      p.handBack = [18.5 + arm, 37.5];
      p.sway = Math.round(-s);
      p.wingUp = f % 2 === 0;
      if (LONG_WEAPONS.has(cfg.weapon)) p.wAngle = rest + 6 * s;
      else p.wAngle = rest - 8 * s;
      withBob();
      break;
    }
    case 'work': {
      if (visitor) {
        const fr = [
          { hf: [30.5, 34], a: rest - 10, b: 0 },
          { hf: [31.5, 31.5], a: rest - 25, b: 0, mouth: 'open' },
          { hf: [31.5, 33], a: rest - 15, b: 1 },
          { hf: [30.5, 35], a: rest, b: 0, mouth: 'open' },
        ][f];
        p.handFront = fr.hf;
        p.wAngle = fr.a;
        p.b = fr.b;
        p.mouth = fr.mouth ?? 'neutral';
        p.wingUp = f % 2 === 1;
        if (cfg.offhand === 'bird') p.birdFly = [[17, 22], [14.5, 19], [16, 17], [18.5, 21]][f];
        p.handBack = [18.5, 37.5 + p.b];
        break;
      }
      let fr;
      if (cfg.weapon === 'spear') {
        fr = [
          { hf: [29, 34], a: -20, b: 0 },
          { hf: [31.5, 34], a: -8, b: 0 },
          { hf: [34.5, 34], a: 0, b: 1, fx: [['spark', 0, 0, 2]] },
          { hf: [31, 35], a: -14, b: 0 },
        ][f];
      } else if (cfg.weapon === 'staff') {
        fr = [
          { hf: [30.5, 36.5], a: -90, b: 0 },
          { hf: [31.5, 33.5], a: -78, b: 0, fx: [['magic', 0, 0, 1]] },
          { hf: [33, 31.5], a: -62, b: 0, fx: [['magic', 0, 0, 2], ['magic', 4, -3, 1]] },
          { hf: [31.5, 34.5], a: -76, b: 0, fx: [['magic', -3, -4, 1]] },
        ][f];
      } else {
        fr = [
          { hf: [30.5, 29.5], a: -105, b: 0 },
          { hf: [33, 30.5], a: -45, b: 0 },
          { hf: [33, 35.5], a: 28, b: 1, fx: [['spark', 0, 0, 2]] },
          { hf: [31.5, 34], a: -5, b: 0 },
        ][f];
      }
      p.handFront = fr.hf;
      p.wAngle = fr.a;
      p.b = fr.b;
      p.eyes = f === 2 ? 'blink' : 'open';
      p.handBack = [18.5, 37.5 + p.b];
      // Effects are placed at the weapon tip.
      const len = { mace: 8, spear: 26, staff: 20, sword: 12, wrench: 10 }[cfg.weapon] ?? 8;
      const a = deg(fr.a);
      const tip = [fr.hf[0] + Math.cos(a) * len, fr.hf[1] + Math.sin(a) * len];
      p.fx = (fr.fx ?? []).map(([k, ox, oy, s]) => [k, tip[0] + ox, tip[1] + oy, s]);
      break;
    }
    case 'kneel': {
      p.facing = 'ne';
      p.legs = 'kneel';
      p.b = 4 + f * 0;
      p.headDy = 1 + (f === 1 ? 0.6 : 0);
      p.handFront = [28.5, 37.5];
      p.handBack = [20.5, 38.5];
      p.wAngle = LONG_WEAPONS.has(cfg.weapon) ? -90 : REST_ANGLE[cfg.weapon] === undefined ? 0 : -90;
      p.handFront = [29.5, 38.5];
      p.fx = f === 0 ? [['gold', 33, 26, 1]] : [['gold', 15, 24, 1], ['gold', 34, 20, 0]];
      p.wingUp = f === 1;
      break;
    }
    case 'slump': {
      p.legs = 'sit';
      p.b = f === 0 ? 0 : 1;
      p.headDy = 2;
      p.headDx = 1;
      p.eyes = 'down';
      p.mouth = 'frown';
      p.handFront = [28.5, 40 + p.b];
      p.handBack = [21.5, 40 + p.b];
      p.wAngle = LONG_WEAPONS.has(cfg.weapon) ? -72 : rest + 10;
      p.fx = f === 0 ? [['sweat', 33, 19 + p.b]] : [['gloom', 31, 8], ['sweat', 33, 21 + p.b]];
      break;
    }
    case 'victory': {
      const fr = [
        { b: 2, oy: 0, hf: [30.5, 37.5], a: rest, eyes: 'happy', mouth: 'smile' },
        { b: 0, oy: -4, hf: [31.5, 25.5], a: -90, eyes: 'happy', mouth: 'open' },
        { b: 0, oy: -5, hf: [31.5, 25], a: -84, eyes: 'happy', mouth: 'open', fx: true },
        { b: 1, oy: -1, hf: [31.5, 27], a: -90, eyes: 'happy', mouth: 'smile' },
      ][f];
      p.b = fr.b;
      p.oy = fr.oy;
      p.eyes = fr.eyes;
      p.mouth = fr.mouth;
      p.handFront = [fr.hf[0], fr.hf[1] + (f === 0 ? p.b : 0)];
      p.handBack = f === 0 ? [18.5, 37.5 + p.b] : [17.5, 30];
      p.wAngle = cfg.weapon ? (visitor && !LONG_WEAPONS.has(cfg.weapon) ? fr.a + 30 : fr.a) : 0;
      p.sway = f === 1 ? 1 : f === 2 ? -1 : 0;
      p.wingUp = f % 2 === 1;
      if (cfg.offhand === 'bird' && f > 0) p.birdFly = [[0, 0], [14, 16], [13, 13], [16, 17]][f];
      if (fr.fx) p.fx = [['gold', 12, 10, 2], ['gold', 37, 8, 1], ['gold', 9, 22, 1], ['gold', 39, 20, 2]];
      if (f === 0) p.legs = { l: [-1, 0, 0], r: [1, 0, 0] };
      break;
    }
    default:
      throw new Error(`unknown animation ${anim}`);
  }
  return p;
}

// ---------------------------------------------------------------------------
// Frame assembly
// ---------------------------------------------------------------------------

/** The upper body sits one px higher than the pose tables (longer legs). */
function liftUpper(pose) {
  return {
    ...pose,
    b: pose.b - 1,
    handFront: [pose.handFront[0], pose.handFront[1] - 1],
    handBack: [pose.handBack[0], pose.handBack[1] - 1],
    birdFly: pose.birdFly ? [pose.birdFly[0], pose.birdFly[1] - 1] : undefined,
    fx: pose.fx.map(([k, x, y, sz]) => [k, x, y - 1, sz]),
  };
}

function composeCharacter(cfg, rawPose) {
  const pose = liftUpper(rawPose);
  const { frame, layer } = layered();
  const ne = pose.facing === 'ne';
  const heads = drawHead(cfg, pose);
  const hasBird = cfg.offhand === 'bird';
  const arm = (side) => layer((L) => drawArm(L, cfg, pose, side));
  const handOnly = (side) =>
    layer((L) => {
      const col = bodyColors(cfg);
      const hand = side === 'back' ? pose.handBack : pose.handFront;
      const hx = Math.round(hand[0] - 1);
      const hy = Math.round(hand[1] - 0.5);
      setp(L, hx, hy, col.hand[4]);
      setp(L, hx + 1, hy, col.hand[3]);
      setp(L, hx, hy + 1, col.hand[3]);
      setp(L, hx + 1, hy + 1, col.hand[2]);
    });
  if (!ne) {
    layer((L) => over(L, heads.behind));
    if (cfg.offhand === 'pack' || cfg.offhand === 'bedroll') layer((L) => drawBackItem(L, cfg, pose, false));
    arm('back');
    layer((L) => drawLegs(L, cfg, pose));
    layer((L) => drawTorso(L, cfg, pose));
    layer((L) => drawTorsoFront(L, cfg, pose), { outline: cfg.body !== 'robe' });
    layer((L) => drawShoulders(L, cfg, pose));
    if (!['pack', 'bedroll', 'bird'].includes(cfg.offhand ?? '') && rawPose.legs !== 'sit') layer((L) => drawOffhand(L, cfg, pose, false));
    handOnly('back');
    layer((L) => over(L, heads.head));
    layer((L) => over(L, heads.top));
    arm('front');
    layer((L) => drawWeapon(L, cfg, pose));
    handOnly('front');
    if (hasBird) layer((L) => drawBird(L, pose, false));
  } else {
    layer((L) => drawWeapon(L, cfg, pose));
    if (!['pack', 'bedroll', 'bird'].includes(cfg.offhand ?? '')) layer((L) => drawOffhand(L, cfg, pose, true));
    arm('front');
    layer((L) => drawLegs(L, cfg, pose));
    layer((L) => drawTorso(L, cfg, pose));
    layer((L) => drawTorsoFront(L, cfg, pose), { outline: cfg.body !== 'robe' });
    layer((L) => drawShoulders(L, cfg, pose));
    layer((L) => over(L, heads.behind));
    layer((L) => over(L, heads.head));
    layer((L) => over(L, heads.top));
    if (cfg.offhand === 'pack' || cfg.offhand === 'bedroll') layer((L) => drawBackItem(L, cfg, pose, true));
    arm('back');
    if (hasBird) layer((L) => drawBird(L, pose, true));
  }
  layer((L) => drawFx(L, pose.fx), { outline: false });
  if (!pose.oy) return frame;
  const shifted = newBuf(CHAR_FRAME, CHAR_FRAME);
  over(shifted, frame, 0, pose.oy);
  return shifted;
}

/** Lying on a bed/cot whose top is 6px above the floor: head on the pillow (upper left), blanket to the feet. */
/**
 * Lying on a bed/cot whose top is SLEEP_Z px above the floor, along grid x: head on the pillow (upper
 * left), an iso-rendered blanket (crest for knights) over the body. Anchor = the bed's footprint centre.
 */
const SLEEP_Z = 6;
function composeSleeper(cfg, f) {
  const { frame, layer } = layered();
  const [px, py] = project(-0.62, 0, SLEEP_Z + 4.5);
  const pose = { facing: 'se', b: 0, headDx: CHAR_ANCHOR.x + px - 24.5, headDy: CHAR_ANCHOR.y + py - 23.5, eyes: 'blink', mouth: 'neutral', sway: 0 };
  const heads = drawHead(cfg, pose);
  const blanket = cfg.visitor ? bodyColors(cfg).torso : M.crest;
  layer((L) => over(L, heads.behind));
  layer((L) => over(L, heads.head));
  if (cfg.head === 'horned') layer((L) => over(L, heads.top));
  layer((L) => {
    const s = new IsoScene();
    const lift = f === 1 ? 0.6 : 0;
    const six = (k) => clamp(Math.round((k * 5) / 6), 0, 5);
    const fold = (hit) => (hit.face === 'top' && hit.u < -0.3 ? 1 : 0);
    s.box(-0.42, 0.84, -0.33, 0.33, SLEEP_Z, SLEEP_Z + 1.5, (hit) => blanket[six(faceIndex(hit) + fold(hit))]);
    s.ellipsoid(0.22, 0, SLEEP_Z + 1.5, 0.56, 0.24, 2.6 + lift, (hit) => blanket[six(faceIndex(hit))], { zMin: SLEEP_Z + 1.5 });
    const r = s.render(CHAR_FRAME, CHAR_FRAME, CHAR_ANCHOR.x, CHAR_ANCHOR.y);
    over(L, r.buf);
  });
  layer(
    (L) =>
      drawFx(L, f === 0 ? [['z', 26, 21, 1]] : [['z', 29, 15, 2], ['z', 25, 22, 1]]),
    { outline: false },
  );
  return frame;
}

export function drawCharacterFrame(cfg, anim, f) {
  if (anim === 'sleep') return composeSleeper(cfg, f);
  return composeCharacter(cfg, poseFor(cfg, anim, f));
}

const isNeutral = (c) => cA(c) > 0 && cR(c) === cG(c) && cG(c) === cB(c);

/** Full 288×384 sheet: row strips per CHAR_ROWS, unused cells clear. Throws if a stray neutral pixel appears. */
export function buildCharacterSheet(cfg) {
  const sheet = newBuf(CHAR_FRAME * CHAR_COLS, CHAR_FRAME * CHAR_ROWS.length);
  const crestSet = new Set(CREST);
  CHAR_ROWS.forEach(([anim, frames], row) => {
    for (let f = 0; f < frames; f++) {
      const fr = drawCharacterFrame(cfg, anim, f);
      over(sheet, fr, f * CHAR_FRAME, row * CHAR_FRAME);
    }
  });
  for (const c of sheet.px) {
    if (!isNeutral(c)) continue;
    if (cfg.visitor || !crestSet.has(c)) throw new Error(`${cfg.key}: stray neutral pixel ${cR(c)}`);
  }
  return sheet;
}

/** 96×96 bust: the idle frame's head and shoulders at 3×. */
export function buildPortrait(cfg) {
  const fr = drawCharacterFrame(cfg, 'idle', 0);
  return cropBuf(fr, 8, 7, 32, 32).scaled(3);
}

export function characterConfigs() {
  const list = [];
  for (const [archetype, def] of Object.entries(KNIGHT_DEFS)) {
    for (const gender of ['male', 'female']) {
      list.push({ kind: 'knight', key: `knight-${archetype.replace('_', '-')}-${gender}`, archetype, gender, look: def[gender], ...def });
    }
  }
  for (const [look, def] of Object.entries(VISITOR_DEFS)) {
    for (const gender of ['male', 'female']) {
      list.push({ kind: 'visitor', visitor: true, key: `visitor-${look}-${gender}`, lookKey: look, gender, look: def[gender], ...def });
    }
  }
  return list;
}

// ============================================================================
// ISO atlas spec list
// ============================================================================

const FLOOR_RECT = { x: ORIGIN[0] - 16, y: ORIGIN[1], w: TILE_W, h: TILE_H };
// Sort keys: footprint-centre depth (gx + fw/2) + (gy + fh/2) + zOffset. Floors, rugs, shadows and the
// back walls get large negative offsets so they always draw before anything standing in the room.
const Z_FLOOR = -100;
const Z_EDGE = -99;
const Z_FLAT = -90;
const Z_SHADOW = -80;
const Z_WALL = -60;
const Z_ON_WALL = -40;

const TABLE_SEATS = (pose) =>
  [
    [1.5, -0.5, 'sw'],
    [-0.5, 0.5, 'se'],
    [0.5, 2.5, 'ne'],
    [2.5, 1.5, 'nw'],
    [0.5, -0.5, 'sw'],
    [1.5, 2.5, 'ne'],
    [-0.5, 1.5, 'se'],
    [2.5, 0.5, 'nw'],
  ].map(([dx, dy, facing]) => ({ dx, dy, facing, pose }));

function isoSpecs() {
  const floor = (key, tile) => ({ key, footprint: [1, 1], zOffset: Z_FLOOR, tileable: true, fixedRect: FLOOR_RECT, draw: () => floorOnCanvas(tile) });
  const specs = [
    floor('floor_stone_a', drawStoneFloor({ seed: 3 })),
    floor('floor_stone_b', drawStoneFloor({ seed: 7, splitU: [0.5], tones: [0, 0, 0, 0, -1, 0] })),
    floor('floor_stone_c', drawStoneFloor({ seed: 11, splitU: [0.5], splitV: [0.5], tones: [0, 0, 0, -1, 0, 0, 0, 0, -1] })),
    floor('floor_stone_d', drawStoneFloor({ seed: 19, crack: [[0.12, 0.58], [0.34, 0.5], [0.5, 0.62], [0.66, 0.56], [0.8, 0.66]] })),
    floor('floor_wood_a', drawWoodFloor({ seed: 5, tones: [0, -1, 0, 0, 1, 0, -1, 0] })),
    floor('floor_wood_b', drawWoodFloor({ seed: 9, tones: [-1, 0, 0, 1, 0, 0, 0, -1] })),
    { key: 'floor_edge_x', footprint: [1, 1], zOffset: Z_EDGE, draw: () => floorEdgeScene('x') },
    { key: 'floor_edge_y', footprint: [1, 1], zOffset: Z_EDGE, draw: () => floorEdgeScene('y') },
    { key: 'wall_n', footprint: [1, 1], zOffset: Z_WALL, mount: 'n', draw: () => wallScene('n', WALL_H) },
    { key: 'wall_w', footprint: [1, 1], zOffset: Z_WALL, mount: 'w', draw: () => wallScene('w', WALL_H) },
    { key: 'wall_n_short', footprint: [1, 1], zOffset: Z_WALL, mount: 'n', draw: () => wallScene('n', WALL_SHORT_H) },
    { key: 'wall_w_short', footprint: [1, 1], zOffset: Z_WALL, mount: 'w', draw: () => wallScene('w', WALL_SHORT_H) },
    { key: 'wall_n_window', footprint: [1, 1], zOffset: Z_WALL, mount: 'n', draw: () => wallScene('n', WALL_H, windowTexture) },
    { key: 'wall_w_window', footprint: [1, 1], zOffset: Z_WALL, mount: 'w', draw: () => wallScene('w', WALL_H, windowTexture) },
    { key: 'door_n', footprint: [1, 1], zOffset: Z_WALL, mount: 'n', draw: () => wallScene('n', WALL_H, doorTexture) },
    { key: 'door_w', footprint: [1, 1], zOffset: Z_WALL, mount: 'w', draw: () => wallScene('w', WALL_H, doorTexture) },
    { key: 'wall_corner', footprint: [1, 1], zOffset: Z_WALL + 0.5, draw: () => cornerScene(WALL_H) },
    { key: 'wall_corner_short', footprint: [1, 1], zOffset: Z_WALL + 0.5, draw: () => cornerScene(WALL_SHORT_H) },
    { key: 'banner_n', footprint: [1, 1], zOffset: Z_ON_WALL, mount: 'n', tint: true, draw: () => bannerScene('n') },
    { key: 'banner_w', footprint: [1, 1], zOffset: Z_ON_WALL, mount: 'w', tint: true, draw: () => bannerScene('w') },
    { key: 'torch_n', footprint: [1, 1], zOffset: Z_ON_WALL, mount: 'n', frames: 4, fps: 8, draw: (f) => torchScene('n', f, 4) },
    { key: 'torch_w', footprint: [1, 1], zOffset: Z_ON_WALL, mount: 'w', frames: 4, fps: 8, draw: (f) => torchScene('w', f, 4) },
    { key: 'rug', footprint: [2, 2], zOffset: Z_FLAT, draw: () => rugCanvas(2, 2) },
    { key: 'rug_large', footprint: [4, 4], zOffset: Z_FLAT, draw: () => rugCanvas(4, 4) },
    { key: 'char_shadow', footprint: [1, 1], zOffset: Z_SHADOW, draw: shadowCanvas },
    (() => {
      const { c, pins } = questBoardScene();
      return { key: 'quest_board', footprint: [1, 1], pins, slots: [{ dx: 0.5, dy: 1.5, facing: 'ne', pose: 'idle' }], draw: () => c };
    })(),
    { key: 'quest_scroll', footprint: [1, 1], anchorAt: [0, 0], decal: true, draw: () => questScroll(false) },
    { key: 'quest_scroll_urgent', footprint: [1, 1], anchorAt: [0, 0], decal: true, draw: () => questScroll(true) },
    { key: 'war_table', footprint: [2, 2], slots: TABLE_SEATS('work'), draw: warTableScene },
    { key: 'council_table', footprint: [2, 2], slots: TABLE_SEATS('idle'), draw: councilTableScene },
    { key: 'chair_se', footprint: [1, 1], slots: [{ dx: 0.5, dy: 0.5, facing: 'se', pose: 'slump' }], draw: () => chairScene('se') },
    { key: 'chair_sw', footprint: [1, 1], slots: [{ dx: 0.5, dy: 0.5, facing: 'sw', pose: 'slump' }], draw: () => chairScene('sw') },
    { key: 'chair_ne', footprint: [1, 1], occupantBehind: true, slots: [{ dx: 0.5, dy: 0.5, facing: 'ne', pose: 'slump' }], draw: () => chairScene('ne') },
    { key: 'chair_nw', footprint: [1, 1], occupantBehind: true, slots: [{ dx: 0.5, dy: 0.5, facing: 'nw', pose: 'slump' }], draw: () => chairScene('nw') },
    { key: 'bed', footprint: [2, 1], slots: [{ dx: 1, dy: 0.5, facing: 'se', pose: 'sleep' }], draw: bedScene },
    {
      key: 'infirmary_cot',
      footprint: [2, 1],
      slots: [
        { dx: 1, dy: 0.5, facing: 'se', pose: 'sleep' },
        { dx: 1.68, dy: 0.5, facing: 'se', pose: 'slump' },
      ],
      draw: cotScene,
    },
    { key: 'forge_hearth', footprint: [1, 1], frames: 4, fps: 6, draw: (f) => hearthScene(f, 4) },
    { key: 'anvil', footprint: [1, 1], slots: [{ dx: -0.5, dy: 0.5, facing: 'se', pose: 'work' }], draw: anvilScene },
    { key: 'shrine_altar', footprint: [1, 1], frames: 4, fps: 5, slots: [{ dx: 0.5, dy: 1.5, facing: 'ne', pose: 'kneel' }], draw: (f) => altarScene(f, 4) },
    {
      key: 'tavern_table',
      footprint: [1, 1],
      slots: [
        { dx: 0.5, dy: -0.5, facing: 'sw', pose: 'slump' },
        { dx: -0.5, dy: 0.5, facing: 'se', pose: 'slump' },
        { dx: 1.5, dy: 0.5, facing: 'nw', pose: 'slump' },
        { dx: 0.5, dy: 1.5, facing: 'ne', pose: 'slump' },
      ],
      draw: tavernTableScene,
    },
    { key: 'stool', footprint: [1, 1], slots: [{ dx: 0.5, dy: 0.5, facing: 'se', pose: 'slump' }], draw: stoolScene },
    {
      key: 'bar_counter',
      footprint: [2, 1],
      slots: [
        { dx: 0.5, dy: 1.5, facing: 'ne', pose: 'idle' },
        { dx: 1.5, dy: 1.5, facing: 'ne', pose: 'idle' },
      ],
      draw: barCounterScene,
    },
    { key: 'brazier', footprint: [1, 1], frames: 4, fps: 8, draw: (f) => brazierScene(f, 4) },
    { key: 'crates', footprint: [1, 1], draw: cratesScene },
    { key: 'barrel', footprint: [1, 1], draw: barrelScene },
  ];
  return specs;
}

export function buildIsoAtlas() {
  const entries = isoSpecs().map(buildEntry);
  return packAtlas(entries, 512);
}

export { P, PAL, CREST, newBuf, over, cropBuf, flipX, boundsOf };

// ============================================================================
// Champion marks: golden floor circle (4f, runes turning) + floating sigil (2f)
// ============================================================================

function championCircle(f, n) {
  const W = 34;
  const H = 18;
  const c = newBuf(W, H);
  const cx = W / 2;
  const cy = H / 2;
  const G = M.gold;
  const glowCol = hex('#ffd36e');
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const dOut = Math.hypot(dx / 15, dy / 7.5);
      const dIn = Math.hypot(dx / 12.4, dy / 6.2);
      if (dOut <= 1 && dIn >= 1) {
        // Ring lit from the top left; four rune marks turning a quarter of their spacing per frame.
        const ang = Math.atan2(dy * 2, dx);
        let k = dy < 0 ? (dx < 0 ? 4 : 3) : dx < 0 ? 3 : 2;
        const turn = (f / n) * (Math.PI / 2);
        for (let r = 0; r < 4; r++) {
          const a = r * (Math.PI / 2) + turn;
          const d = Math.abs(((ang - a + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
          if (d < 0.16) k = 5;
        }
        c.px[y * W + x] = G[k];
      } else if (dIn < 0.9) {
        const band = P.band(clamp(1 - dIn, 0, 1) * 0.9 + 0.1 * Math.sin((f / n) * Math.PI * 2), 3, x, y, 0.4);
        if (band > 0) c.px[y * W + x] = withAlpha(glowCol, band === 1 ? 46 : 70);
      }
    }
  }
  return c;
}

function championSigil(f) {
  const W = 13;
  const H = 16;
  const c = newBuf(W, H);
  const cx = 6.5;
  const cy = 8.5 - f;
  const G = M.gold;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const d = Math.abs(dx) / 4.6 + Math.abs(dy) / 6.2;
      if (d > 1) continue;
      let k = dx < 0 ? (dy < 0 ? 5 : 3) : dy < 0 ? 4 : 2;
      if (d < 0.5) k = Math.abs(dx) / 2.3 + Math.abs(dy) / 3.1 < 0.5 ? 5 : dx < 0 ? 1 : 0;
      c.px[y * W + x] = G[k];
    }
  }
  outlineWith(c, darkOf(G[0], 0.7));
  if (f === 1) {
    sparkle(c, 3, 3, 1, FX.spark);
  }
  return c;
}

export function buildChampionMarks() {
  const circles = [0, 1, 2, 3].map((f) => championCircle(f, 4));
  const sigils = [0, 1].map((f) => championSigil(f));
  const W = circles[0].w * 4 + 1 + sigils[0].w * 2;
  const H = Math.max(circles[0].h, sigils[0].h);
  const sheet = newBuf(W, H);
  circles.forEach((b, f) => over(sheet, b, f * b.w, 0));
  const sx = circles[0].w * 4 + 1;
  sigils.forEach((b, f) => over(sheet, b, sx + f * b.w, 0));
  const json = {
    circle: { x: 0, y: 0, w: circles[0].w, h: circles[0].h, frames: 4, fps: 6, anchor: { x: circles[0].w / 2, y: circles[0].h / 2 } },
    sigil: { x: sx, y: 0, w: sigils[0].w, h: sigils[0].h, frames: 2, fps: 2, anchor: { x: Math.floor(sigils[0].w / 2), y: sigils[0].h } },
  };
  return { sheet, json, size: { w: W, h: H } };
}

// ============================================================================
// Output
// ============================================================================

/**
 * Writes every guild asset under `outDir` (src/assets/sprites/guild). `encodePng(w, h, rgba)` is the
 * generator's deterministic encoder; `write(path, data)` writes a file.
 */
export function writeGuildArt(outDir, encodePng, write) {
  const png = (b) => encodePng(b.w, b.h, b.rgba());
  const json = (o) => `${JSON.stringify(o, null, 2)}\n`;

  const iso = buildIsoAtlas();
  write(`${outDir}/iso-tiles.png`, png(iso.sheet));
  write(
    `${outDir}/iso-tiles.json`,
    json({
      meta: { app: 'hermes-guild-iso-v1', version: '1.0.0', image: 'iso-tiles.png', format: 'RGBA8888', size: iso.size, tile: { w: TILE_W, h: TILE_H }, scale: 2 },
      tiles: iso.json,
    }),
  );

  const marks = buildChampionMarks();
  write(`${outDir}/champion-marks.png`, png(marks.sheet));
  write(
    `${outDir}/champion-marks.json`,
    json({ meta: { app: 'hermes-guild-marks-v1', version: '1.0.0', image: 'champion-marks.png', format: 'RGBA8888', size: marks.size, scale: 2 }, marks: marks.json }),
  );

  const animations = {};
  CHAR_ROWS.forEach(([name, frames, fps, loop], row) => {
    animations[name] = { row, frames, fps, loop };
  });
  write(
    `${outDir}/character-layout.json`,
    json({
      meta: {
        app: 'hermes-guild-character-v1',
        version: '1.0.0',
        format: 'RGBA8888',
        size: { w: CHAR_FRAME * CHAR_COLS, h: CHAR_FRAME * CHAR_ROWS.length },
        frameSize: { w: CHAR_FRAME, h: CHAR_FRAME },
        anchor: CHAR_ANCHOR,
        portraitSize: { w: 96, h: 96 },
        sleepZ: SLEEP_Z,
        scale: 2,
      },
      animations,
    }),
  );

  const sizes = [];
  for (const cfg of characterConfigs()) {
    const sheet = buildCharacterSheet(cfg);
    const portrait = buildPortrait(cfg);
    const a = png(sheet);
    const b = png(portrait);
    write(`${outDir}/characters/${cfg.key}.png`, a);
    write(`${outDir}/characters/${cfg.key}-portrait.png`, b);
    sizes.push(`${cfg.key} ${a.length}B`);
  }
  return { iso: iso.size, marks: marks.size, characters: sizes };
}
