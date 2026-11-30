/**
 * Pure model of the isometric guild hall: the layout built from the roster (three sizes), where each
 * character goes for its state, BFS paths, painter's order, wall fade, hit-testing and camera math.
 * No DOM here: the renderer (`renderer.ts`) and the canvas component (`GuildHall.tsx`) read it.
 *
 * Grid conventions come from `@hermes/ui` (`sprites/guild.ts`): 2:1 tiles of 32×16 px at 1×, gx runs
 * screen right-down, gy left-down, the back walls stand on row gy = 0 (north) and column gx = 0 (west),
 * `isoToScreen(u, v)` is the floor point of continuous grid coords, `isoSortKey` the draw order.
 */
import {
  CHAMPION_MARKS,
  ISO_TILE_ATLAS,
  ISO_Z,
  isoDrawPosition,
  isoFacingForStep,
  isoSortKey,
  isoToScreen,
  type IsoFacing,
  type IsoSlotPose,
  type IsoTileKey,
} from '@hermes/ui';
import type { GuildKnightState } from '../guildTypes';

export type HallSize = 'small' | 'medium' | 'large';
export type HallArea =
  | 'quest_board'
  | 'war_table'
  | 'barracks'
  | 'forge'
  | 'shrine'
  | 'infirmary'
  | 'tavern'
  | 'council';

export const HALL_AREAS: readonly HallArea[] = [
  'quest_board',
  'war_table',
  'barracks',
  'forge',
  'shrine',
  'infirmary',
  'tavern',
  'council',
];

export const AREA_LABELS: Record<HallArea, string> = {
  quest_board: 'QUEST BOARD',
  war_table: 'WAR TABLE',
  barracks: 'BARRACKS',
  forge: 'FORGE',
  shrine: 'SHRINE',
  infirmary: 'INFIRMARY',
  tavern: 'TAVERN',
  council: 'COUNCIL TABLE',
};

export interface Tile {
  gx: number;
  gy: number;
}

export interface HallItem {
  id: string;
  key: IsoTileKey;
  gx: number;
  gy: number;
  area?: HallArea;
  /** Animation phase (frames) so torches and braziers don't flicker in sync. */
  frameOffset: number;
  /** Banners: which knight crest (cycled) tints it. */
  crestIndex?: number;
  /** Wall segment (or something mounted on it) that fades near characters: `n:<gx>`, `w:<gy>`, `corner`. */
  wallKey?: string;
  /** True for the wall segments themselves (they have a short variant). */
  isWall?: boolean;
  blocks: boolean;
}

/** Where one character goes: final floor point, the walkable tile its path ends on, pose and order. */
export interface HallSlot {
  area: HallArea;
  u: number;
  v: number;
  stand: Tile;
  facing: IsoFacing;
  pose: IsoSlotPose;
  /** Sort key while there: a seat/bed uses its furniture's key ± 0.01; standing free uses u + v. */
  z: number;
  /** Lying on a bed or cot (hit box and no shadow). */
  lying?: boolean;
  /** Sitting on furniture (no shadow). */
  seated?: boolean;
  overflow?: boolean;
}

export interface HallLayout {
  size: HallSize;
  w: number;
  h: number;
  items: HallItem[];
  walkable: boolean[];
  /** Tile just inside the door (visitors enter and leave here). */
  door: Tile;
  beds: HallSlot[];
  bedsides: HallSlot[];
  slots: Record<HallArea, HallSlot[]>;
  areaTiles: Map<string, HallArea>;
  areaAnchors: Record<HallArea, Tile>;
  tavernFrom: Tile;
  /** Scene buffer (1× px) and where the iso origin (north corner of tile 0,0) sits in it. */
  bounds: { width: number; height: number; originX: number; originY: number };
}

export const HALL_SIZE_LIMITS: Record<HallSize, number> = { small: 4, medium: 8, large: 16 };

