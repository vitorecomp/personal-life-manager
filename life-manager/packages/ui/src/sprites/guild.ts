import type React from 'react';
import rawMarks from '../assets/sprites/guild/champion-marks.json' with { type: 'json' };
import rawLayout from '../assets/sprites/guild/character-layout.json' with { type: 'json' };
import rawIsoTiles from '../assets/sprites/guild/iso-tiles.json' with { type: 'json' };
import type { KnightArchetype, SpriteAnimationDef, SpriteSheetDescriptor, SpriteSize } from './types';

// Code-drawn art for the Guild hall. Every PNG + JSON here is painted by `scripts/guild-art.mjs`
// (run `node scripts/generate-sprites.mjs --guild-only`); never edit the files by hand.
//
// Isometric conventions (all numbers in 1× pixels; the app draws at GUILD_ART_SCALE = 2):
// - 2:1 tiles, 32×16. Grid x (gx) runs screen right-down, grid y (gy) runs screen left-down. The floor
//   point of continuous grid coords (u, v) is `isoToScreen(u, v)` = ((u - v) * 16, (u + v) * 8) from the
//   north corner of tile (0, 0); the centre of tile (gx, gy) is (gx + 0.5, gy + 0.5).
// - North edge of a tile = its -gy edge (upper right), west edge = its -gx edge (upper left). The back
//   walls stand on the north edges of row gy = 0 (`wall_n*`, `door_n`) and the west edges of column gx = 0
//   (`wall_w*`, `door_w`); `wall_corner` goes on tile (0, 0).
// - Every entry's `anchor` is the pixel of its rect that sits on the floor point at the centre of its
//   footprint (`isoDrawPosition`). Painter's order: `isoSortKey` (footprint-centre depth + zOffset).
// - Grid steps → facings: +gx = se, -gy = ne, +gy = sw (se mirrored), -gx = nw (ne mirrored).

export const GUILD_ART_SCALE = 2;
export const ISO_TILE_SIZE: SpriteSize = { w: 32, h: 16 };

export type IsoTileKey =
  | 'floor_stone_a'
  | 'floor_stone_b'
  | 'floor_stone_c'
  | 'floor_stone_d'
  | 'floor_wood_a'
  | 'floor_wood_b'
  | 'floor_edge_x'
  | 'floor_edge_y'
  | 'wall_n'
  | 'wall_w'
  | 'wall_n_short'
  | 'wall_w_short'
  | 'wall_n_window'
  | 'wall_w_window'
  | 'door_n'
  | 'door_w'
  | 'wall_corner'
  | 'wall_corner_short'
  | 'banner_n'
  | 'banner_w'
  | 'torch_n'
  | 'torch_w'
  | 'rug'
  | 'rug_large'
  | 'char_shadow'
  | 'quest_board'
  | 'quest_scroll'
  | 'quest_scroll_urgent'
  | 'war_table'
  | 'council_table'
  | 'chair_se'
  | 'chair_sw'
  | 'chair_ne'
  | 'chair_nw'
  | 'bed'
  | 'infirmary_cot'
  | 'forge_hearth'
  | 'anvil'
  | 'shrine_altar'
  | 'tavern_table'
  | 'stool'
  | 'bar_counter'
  | 'brazier'
  | 'crates'
  | 'barrel';

export type IsoFacing = 'se' | 'sw' | 'ne' | 'nw';
export type IsoSlotPose = 'idle' | 'work' | 'kneel' | 'sleep' | 'slump';

export interface IsoPoint {
  x: number;
  y: number;
}

/**
 * Where a character goes on or around a piece of furniture: continuous grid offsets from the entry's
 * footprint origin (the character's anchor goes on that floor point), the way it faces and its pose.
 * Seats around the 2×2 tables are ordered so the first 4 / 6 / 8 give 4 / 6 / 8 balanced seats.
 */
