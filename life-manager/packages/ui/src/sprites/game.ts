import type React from 'react';
import rawFrierenChibi from '../assets/sprites/frieren-chibi.json' with { type: 'json' };
import rawCrownedBrute from '../assets/sprites/monsters/crowned_brute.json' with { type: 'json' };
import rawGolem from '../assets/sprites/monsters/golem.json' with { type: 'json' };
import rawImp from '../assets/sprites/monsters/imp.json' with { type: 'json' };
import rawSlime from '../assets/sprites/monsters/slime.json' with { type: 'json' };
import rawTownProps from '../assets/sprites/town-props.json' with { type: 'json' };
import type { SpriteAnimationDef, SpriteSheetDescriptor, SpriteSize } from './types';

// Code-drawn art for the top-bar idle game. Every PNG + JSON here is painted by
// `scripts/generate-sprites.mjs` (run it with node); never edit the files by hand.

// ---------------------------------------------------------------------------
// Frieren chibi — party lead (32×32 frames, faces right, row-strip descriptor)
// ---------------------------------------------------------------------------

export type FrierenChibiAnimation = 'idle' | 'walk' | 'cast' | 'victory' | 'hop' | 'sit';

export const FRIEREN_CHIBI_ANIMATIONS: readonly FrierenChibiAnimation[] = [
  'idle',
  'walk',
  'cast',
  'victory',
  'hop',
  'sit',
];

/** Row strips: idle 4f@5 loop, walk 6f@10 loop, cast 6f@10, victory 6f@8, hop 4f@10, sit 4f@3 loop. */
export const FRIEREN_CHIBI_SPRITE: SpriteSheetDescriptor = rawFrierenChibi as SpriteSheetDescriptor;

export const FRIEREN_CHIBI_SHEET_URL: string = new URL(
  '../assets/sprites/frieren-chibi.png',
  import.meta.url,
).href;

// ---------------------------------------------------------------------------
// Town props atlas (side-view street, every prop ≤ 32px tall natively)
// ---------------------------------------------------------------------------

export type TownPropKey =
  | 'ground'
  | 'tent'
  | 'campfire'
  | 'cottage'
  | 'well'
  | 'market_stall'
  | 'library'
  | 'mage_tower'
  | 'tree_round'
  | 'tree_tall'
  | 'barrel'
  | 'fence'
  | 'lamppost'
  | 'bench';

/**
 * A point, relative to the prop's top-left, where a character can stand:
 * put the bottom-centre of the character's frame at `(propX + x, propY + y)`.
 * `y` is the top row of the solid surface (roof ridge, well rim, fence rail…).
 */
export interface TownPropPerch {
  x: number;
  y: number;
}

export interface TownPropRect {
  /** Position and size in `town-props.png` (native pixels). */
  x: number;
  y: number;
  w: number;
  h: number;
  perches?: TownPropPerch[];
  /** Animated props (campfire): `frames` cells of `w` laid out left to right from `x`. */
  frames?: number;
  fps?: number;
  /** Repeats seamlessly side by side (ground, fence). */
  tileable?: boolean;
}

export type TownPropAtlas = Readonly<Record<TownPropKey, TownPropRect>>;

export const TOWN_PROP_ATLAS: TownPropAtlas = rawTownProps.props as TownPropAtlas;

export const TOWN_PROPS_SHEET_SIZE: SpriteSize = rawTownProps.meta.size;

export const TOWN_PROPS_SHEET_URL: string = new URL(
  '../assets/sprites/town-props.png',
  import.meta.url,
).href;

/**
 * CSS for one town prop (or one campfire frame) cropped from the atlas at an integer scale.
 * Spread it on a block element; it sets size, background crop and `image-rendering: pixelated`.
 */
export function townPropStyle(
  key: TownPropKey,
  options: { scale?: number; frame?: number } = {},
): React.CSSProperties {
  const rect = TOWN_PROP_ATLAS[key];
  const scale = Math.max(1, Math.round(options.scale ?? 2));
  const frames = rect.frames ?? 1;
  const frame = ((Math.floor(options.frame ?? 0) % frames) + frames) % frames;
  return {
    display: 'block',
    width: `${rect.w * scale}px`,
    height: `${rect.h * scale}px`,
    backgroundImage: `url("${TOWN_PROPS_SHEET_URL}")`,
    backgroundRepeat: 'no-repeat',
    backgroundSize: `${TOWN_PROPS_SHEET_SIZE.w * scale}px ${TOWN_PROPS_SHEET_SIZE.h * scale}px`,
    backgroundPosition: `-${(rect.x + frame * rect.w) * scale}px -${rect.y * scale}px`,
    imageRendering: 'pixelated',
    borderRadius: '0px',
  };
}

// ---------------------------------------------------------------------------
// Monsters — built-in placeholders (offline fallback for the game asset API)
// ---------------------------------------------------------------------------

export type GameMonsterKey = 'slime' | 'imp' | 'golem' | 'crowned_brute';
export type GameMonsterEnergy = 'quick' | 'shallow' | 'deep' | 'any';
export type GameMonsterTier = 'normal' | 'elite' | 'boss';
export type GameMonsterAnimation = 'idle' | 'hurt' | 'death';
export type GameMonsterAnimations = Record<GameMonsterAnimation, SpriteAnimationDef>;