export function hallSizeFor(knightCount: number): HallSize {
  if (knightCount <= HALL_SIZE_LIMITS.small) return 'small';
  if (knightCount <= HALL_SIZE_LIMITS.medium) return 'medium';
  return 'large';
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

interface HallTemplate {
  size: HallSize;
  w: number;
  h: number;
  door: number;
  windowsN: number[];
  windowsW: number[];
  bannersN: number[];
  bannersW: number[];
  torchesN: number[];
  torchesW: number[];
  beds: Tile[];
  cots: Tile[];
  shrine: Tile;
  shrineRug: Tile;
  questBoard: Tile;
  crates: Tile;
  hearth: Tile;
  anvil: Tile;
  warTable: Tile;
  councilTable: Tile;
  councilRug: Tile;
  tavernFrom: Tile;
  bar: Tile;
  tavernTables: Tile[];
  props: Array<[IsoTileKey, number, number]>;
}

const bedsAt = (cols: number[], rows: number[]): Tile[] => cols.flatMap((gx) => rows.map((gy) => ({ gx, gy })));

const TEMPLATES: Record<HallSize, HallTemplate> = {
  small: {
    size: 'small',
    w: 12,
    h: 10,
    door: 8,
    windowsN: [4],
    windowsW: [6],
    bannersN: [2, 6],
    bannersW: [3, 8],
    torchesN: [1, 7, 9],
    torchesW: [2, 7],
    beds: bedsAt([0], [1, 2, 4, 5]),
    cots: [
      { gx: 0, gy: 7 },
      { gx: 0, gy: 8 },
    ],
    shrine: { gx: 5, gy: 0 },
    shrineRug: { gx: 4, gy: 1 },
    questBoard: { gx: 9, gy: 1 },
    crates: { gx: 11, gy: 1 },
    hearth: { gx: 11, gy: 0 },
    anvil: { gx: 11, gy: 2 },
    warTable: { gx: 5, gy: 3 },
    councilTable: { gx: 4, gy: 7 },
    councilRug: { gx: 3, gy: 6 },
    tavernFrom: { gx: 8, gy: 6 },
    bar: { gx: 10, gy: 6 },
    tavernTables: [{ gx: 9, gy: 8 }],
    props: [
      ['brazier', 9, 4],
      ['barrel', 11, 9],
    ],
  },

  medium: {
    size: 'medium',
    w: 14,
    h: 12,
    door: 10,
    windowsN: [4, 8],
    windowsW: [6, 10],
    bannersN: [2, 7],
    bannersW: [3, 8],
    torchesN: [1, 6, 9, 12],
    torchesW: [2, 7],
    beds: [...bedsAt([0], [1, 2, 4, 5, 7, 8]), ...bedsAt([3], [1, 2])],
    cots: [
      { gx: 0, gy: 10 },
      { gx: 0, gy: 11 },
    ],
    shrine: { gx: 7, gy: 0 },
    shrineRug: { gx: 6, gy: 1 },
    questBoard: { gx: 11, gy: 1 },
    crates: { gx: 13, gy: 1 },
    hearth: { gx: 13, gy: 0 },
    anvil: { gx: 13, gy: 2 },
    warTable: { gx: 7, gy: 4 },
    councilTable: { gx: 5, gy: 8 },
    councilRug: { gx: 4, gy: 7 },
    tavernFrom: { gx: 9, gy: 7 },
    bar: { gx: 9, gy: 7 },
    tavernTables: [
      { gx: 9, gy: 10 },
      { gx: 12, gy: 8 },
    ],
    props: [
      ['brazier', 11, 5],
      ['barrel', 13, 7],
    ],
  },

  large: {
    size: 'large',
    w: 17,
    h: 14,
    door: 12,
    windowsN: [4, 10],
    windowsW: [6, 12],
    bannersN: [2, 7],
    bannersW: [3, 9],
    torchesN: [1, 6, 11, 14],
    torchesW: [2, 8],
    beds: bedsAt([0, 3], [1, 2, 4, 5, 7, 8, 10, 11]),
    cots: [
      { gx: 0, gy: 13 },
      { gx: 3, gy: 13 },
    ],
    shrine: { gx: 9, gy: 0 },
    shrineRug: { gx: 8, gy: 1 },
    questBoard: { gx: 13, gy: 1 },
    crates: { gx: 16, gy: 1 },
    hearth: { gx: 16, gy: 0 },
    anvil: { gx: 16, gy: 2 },
    warTable: { gx: 9, gy: 4 },
    councilTable: { gx: 7, gy: 9 },
    councilRug: { gx: 6, gy: 8 },
    tavernFrom: { gx: 11, gy: 8 },
    bar: { gx: 13, gy: 8 },
    tavernTables: [
      { gx: 12, gy: 10 },
      { gx: 15, gy: 10 },
    ],
    props: [
      ['brazier', 12, 6],
      ['barrel', 16, 8],
      ['barrel', 16, 13],
    ],
  },

};

/** Furniture that blocks walking (chairs, stools, rugs and wall pieces don't). */
const BLOCKING: ReadonlySet<IsoTileKey> = new Set<IsoTileKey>([
  'bed',
  'infirmary_cot',
  'shrine_altar',
  'quest_board',
  'forge_hearth',
  'anvil',
  'crates',
  'barrel',
  'brazier',
  'war_table',
  'council_table',
  'tavern_table',
  'bar_counter',
]);

/**
 * War table seats by preference: the ones facing the viewer first (only se / sw rows animate the work
 * pose; ne / nw hold a back view), then the front seats.
 */
const WAR_SEAT_ORDER = [1, 0, 6, 4, 2, 3, 5, 7];
/** Tavern table seats by preference: behind the table and west (facing the room), then east, front. */
const TAVERN_SEAT_ORDER = [0, 1, 2, 3];

const CHAIR_FOR_FACING: Record<IsoFacing, IsoTileKey> = {
  sw: 'chair_sw',
  se: 'chair_se',
  ne: 'chair_ne',
  nw: 'chair_nw',
};

export function tileKey(gx: number, gy: number): string {
  return `${gx},${gy}`;
}

export function itemSortKey(item: Pick<HallItem, 'key' | 'gx' | 'gy'>): number {
  const e = ISO_TILE_ATLAS[item.key];
  return isoSortKey(item.gx, item.gy, e.footprint, e.zOffset);
}

function floorHash(gx: number, gy: number): number {
  return (gx * 73 + gy * 151) % 17;
}

/** Floor tile of (gx, gy): planks in the tavern, four stone variants elsewhere. */
export function floorKeyAt(layout: Pick<HallLayout, 'tavernFrom'>, gx: number, gy: number): IsoTileKey {
  if (gx >= layout.tavernFrom.gx && gy >= layout.tavernFrom.gy) {
    return (gx * 3 + gy) % 4 === 0 ? 'floor_wood_b' : 'floor_wood_a';
  }
  const h = floorHash(gx, gy);
  return h < 9 ? 'floor_stone_a' : h < 12 ? 'floor_stone_b' : h < 15 ? 'floor_stone_c' : 'floor_stone_d';
}

/** Builds the hall for a roster size; every placement is deterministic. */
export function buildHallLayout(knightCount: number): HallLayout {
  const t = TEMPLATES[hallSizeFor(knightCount)];
  const items: HallItem[] = [];
  let seq = 0;
  const add = (key: IsoTileKey, gx: number, gy: number, extra: Partial<HallItem> = {}): HallItem => {
    const item: HallItem = { id: `${key}:${seq++}`, key, gx, gy, frameOffset: seq % 4, blocks: BLOCKING.has(key), ...extra };
    items.push(item);
    return item;
  };

  // Walls, door and what hangs on them.
  add('wall_corner', 0, 0, { wallKey: 'corner', isWall: true });
  for (let gx = 0; gx < t.w; gx++) {
    const key: IsoTileKey = gx === t.door ? 'door_n' : t.windowsN.includes(gx) ? 'wall_n_window' : 'wall_n';
    add(key, gx, 0, { wallKey: `n:${gx}`, isWall: true });
  }
  for (let gy = 0; gy < t.h; gy++) {
    add(t.windowsW.includes(gy) ? 'wall_w_window' : 'wall_w', 0, gy, { wallKey: `w:${gy}`, isWall: true });
  }
  let bannerIndex = 0;
  for (const gx of t.bannersN) add('banner_n', gx, 0, { wallKey: `n:${gx}`, crestIndex: bannerIndex++ });
  for (const gy of t.bannersW) add('banner_w', 0, gy, { wallKey: `w:${gy}`, crestIndex: bannerIndex++ });
  for (const gx of t.torchesN) add('torch_n', gx, 0, { wallKey: `n:${gx}` });
  for (const gy of t.torchesW) add('torch_w', 0, gy, { wallKey: `w:${gy}` });

  // Rugs first (flat), then furniture.
  add('rug', t.shrineRug.gx, t.shrineRug.gy, { area: 'shrine' });
  add('rug_large', t.councilRug.gx, t.councilRug.gy, { area: 'council' });

  const slots: Record<HallArea, HallSlot[]> = {
    quest_board: [],
    war_table: [],
    barracks: [],
    forge: [],
    shrine: [],
    infirmary: [],
    tavern: [],
    council: [],
  };
  const beds: HallSlot[] = [];
  const bedsides: HallSlot[] = [];

  const freeSlot = (area: HallArea, base: Tile, s: { dx: number; dy: number; facing: IsoFacing; pose: IsoSlotPose }, pose = s.pose): HallSlot => {
    const u = base.gx + s.dx;
    const v = base.gy + s.dy;
    return { area, u, v, stand: { gx: Math.floor(u), gy: Math.floor(v) }, facing: s.facing, pose, z: u + v };
  };

  for (const b of t.beds) {
    const bed = add('bed', b.gx, b.gy, { area: 'barracks' });
    const s = ISO_TILE_ATLAS.bed.slots![0]!;
    const key = itemSortKey(bed);
    const foot = { gx: b.gx + 2, gy: b.gy };
    beds.push({ area: 'barracks', u: b.gx + s.dx, v: b.gy + s.dy, stand: foot, facing: s.facing, pose: 'sleep', z: key + 0.01, lying: true });
    bedsides.push({ area: 'barracks', u: foot.gx + 0.5, v: foot.gy + 0.5, stand: foot, facing: 'se', pose: 'idle', z: foot.gx + foot.gy + 1 });
  }
  for (const c of t.cots) {
    const cot = add('infirmary_cot', c.gx, c.gy, { area: 'infirmary' });
    const s = ISO_TILE_ATLAS.infirmary_cot.slots![1]!;
    slots.infirmary.push({
      area: 'infirmary',
      u: c.gx + s.dx,
      v: c.gy + s.dy,
      stand: { gx: c.gx + 2, gy: c.gy },
      facing: s.facing,
      pose: 'slump',
      z: itemSortKey(cot) + 0.01,
      seated: true,
    });
  }

  add('shrine_altar', t.shrine.gx, t.shrine.gy, { area: 'shrine' });
  slots.shrine.push(freeSlot('shrine', t.shrine, ISO_TILE_ATLAS.shrine_altar.slots![0]!));

  add('quest_board', t.questBoard.gx, t.questBoard.gy, { area: 'quest_board' });
  slots.quest_board.push(freeSlot('quest_board', t.questBoard, ISO_TILE_ATLAS.quest_board.slots![0]!));

  add('crates', t.crates.gx, t.crates.gy, { area: 'forge' });
  add('forge_hearth', t.hearth.gx, t.hearth.gy, { area: 'forge' });
  add('anvil', t.anvil.gx, t.anvil.gy, { area: 'forge' });
  slots.forge.push(freeSlot('forge', t.anvil, ISO_TILE_ATLAS.anvil.slots![0]!));

  add('war_table', t.warTable.gx, t.warTable.gy, { area: 'war_table' });
  // The two seats in front of the table first (nobody hidden behind it), still balanced by 4 / 6 / 8.
  const warSlots = ISO_TILE_ATLAS.war_table.slots!;
  for (const i of WAR_SEAT_ORDER) if (warSlots[i]) slots.war_table.push(freeSlot('war_table', t.warTable, warSlots[i]!));

  // Council: members stand at the first four seats; empty chairs fill the other four.
  add('council_table', t.councilTable.gx, t.councilTable.gy, { area: 'council' });
  ISO_TILE_ATLAS.council_table.slots!.forEach((s, i) => {
    if (i < 4) {
      slots.council.push(freeSlot('council', t.councilTable, s, 'idle'));
    } else {
      add(CHAIR_FOR_FACING[s.facing], t.councilTable.gx + Math.floor(s.dx), t.councilTable.gy + Math.floor(s.dy), {
        area: 'council',
      });
    }
  });

  // Tavern: visitors stand at the tables (stools under them) and at the bar, spread out: first seat of
  // every table, then the bar, then the remaining seats.
  const tableSeats: HallSlot[][] = [];
  for (const tt of t.tavernTables) {
    add('tavern_table', tt.gx, tt.gy, { area: 'tavern' });
    const seats: HallSlot[] = [];
    for (const s of ISO_TILE_ATLAS.tavern_table.slots!) {
      const sx = tt.gx + Math.floor(s.dx);
      const sy = tt.gy + Math.floor(s.dy);
      const stool = add('stool', sx, sy, { area: 'tavern' });
      seats.push({
        area: 'tavern',
        u: sx + 0.5,
        v: sy + 0.5,
        stand: { gx: sx, gy: sy },
        facing: s.facing,
        pose: 'idle',
        z: itemSortKey(stool) + 0.01,
      });
    }
    tableSeats.push(seats);
  }
  add('bar_counter', t.bar.gx, t.bar.gy, { area: 'tavern' });
  const barSeats = ISO_TILE_ATLAS.bar_counter.slots!.map((s) => freeSlot('tavern', t.bar, s));
  const seatsAt = (order: readonly number[]) => order.flatMap((i) => tableSeats.map((seats) => seats[i]).filter((x): x is HallSlot => Boolean(x)));
  slots.tavern.push(...seatsAt(TAVERN_SEAT_ORDER.slice(0, 2)), ...barSeats, ...seatsAt(TAVERN_SEAT_ORDER.slice(2)));

  for (const [key, gx, gy] of t.props) add(key, gx, gy);

  // Walkable grid.
  const walkable = new Array<boolean>(t.w * t.h).fill(true);
  for (const item of items) {
    if (!item.blocks) continue;
    const fp = ISO_TILE_ATLAS[item.key].footprint;
    for (let dx = 0; dx < fp.w; dx++) {
      for (let dy = 0; dy < fp.h; dy++) {
        const gx = item.gx + dx;
        const gy = item.gy + dy;
        if (gx < t.w && gy < t.h) walkable[gy * t.w + gx] = false;
      }
    }
  }

  // Area tiles (hit testing): the tavern floor, then furniture footprints and seats.
  const areaTiles = new Map<string, HallArea>();
  for (let gx = t.tavernFrom.gx; gx < t.w; gx++) {
    for (let gy = t.tavernFrom.gy; gy < t.h; gy++) areaTiles.set(tileKey(gx, gy), 'tavern');
  }
  for (const item of items) {
    if (!item.area || item.isWall) continue;
    const fp = ISO_TILE_ATLAS[item.key].footprint;
    for (let dx = 0; dx < fp.w; dx++) {
      for (let dy = 0; dy < fp.h; dy++) areaTiles.set(tileKey(item.gx + dx, item.gy + dy), item.area);
    }
  }
  for (const area of HALL_AREAS) {
    for (const s of slots[area]) areaTiles.set(tileKey(s.stand.gx, s.stand.gy), area);
  }
  for (const s of bedsides) areaTiles.set(tileKey(s.stand.gx, s.stand.gy), 'barracks');

  const center = (tile: Tile, fp: { w: number; h: number }): Tile => ({
    gx: tile.gx + Math.floor(fp.w / 2),
    gy: tile.gy + Math.floor(fp.h / 2),
  });
  const areaAnchors: Record<HallArea, Tile> = {
    quest_board: slots.quest_board[0]!.stand,
    war_table: center(t.warTable, ISO_TILE_ATLAS.war_table.footprint),
    barracks: bedsides[0]?.stand ?? { gx: 2, gy: 1 },
    forge: slots.forge[0]!.stand,
    shrine: slots.shrine[0]!.stand,
    infirmary: slots.infirmary[0]?.stand ?? { gx: 2, gy: t.h - 1 },
    tavern: {
      gx: Math.floor((t.tavernFrom.gx + t.w) / 2),
      gy: Math.floor((t.tavernFrom.gy + t.h) / 2),
    },
    council: center(t.councilTable, ISO_TILE_ATLAS.council_table.footprint),
  };

  const layout: HallLayout = {
    size: t.size,
    w: t.w,
    h: t.h,
    items,
    walkable,
    door: { gx: t.door, gy: 0 },
    beds,
    bedsides,
    slots,
    areaTiles,
    areaAnchors,
    tavernFrom: t.tavernFrom,
    bounds: { width: 0, height: 0, originX: 0, originY: 0 },
  };
  layout.bounds = sceneBounds(layout);
  return layout;
}

/** Empty border (1× px) around the hall in the scene buffer; camera fit ignores it. */
export const SCENE_MARGIN = 12;

/** Scene buffer size (1× px) covering every wall, floor edge and the tallest sprites, with a margin. */
export function sceneBounds(layout: Pick<HallLayout, 'w' | 'h' | 'items'>, margin = SCENE_MARGIN) {
  let minX = isoToScreen(0, layout.h).x;
  let maxX = isoToScreen(layout.w, 0).x;
  let minY = 0;
  let maxY = isoToScreen(layout.w, layout.h).y + 16;
  for (const item of layout.items) {
    const e = ISO_TILE_ATLAS[item.key];
    const p = isoDrawPosition(item.key, item.gx, item.gy);
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x + e.w);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y + e.h);
  }
  return {
    width: Math.ceil(maxX - minX) + margin * 2,
    height: Math.ceil(maxY - minY) + margin * 2,
    originX: Math.round(-minX + margin),
    originY: Math.round(-minY + margin),
  };
}