export interface IsoSlot {
  dx: number;
  dy: number;
  facing: IsoFacing;
  pose: IsoSlotPose;
}

export interface IsoTileRect {
  /** Position and size in `iso-tiles.png`; animated entries lay `frames` cells of `w` left to right. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Pixel of the rect on the floor point at the centre of the footprint (always inside the rect). */
  anchor: IsoPoint;
  /** Tiles covered, along gx (w) and gy (h), starting at the tile the entry is placed on. */
  footprint: { w: number; h: number };
  /** Added to the footprint-centre depth when sorting (see ISO_Z). */
  zOffset: number;
  frames?: number;
  fps?: number;
  /** Stands on (or hangs from) the north (`n`) or west (`w`) edge of its tile. */
  mount?: 'n' | 'w';
  /** Painted in crest-neutral greys: tint with `tintCrestPixels` before drawing. */
  tint?: 'crest';
  /** Floor tiles: repeat seamlessly in every direction. */
  tileable?: boolean;
  /** Small overlay drawn at a `pins` point of another entry (its anchor goes on the pin). */
  decal?: boolean;
  slots?: IsoSlot[];
  /** Back-rest in front of the sitter (chairs facing ne / nw): draw the occupant before the chair. */
  occupantBehind?: boolean;
  /** Quest board: where to put each `quest_scroll` decal's anchor, in this rect's pixels. */
  pins?: IsoPoint[];
}

export type IsoTileAtlas = Readonly<Record<IsoTileKey, IsoTileRect>>;

export const ISO_TILE_ATLAS: IsoTileAtlas = rawIsoTiles.tiles as IsoTileAtlas;
export const ISO_TILE_KEYS: readonly IsoTileKey[] = Object.keys(rawIsoTiles.tiles) as IsoTileKey[];
export const ISO_TILES_SHEET_SIZE: SpriteSize = rawIsoTiles.meta.size;
export const ISO_TILES_SHEET_URL: string = new URL('../assets/sprites/guild/iso-tiles.png', import.meta.url).href;

/** zOffsets used by the atlas: floors, slab edges, rugs, shadows, walls and wall-mounted items. */
export const ISO_Z = { floor: -100, edge: -99, flat: -90, shadow: -80, wall: -60, onWall: -40 } as const;

/** Floor point (1× px) of continuous grid coords, relative to the north corner of tile (0, 0). */
export function isoToScreen(u: number, v: number): IsoPoint {
  return { x: (u - v) * 16, y: (u + v) * 8 };
}

/** Top-left (1× px, same origin as isoToScreen) of an entry placed with its footprint origin on tile (gx, gy). */
export function isoDrawPosition(key: IsoTileKey, gx: number, gy: number): IsoPoint {
  const e = ISO_TILE_ATLAS[key];
  const p = isoToScreen(gx + e.footprint.w / 2, gy + e.footprint.h / 2);
  return { x: p.x - e.anchor.x, y: p.y - e.anchor.y };
}

/**
 * Painter's-order key (draw ascending). Furniture: `isoSortKey(gx, gy, entry.footprint, entry.zOffset)`;
 * a character standing on tile (gx, gy): `isoSortKey(gx, gy)`; a slot occupant: the furniture's key ± 0.01.
 */
export function isoSortKey(gx: number, gy: number, footprint: { w: number; h: number } = { w: 1, h: 1 }, zOffset = 0): number {
  return gx + footprint.w / 2 + gy + footprint.h / 2 + zOffset;
}

/** Facing of a one-tile grid step (dx along gx, dy along gy). */
export function isoFacingForStep(dx: number, dy: number): IsoFacing {
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 'se' : 'nw';
  return dy >= 0 ? 'sw' : 'ne';
}

/**
 * CSS for one atlas entry (or one frame) at an integer scale, e.g. for cards and pickers.
 * Spread it on a block element; it sets size, background crop and `image-rendering: pixelated`.
 */
