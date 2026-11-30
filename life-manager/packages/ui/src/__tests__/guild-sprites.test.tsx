import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  CHAMPION_MARKS,
  CHARACTER_ANIMATIONS,
  CHARACTER_SHEET_LAYOUT,
  characterPoseFor,
  CREST_NEUTRAL_LEVELS,
  crestTintColor,
  GUILD_GENDERS,
  GUILD_KNIGHT_ARCHETYPES,
  ISO_TILE_ATLAS,
  ISO_TILE_KEYS,
  ISO_TILES_SHEET_SIZE,
  ISO_TILES_SHEET_URL,
  isoDrawPosition,
  isoFacingForStep,
  isoSortKey,
  isoTileStyle,
  isoToScreen,
  KNIGHT_PLACEHOLDERS,
  normalizeSpriteDescriptor,
  PixelSprite,
  tintCrestPixels,
  VISITOR_LOOKS,
  VISITOR_PLACEHOLDERS,
  type GuildCharacterPlaceholder,
  type IsoTileKey,
} from '../index';
import type { MockCanvas2DContext } from '../test-setup';

const HERE = dirname(fileURLToPath(import.meta.url));
const UI_ROOT = resolve(HERE, '../..');

function assetPath(url: string): string {
  if (url.startsWith('file://')) return fileURLToPath(url);
  const pathname = url.startsWith('http') ? new URL(url).pathname : url;
  if (pathname.startsWith('/@fs/')) return pathname.slice('/@fs'.length);
  return resolve(UI_ROOT, `.${pathname}`);
}

interface DecodedPng {
  width: number;
  height: number;
  rgba: Buffer;
}