export interface GameMonsterFallback {
  key: GameMonsterKey;
  name: string;
  energy: GameMonsterEnergy;
  tier: GameMonsterTier;
  frameWidth: number;
  frameHeight: number;
  animations: GameMonsterAnimations;
  /** Row-strip descriptor for `<PixelSprite descriptor sheetUrl animation="idle|hurt|death" />`. */
  descriptor: SpriteSheetDescriptor;
  /** Bundled PNG (same bytes the backend seeds the built-in asset with). */
  sheetUrl: string;
}

export const GAME_MONSTER_KEYS: readonly GameMonsterKey[] = ['slime', 'imp', 'golem', 'crowned_brute'];

/** Contract defaults when an asset omits `animations`: idle 4f@6 loop, hurt 2f@8, death 4f@8. */
export const GAME_MONSTER_DEFAULT_ANIMATIONS: GameMonsterAnimations = {
  idle: { row: 0, frames: 4, fps: 6, loop: true },
  hurt: { row: 1, frames: 2, fps: 8, loop: false },
  death: { row: 2, frames: 4, fps: 8, loop: false },
};

function monsterFallback(
  key: GameMonsterKey,
  name: string,
  energy: GameMonsterEnergy,
  tier: GameMonsterTier,
  raw: unknown,
  sheetUrl: string,
): GameMonsterFallback {
  const descriptor = raw as SpriteSheetDescriptor;
  return {
    key,
    name,
    energy,
    tier,
    frameWidth: descriptor.meta.frameSize?.w ?? 32,
    frameHeight: descriptor.meta.frameSize?.h ?? 32,
    animations: descriptor.animations as GameMonsterAnimations,
    descriptor,
    sheetUrl,
  };
}

export const GAME_MONSTER_FALLBACKS: Readonly<Record<GameMonsterKey, GameMonsterFallback>> = {
  slime: monsterFallback(
    'slime',
    'Slime',
    'quick',
    'normal',
    rawSlime,
    new URL('../assets/sprites/monsters/slime.png', import.meta.url).href,
  ),
  imp: monsterFallback(
    'imp',
    'Imp',
    'shallow',
    'normal',
    rawImp,
    new URL('../assets/sprites/monsters/imp.png', import.meta.url).href,
  ),
  golem: monsterFallback(
    'golem',
    'Golem',
    'deep',
    'normal',
    rawGolem,
    new URL('../assets/sprites/monsters/golem.png', import.meta.url).href,
  ),
  crowned_brute: monsterFallback(
    'crowned_brute',
    'Crowned Brute',
    'any',
    'boss',
    rawCrownedBrute,
    new URL('../assets/sprites/monsters/crowned_brute.png', import.meta.url).href,
  ),
};

/** The fields of an API `GameAsset` (snake_case, see the game asset contract) needed to render it. */
export interface GameAssetSpriteSource {
  key?: string | null;
  name?: string;
  energy?: string;
  tier?: string;
  frame_width: number;
  frame_height: number;
  sheet_width: number;
  sheet_height: number;
  animations?: Record<string, SpriteAnimationDef> | null;
  /** e.g. `/api/game/assets/{id}/sheet.png?v=<epoch>` */
  sheet_url: string;
}

export interface GameAssetSprite {
  descriptor: SpriteSheetDescriptor;
  sheetUrl: string;
  fallback: { descriptor: SpriteSheetDescriptor; sheetUrl: string };
}

const ENERGY_FALLBACK: Record<string, GameMonsterKey> = {
  quick: 'slime',
  shallow: 'imp',
  deep: 'golem',
  any: 'crowned_brute',
};

/** Built-in placeholder to show when an asset's sheet fails to load (by key, then boss tier, then energy). */
export function gameMonsterFallbackFor(asset: Pick<GameAssetSpriteSource, 'key' | 'energy' | 'tier'>): GameMonsterFallback {
  if (asset.key && asset.key in GAME_MONSTER_FALLBACKS) {
    return GAME_MONSTER_FALLBACKS[asset.key as GameMonsterKey];
  }
  if (asset.tier === 'boss') return GAME_MONSTER_FALLBACKS.crowned_brute;
  return GAME_MONSTER_FALLBACKS[ENERGY_FALLBACK[asset.energy ?? ''] ?? 'slime'];
}

/**
 * Turns an API-served game asset into `<PixelSprite>` props:
 * `<PixelSprite {...gameAssetSprite(asset)} animation="idle" />`.
 * Memoize the result (e.g. `useMemo` on `asset.sheet_url`): PixelSprite restarts its
 * animation whenever the `descriptor` or `sheetUrl` identity changes.
 * Relative `sheet_url`s are prefixed with `options.baseUrl` when given.
 */
export function gameAssetSprite(asset: GameAssetSpriteSource, options: { baseUrl?: string } = {}): GameAssetSprite {
  const fallback = gameMonsterFallbackFor(asset);
  const animations =
    asset.animations && Object.keys(asset.animations).length > 0
      ? asset.animations
      : GAME_MONSTER_DEFAULT_ANIMATIONS;
  const base = options.baseUrl?.replace(/\/+$/, '');
  const sheetUrl = base && asset.sheet_url.startsWith('/') ? `${base}${asset.sheet_url}` : asset.sheet_url;
  return {
    descriptor: {
      meta: {
        app: 'hermes-game-asset',
        image: asset.name ?? asset.key ?? 'game-asset.png',
        format: 'RGBA8888',
        size: { w: asset.sheet_width, h: asset.sheet_height },
        frameSize: { w: asset.frame_width, h: asset.frame_height },
        scale: 2,
      },
      animations: { ...animations },
    },
    sheetUrl,
    fallback: { descriptor: fallback.descriptor, sheetUrl: fallback.sheetUrl },
  };
}