export function isoTileStyle(key: IsoTileKey, options: { scale?: number; frame?: number } = {}): React.CSSProperties {
  const rect = ISO_TILE_ATLAS[key];
  const scale = Math.max(1, Math.round(options.scale ?? GUILD_ART_SCALE));
  const frames = rect.frames ?? 1;
  const frame = ((Math.floor(options.frame ?? 0) % frames) + frames) % frames;
  return {
    display: 'block',
    width: `${rect.w * scale}px`,
    height: `${rect.h * scale}px`,
    backgroundImage: `url("${ISO_TILES_SHEET_URL}")`,
    backgroundRepeat: 'no-repeat',
    backgroundSize: `${ISO_TILES_SHEET_SIZE.w * scale}px ${ISO_TILES_SHEET_SIZE.h * scale}px`,
    backgroundPosition: `-${(rect.x + frame * rect.w) * scale}px -${rect.y * scale}px`,
    imageRendering: 'pixelated',
    borderRadius: '0px',
  };
}

// ---------------------------------------------------------------------------
// Crest tinting — knights' crest cloth and banners are painted in these exact greys
// ---------------------------------------------------------------------------

/** Grey levels (r = g = b) of crest cloth, dark → light; 153 maps to the crest colour itself. */
export const CREST_NEUTRAL_LEVELS: readonly number[] = [56, 88, 122, 153, 186, 216];

const CREST_MID = 153;
const CREST_SHADOW: readonly [number, number, number] = [40, 30, 62];
const CREST_LIGHT: readonly [number, number, number] = [255, 246, 222];

function parseHex(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.replace(/./g, (c) => c + c) : clean.padEnd(6, '0').slice(0, 6);
  const n = Number.parseInt(full, 16);
  return Number.isFinite(n) ? [(n >> 16) & 255, (n >> 8) & 255, n & 255] : [153, 153, 153];
}

/** Colour of one crest grey level for a crest: shades lean to a cool plum, lights to a warm cream. */
export function crestTintColor(level: number, crestHex: string): [number, number, number] {
  const c = parseHex(crestHex);
  if (level <= CREST_MID) {
    const t = level / CREST_MID;
    return c.map((v, k) => {
      const s = v * 0.22 + CREST_SHADOW[k]! * 0.5;
      return Math.round(s + (v - s) * t);
    }) as [number, number, number];
  }
  const t = (level - CREST_MID) / (255 - CREST_MID);
  return c.map((v, k) => {
    const target = v + (CREST_LIGHT[k]! - v) * 0.75;
    return Math.round(v + (target - v) * t);
  }) as [number, number, number];
}

/**
 * Recolours crest pixels in place (RGBA bytes, e.g. `ImageData.data` of a knight sheet or a banner):
 * only exact CREST_NEUTRAL_LEVELS greys change. Returns how many pixels were tinted.
 */
export function tintCrestPixels(data: Uint8ClampedArray | Uint8Array, crestHex: string): number {
  const lut = new Map<number, [number, number, number]>();
  for (const level of CREST_NEUTRAL_LEVELS) lut.set(level, crestTintColor(level, crestHex));
  let count = 0;
  for (let i = 0; i + 3 < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    const r = data[i]!;
    if (r !== data[i + 1] || r !== data[i + 2]) continue;
    const out = lut.get(r);
    if (!out) continue;
    data[i] = out[0];
    data[i + 1] = out[1];
    data[i + 2] = out[2];
    count++;
  }
  return count;
}

// ---------------------------------------------------------------------------
// Characters — 48×48 frames, 6 cols × 8 rows (288×384), anchor between the feet
// ---------------------------------------------------------------------------

export type GuildGender = 'male' | 'female';
export type VisitorLook = 'traveler' | 'courier' | 'scribe' | 'pilgrim';
export type CharacterAnimation = 'idle' | 'walk_se' | 'walk_ne' | 'work' | 'kneel' | 'sleep' | 'slump' | 'victory';