function decodePng(filePath: string): DecodedPng {
  const buf = readFileSync(filePath);
  expect(Array.from(buf.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  expect(buf[24]).toBe(8);
  expect(buf[25]).toBe(6); // RGBA8888
  const idat: Buffer[] = [];
  let offset = 8;
  while (offset < buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    if (type === 'IDAT') idat.push(buf.subarray(offset + 8, offset + 8 + len));
    if (type === 'IEND') break;
    offset += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  expect(raw.length).toBe(height * (1 + stride));
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    expect(raw[y * (1 + stride)]).toBe(0); // the generator writes filter type 0 only
    raw.copy(rgba, y * stride, y * (1 + stride) + 1, (y + 1) * (1 + stride));
  }
  return { width, height, rgba };
}

function cell(png: DecodedPng, x: number, y: number, w: number, h: number): Buffer {
  const out = Buffer.alloc(w * h * 4);
  for (let row = 0; row < h; row++) {
    const start = ((y + row) * png.width + x) * 4;
    png.rgba.copy(out, row * w * 4, start, start + w * 4);
  }
  return out;
}

function alphaSum(bytes: Buffer): number {
  let sum = 0;
  for (let i = 3; i < bytes.length; i += 4) sum += bytes[i]!;
  return sum;
}

/** Counts opaque crest-neutral pixels and any other exactly-neutral (r = g = b) pixels. */
function neutralCounts(bytes: Buffer): { crest: number; stray: number } {
  let crest = 0;
  let stray = 0;
  for (let i = 0; i < bytes.length; i += 4) {
    if (bytes[i + 3] === 0) continue;
    const r = bytes[i]!;
    if (r !== bytes[i + 1] || r !== bytes[i + 2]) continue;
    if (bytes[i + 3] === 255 && CREST_NEUTRAL_LEVELS.includes(r)) crest++;
    else stray++;
  }
  return { crest, stray };
}

const PNG_TEST_TIMEOUT_MS = 30_000;

/** Every piece the Guild contract asks for (Art section). */
const CONTRACT_TILE_KEYS: IsoTileKey[] = [
  'floor_stone_a',
  'floor_stone_b',
  'floor_stone_c',
  'floor_stone_d',
  'floor_wood_a',
  'floor_wood_b',
  'floor_edge_x',
  'floor_edge_y',
  'wall_n',
  'wall_w',
  'wall_n_short',
  'wall_w_short',
  'wall_n_window',
  'wall_w_window',
  'door_n',
  'door_w',
  'wall_corner',
  'wall_corner_short',
  'banner_n',
  'banner_w',
  'torch_n',
  'torch_w',
  'brazier',
  'rug',
  'rug_large',
  'char_shadow',
  'quest_board',
  'quest_scroll',
  'quest_scroll_urgent',
  'war_table',
  'council_table',
  'chair_se',
  'chair_sw',
  'chair_ne',
  'chair_nw',
  'bed',
  'infirmary_cot',
  'forge_hearth',
  'anvil',
  'shrine_altar',
  'tavern_table',
  'stool',
  'bar_counter',
  'crates',
  'barrel',
];

const FACINGS = ['se', 'sw', 'ne', 'nw'];
const POSES = ['idle', 'work', 'kneel', 'sleep', 'slump'];

function allPlaceholders(): GuildCharacterPlaceholder[] {
  return [
    ...GUILD_KNIGHT_ARCHETYPES.flatMap((a) => GUILD_GENDERS.map((g) => KNIGHT_PLACEHOLDERS[a][g])),
    ...VISITOR_LOOKS.flatMap((l) => GUILD_GENDERS.map((g) => VISITOR_PLACEHOLDERS[l][g])),
  ];
}

describe('Guild art — isometric hall atlas', () => {
  it('iso-tiles.png: every contract piece in bounds, anchors inside rects, no overlaps, distinct animation frames', () => {
    const png = decodePng(assetPath(ISO_TILES_SHEET_URL));
    expect({ w: png.width, h: png.height }).toEqual(ISO_TILES_SHEET_SIZE);
    expect([...ISO_TILE_KEYS].sort()).toEqual([...CONTRACT_TILE_KEYS].sort());

    const boxes = ISO_TILE_KEYS.map((key) => ({ key, ...ISO_TILE_ATLAS[key], fullW: ISO_TILE_ATLAS[key].w * (ISO_TILE_ATLAS[key].frames ?? 1) }));
    for (const box of boxes) {
      expect(box.x, `${box.key} x`).toBeGreaterThanOrEqual(0);
      expect(box.y, `${box.key} y`).toBeGreaterThanOrEqual(0);
      expect(box.x + box.fullW, `${box.key} right edge`).toBeLessThanOrEqual(png.width);
      expect(box.y + box.h, `${box.key} bottom edge`).toBeLessThanOrEqual(png.height);
      expect(box.anchor.x, `${box.key} anchor x`).toBeGreaterThanOrEqual(0);
      expect(box.anchor.x, `${box.key} anchor x`).toBeLessThan(box.w);
      expect(box.anchor.y, `${box.key} anchor y`).toBeGreaterThanOrEqual(0);
      expect(box.anchor.y, `${box.key} anchor y`).toBeLessThan(box.h);
      expect(Number.isInteger(box.anchor.x) && Number.isInteger(box.anchor.y), `${box.key} integer anchor`).toBe(true);
      expect(box.footprint.w, `${box.key} footprint`).toBeGreaterThanOrEqual(1);
      expect(box.footprint.h, `${box.key} footprint`).toBeGreaterThanOrEqual(1);
      const frames = Array.from({ length: box.frames ?? 1 }, (_, f) => cell(png, box.x + f * box.w, box.y, box.w, box.h));
      frames.forEach((bytes, f) => {
        expect(alphaSum(bytes), `${box.key}[${f}] blank`).toBeGreaterThan(0);
        if (f > 0) expect(bytes.equals(frames[f - 1]!), `${box.key}[${f}] repeats`).toBe(false);
      });
      // Only crest-tinted entries carry crest greys; nothing in the atlas has other exact neutrals.
      const neutral = neutralCounts(Buffer.concat(frames));
      expect(neutral.stray, `${box.key} stray neutral pixels`).toBe(0);
      if (box.tint === 'crest') expect(neutral.crest, `${box.key} crest pixels`).toBeGreaterThan(20);
      else expect(neutral.crest, `${box.key} untinted entry has crest greys`).toBe(0);
      for (const slot of box.slots ?? []) {
        expect(FACINGS, `${box.key} slot facing`).toContain(slot.facing);
        expect(POSES, `${box.key} slot pose`).toContain(slot.pose);
      }
    }
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        const overlap = a.x < b.x + b.fullW && b.x < a.x + a.fullW && a.y < b.y + b.h && b.y < a.y + a.h;
        expect(overlap, `${a.key} overlaps ${b.key}`).toBe(false);
      }
    }
  }, PNG_TEST_TIMEOUT_MS);

  it('floors are 32×16 diamonds that tessellate; walls mount on edges; furniture carries seats and pins', () => {
    const png = decodePng(assetPath(ISO_TILES_SHEET_URL));
    for (const key of ['floor_stone_a', 'floor_stone_b', 'floor_stone_c', 'floor_stone_d', 'floor_wood_a', 'floor_wood_b'] as const) {
      const t = ISO_TILE_ATLAS[key];
      expect([t.w, t.h, t.anchor.x, t.anchor.y, t.tileable], key).toEqual([32, 16, 16, 8, true]);
      // Opaque exactly on the 2:1 diamond (rows 2, 6, … 30, 30, … 2 px wide), clear outside it.
      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 32; x++) {
          const inside = Math.abs(x + 0.5 - 16) / 16 + Math.abs(y + 0.5 - 8) / 8 <= 1;
          const a = png.rgba[((t.y + y) * png.width + t.x + x) * 4 + 3]!;
          expect(a > 0, `${key} (${x},${y})`).toBe(inside);
        }
      }
    }
    for (const key of ['wall_n', 'wall_n_short', 'wall_n_window', 'door_n', 'banner_n', 'torch_n'] as const) expect(ISO_TILE_ATLAS[key].mount, key).toBe('n');
    for (const key of ['wall_w', 'wall_w_short', 'wall_w_window', 'door_w', 'banner_w', 'torch_w'] as const) expect(ISO_TILE_ATLAS[key].mount, key).toBe('w');
    expect(ISO_TILE_ATLAS.wall_n_short.h).toBeLessThan(ISO_TILE_ATLAS.wall_n.h / 2);

    for (const key of ['war_table', 'council_table'] as const) {
      const seats = ISO_TILE_ATLAS[key].slots ?? [];
      expect(seats, key).toHaveLength(8);
      expect(ISO_TILE_ATLAS[key].footprint).toEqual({ w: 2, h: 2 });
      // The first four seats sit on four different sides.
      expect(new Set(seats.slice(0, 4).map((s) => s.facing)).size, key).toBe(4);
      // Seats are on tile centres outside the footprint.
      for (const s of seats) {
        expect(Math.abs((s.dx % 1) - 0.5) < 1e-9 || Math.abs((s.dx % 1) + 0.5) < 1e-9, `${key} seat dx`).toBe(true);
        const outside = s.dx < 0 || s.dx > 2 || s.dy < 0 || s.dy > 2;
        expect(outside, `${key} seat outside`).toBe(true);
      }
    }
    expect(ISO_TILE_ATLAS.bed.slots?.[0]).toMatchObject({ pose: 'sleep' });
    expect(ISO_TILE_ATLAS.shrine_altar.slots?.[0]).toMatchObject({ pose: 'kneel', facing: 'ne' });
    expect(ISO_TILE_ATLAS.anvil.slots?.[0]).toMatchObject({ pose: 'work', facing: 'se' });
    for (const key of ['forge_hearth', 'shrine_altar', 'torch_n', 'torch_w', 'brazier'] as const) {
      expect(ISO_TILE_ATLAS[key].frames ?? 1, `${key} frames`).toBeGreaterThanOrEqual(2);
      expect(ISO_TILE_ATLAS[key].frames ?? 1, `${key} frames`).toBeLessThanOrEqual(4);
    }
    const board = ISO_TILE_ATLAS.quest_board;
    expect(board.pins?.length).toBe(6);
    for (const pin of board.pins ?? []) {
      expect(pin.x).toBeGreaterThanOrEqual(0);
      expect(pin.x).toBeLessThan(board.w);
      expect(pin.y).toBeGreaterThanOrEqual(0);
      expect(pin.y).toBeLessThan(board.h);
    }
    expect(ISO_TILE_ATLAS.quest_scroll.decal).toBe(true);
    expect(ISO_TILE_ATLAS.chair_ne.occupantBehind).toBe(true);
    expect(ISO_TILE_ATLAS.chair_se.occupantBehind).toBeUndefined();
  }, PNG_TEST_TIMEOUT_MS);

  it('placement helpers: floor points, draw positions, sort keys and facings', () => {
    expect(isoToScreen(0, 0)).toEqual({ x: 0, y: 0 });
    expect(isoToScreen(1, 0)).toEqual({ x: 16, y: 8 });
    expect(isoToScreen(0, 1)).toEqual({ x: -16, y: 8 });
    // A floor tile's bitmap top-left sits 16 px left of its north corner.
    expect(isoDrawPosition('floor_stone_a', 3, 2)).toEqual({ x: (3 - 2) * 16 - 16, y: (3 + 2) * 8 });
    const bed = ISO_TILE_ATLAS.bed;
    expect(isoDrawPosition('bed', 1, 1)).toEqual({ x: (2 - 1.5) * 16 - bed.anchor.x, y: (2 + 1.5) * 8 - bed.anchor.y });
    // Walls draw before anything standing in the room; floors before walls.
    expect(isoSortKey(0, 0, { w: 1, h: 1 }, ISO_TILE_ATLAS.wall_n.zOffset)).toBeLessThan(isoSortKey(0, 0));
    expect(isoSortKey(9, 9, { w: 1, h: 1 }, ISO_TILE_ATLAS.floor_stone_a.zOffset)).toBeLessThan(isoSortKey(0, 0, { w: 1, h: 1 }, ISO_TILE_ATLAS.wall_n.zOffset));
    // A knight south of a 2×2 table is in front of it, one north of it behind.
    expect(isoSortKey(5, 7)).toBeGreaterThan(isoSortKey(5, 5, { w: 2, h: 2 }));
    expect(isoSortKey(5, 4)).toBeLessThan(isoSortKey(5, 5, { w: 2, h: 2 }));
    expect([isoFacingForStep(1, 0), isoFacingForStep(0, -1), isoFacingForStep(0, 1), isoFacingForStep(-1, 0)]).toEqual(['se', 'ne', 'sw', 'nw']);
    expect(characterPoseFor('walk', 'sw')).toEqual({ animation: 'walk_se', flipX: true });
    expect(characterPoseFor('walk', 'nw')).toEqual({ animation: 'walk_ne', flipX: true });
    expect(characterPoseFor('work', 'se')).toEqual({ animation: 'work', flipX: false });
    expect(characterPoseFor('idle', 'ne')).toEqual({ animation: 'walk_ne', flipX: false, holdFrame: 0 });
    expect(characterPoseFor('kneel', 'ne')).toEqual({ animation: 'kneel', flipX: false });

    const style = isoTileStyle('torch_n', { scale: 2, frame: 1 });
    const torch = ISO_TILE_ATLAS.torch_n;
    expect(style.width).toBe(`${torch.w * 2}px`);
    expect(style.backgroundPosition).toBe(`-${(torch.x + torch.w) * 2}px -${torch.y * 2}px`);
    expect(style.imageRendering).toBe('pixelated');
  });

  it('crest tinting recolours only the crest greys, with 153 mapping to the crest colour', () => {
    expect(crestTintColor(153, '#3d7bd9')).toEqual([0x3d, 0x7b, 0xd9]);
    const dark = crestTintColor(56, '#3d7bd9');
    const light = crestTintColor(216, '#3d7bd9');
    expect(dark[2]).toBeLessThan(0xd9);
    expect(light[0]).toBeGreaterThan(0x3d);
    const data = new Uint8ClampedArray([153, 153, 153, 255, 154, 154, 154, 255, 153, 153, 153, 0, 10, 20, 30, 255, 56, 56, 56, 255]);
    expect(tintCrestPixels(data, '#d94a4a')).toBe(2);
    expect(Array.from(data.slice(0, 4))).toEqual([0xd9, 0x4a, 0x4a, 255]);
    expect(Array.from(data.slice(4, 16))).toEqual([154, 154, 154, 255, 153, 153, 153, 0, 10, 20, 30, 255]);
    expect(Array.from(data.slice(16, 19))).toEqual(crestTintColor(56, '#d94a4a'));
  });
});

