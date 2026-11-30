import { describe, expect, it } from 'vitest';
import { ISO_TILE_ATLAS, isoToScreen } from '@hermes/ui';
import {
  HALL_AREAS,
  assignTargets,
  buildDrawList,
  buildHallLayout,
  clampCamera,
  fadedWallKeys,
  findPath,
  fitCamera,
  hallSizeFor,
  hitTest,
  isWalkable,
  itemSortKey,
  knightArea,
  reachableTiles,
  screenToIso,
  screenToScene,
  stackLabels,
  tileKey,
  zoomAt,
  type HallLayout,
  type PlacementKnight,
} from './hallModel';
import { celebrate, createWalker, retarget, sendToDoor, stepWalker, walkerPose } from './simulation';

const knight = (id: string, state: PlacementKnight['state'], extra: Partial<PlacementKnight> = {}): PlacementKnight => ({
  id,
  state,
  enabled: true,
  is_paused: false,
  ...extra,
});

function blockedOverlaps(layout: HallLayout): string[] {
  const seen = new Map<string, string>();
  const clashes: string[] = [];
  for (const item of layout.items) {
    if (!item.blocks) continue;
    const fp = ISO_TILE_ATLAS[item.key].footprint;
    for (let dx = 0; dx < fp.w; dx++) {
      for (let dy = 0; dy < fp.h; dy++) {
        const k = tileKey(item.gx + dx, item.gy + dy);
        if (seen.has(k)) clashes.push(`${item.id} on ${seen.get(k)} at ${k}`);
        seen.set(k, item.id);
      }
    }
  }
  return clashes;
}

describe('buildHallLayout', () => {
  it('grows in three steps with the roster', () => {
    expect(hallSizeFor(0)).toBe('small');
    expect(hallSizeFor(4)).toBe('small');
    expect(hallSizeFor(5)).toBe('medium');
    expect(hallSizeFor(8)).toBe('medium');
    expect(hallSizeFor(9)).toBe('large');
    expect(hallSizeFor(40)).toBe('large');
    const small = buildHallLayout(3);
    const medium = buildHallLayout(6);
    const large = buildHallLayout(12);
    expect(small.w * small.h).toBeLessThan(medium.w * medium.h);
    expect(medium.w * medium.h).toBeLessThan(large.w * large.h);
    expect(small.bounds.width).toBeLessThan(large.bounds.width);
  });

  it.each([2, 6, 14])('lays out a sound hall for %i knights', (count) => {
    const layout = buildHallLayout(count);
    // One bed per knight up to the size limit.
    expect(layout.beds.length).toBeGreaterThanOrEqual(Math.min(count, 16));
    // Every area has a seat, nothing blocking overlaps, everything sits inside the hall.
    for (const area of HALL_AREAS) {
      if (area === 'barracks') continue;
      expect(layout.slots[area].length, area).toBeGreaterThan(0);
    }
    expect(blockedOverlaps(layout)).toEqual([]);
    for (const item of layout.items) {
      const fp = ISO_TILE_ATLAS[item.key].footprint;
      expect(item.gx + fp.w, item.id).toBeLessThanOrEqual(layout.w);
      expect(item.gy + fp.h, item.id).toBeLessThanOrEqual(layout.h);
    }
    // Every seat and bed foot is walkable and reachable from the door.
    const reach = reachableTiles(layout, layout.door);
    const stands = [...HALL_AREAS.flatMap((a) => layout.slots[a]), ...layout.beds, ...layout.bedsides].map((s) => s.stand);
    for (const s of stands) {
      expect(isWalkable(layout, s.gx, s.gy), tileKey(s.gx, s.gy)).toBe(true);
      expect(reach.has(tileKey(s.gx, s.gy)), `reach ${tileKey(s.gx, s.gy)}`).toBe(true);
    }
    // Scene bounds contain the iso origin and the far corner.
    const far = isoToScreen(layout.w, layout.h);
    expect(layout.bounds.originY + far.y).toBeLessThan(layout.bounds.height);
    expect(layout.bounds.originX + isoToScreen(0, layout.h).x).toBeGreaterThanOrEqual(0);
  });

  it('places the door on the north wall and a quest board, war table, shrine, forge, council and tavern', () => {
    const layout = buildHallLayout(4);
    const keys = new Set(layout.items.map((i) => i.key));
    for (const k of ['door_n', 'quest_board', 'war_table', 'shrine_altar', 'forge_hearth', 'anvil', 'council_table', 'bar_counter', 'tavern_table', 'infirmary_cot', 'bed'] as const) {
      expect(keys.has(k), k).toBe(true);
    }
    expect(layout.items.find((i) => i.key === 'door_n')?.gy).toBe(0);
    expect(layout.items.filter((i) => i.key === 'bed')).toHaveLength(4);
  });
});

