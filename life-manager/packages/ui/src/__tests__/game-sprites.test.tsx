import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  FRIEREN_CHIBI_ANIMATIONS,
  FRIEREN_CHIBI_SHEET_URL,
  FRIEREN_CHIBI_SPRITE,
  GAME_MONSTER_DEFAULT_ANIMATIONS,
  GAME_MONSTER_FALLBACKS,
  GAME_MONSTER_KEYS,
  gameAssetSprite,
  gameMonsterFallbackFor,
  normalizeSpriteDescriptor,
  PixelSprite,
  TOWN_PROP_ATLAS,
  TOWN_PROPS_SHEET_SIZE,
  TOWN_PROPS_SHEET_URL,
  townPropStyle,
  type TownPropKey,
} from '../index';
import type { MockCanvas2DContext } from '../test-setup';

const HERE = dirname(fileURLToPath(import.meta.url));
const UI_ROOT = resolve(HERE, '../..');
const BACKEND_MONSTERS_DIR = resolve(UI_ROOT, '../../backend/crates/intelligence/assets/game/monsters');

/** Maps an imported asset URL (file:// in vitest, or a /src/… dev path) to a file on disk. */
function assetPath(url: string): string {
  if (url.startsWith('file://')) return fileURLToPath(url);
  const pathname = url.startsWith('http') ? new URL(url).pathname : url;
  if (pathname.startsWith('/@fs/')) return pathname.slice('/@fs'.length);
  return resolve(UI_ROOT, `.${pathname}`);
}

interface DecodedPng {
  width: number;
  height: number;
  /** Straight RGBA, row-major. */
  rgba: Buffer;
}