export const GUILD_GENDERS: readonly GuildGender[] = ['male', 'female'];
export const GUILD_KNIGHT_ARCHETYPES: readonly KnightArchetype[] = ['paladin', 'vanguard', 'lore_warden', 'inquisitor', 'artificer'];
export const VISITOR_LOOKS: readonly VisitorLook[] = ['traveler', 'courier', 'scribe', 'pilgrim'];

export interface CharacterSheetLayout {
  frameSize: SpriteSize;
  cols: number;
  rows: number;
  sheetSize: SpriteSize;
  /** Point between the feet: put it on the floor point of the tile centre (or slot). */
  anchor: IsoPoint;
  portraitSize: SpriteSize;
  /** Height (px) of the bed / cot top the `sleep` pose lies on; slump sits on a seat this high too. */
  sleepZ: number;
  /**
   * Row strips. idle 4f, walk_se 6f, walk_ne 6f, work 4f, kneel 2f, sleep 2f, slump 2f, victory 4f.
   * idle / work / slump / victory face se; kneel faces ne (back view, toward an altar); sleep lies along gx
   * with the head toward -gx. walk_ne frame 0 doubles as "standing, facing ne".
   */
  animations: Record<CharacterAnimation, SpriteAnimationDef>;
  /** Facings drawn by mirroring (flipX) another row. */
  mirrored: { walk_sw: 'walk_se'; walk_nw: 'walk_ne' };
}

export const CHARACTER_ANIMATIONS: readonly CharacterAnimation[] = Object.keys(rawLayout.animations) as CharacterAnimation[];

export const CHARACTER_SHEET_LAYOUT: CharacterSheetLayout = {
  frameSize: rawLayout.meta.frameSize,
  cols: rawLayout.meta.size.w / rawLayout.meta.frameSize.w,
  rows: rawLayout.meta.size.h / rawLayout.meta.frameSize.h,
  sheetSize: rawLayout.meta.size,
  anchor: rawLayout.meta.anchor,
  portraitSize: rawLayout.meta.portraitSize,
  sleepZ: rawLayout.meta.sleepZ,
  animations: rawLayout.animations as Record<CharacterAnimation, SpriteAnimationDef>,
  mirrored: { walk_sw: 'walk_se', walk_nw: 'walk_ne' },
};

/** Row-strip descriptor for any sheet in the character layout (placeholders or generated looks). */
export function characterSheetDescriptor(image = 'character.png'): SpriteSheetDescriptor {
  return {
    meta: {
      app: rawLayout.meta.app,
      version: rawLayout.meta.version,
      image,
      format: 'RGBA8888',
      size: { ...CHARACTER_SHEET_LAYOUT.sheetSize },
      frameSize: { ...CHARACTER_SHEET_LAYOUT.frameSize },
      scale: GUILD_ART_SCALE,
    },
    animations: { ...CHARACTER_SHEET_LAYOUT.animations },
  };
}

/**
 * Which row (and mirroring) shows a pose facing a direction. Rows with one drawn facing are mirrored
 * for the other side; idle/work facing ne/nw use walk_ne frame 0 held still.
 */
export function characterPoseFor(
  pose: IsoSlotPose | 'walk' | 'victory',
  facing: IsoFacing,
): { animation: CharacterAnimation; flipX: boolean; holdFrame?: number } {
  const west = facing === 'sw' || facing === 'nw';
  const back = facing === 'ne' || facing === 'nw';
  if (pose === 'walk') return { animation: back ? 'walk_ne' : 'walk_se', flipX: west };
  if (pose === 'kneel') return { animation: 'kneel', flipX: facing === 'nw' || facing === 'sw' };
  if (pose === 'sleep') return { animation: 'sleep', flipX: false };
  if ((pose === 'idle' || pose === 'work') && back) return { animation: 'walk_ne', flipX: west, holdFrame: 0 };
  return { animation: pose, flipX: west };
}