describe('state → area', () => {
  it('maps every knight state to its part of the hall', () => {
    expect(knightArea(knight('a', 'idle'))).toBe('barracks');
    expect(knightArea(knight('a', 'queued'))).toBe('quest_board');
    expect(knightArea(knight('a', 'working'))).toBe('war_table');
    expect(knightArea(knight('a', 'waiting'))).toBe('shrine');
    expect(knightArea(knight('a', 'failed'))).toBe('infirmary');
  });

  it('gathers council members, sends the forged knight to the anvil, and keeps the shrine first', () => {
    expect(knightArea(knight('a', 'idle'), { councilIds: ['a'] })).toBe('council');
    expect(knightArea(knight('a', 'working'), { councilIds: ['a'] })).toBe('council');
    expect(knightArea(knight('a', 'waiting'), { councilIds: ['a'] })).toBe('shrine');
    expect(knightArea(knight('a', 'idle'), { forgeKnightId: 'a' })).toBe('forge');
    expect(knightArea(knight('a', 'working'), { forgeKnightId: 'a' })).toBe('war_table');
  });

  it('assigns seats in roster order, beds by roster index and overflow around the area', () => {
    const layout = buildHallLayout(4);
    const roster = [
      knight('k1', 'working'),
      knight('k2', 'idle', { is_paused: true }),
      knight('k3', 'idle'),
      knight('k4', 'waiting'),
    ];
    const targets = assignTargets(layout, roster, ['v1', 'v2']);
    expect(targets.get('k1')).toMatchObject({ area: 'war_table', pose: 'work' });
    // The first seats face the viewer (the work pose only animates facing se / sw).
    expect(['se', 'sw']).toContain(layout.slots.war_table[0]!.facing);
    expect(['se', 'sw']).toContain(layout.slots.war_table[1]!.facing);
    expect(targets.get('k1')).toEqual(layout.slots.war_table[0]);
    expect(targets.get('k2')).toEqual(layout.beds[1]);
    expect(targets.get('k2')?.lying).toBe(true);
    expect(targets.get('k3')).toEqual(layout.bedsides[2]);
    expect(targets.get('k4')).toMatchObject({ area: 'shrine', pose: 'kneel', facing: 'ne' });
    expect(targets.get('v1')).toEqual(layout.slots.tavern[0]);
    expect(targets.get('v2')).toEqual(layout.slots.tavern[1]);

    // Three knights at the one-seat shrine: two overflow onto distinct free tiles nearby.
    const crowd = assignTargets(layout, [knight('a', 'waiting'), knight('b', 'waiting'), knight('c', 'waiting')], []);
    const spots = [...crowd.values()];
    expect(spots[0]!.overflow).toBeUndefined();
    expect(spots[1]!.overflow).toBe(true);
    expect(spots[1]!.pose).toBe('kneel');
    const tiles = new Set(spots.map((s) => tileKey(s.stand.gx, s.stand.gy)));
    expect(tiles.size).toBe(3);
    for (const s of spots) expect(isWalkable(layout, s.stand.gx, s.stand.gy)).toBe(true);
    // Overflow never takes another area's seat.
    const seats = new Set(HALL_AREAS.flatMap((a) => layout.slots[a]).map((s) => tileKey(s.stand.gx, s.stand.gy)));
    expect(seats.has(tileKey(spots[2]!.stand.gx, spots[2]!.stand.gy))).toBe(false);
  });
});