export function isWalkable(layout: Pick<HallLayout, 'w' | 'h' | 'walkable'>, gx: number, gy: number): boolean {
  return gx >= 0 && gy >= 0 && gx < layout.w && gy < layout.h && layout.walkable[gy * layout.w + gx] === true;
}

// ---------------------------------------------------------------------------
// Pathing
// ---------------------------------------------------------------------------

const STEPS: ReadonlyArray<[number, number]> = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];

/**
 * Shortest 4-neighbour path from `from` to `to` over walkable tiles (both ends may be blocked, e.g.
 * leaving a bed). Returns the tiles after `from`, ending with `to`; `[]` when already there or when
 * there is no way.
 */
export function findPath(layout: Pick<HallLayout, 'w' | 'h' | 'walkable'>, from: Tile, to: Tile): Tile[] {
  if (from.gx === to.gx && from.gy === to.gy) return [];
  const { w, h } = layout;
  const inBounds = (gx: number, gy: number) => gx >= 0 && gy >= 0 && gx < w && gy < h;
  if (!inBounds(to.gx, to.gy)) return [];
  const start = Math.max(0, Math.min(h - 1, from.gy)) * w + Math.max(0, Math.min(w - 1, from.gx));
  const goal = to.gy * w + to.gx;
  const prev = new Int32Array(w * h).fill(-1);
  prev[start] = start;
  const queue: number[] = [start];
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head]!;
    if (cur === goal) break;
    const cx = cur % w;
    const cy = (cur - cx) / w;
    for (const [dx, dy] of STEPS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (!inBounds(nx, ny)) continue;
      const n = ny * w + nx;
      if (prev[n] !== -1) continue;
      if (n !== goal && !layout.walkable[n]) continue;
      prev[n] = cur;
      queue.push(n);
    }
  }
  if (prev[goal] === -1) return [];
  const path: Tile[] = [];
  for (let cur = goal; cur !== start; cur = prev[cur]!) path.push({ gx: cur % w, gy: Math.floor(cur / w) });
  return path.reverse();
}