export interface GuildCharacterPlaceholder {
  key: string;
  kind: 'knight' | 'visitor';
  gender: GuildGender;
  /** `<PixelSprite descriptor sheetUrl animation="idle" />` (row strips per CHARACTER_SHEET_LAYOUT). */
  descriptor: SpriteSheetDescriptor;
  sheetUrl: string;
  /** 96×96 bust on a clear background. */
  portraitUrl: string;
  /** Knights: crest cloth in crest-neutral greys (tint with `tintCrestPixels`). */
  crestTintable: boolean;
}

function placeholder(key: string, kind: 'knight' | 'visitor', gender: GuildGender, sheetUrl: string, portraitUrl: string): GuildCharacterPlaceholder {
  return { key, kind, gender, descriptor: characterSheetDescriptor(`${key}.png`), sheetUrl, portraitUrl, crestTintable: kind === 'knight' };
}

export const KNIGHT_PLACEHOLDERS: Readonly<Record<KnightArchetype, Readonly<Record<GuildGender, GuildCharacterPlaceholder>>>> = {
  paladin: {
    male: placeholder('knight-paladin-male', 'knight', 'male', new URL('../assets/sprites/guild/characters/knight-paladin-male.png', import.meta.url).href, new URL('../assets/sprites/guild/characters/knight-paladin-male-portrait.png', import.meta.url).href),
    female: placeholder('knight-paladin-female', 'knight', 'female', new URL('../assets/sprites/guild/characters/knight-paladin-female.png', import.meta.url).href, new URL('../assets/sprites/guild/characters/knight-paladin-female-portrait.png', import.meta.url).href),
  },
  vanguard: {
    male: placeholder('knight-vanguard-male', 'knight', 'male', new URL('../assets/sprites/guild/characters/knight-vanguard-male.png', import.meta.url).href, new URL('../assets/sprites/guild/characters/knight-vanguard-male-portrait.png', import.meta.url).href),
    female: placeholder('knight-vanguard-female', 'knight', 'female', new URL('../assets/sprites/guild/characters/knight-vanguard-female.png', import.meta.url).href, new URL('../assets/sprites/guild/characters/knight-vanguard-female-portrait.png', import.meta.url).href),
  },
  lore_warden: {
    male: placeholder('knight-lore-warden-male', 'knight', 'male', new URL('../assets/sprites/guild/characters/knight-lore-warden-male.png', import.meta.url).href, new URL('../assets/sprites/guild/characters/knight-lore-warden-male-portrait.png', import.meta.url).href),
    female: placeholder('knight-lore-warden-female', 'knight', 'female', new URL('../assets/sprites/guild/characters/knight-lore-warden-female.png', import.meta.url).href, new URL('../assets/sprites/guild/characters/knight-lore-warden-female-portrait.png', import.meta.url).href),
  },
  inquisitor: {
    male: placeholder('knight-inquisitor-male', 'knight', 'male', new URL('../assets/sprites/guild/characters/knight-inquisitor-male.png', import.meta.url).href, new URL('../assets/sprites/guild/characters/knight-inquisitor-male-portrait.png', import.meta.url).href),
    female: placeholder('knight-inquisitor-female', 'knight', 'female', new URL('../assets/sprites/guild/characters/knight-inquisitor-female.png', import.meta.url).href, new URL('../assets/sprites/guild/characters/knight-inquisitor-female-portrait.png', import.meta.url).href),
  },
  artificer: {
    male: placeholder('knight-artificer-male', 'knight', 'male', new URL('../assets/sprites/guild/characters/knight-artificer-male.png', import.meta.url).href, new URL('../assets/sprites/guild/characters/knight-artificer-male-portrait.png', import.meta.url).href),
    female: placeholder('knight-artificer-female', 'knight', 'female', new URL('../assets/sprites/guild/characters/knight-artificer-female.png', import.meta.url).href, new URL('../assets/sprites/guild/characters/knight-artificer-female-portrait.png', import.meta.url).href),
  },
};