describe('sticky seats', () => {
  it('keeps everyone in their seat when someone else leaves, and moves overflow into freed seats', () => {
    const layout = buildHallLayout(4);
    const first = assignTargets(layout, [knight('a', 'working'), knight('b', 'working'), knight('c', 'working')], ['v1', 'v2', 'v3']);
    const next = assignTargets(layout, [knight('a', 'idle'), knight('b', 'working'), knight('c', 'working')], ['v2', 'v3'], { previous: first });
    expect(next.get('b')).toBe(first.get('b'));
    expect(next.get('c')).toBe(first.get('c'));
    expect(next.get('v2')).toBe(first.get('v2'));
    expect(next.get('v3')).toBe(first.get('v3'));
    // A newcomer takes the freed seat.
    const third = assignTargets(layout, [knight('a', 'idle'), knight('b', 'working'), knight('c', 'working'), knight('d', 'working')], ['v2', 'v3'], { previous: next });
    expect(third.get('d')).toBe(first.get('a'));
    // Overflow at the one-seat shrine: when the seat frees, the waiting knight takes it.
    const crowd = assignTargets(layout, [knight('a', 'waiting'), knight('b', 'waiting')], []);
    expect(crowd.get('b')!.overflow).toBe(true);
    const after = assignTargets(layout, [knight('a', 'idle'), knight('b', 'waiting')], [], { previous: crowd });
    expect(after.get('b')).toBe(layout.slots.shrine[0]);
  });
});

describe('findPath', () => {
  it('walks around furniture with 4-neighbour steps over walkable tiles', () => {
    const layout = buildHallLayout(4);
    const from = layout.door;
    const to = layout.slots.tavern[0]!.stand;
    const path = findPath(layout, from, to);
    expect(path.at(-1)).toEqual(to);
    let prev = from;
    for (const step of path) {
      expect(Math.abs(step.gx - prev.gx) + Math.abs(step.gy - prev.gy)).toBe(1);
      if (step !== path.at(-1)) expect(isWalkable(layout, step.gx, step.gy)).toBe(true);
      prev = step;
    }
  });

  it('can leave a blocked start (a bed) and returns [] when already there', () => {
    const layout = buildHallLayout(4);
    const bed = layout.items.find((i) => i.key === 'bed')!;
    expect(isWalkable(layout, bed.gx, bed.gy)).toBe(false);
    const path = findPath(layout, { gx: bed.gx, gy: bed.gy }, layout.door);
    expect(path.length).toBeGreaterThan(0);
    expect(path.at(-1)).toEqual(layout.door);
    expect(findPath(layout, layout.door, layout.door)).toEqual([]);
  });
});

describe('walkers', () => {
  it('follow the path to their seat, facing each step, then take the seat pose', () => {
    const layout = buildHallLayout(4);
    const seat = layout.slots.war_table[2]!;
    const w = createWalker('k', 'knight', layout.bedsides[0]!, layout);
    retarget(w, seat, layout, 0);
    expect(w.moving).toBe(true);
    const facings = new Set<string>();
    for (let t = 0; t < 20_000 && w.moving; t += 50) {
      stepWalker(w, 50, t, layout);
      if (w.moving) facings.add(w.facing);
    }
    expect(w.moving).toBe(false);
    expect(w.u).toBeCloseTo(seat.u);
    expect(w.v).toBeCloseTo(seat.v);
    expect(facings.size).toBeGreaterThan(1);
    expect(walkerPose(w, 99_999)).toMatchObject({ pose: 'work', facing: seat.facing });
  });

  it('teleport under reduced motion, celebrate before walking off, and leave through the door', () => {
    const layout = buildHallLayout(4);
    const w = createWalker('k', 'knight', layout.slots.war_table[0]!, layout);
    retarget(w, layout.beds[0]!, layout, 0, true);
    expect(w.moving).toBe(false);
    expect([w.u, w.v]).toEqual([layout.beds[0]!.u, layout.beds[0]!.v]);
    expect(walkerPose(w, 0)).toMatchObject({ pose: 'sleep', lying: true });

    const hero = createWalker('h', 'knight', layout.slots.war_table[0]!, layout);
    celebrate(hero, 1000);
    retarget(hero, layout.bedsides[0]!, layout, 1000);
    expect(hero.moving).toBe(false);
    expect(walkerPose(hero, 1200).pose).toBe('victory');
    expect(hero.emote?.kind).toBe('check');
    stepWalker(hero, 16, 3000, layout);
    expect(hero.moving).toBe(true);

    const guest = createWalker('v', 'visitor', layout.slots.tavern[0]!, layout, { enterAtDoor: true });
    expect(guest.alpha).toBe(0);
    expect(guest.moving).toBe(true);
    sendToDoor(guest, layout, 0);
    for (let t = 0; t < 30_000 && !guest.gone; t += 50) stepWalker(guest, 50, t, layout);
    expect(guest.gone).toBe(true);
  });
});