/** Tiles reachable from `from` (for layout checks). */
export function reachableTiles(layout: Pick<HallLayout, 'w' | 'h' | 'walkable'>, from: Tile): Set<string> {
  const seen = new Set<string>([tileKey(from.gx, from.gy)]);
  const queue: Tile[] = [from];
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head]!;
    for (const [dx, dy] of STEPS) {
      const n = { gx: cur.gx + dx, gy: cur.gy + dy };
      const k = tileKey(n.gx, n.gy);
      if (seen.has(k) || !isWalkable(layout, n.gx, n.gy)) continue;
      seen.add(k);
      queue.push(n);
    }
  }
  return seen;
}

// ---------------------------------------------------------------------------
// State → area → slot
// ---------------------------------------------------------------------------

export interface PlacementKnight {
  id: string;
  state: GuildKnightState;
  enabled?: boolean;
  is_paused?: boolean;
}

export interface PlacementOptions {
  /** Members of the council in session gather at the council table. */
  councilIds?: readonly string[];
  /** The knight open in the forge stands at the anvil (unless busy). */
  forgeKnightId?: string | null;
  /** Last targets: characters staying in the same area keep their seat (nobody reshuffles). */
  previous?: ReadonlyMap<string, HallSlot>;
}

/** Which part of the hall a knight belongs in. Waiting beats everything (it needs the operator). */
export function knightArea(knight: PlacementKnight, options: PlacementOptions = {}): HallArea {
  if (knight.state === 'waiting') return 'shrine';
  if (options.councilIds?.includes(knight.id)) return 'council';
  if (knight.state === 'working') return 'war_table';
  if (options.forgeKnightId === knight.id) return 'forge';
  if (knight.state === 'queued') return 'quest_board';
  if (knight.state === 'failed') return 'infirmary';
  return 'barracks';
}