describe('Guild art — knight and visitor placeholders', () => {
  it('CHARACTER_SHEET_LAYOUT: 48×48 frames, 6×8 = 288×384, contract rows and frame counts', () => {
    expect(CHARACTER_SHEET_LAYOUT.frameSize).toEqual({ w: 48, h: 48 });
    expect(CHARACTER_SHEET_LAYOUT.sheetSize).toEqual({ w: 288, h: 384 });
    expect([CHARACTER_SHEET_LAYOUT.cols, CHARACTER_SHEET_LAYOUT.rows]).toEqual([6, 8]);
    expect(CHARACTER_SHEET_LAYOUT.portraitSize).toEqual({ w: 96, h: 96 });
    expect(CHARACTER_ANIMATIONS).toEqual(['idle', 'walk_se', 'walk_ne', 'work', 'kneel', 'sleep', 'slump', 'victory']);
    const counts = Object.fromEntries(Object.entries(CHARACTER_SHEET_LAYOUT.animations).map(([k, v]) => [k, [v.row, v.frames]]));
    expect(counts).toEqual({
      idle: [0, 4],
      walk_se: [1, 6],
      walk_ne: [2, 6],
      work: [3, 4],
      kneel: [4, 2],
      sleep: [5, 2],
      slump: [6, 2],
      victory: [7, 4],
    });
    const anchor = CHARACTER_SHEET_LAYOUT.anchor;
    expect(anchor.x).toBeGreaterThan(0);
    expect(anchor.x).toBeLessThan(48);
    expect(anchor.y).toBeLessThan(48);
  });

  it('every sheet: right size, frames drawn and distinct, spare cells clear, crest greys on knights only', () => {
    const list = allPlaceholders();
    expect(list).toHaveLength(18);
    expect(new Set(list.map((p) => p.sheetUrl)).size).toBe(18);
    const { animations, frameSize, cols } = CHARACTER_SHEET_LAYOUT;
    for (const ph of list) {
      const png = decodePng(assetPath(ph.sheetUrl));
      expect([png.width, png.height], ph.key).toEqual([288, 384]);
      expect(ph.descriptor.meta.size).toEqual({ w: 288, h: 384 });
      expect(normalizeSpriteDescriptor(ph.descriptor).animations.walk_se?.frames).toHaveLength(6);
      for (const [name, def] of Object.entries(animations)) {
        const frames = Array.from({ length: def.frames }, (_, f) => cell(png, f * frameSize.w, def.row * frameSize.h, frameSize.w, frameSize.h));
        frames.forEach((bytes, f) => {
          expect(alphaSum(bytes), `${ph.key} ${name}[${f}] blank`).toBeGreaterThan(0);
          if (f > 0) expect(bytes.equals(frames[f - 1]!), `${ph.key} ${name}[${f}] repeats`).toBe(false);
        });
        for (let c = def.frames; c < cols; c++) {
          expect(alphaSum(cell(png, c * frameSize.w, def.row * frameSize.h, frameSize.w, frameSize.h)), `${ph.key} ${name} spare col ${c}`).toBe(0);
        }
      }
      const neutral = neutralCounts(png.rgba);
      expect(neutral.stray, `${ph.key} stray neutral pixels`).toBe(0);
      if (ph.kind === 'knight') {
        expect(ph.crestTintable).toBe(true);
        expect(neutral.crest, `${ph.key} crest pixels`).toBeGreaterThan(200);
      } else {
        expect(ph.crestTintable).toBe(false);
        expect(neutral.crest, `${ph.key} crest pixels`).toBe(0);
      }

      const portrait = decodePng(assetPath(ph.portraitUrl));
      expect([portrait.width, portrait.height], `${ph.key} portrait`).toEqual([96, 96]);
      expect(alphaSum(portrait.rgba), `${ph.key} portrait blank`).toBeGreaterThan(0);
      expect(alphaSum(cell(portrait, 0, 0, 6, 6)), `${ph.key} portrait corner clear`).toBe(0);
    }
    // Archetypes and genders are actually different drawings.
    const idle = (ph: GuildCharacterPlaceholder) => cell(decodePng(assetPath(ph.sheetUrl)), 0, 0, 48, 48);
    const idles = list.map(idle);
    for (let i = 0; i < idles.length; i++) {
      for (let j = i + 1; j < idles.length; j++) expect(idles[i]!.equals(idles[j]!), `${list[i]!.key} = ${list[j]!.key}`).toBe(false);
    }
  }, PNG_TEST_TIMEOUT_MS);

  it('champion marks: 4-frame floor circle and 2-frame sigil, in bounds with anchors inside', () => {
    const png = decodePng(assetPath(CHAMPION_MARKS.sheetUrl));
    expect({ w: png.width, h: png.height }).toEqual(CHAMPION_MARKS.sheetSize);
    for (const [name, mark, count] of [
      ['circle', CHAMPION_MARKS.circle, 4],
      ['sigil', CHAMPION_MARKS.sigil, 2],
    ] as const) {
      expect(mark.frames, name).toBe(count);
      expect(mark.x + mark.w * mark.frames, name).toBeLessThanOrEqual(png.width);
      expect(mark.y + mark.h, name).toBeLessThanOrEqual(png.height);
      expect(mark.anchor.x).toBeGreaterThanOrEqual(0);
      expect(mark.anchor.x).toBeLessThanOrEqual(mark.w);
      expect(mark.anchor.y).toBeGreaterThanOrEqual(0);
      expect(mark.anchor.y).toBeLessThanOrEqual(mark.h);
      const frames = Array.from({ length: mark.frames }, (_, f) => cell(png, mark.x + f * mark.w, mark.y, mark.w, mark.h));
      frames.forEach((bytes, f) => {
        expect(alphaSum(bytes), `${name}[${f}] blank`).toBeGreaterThan(0);
        if (f > 0) expect(bytes.equals(frames[f - 1]!), `${name}[${f}] repeats`).toBe(false);
      });
    }
  }, PNG_TEST_TIMEOUT_MS);

  it('PixelSprite plays a placeholder row (walk_ne is row 2)', () => {
    const knight = KNIGHT_PLACEHOLDERS.vanguard.female;
    render(<PixelSprite data-testid="guild-knight" descriptor={knight.descriptor} sheetUrl={knight.sheetUrl} animation="walk_ne" scale={2} />);
    const root = screen.getByTestId('guild-knight');
    expect(root.getAttribute('data-using-fallback')).toBe('false');
    const ctx = root.querySelector('canvas')!.getContext('2d') as unknown as MockCanvas2DContext;
    expect(ctx.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 96, 48, 48, 0, 0, 96, 96);
  });
});