describe('painter order', () => {
  it('sorts by footprint depth with seats at their furniture ± 0.01 and decals under characters', () => {
    const layout = buildHallLayout(4);
    const table = layout.items.find((i) => i.key === 'war_table')!;
    const byDepth = [...layout.slots.war_table].sort((a, b) => a.u + a.v - (b.u + b.v));
    const north = byDepth[0]!; // behind the table
    const south = byDepth[byDepth.length - 1]!; // in front of it
    const bed = layout.beds[0]!;
    const list = buildDrawList(layout.items, [
      { id: 'n', u: north.u, v: north.v, slotZ: null, champion: true },
      { id: 's', u: south.u, v: south.v, slotZ: null },
      { id: 'b', u: bed.u, v: bed.v, slotZ: bed.z, shadow: false },
    ]);
    const index = (pred: (e: (typeof list)[number]) => boolean) => list.findIndex(pred);
    const tableAt = index((e) => e.kind === 'item' && e.item.id === table.id);
    const bedItem = layout.items.find((i) => i.key === 'bed' && i.gx === Math.floor(bed.u - 1) && i.gy === Math.floor(bed.v))!;
    expect(index((e) => e.kind === 'character' && e.id === 'n')).toBeLessThan(tableAt);
    expect(index((e) => e.kind === 'character' && e.id === 's')).toBeGreaterThan(tableAt);
    expect(index((e) => e.kind === 'character' && e.id === 'b')).toBe(index((e) => e.kind === 'item' && e.item.id === bedItem.id) + 1);
    expect(index((e) => e.kind === 'shadow' && e.id === 'n')).toBeLessThan(index((e) => e.kind === 'circle' && e.id === 'n'));
    expect(index((e) => e.kind === 'circle' && e.id === 'n')).toBeLessThan(index((e) => e.kind === 'character' && e.id === 'n'));
    expect(index((e) => e.kind === 'sigil' && e.id === 'n')).toBe(index((e) => e.kind === 'character' && e.id === 'n') + 1);
    expect(list.some((e) => e.kind === 'shadow' && e.id === 'b')).toBe(false);
    // Walls come before everything standing on the floor.
    const lastWall = Math.max(...list.map((e, i) => (e.kind === 'item' && e.item.isWall ? i : -1)));
    expect(lastWall).toBeLessThan(index((e) => e.kind === 'character'));
    expect(itemSortKey(table)).toBe(table.gx + 1 + table.gy + 1);
  });

  it('fades the wall segments right behind a character', () => {
    const layout = buildHallLayout(4);
    const faded = fadedWallKeys(layout, [{ u: 5.5, v: 0.5 }]);
    expect(faded.has('n:5')).toBe(true);
    expect(faded.has('n:4')).toBe(true);
    expect(faded.has('n:9')).toBe(false);
    expect(fadedWallKeys(layout, [{ u: 6, v: 6 }]).size).toBe(0);
    expect(fadedWallKeys(layout, [{ u: 0.5, v: 0.5 }]).has('corner')).toBe(true);
  });
});