const OVERFLOW_POSE: Record<HallArea, IsoSlotPose> = {
  quest_board: 'idle',
  war_table: 'work',
  barracks: 'idle',
  forge: 'work',
  shrine: 'kneel',
  infirmary: 'slump',
  tavern: 'idle',
  council: 'idle',
};

/**
 * Targets for every knight (roster order: bed i belongs to knight i) and visitor. Areas fill their
 * seats in order; when they run out, characters stand on the nearest free walkable tile around the
 * area (never on another area's seat), facing it.
 */
export function assignTargets(
  layout: HallLayout,
  knights: readonly PlacementKnight[],
  visitorIds: readonly string[],
  options: PlacementOptions = {},
): Map<string, HallSlot> {
  const result = new Map<string, HallSlot>();
  const taken = new Set<string>();
  const reserved = new Set<string>();
  for (const area of HALL_AREAS) for (const s of layout.slots[area]) reserved.add(tileKey(s.stand.gx, s.stand.gy));
  for (const s of layout.bedsides) reserved.add(tileKey(s.stand.gx, s.stand.gy));
  reserved.add(tileKey(layout.door.gx, layout.door.gy));
  const used: Record<HallArea, number> = {
    quest_board: 0,
    war_table: 0,
    barracks: 0,
    forge: 0,
    shrine: 0,
    infirmary: 0,
    tavern: 0,
    council: 0,
  };

  const overflow = (area: HallArea): HallSlot => {
    const anchor = layout.areaAnchors[area];
    const start = isWalkable(layout, anchor.gx, anchor.gy) ? anchor : nearestWalkable(layout, anchor);
    const queue: Tile[] = [start];
    const seen = new Set<string>([tileKey(start.gx, start.gy)]);
    for (let head = 0; head < queue.length; head++) {
      const cur = queue[head]!;
      const k = tileKey(cur.gx, cur.gy);
      if (!reserved.has(k) && !taken.has(k) && isWalkable(layout, cur.gx, cur.gy)) {
        const dx = anchor.gx - cur.gx;
        const dy = anchor.gy - cur.gy;
        const facing = dx === 0 && dy === 0 ? 'se' : isoFacingForStep(dx, dy);
        return { area, u: cur.gx + 0.5, v: cur.gy + 0.5, stand: cur, facing, pose: OVERFLOW_POSE[area], z: cur.gx + cur.gy + 1, overflow: true };
      }
      for (const [sx, sy] of STEPS) {
        const n = { gx: cur.gx + sx, gy: cur.gy + sy };
        const nk = tileKey(n.gx, n.gy);
        if (seen.has(nk) || !isWalkable(layout, n.gx, n.gy)) continue;
        seen.add(nk);
        queue.push(n);
      }
    }
    return { area, u: start.gx + 0.5, v: start.gy + 0.5, stand: start, facing: 'se', pose: 'idle', z: start.gx + start.gy + 1, overflow: true };
  };

  const claimed = new Set<HallSlot>();
  const takeSlot = (area: HallArea): HallSlot => {
    const list = layout.slots[area];
    while (used[area] < list.length) {
      const s = list[used[area]++]!;
      if (!claimed.has(s)) {
        claimed.add(s);
        return s;
      }
    }
    return overflow(area);
  };

  // Who goes where: knights in roster order (bed i is knight i's), then visitors.
  const wants: Array<{ id: string; area: HallArea; index: number; asleep: boolean }> = [
    ...knights.map((k, index) => ({ id: k.id, area: knightArea(k, options), index, asleep: k.enabled === false || k.is_paused === true })),
    ...visitorIds.map((id, index) => ({ id, area: 'tavern' as HallArea, index, asleep: false })),
  ];
  const place = (id: string, slot: HallSlot) => {
    taken.add(tileKey(slot.stand.gx, slot.stand.gy));
    result.set(id, slot);
  };

  // 1. Beds, and seats kept from last time (same area, still free).
  const pending: typeof wants = [];
  for (const w of wants) {
    if (w.area === 'barracks' && w.index < layout.beds.length && knights[w.index]?.id === w.id) {
      place(w.id, w.asleep ? layout.beds[w.index]! : layout.bedsides[w.index]!);
      continue;
    }
    const prev = options.previous?.get(w.id);
    if (prev && prev.area === w.area && !prev.overflow && layout.slots[w.area].includes(prev) && !claimed.has(prev)) {
      claimed.add(prev);
      place(w.id, prev);
      continue;
    }
    pending.push(w);
  }
  // 2. Kept overflow spots, then free seats in order, then new overflow spots.
  const rest: typeof wants = [];
  for (const w of pending) {
    const prev = options.previous?.get(w.id);
    const k = prev ? tileKey(prev.stand.gx, prev.stand.gy) : '';
    const seatFree = layout.slots[w.area].some((s) => !claimed.has(s));
    if (prev && prev.overflow && prev.area === w.area && !seatFree && !taken.has(k) && !reserved.has(k) && isWalkable(layout, prev.stand.gx, prev.stand.gy)) {
      place(w.id, prev);
      continue;
    }
    rest.push(w);
  }
  for (const w of rest) place(w.id, takeSlot(w.area));
  return result;
}