function decodePng(filePath: string): DecodedPng {
  const buf = readFileSync(filePath);
  expect(Array.from(buf.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect(buf.subarray(12, 16).toString('ascii')).toBe('IHDR');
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
  let nonZeroFilters = 0;
  for (let y = 0; y < height; y++) {
    if (raw[y * (1 + stride)] !== 0) nonZeroFilters++;
    raw.copy(rgba, y * stride, y * (1 + stride) + 1, (y + 1) * (1 + stride));
  }
  expect(nonZeroFilters).toBe(0); // the generator writes filter type 0 only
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

function alphaAt(png: DecodedPng, x: number, y: number): number {
  return png.rgba[(y * png.width + x) * 4 + 3]!;
}

// PNG decoding is cheap, but give it headroom on a loaded CI box.
const PNG_TEST_TIMEOUT_MS = 20_000;

const CONTRACT_PROP_KEYS: TownPropKey[] = [
  'ground',
  'tent',
  'campfire',
  'cottage',
  'well',
  'market_stall',
  'library',
  'mage_tower',
  'tree_round',
  'tree_tall',
  'barrel',
  'fence',
  'lamppost',
  'bench',
];

describe('Game art — chibi Frieren, town props, placeholder monsters', () => {
  it('frieren-chibi.png: 32×32 row strips for idle/walk/cast/victory/hop/sit with distinct frames', () => {
    const png = decodePng(assetPath(FRIEREN_CHIBI_SHEET_URL));
    const { meta, animations = {} } = FRIEREN_CHIBI_SPRITE;
    expect({ w: png.width, h: png.height }).toEqual(meta.size);
    expect(meta.frameSize).toEqual({ w: 32, h: 32 });
    expect(Object.keys(animations)).toEqual([...FRIEREN_CHIBI_ANIMATIONS]);
    expect(animations).toEqual({
      idle: { row: 0, frames: 4, fps: 5, loop: true },
      walk: { row: 1, frames: 6, fps: 10, loop: true },
      cast: { row: 2, frames: 6, fps: 10, loop: false },
      victory: { row: 3, frames: 6, fps: 8, loop: false },
      hop: { row: 4, frames: 4, fps: 10, loop: false },
      sit: { row: 5, frames: 4, fps: 3, loop: true },
    });

    const cols = png.width / 32;
    for (const [name, def] of Object.entries(animations)) {
      const frames = Array.from({ length: def.frames }, (_, f) => cell(png, f * 32, def.row * 32, 32, 32));
      frames.forEach((bytes, f) => {
        expect(alphaSum(bytes), `${name}[${f}] is blank`).toBeGreaterThan(0);
        if (f > 0) expect(bytes.equals(frames[f - 1]!), `${name}[${f}] repeats the previous frame`).toBe(false);
      });
      // Unused cells to the right of each strip stay fully transparent.
      for (let c = def.frames; c < cols; c++) {
        expect(alphaSum(cell(png, c * 32, def.row * 32, 32, 32)), `${name} spare col ${c}`).toBe(0);
      }
    }
    expect(normalizeSpriteDescriptor(FRIEREN_CHIBI_SPRITE).animations.cast?.frames).toHaveLength(6);
  }, PNG_TEST_TIMEOUT_MS);

  it('town-props.png: every contract prop has a rect inside the sheet, ≤32px tall, no overlaps, perches on solid ground', () => {
    const png = decodePng(assetPath(TOWN_PROPS_SHEET_URL));
    expect({ w: png.width, h: png.height }).toEqual(TOWN_PROPS_SHEET_SIZE);
    expect(Object.keys(TOWN_PROP_ATLAS).sort()).toEqual([...CONTRACT_PROP_KEYS].sort());

    const boxes = Object.entries(TOWN_PROP_ATLAS).map(([key, r]) => ({ key, ...r, fullW: r.w * (r.frames ?? 1) }));
    for (const box of boxes) {
      expect(box.h, `${box.key} height`).toBeLessThanOrEqual(32);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.fullW, `${box.key} right edge`).toBeLessThanOrEqual(png.width);
      expect(box.y + box.h, `${box.key} bottom edge`).toBeLessThanOrEqual(png.height);
      for (let f = 0; f < (box.frames ?? 1); f++) {
        expect(alphaSum(cell(png, box.x + f * box.w, box.y, box.w, box.h)), `${box.key}[${f}] blank`).toBeGreaterThan(0);
      }
      for (const perch of box.perches ?? []) {
        expect(perch.x, `${box.key} perch x`).toBeGreaterThanOrEqual(0);
        expect(perch.x).toBeLessThan(box.w);
        expect(perch.y, `${box.key} perch y`).toBeGreaterThanOrEqual(0);
        expect(perch.y).toBeLessThan(box.h);
        // Stands on an opaque pixel with open space right above it.
        expect(alphaAt(png, box.x + perch.x, box.y + perch.y), `${box.key} perch surface`).toBeGreaterThan(0);
        if (perch.y > 0) expect(alphaAt(png, box.x + perch.x, box.y + perch.y - 1), `${box.key} perch headroom`).toBe(0);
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
    for (const key of ['cottage', 'library', 'well', 'fence', 'bench'] as const) {
      expect(TOWN_PROP_ATLAS[key].perches?.length, `${key} perches`).toBeGreaterThan(0);
    }
    const fire = TOWN_PROP_ATLAS.campfire;
    expect(fire.frames).toBeGreaterThan(1);
    expect(cell(png, fire.x, fire.y, fire.w, fire.h).equals(cell(png, fire.x + fire.w, fire.y, fire.w, fire.h))).toBe(false);
    expect(TOWN_PROP_ATLAS.ground.tileable).toBe(true);

    const style = townPropStyle('campfire', { scale: 3, frame: 1 });
    expect(style.width).toBe(`${fire.w * 3}px`);
    expect(style.backgroundPosition).toBe(`-${(fire.x + fire.w) * 3}px -${fire.y * 3}px`);
    expect(style.imageRendering).toBe('pixelated');
  }, PNG_TEST_TIMEOUT_MS);

  it('monster sheets: 128×96, identical in the web fallback and the backend seed, idle/hurt/death per contract', () => {
    expect(Object.keys(GAME_MONSTER_FALLBACKS)).toEqual([...GAME_MONSTER_KEYS]);
    const expected = {
      slime: { energy: 'quick', tier: 'normal', name: 'Slime' },
      imp: { energy: 'shallow', tier: 'normal', name: 'Imp' },
      golem: { energy: 'deep', tier: 'normal', name: 'Golem' },
      crowned_brute: { energy: 'any', tier: 'boss', name: 'Crowned Brute' },
    } as const;

    for (const key of GAME_MONSTER_KEYS) {
      const monster = GAME_MONSTER_FALLBACKS[key];
      expect({ energy: monster.energy, tier: monster.tier, name: monster.name }).toEqual(expected[key]);
      expect(monster.animations).toEqual(GAME_MONSTER_DEFAULT_ANIMATIONS);
      expect(monster.descriptor.animations).toEqual(GAME_MONSTER_DEFAULT_ANIMATIONS);
      expect([monster.frameWidth, monster.frameHeight]).toEqual([32, 32]);

      const webFile = assetPath(monster.sheetUrl);
      const backendFile = resolve(BACKEND_MONSTERS_DIR, `${key}.png`);
      expect(readFileSync(webFile).equals(readFileSync(backendFile)), `${key} web vs backend bytes`).toBe(true);

      const png = decodePng(webFile);
      expect([png.width, png.height]).toEqual([128, 96]);
      expect(monster.descriptor.meta.size).toEqual({ w: 128, h: 96 });

      const idle = [0, 1, 2, 3].map((f) => cell(png, f * 32, 0, 32, 32));
      idle.forEach((bytes, f) => {
        expect(alphaSum(bytes), `${key} idle[${f}] blank`).toBeGreaterThan(0);
        if (f > 0) expect(bytes.equals(idle[f - 1]!), `${key} idle[${f}] repeats`).toBe(false);
      });
      expect(alphaSum(cell(png, 0, 32, 32, 32))).toBeGreaterThan(0);
      expect(alphaSum(cell(png, 32, 32, 32, 32))).toBeGreaterThan(0);
      expect(alphaSum(cell(png, 64, 32, 64, 32)), `${key} hurt cols 2-3 must be empty`).toBe(0);
      // Death fades out: the last frame keeps under a quarter of the idle frame's coverage.
      const lastDeath = alphaSum(cell(png, 96, 64, 32, 32));
      expect(lastDeath, `${key} death[3] fades`).toBeLessThan(alphaSum(idle[0]!) * 0.25);
    }
  }, PNG_TEST_TIMEOUT_MS);

  it('gameAssetSprite(): API GameAsset → PixelSprite props with the sheet_url and a built-in fallback', () => {
    const apiAsset = {
      id: '0193f1d2-0000-7000-8000-000000000001',
      kind: 'monster',
      key: null,
      name: 'Tax Goblin',
      energy: 'shallow',
      tier: 'elite',
      frame_width: 32,
      frame_height: 32,
      animations: {
        idle: { row: 0, frames: 6, fps: 6, loop: true },
        hurt: { row: 1, frames: 2, fps: 8, loop: false },
        death: { row: 2, frames: 4, fps: 8, loop: false },
      },
      sheet_url: '/api/game/assets/0193f1d2-0000-7000-8000-000000000001/sheet.png?v=1764500000',
      sheet_width: 192,
      sheet_height: 96,
    };
    const sprite = gameAssetSprite(apiAsset);
    expect(sprite.sheetUrl).toBe(apiAsset.sheet_url);
    expect(sprite.fallback.sheetUrl).toBe(GAME_MONSTER_FALLBACKS.imp.sheetUrl);
    const normalized = normalizeSpriteDescriptor(sprite.descriptor);
    expect(normalized.size).toEqual({ w: 192, h: 96 });
    expect(normalized.animations.idle?.frames).toHaveLength(6);

    expect(gameAssetSprite(apiAsset, { baseUrl: 'http://127.0.0.1:8080/' }).sheetUrl).toBe(
      `http://127.0.0.1:8080${apiAsset.sheet_url}`,
    );
    expect(gameAssetSprite({ ...apiAsset, animations: null }).descriptor.animations).toEqual(
      GAME_MONSTER_DEFAULT_ANIMATIONS,
    );
    expect(gameMonsterFallbackFor({ key: 'golem' }).key).toBe('golem');
    expect(gameMonsterFallbackFor({ tier: 'boss', energy: 'quick' }).key).toBe('crowned_brute');
    expect(gameMonsterFallbackFor({}).key).toBe('slime');

    render(<PixelSprite data-testid="api-monster" {...sprite} animation="hurt" scale={2} />);
    const root = screen.getByTestId('api-monster');
    expect(root.getAttribute('data-sheet-url')).toBe(apiAsset.sheet_url);
    expect(root.getAttribute('data-using-fallback')).toBe('false');
    const ctx = root.querySelector('canvas')!.getContext('2d') as unknown as MockCanvas2DContext;
    // hurt is row 1 → source y = 32
    expect(ctx.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 32, 32, 32, 0, 0, 64, 64);
  });
});