describe('hit testing and camera', () => {
  it('finds the topmost character, then furniture areas, then floor areas', () => {
    const layout = buildHallLayout(4);
    const seat = layout.slots.war_table[0]!;
    const p = isoToScreen(seat.u, seat.v);
    expect(hitTest(layout, [{ id: 'k1', kind: 'knight', u: seat.u, v: seat.v, z: seat.z }], p.x, p.y - 20)).toEqual({ kind: 'knight', id: 'k1' });
    // Two overlapping characters: the one drawn later wins.
    const hit = hitTest(
      layout,
      [
        { id: 'back', kind: 'knight', u: 6.5, v: 6.5, z: 13 },
        { id: 'front', kind: 'visitor', u: 6.7, v: 6.7, z: 13.4 },
      ],
      isoToScreen(6.6, 6.6).x,
      isoToScreen(6.6, 6.6).y - 15,
    );
    expect(hit).toEqual({ kind: 'visitor', id: 'front' });
    const board = layout.items.find((i) => i.key === 'quest_board')!;
    const bp = isoToScreen(board.gx + 0.5, board.gy + 0.5);
    expect(hitTest(layout, [], bp.x, bp.y - 20)).toEqual({ kind: 'area', area: 'quest_board' });
    const tav = layout.slots.tavern[5]!;
    const tp = isoToScreen(tav.u, tav.v);
    expect(hitTest(layout, [], tp.x, tp.y)).toEqual({ kind: 'area', area: 'tavern' });
    const { u, v } = screenToIso(isoToScreen(3.25, 4.75).x, isoToScreen(3.25, 4.75).y);
    expect(u).toBeCloseTo(3.25);
    expect(v).toBeCloseTo(4.75);
  });

  it('stacks overlapping labels upward, front characters keeping their spot', () => {
    const bottoms = stackLabels([
      { id: 'back', x0: 0, x1: 100, bottom: 200, height: 20, depth: 5 },
      { id: 'front', x0: 50, x1: 150, bottom: 205, height: 20, depth: 9 },
      { id: 'apart', x0: 400, x1: 450, bottom: 200, height: 20, depth: 1 },
    ]);
    expect(bottoms.get('front')).toBe(205);
    expect(bottoms.get('back')).toBeLessThanOrEqual(205 - 20 - 2);
    expect(bottoms.get('apart')).toBe(200);
  });

  it('fits at an integer zoom, zooms at the cursor and clamps panning', () => {
    const cam = fitCamera(1000, 600, 400, 250);
    expect(cam.zoom).toBe(2);
    expect(cam.x).toBe(100);
    expect(cam.y).toBe(50);
    expect(fitCamera(200, 100, 400, 250).zoom).toBe(1);
    // The empty border doesn't count: 2× fits once the 12 px margin is ignored.
    expect(fitCamera(900, 580, 448, 311).zoom).toBe(1);
    expect(fitCamera(900, 580, 448, 311, 8, 12).zoom).toBe(2);
    const zoomed = zoomAt(cam, 500, 300, 1);
    expect(zoomed.zoom).toBe(3);
    const before = screenToScene(cam, 500, 300);
    const after = screenToScene(zoomed, 500, 300);
    expect(after.x).toBeCloseTo(before.x, 0);
    expect(after.y).toBeCloseTo(before.y, 0);
    expect(Number.isInteger(zoomed.x) && Number.isInteger(zoomed.y)).toBe(true);
    expect(zoomAt({ zoom: 1, x: 0, y: 0 }, 10, 10, -1)).toEqual({ zoom: 1, x: 0, y: 0 });
    const far = clampCamera({ zoom: 2, x: 5000, y: -5000 }, 1000, 600, 400, 250);
    expect(far.x).toBeLessThanOrEqual(1000 - 80);
    expect(far.y).toBeGreaterThanOrEqual(80 - 500);
  });
});