function nearestWalkable(layout: HallLayout, tile: Tile): Tile {
  let best: Tile = layout.door;
  let bestD = Number.POSITIVE_INFINITY;
  for (let gx = 0; gx < layout.w; gx++) {
    for (let gy = 0; gy < layout.h; gy++) {
      if (!isWalkable(layout, gx, gy)) continue;
      const d = Math.abs(gx - tile.gx) + Math.abs(gy - tile.gy);
      if (d < bestD) {
        bestD = d;
        best = { gx, gy };
      }
    }
  }
  return best;
}

/** The door slot (where visitors appear and leave). */
export function doorSlot(layout: HallLayout): HallSlot {
  const { gx, gy } = layout.door;
  return { area: 'tavern', u: gx + 0.5, v: gy + 0.3, stand: { gx, gy }, facing: 'sw', pose: 'idle', z: gx + gy + 0.8 };
}

// ---------------------------------------------------------------------------
// Painter's order
// ---------------------------------------------------------------------------

export interface CharacterDepth {
  id: string;
  u: number;
  v: number;
  /** Sort key while seated / lying on furniture; `null` when standing or walking (u + v). */
  slotZ: number | null;
  champion?: boolean;
  shadow?: boolean;
}

export type DrawEntry =
  | { kind: 'item'; item: HallItem; z: number }
  | { kind: 'shadow'; id: string; z: number }
  | { kind: 'circle'; id: string; z: number }
  | { kind: 'character'; id: string; z: number }
  | { kind: 'sigil'; id: string; z: number };