export const VISITOR_PLACEHOLDERS: Readonly<Record<VisitorLook, Readonly<Record<GuildGender, GuildCharacterPlaceholder>>>> = {
  traveler: {
    male: placeholder('visitor-traveler-male', 'visitor', 'male', new URL('../assets/sprites/guild/characters/visitor-traveler-male.png', import.meta.url).href, new URL('../assets/sprites/guild/characters/visitor-traveler-male-portrait.png', import.meta.url).href),
    female: placeholder('visitor-traveler-female', 'visitor', 'female', new URL('../assets/sprites/guild/characters/visitor-traveler-female.png', import.meta.url).href, new URL('../assets/sprites/guild/characters/visitor-traveler-female-portrait.png', import.meta.url).href),
  },
  courier: {
    male: placeholder('visitor-courier-male', 'visitor', 'male', new URL('../assets/sprites/guild/characters/visitor-courier-male.png', import.meta.url).href, new URL('../assets/sprites/guild/characters/visitor-courier-male-portrait.png', import.meta.url).href),
    female: placeholder('visitor-courier-female', 'visitor', 'female', new URL('../assets/sprites/guild/characters/visitor-courier-female.png', import.meta.url).href, new URL('../assets/sprites/guild/characters/visitor-courier-female-portrait.png', import.meta.url).href),
  },
  scribe: {
    male: placeholder('visitor-scribe-male', 'visitor', 'male', new URL('../assets/sprites/guild/characters/visitor-scribe-male.png', import.meta.url).href, new URL('../assets/sprites/guild/characters/visitor-scribe-male-portrait.png', import.meta.url).href),
    female: placeholder('visitor-scribe-female', 'visitor', 'female', new URL('../assets/sprites/guild/characters/visitor-scribe-female.png', import.meta.url).href, new URL('../assets/sprites/guild/characters/visitor-scribe-female-portrait.png', import.meta.url).href),
  },
  pilgrim: {
    male: placeholder('visitor-pilgrim-male', 'visitor', 'male', new URL('../assets/sprites/guild/characters/visitor-pilgrim-male.png', import.meta.url).href, new URL('../assets/sprites/guild/characters/visitor-pilgrim-male-portrait.png', import.meta.url).href),
    female: placeholder('visitor-pilgrim-female', 'visitor', 'female', new URL('../assets/sprites/guild/characters/visitor-pilgrim-female.png', import.meta.url).href, new URL('../assets/sprites/guild/characters/visitor-pilgrim-female-portrait.png', import.meta.url).href),
  },
};

// ---------------------------------------------------------------------------
// Champion marks — golden floor circle (4f) under the knight, floating sigil (2f) above it
// ---------------------------------------------------------------------------

export interface ChampionMarkRect {
  x: number;
  y: number;
  w: number;
  h: number;
  frames: number;
  fps: number;
  /** circle: its centre (put it on the knight's floor point); sigil: its bottom centre. */
  anchor: IsoPoint;
}

export interface ChampionMarks {
  sheetUrl: string;
  sheetSize: SpriteSize;
  circle: ChampionMarkRect;
  sigil: ChampionMarkRect;
  /** Put the sigil's anchor this many px above the knight's anchor (clears plumes, hats and spears). */
  sigilOffsetY: number;
  /** Sort the circle like a floor decal (after shadows, before anything standing). */
  circleZOffset: number;
}

export const CHAMPION_MARKS: ChampionMarks = {
  sheetUrl: new URL('../assets/sprites/guild/champion-marks.png', import.meta.url).href,
  sheetSize: rawMarks.meta.size,
  circle: rawMarks.marks.circle,
  sigil: rawMarks.marks.sigil,
  sigilOffsetY: -38,
  circleZOffset: ISO_Z.shadow + 1,
};