export function characterSortKey(c: Pick<CharacterDepth, 'u' | 'v' | 'slotZ'>): number {
  return c.slotZ ?? c.u + c.v;
}

/**
 * Everything above the floor layer in draw order: walls and furniture by `isoSortKey`, a character by
 * its floor point (or its seat's key ± 0.01), its shadow and champion circle as floor decals, the
 * champion sigil just after it. Ties keep insertion order (items before characters).
 */
export function buildDrawList(items: readonly HallItem[], characters: readonly CharacterDepth[]): DrawEntry[] {
  const list: DrawEntry[] = [];
  for (const item of items) {
    const e = ISO_TILE_ATLAS[item.key];
    if (e.tileable || item.key === 'floor_edge_x' || item.key === 'floor_edge_y') continue;
    if (e.zOffset <= ISO_Z.flat) continue; // rugs live in the static floor layer
    list.push({ kind: 'item', item, z: itemSortKey(item) });
  }
  for (const c of characters) {
    const depth = c.u + c.v;
    const z = characterSortKey(c);
    if (c.shadow !== false) list.push({ kind: 'shadow', id: c.id, z: depth + ISO_Z.shadow });
    if (c.champion) list.push({ kind: 'circle', id: c.id, z: depth + CHAMPION_MARKS.circleZOffset });
    list.push({ kind: 'character', id: c.id, z });
    if (c.champion) list.push({ kind: 'sigil', id: c.id, z: z + 0.02 });
  }
  return list
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => a.entry.z - b.entry.z || a.index - b.index)
    .map(({ entry }) => entry);
}

// ---------------------------------------------------------------------------
// Wall fade
// ---------------------------------------------------------------------------

export const WALL_FADE_RADIUS = 1.4;

/** Wall keys (`n:<gx>`, `w:<gy>`, `corner`) with a character standing right in front of them. */
export function fadedWallKeys(layout: Pick<HallLayout, 'w' | 'h'>, positions: ReadonlyArray<{ u: number; v: number }>): Set<string> {
  const out = new Set<string>();
  const r = WALL_FADE_RADIUS;
  for (const p of positions) {
    if (p.v < r) {
      for (let gx = Math.max(0, Math.floor(p.u - r)); gx <= Math.min(layout.w - 1, Math.floor(p.u + r)); gx++) {
        if (Math.abs(gx + 0.5 - p.u) <= r) out.add(`n:${gx}`);
      }
    }
    if (p.u < r) {
      for (let gy = Math.max(0, Math.floor(p.v - r)); gy <= Math.min(layout.h - 1, Math.floor(p.v + r)); gy++) {
        if (Math.abs(gy + 0.5 - p.v) <= r) out.add(`w:${gy}`);
      }
    }
    if (p.u < r && p.v < r) out.add('corner');
  }
  return out;
}

export const SHORT_WALL: Partial<Record<IsoTileKey, IsoTileKey>> = {
  wall_n: 'wall_n_short',
  wall_n_window: 'wall_n_short',
  door_n: 'wall_n_short',
  wall_w: 'wall_w_short',
  wall_w_window: 'wall_w_short',
  door_w: 'wall_w_short',
  wall_corner: 'wall_corner_short',
};

// ---------------------------------------------------------------------------
// Hit testing
// ---------------------------------------------------------------------------

export interface HitCharacter {
  id: string;
  kind: 'knight' | 'visitor';
  u: number;
  v: number;
  z: number;
  lying?: boolean;
}

export type HallHit = { kind: 'knight' | 'visitor'; id: string } | { kind: 'area'; area: HallArea } | null;

/** Continuous grid coords of an iso-space pixel (relative to the north corner of tile 0,0). */
export function screenToIso(x: number, y: number): { u: number; v: number } {
  return { u: (y / 8 + x / 16) / 2, v: (y / 8 - x / 16) / 2 };
}

/** Hit box of a character around its floor point (1× px). */
export function characterHitBox(c: Pick<HitCharacter, 'u' | 'v' | 'lying'>): { x0: number; y0: number; x1: number; y1: number } {
  const p = isoToScreen(c.u, c.v);
  return c.lying
    ? { x0: p.x - 20, y0: p.y - 22, x1: p.x + 20, y1: p.y + 6 }
    : { x0: p.x - 11, y0: p.y - 40, x1: p.x + 11, y1: p.y + 3 };
}

/**
 * What is under an iso-space point: the topmost character, else the topmost piece of furniture that
 * belongs to an area (its sprite box), else the area of the floor tile.
 */
export function hitTest(layout: HallLayout, characters: readonly HitCharacter[], x: number, y: number): HallHit {
  const chars = [...characters].sort((a, b) => b.z - a.z);
  for (const c of chars) {
    const box = characterHitBox(c);
    if (x >= box.x0 && x <= box.x1 && y >= box.y0 && y <= box.y1) return { kind: c.kind, id: c.id };
  }
  const furniture = layout.items
    .filter((i) => i.area && !i.isWall && ISO_TILE_ATLAS[i.key].zOffset > ISO_Z.flat)
    .sort((a, b) => itemSortKey(b) - itemSortKey(a));
  for (const item of furniture) {
    const e = ISO_TILE_ATLAS[item.key];
    const p = isoDrawPosition(item.key, item.gx, item.gy);
    // Sprite box, trimmed of the transparent margin around the tall pieces.
    if (x >= p.x + 2 && x <= p.x + e.w - 2 && y >= p.y + 2 && y <= p.y + e.h - 2) return { kind: 'area', area: item.area! };
  }
  const { u, v } = screenToIso(x, y);
  const area = layout.areaTiles.get(tileKey(Math.floor(u), Math.floor(v)));
  return area ? { kind: 'area', area } : null;
}

// ---------------------------------------------------------------------------
// Camera (device px: screen = scene * zoom + offset; zoom is always an integer)
// ---------------------------------------------------------------------------

export interface Camera {
  zoom: number;
  x: number;
  y: number;
}

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 8;

/**
 * Largest integer zoom that shows the whole scene (minus its empty `inset` border), centred.
 */
export function fitCamera(viewW: number, viewH: number, sceneW: number, sceneH: number, maxZoom = MAX_ZOOM, inset = 0): Camera {
  const contentW = Math.max(1, sceneW - inset * 2);
  const contentH = Math.max(1, sceneH - inset * 2);
  const zoom = Math.max(MIN_ZOOM, Math.min(maxZoom, Math.floor(Math.min(viewW / contentW, viewH / contentH))));
  return { zoom, x: Math.round((viewW - sceneW * zoom) / 2), y: Math.round((viewH - sceneH * zoom) / 2) };
}

/** One zoom step at a screen point, keeping the scene pixel under it in place. */
export function zoomAt(cam: Camera, sx: number, sy: number, direction: 1 | -1): Camera {
  const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, cam.zoom + direction));
  if (zoom === cam.zoom) return cam;
  const wx = (sx - cam.x) / cam.zoom;
  const wy = (sy - cam.y) / cam.zoom;
  return { zoom, x: Math.round(sx - wx * zoom), y: Math.round(sy - wy * zoom) };
}

export function screenToScene(cam: Camera, sx: number, sy: number): { x: number; y: number } {
  return { x: (sx - cam.x) / cam.zoom, y: (sy - cam.y) / cam.zoom };
}

/** Keeps at least `keep` px of the scene on screen while panning. */
export function clampCamera(cam: Camera, viewW: number, viewH: number, sceneW: number, sceneH: number, keep = 80): Camera {
  const w = sceneW * cam.zoom;
  const h = sceneH * cam.zoom;
  return {
    zoom: cam.zoom,
    x: Math.round(Math.min(viewW - keep, Math.max(keep - w, cam.x))),
    y: Math.round(Math.min(viewH - keep, Math.max(keep - h, cam.y))),
  };
}

// ---------------------------------------------------------------------------
// Label stacking (screen px)
// ---------------------------------------------------------------------------

export interface LabelBlock {
  id: string;
  x0: number;
  x1: number;
  /** Where the block's bottom wants to be (just above the head). */
  bottom: number;
  height: number;
  /** Floor depth (u + v): characters nearer the viewer keep their spot, the ones behind move up. */
  depth: number;
}

/** Bottom y of every label block so none overlap: front characters first, others pushed upward. */
export function stackLabels(blocks: readonly LabelBlock[], gap = 2): Map<string, number> {
  const placed: Array<{ x0: number; x1: number; top: number; bottom: number }> = [];
  const out = new Map<string, number>();
  for (const b of [...blocks].sort((a, c) => c.depth - a.depth)) {
    let bottom = b.bottom;
    for (let i = 0; i < 16; i++) {
      const hit = placed.find((p) => b.x0 < p.x1 + gap && b.x1 > p.x0 - gap && bottom - b.height < p.bottom + gap && bottom > p.top - gap);
      if (!hit) break;
      bottom = hit.top - gap;
    }
    placed.push({ x0: b.x0, x1: b.x1, top: bottom - b.height, bottom });
    out.set(b.id, bottom);
  }
  return out;
}
