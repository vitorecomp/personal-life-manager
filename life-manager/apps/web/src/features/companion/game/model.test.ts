import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TOWN_PROP_ATLAS } from '@hermes/ui';
import type { GameAsset } from './api';
import {
  chooseMonster,
  computeXp,
  DEFAULT_HP_MINUTES,
  dueDateKey,
  focusedSecondsFromSessions,
  formatFocusDuration,
  hopHeight,
  isTaskOverdue,
  layoutTown,
  LEVEL_XP_BASE,
  levelForXp,
  levelProgress,
  localDateKey,
  monsterHealth,
  mulberry32,
  planWander,
  selectWave,
  taskDamage,
  taskMaxHp,
  timeLeftLabel,
  totalXpForLevel,
  TOWN_BUILDING_UNLOCKS,
  unlockedBuildings,
  type WaveTask,
} from './model';

function task(overrides: Partial<WaveTask> & { id: string }): WaveTask {
  return {
    title: `Task ${overrides.id}`,
    status: 'todo',
    priority: 'medium',
    energy_level: null,
    scheduled_date: null,
    due_date: null,
    estimated_minutes: null,
    actual_seconds: 0,
    ...overrides,
  };
}

function asset(overrides: Partial<GameAsset> & { id: string }): GameAsset {
  return {
    kind: 'monster',
    key: null,
    name: overrides.id,
    built_in: false,
    placeholder: false,
    enabled: true,
    energy: 'any',
    tier: 'normal',
    frame_width: 32,
    frame_height: 32,
    animations: {
      idle: { row: 0, frames: 4, fps: 6, loop: true },
      hurt: { row: 1, frames: 2, fps: 8, loop: false },
      death: { row: 2, frames: 4, fps: 8, loop: false },
    },
    sheet_url: `/api/game/assets/${overrides.id}/sheet.png?v=1`,
    sheet_width: 128,
    sheet_height: 96,
    created_at: '2026-11-01T00:00:00Z',
    updated_at: '2026-11-01T00:00:00Z',
    ...overrides,
  };
}

describe('game model: local dates', () => {
  const originalTz = process.env.TZ;
  beforeEach(() => {
    process.env.TZ = 'America/Sao_Paulo'; // UTC-3, no DST in 2026
  });
  afterEach(() => {
    process.env.TZ = originalTz;
  });

  it('keys dates by the local calendar day, not UTC', () => {
    // 01:30 UTC on Dec 1st is still Nov 30th, 22:30 in São Paulo.
    expect(localDateKey(new Date('2026-12-01T01:30:00Z'))).toBe('2026-11-30');
    expect(dueDateKey('2026-12-01T01:30:00Z')).toBe('2026-11-30');
    expect(dueDateKey('2026-12-01')).toBe('2026-12-01');
    expect(dueDateKey('not a date')).toBeNull();
    expect(dueDateKey(null)).toBeNull();
  });

  it('a task due just after UTC midnight counts as due today (local), not tomorrow', () => {
    const now = new Date('2026-11-30T21:00:00-03:00'); // 00:00 UTC Dec 1st
    const dueTonightLocal = task({ id: 'a', due_date: '2026-12-01T02:00:00Z' }); // 23:00 local Nov 30
    const dueTomorrowLocal = task({ id: 'b', due_date: '2026-12-01T04:00:00Z' }); // 01:00 local Dec 1
    const wave = selectWave([dueTonightLocal, dueTomorrowLocal], { now });
    expect(wave.monsters.map((m) => m.task.id)).toEqual(['a']);
    expect(wave.monsters[0]!.overdue).toBe(false);
  });

  it('flags overdue by due date first, then by a passed scheduled day', () => {
    expect(isTaskOverdue(task({ id: 'x', due_date: '2026-11-29T12:00:00Z' }), '2026-11-30')).toBe(true);
    expect(isTaskOverdue(task({ id: 'x', due_date: '2026-11-30T12:00:00Z' }), '2026-11-30')).toBe(false);
    expect(isTaskOverdue(task({ id: 'x', scheduled_date: '2026-11-28' }), '2026-11-30')).toBe(true);
    // Carried over but due later: not overdue.
    expect(
      isTaskOverdue(
        task({ id: 'x', scheduled_date: '2026-11-28', due_date: '2026-12-05T12:00:00Z' }),
        '2026-11-30',
      ),
    ).toBe(false);
  });
});

describe('game model: wave selection', () => {
  const now = new Date(2026, 10, 30, 14, 0, 0); // local Nov 30, 14:00

  it('keeps open tasks scheduled today, due today or overdue; drops done, canceled and future ones', () => {
    const wave = selectWave(
      [
        task({ id: 'today', scheduled_date: '2026-11-30' }),
        task({ id: 'due-today', due_date: new Date(2026, 10, 30, 18).toISOString() }),
        task({ id: 'overdue', due_date: new Date(2026, 10, 27, 9).toISOString() }),
        task({ id: 'carried', scheduled_date: '2026-11-29' }),
        task({ id: 'tomorrow', scheduled_date: '2026-12-01' }),
        task({ id: 'undated' }),
        task({ id: 'done', scheduled_date: '2026-11-30', status: 'done' }),
        task({ id: 'canceled', scheduled_date: '2026-11-30', status: 'canceled' }),
      ],
      { now },
    );
    expect(wave.monsters.map((m) => m.task.id).sort()).toEqual(
      ['carried', 'due-today', 'overdue', 'today'].sort(),
    );
  });

  it('sorts running-timer task first, then overdue, then priority, then due date', () => {
    const wave = selectWave(
      [
        task({ id: 'low', priority: 'low', scheduled_date: '2026-11-30' }),
        task({ id: 'urgent', priority: 'urgent', scheduled_date: '2026-11-30' }),
        task({ id: 'high-late', priority: 'high', due_date: new Date(2026, 10, 30, 20).toISOString() }),
        task({ id: 'high-early', priority: 'high', due_date: new Date(2026, 10, 30, 16).toISOString() }),
        task({ id: 'overdue-low', priority: 'low', due_date: new Date(2026, 10, 20).toISOString() }),
        task({ id: 'running', priority: 'low', scheduled_date: '2026-11-30' }),
      ],
      { now, timer: { running: true, taskId: 'running', elapsedSeconds: 10 } },
    );
    expect(wave.monsters.map((m) => m.task.id)).toEqual([
      'running',
      'overdue-low',
      'urgent',
      'high-early',
      'high-late',
      'low',
    ]);
    expect(wave.monsters[0]!.isTarget).toBe(true);
    expect(wave.monsters.filter((m) => m.isTarget)).toHaveLength(1);
  });

  it('the running-timer task joins the wave even when it is not planned for today', () => {
    const wave = selectWave([task({ id: 'unplanned' })], {
      now,
      timer: { running: true, taskId: 'unplanned', elapsedSeconds: 0 },
    });
    expect(wave.monsters.map((m) => m.task.id)).toEqual(['unplanned']);
    // A stopped timer does not pull it in.
    expect(selectWave([task({ id: 'unplanned' })], { now }).monsters).toHaveLength(0);
  });

  it('shows up to 5 monsters and queues the rest', () => {
    const tasks = Array.from({ length: 8 }, (_, i) =>
      task({ id: `t${i}`, scheduled_date: '2026-11-30' }),
    );
    const wave = selectWave(tasks, { now });
    expect(wave.visible).toHaveLength(5);
    expect(wave.queued).toBe(3);
    expect(selectWave(tasks, { now, maxVisible: 3 }).queued).toBe(5);
    expect(selectWave(null, { now })).toEqual({ monsters: [], visible: [], queued: 0 });
  });

  it('maps priority to tier and keeps the energy', () => {
    const wave = selectWave(
      [
        task({ id: 'u', priority: 'urgent', energy_level: 'deep', scheduled_date: '2026-11-30' }),
        task({ id: 'h', priority: 'high', energy_level: 'quick', scheduled_date: '2026-11-30' }),
        task({ id: 'm', priority: 'medium', scheduled_date: '2026-11-30' }),
      ],
      { now },
    );
    expect(wave.monsters.map((m) => [m.task.id, m.tier, m.energy])).toEqual([
      ['u', 'boss', 'deep'],
      ['h', 'elite', 'quick'],
      ['m', 'normal', null],
    ]);
  });
});

describe('game model: health and damage', () => {
  it('max HP is the estimate in seconds, or a default by energy', () => {
    expect(taskMaxHp({ estimated_minutes: 45, energy_level: 'quick' })).toBe(45 * 60);
    expect(taskMaxHp({ estimated_minutes: null, energy_level: 'quick' })).toBe(15 * 60);
    expect(taskMaxHp({ estimated_minutes: 0, energy_level: 'shallow' })).toBe(30 * 60);
    expect(taskMaxHp({ estimated_minutes: null, energy_level: 'deep' })).toBe(60 * 60);
    expect(taskMaxHp({ estimated_minutes: null, energy_level: null })).toBe(
      DEFAULT_HP_MINUTES.unknown * 60,
    );
  });

  it('damage is logged time plus the running session only when it is this task', () => {
    const t = task({ id: 'a', actual_seconds: 300 });
    expect(taskDamage(t, { running: false, taskId: null, elapsedSeconds: 0 })).toBe(300);
    expect(taskDamage(t, { running: true, taskId: 'a', elapsedSeconds: 125.7 })).toBe(425);
    expect(taskDamage(t, { running: true, taskId: 'other', elapsedSeconds: 125 })).toBe(300);
    expect(taskDamage(t, { running: false, taskId: 'a', elapsedSeconds: 125 })).toBe(300);
  });

  it('a monster whose damage reaches its HP stays at 1 HP, enraged', () => {
    const t = task({ id: 'a', estimated_minutes: 10, actual_seconds: 540 });
    const before = monsterHealth(t, { running: true, taskId: 'a', elapsedSeconds: 30 });
    expect(before).toEqual({ maxHp: 600, damage: 570, hp: 30, enraged: false });
    const at = monsterHealth(t, { running: true, taskId: 'a', elapsedSeconds: 60 });
    expect(at).toEqual({ maxHp: 600, damage: 600, hp: 1, enraged: true });
    const past = monsterHealth(t, { running: true, taskId: 'a', elapsedSeconds: 900 });
    expect(past.hp).toBe(1);
    expect(past.enraged).toBe(true);
    expect(timeLeftLabel(past)).toBe('ENRAGED · 14m over');
    expect(timeLeftLabel(before)).toBe('30s left');
  });

  it('formats focus durations', () => {
    expect(formatFocusDuration(3900)).toBe('1h 05m');
    expect(formatFocusDuration(720)).toBe('12m');
    expect(formatFocusDuration(45)).toBe('45s');
    expect(formatFocusDuration(-3)).toBe('0s');
  });
});

describe('game model: monster choice', () => {
  const quickNormal = asset({ id: 'q-n', energy: 'quick', tier: 'normal' });
  const quickElite = asset({ id: 'q-e', energy: 'quick', tier: 'elite' });
  const anyBoss = asset({ id: 'any-b', energy: 'any', tier: 'boss' });
  const deepNormal = asset({ id: 'd-n', energy: 'deep', tier: 'normal' });
  const anyNormal = asset({ id: 'any-n', energy: 'any', tier: 'normal' });

  it('matches energy and tier exactly first', () => {
    const pick = chooseMonster({ taskId: 't', energy: 'quick', tier: 'elite' }, [
      quickNormal,
      quickElite,
      anyBoss,
    ]);
    expect(pick).toEqual({ source: 'asset', asset: quickElite });
  });

  it("an 'any' energy asset of the right tier beats a same-energy asset of another tier", () => {
    const pick = chooseMonster({ taskId: 't', energy: 'deep', tier: 'boss' }, [deepNormal, anyBoss]);
    expect(pick).toEqual({ source: 'asset', asset: anyBoss });
  });

  it('falls back to the same energy at any tier, then to any-energy assets', () => {
    expect(chooseMonster({ taskId: 't', energy: 'quick', tier: 'boss' }, [quickNormal])).toEqual({
      source: 'asset',
      asset: quickNormal,
    });
    expect(chooseMonster({ taskId: 't', energy: 'shallow', tier: 'elite' }, [deepNormal, anyNormal])).toEqual({
      source: 'asset',
      asset: anyNormal,
    });
  });

  it('ignores disabled assets and uses the bundled placeholders when nothing matches or the API failed', () => {
    const disabled = asset({ id: 'off', energy: 'quick', tier: 'normal', enabled: false });
    expect(chooseMonster({ taskId: 't', energy: 'quick', tier: 'normal' }, [disabled])).toEqual({
      source: 'fallback',
      key: 'slime',
    });
    expect(chooseMonster({ taskId: 't', energy: 'deep', tier: 'normal' }, null)).toEqual({
      source: 'fallback',
      key: 'golem',
    });
    expect(chooseMonster({ taskId: 't', energy: 'shallow', tier: 'normal' }, [])).toEqual({
      source: 'fallback',
      key: 'imp',
    });
    expect(chooseMonster({ taskId: 't', energy: 'quick', tier: 'boss' }, undefined)).toEqual({
      source: 'fallback',
      key: 'crowned_brute',
    });
    // No energy counts as shallow.
    expect(chooseMonster({ taskId: 't', energy: null, tier: 'normal' }, null)).toEqual({
      source: 'fallback',
      key: 'imp',
    });
    // Elite with no elite art: the same-energy normal placeholder.
    expect(chooseMonster({ taskId: 't', energy: 'deep', tier: 'elite' }, null)).toEqual({
      source: 'fallback',
      key: 'golem',
    });
  });

  it('spreads equally good candidates by task id, stably', () => {
    const a = asset({ id: 'a', energy: 'quick' });
    const b = asset({ id: 'b', energy: 'quick' });
    const picks = new Set<string>();
    for (let i = 0; i < 20; i += 1) {
      const pick = chooseMonster({ taskId: `task-${i}`, energy: 'quick', tier: 'normal' }, [a, b]);
      if (pick.source === 'asset') picks.add(pick.asset.id);
      expect(chooseMonster({ taskId: `task-${i}`, energy: 'quick', tier: 'normal' }, [a, b])).toEqual(pick);
    }
    expect([...picks].sort()).toEqual(['a', 'b']);
  });
});

describe('game model: XP and level', () => {
  it('XP is focused minutes over ended sessions plus 25 per completed task', () => {
    const focused = focusedSecondsFromSessions([
      { ended_at: '2026-11-30T10:00:00Z', duration_seconds: 1500 },
      { ended_at: '2026-11-30T11:00:00Z', duration_seconds: 330 },
      { ended_at: null, duration_seconds: 999 }, // still running
      { ended_at: '2026-11-30T12:00:00Z', duration_seconds: -5 },
    ]);
    expect(focused).toBe(1830);
    expect(computeXp({ focusedSeconds: focused, completedTasks: 4 })).toBe(30 + 100);
    expect(focusedSecondsFromSessions(null)).toBe(0);
  });

  it('levels get gradually harder', () => {
    expect(totalXpForLevel(1)).toBe(0);
    expect(totalXpForLevel(2)).toBe(LEVEL_XP_BASE);
    const costs = Array.from({ length: 20 }, (_, i) => totalXpForLevel(i + 2) - totalXpForLevel(i + 1));
    for (let i = 1; i < costs.length; i += 1) expect(costs[i]!).toBeGreaterThan(costs[i - 1]!);
  });

  it('maps XP to level exactly at the thresholds', () => {
    expect(levelForXp(0)).toBe(1);
    expect(levelForXp(LEVEL_XP_BASE - 1)).toBe(1);
    expect(levelForXp(LEVEL_XP_BASE)).toBe(2);
    for (let level = 2; level <= 30; level += 1) {
      expect(levelForXp(totalXpForLevel(level))).toBe(level);
      expect(levelForXp(totalXpForLevel(level) - 1)).toBe(level - 1);
    }
    expect(levelForXp(Number.NaN)).toBe(1);
    expect(levelForXp(1e12)).toBe(99);
  });

  it('reports progress inside the level', () => {
    const start = totalXpForLevel(4);
    const next = totalXpForLevel(5);
    const mid = Math.floor((start + next) / 2);
    const p = levelProgress(mid);
    expect(p.level).toBe(4);
    expect(p.levelStartXp).toBe(start);
    expect(p.nextLevelXp).toBe(next);
    expect(p.progress).toBeGreaterThan(0.4);
    expect(p.progress).toBeLessThan(0.6);
    expect(levelProgress(1e12)).toMatchObject({ level: 99, nextLevelXp: null, progress: 1 });
  });
});

describe('game model: town', () => {
  function overlaps(layout: ReturnType<typeof layoutTown>): boolean {
    const sorted = [...layout.props].sort((a, b) => a.x - b.x);
    for (let i = 1; i < sorted.length; i += 1) {
      if (sorted[i]!.x < sorted[i - 1]!.x + sorted[i - 1]!.w) return true;
    }
    return false;
  }
  const buildingKeys = new Set(TOWN_BUILDING_UNLOCKS.map((b) => b.key));
  const buildingsOf = (layout: ReturnType<typeof layoutTown>) =>
    layout.props.filter((p) => buildingKeys.has(p.key as never)).map((p) => p.key);

  it('unlocks buildings by level', () => {
    expect(unlockedBuildings(1)).toEqual(['tent', 'campfire']);
    expect(unlockedBuildings(2)).toEqual(['tent', 'campfire', 'cottage']);
    expect(unlockedBuildings(5)).toEqual(['tent', 'campfire', 'cottage', 'well']);
    expect(unlockedBuildings(9)).toContain('library');
    expect(unlockedBuildings(12)).not.toContain('mage_tower');
    expect(unlockedBuildings(13)).toContain('mage_tower');
  });

  it('lays out the same street for the same width and level (no jitter)', () => {
    const a = layoutTown({ widthNative: 600, level: 7, leftReserve: 30 });
    const b = layoutTown({ widthNative: 600, level: 7, leftReserve: 30 });
    expect(a).toEqual(b);
  });

  it('keeps every prop inside the lane, never overlapping, never stretched', () => {
    for (const widthNative of [180, 320, 480, 612, 900, 1400]) {
      for (const level of [1, 2, 4, 6, 9, 13, 30]) {
        const layout = layoutTown({ widthNative, level, leftReserve: 30 });
        expect(overlaps(layout)).toBe(false);
        for (const p of layout.props) {
          expect(p.x).toBeGreaterThanOrEqual(30);
          expect(p.x + p.w).toBeLessThanOrEqual(widthNative);
          expect(p.w).toBe(TOWN_PROP_ATLAS[p.key].w);
          expect(p.h).toBe(TOWN_PROP_ATLAS[p.key].h);
        }
      }
    }
  });

  it('starts with the camp and shows unlocked buildings in street order', () => {
    const l1 = layoutTown({ widthNative: 600, level: 1, leftReserve: 30 });
    expect(buildingsOf(l1)).toEqual(['tent', 'campfire']);
    const tent = l1.props.find((p) => p.key === 'tent')!;
    const fire = l1.props.find((p) => p.key === 'campfire')!;
    expect(fire.x - (tent.x + tent.w)).toBeLessThanOrEqual(4);

    const l13 = layoutTown({ widthNative: 600, level: 13, leftReserve: 30 });
    const order = buildingsOf(l13).filter((k, i, all) => all.indexOf(k) === i);
    expect(order).toEqual(['tent', 'campfire', 'cottage', 'well', 'market_stall', 'library', 'mage_tower']);
  });

  it('wider lanes get more buildings and props; narrow ones keep the camp and the newest unlocks', () => {
    const narrow = layoutTown({ widthNative: 300, level: 13, leftReserve: 30 });
    const wide = layoutTown({ widthNative: 1400, level: 13, leftReserve: 30 });
    expect(wide.props.length).toBeGreaterThan(narrow.props.length);
    expect(buildingsOf(wide).length).toBeGreaterThan(buildingsOf(narrow).length);
    expect(buildingsOf(wide).filter((k) => k === 'cottage').length).toBeGreaterThan(1);
    expect(buildingsOf(narrow)).toContain('tent');
    expect(buildingsOf(narrow)).toContain('mage_tower');
  });

  it('exposes perches on the street with their height above it', () => {
    const layout = layoutTown({ widthNative: 900, level: 13, leftReserve: 30 });
    expect(layout.perches.length).toBeGreaterThan(0);
    const well = layout.props.find((p) => p.key === 'well')!;
    const wellPerches = layout.perches.filter((p) => p.prop === 'well');
    expect(wellPerches.map((p) => p.x)).toEqual(
      (TOWN_PROP_ATLAS.well.perches ?? []).map((pp) => well.x + pp.x),
    );
    expect(wellPerches[0]!.elevation).toBe(TOWN_PROP_ATLAS.well.h - TOWN_PROP_ATLAS.well.perches![0]!.y);
    for (const perch of layout.perches) {
      expect(perch.x).toBeGreaterThanOrEqual(layout.walkMinX);
      expect(perch.x).toBeLessThanOrEqual(layout.walkMaxX);
    }
  });
});

describe('game model: wandering', () => {
  const layout = layoutTown({ widthNative: 700, level: 6, leftReserve: 30 });

  it('from a perch: rest, then hop back down to the street', () => {
    const steps = planWander({ x: 200, elevation: 8 }, layout, mulberry32(1));
    expect(steps[0]!.kind).toBe('pause');
    expect(steps[1]).toMatchObject({ kind: 'hop', toElevation: 0 });
  });

  it('on the street: only walks inside the street and hops onto real perches', () => {
    const rng = mulberry32(42);
    const perchKeys = new Set(layout.perches.map((p) => `${p.x}:${p.elevation}`));
    let pos = { x: 120, elevation: 0 };
    let hops = 0;
    for (let i = 0; i < 200; i += 1) {
      const steps = planWander(pos, layout, rng);
      expect(steps.length).toBeGreaterThan(0);
      for (const step of steps) {
        if (step.kind === 'walk') {
          expect(step.toX).toBeGreaterThanOrEqual(layout.walkMinX);
          expect(step.toX).toBeLessThanOrEqual(layout.walkMaxX);
          pos = { x: step.toX, elevation: pos.elevation };
        } else if (step.kind === 'hop') {
          if (step.toElevation > 0) {
            expect(perchKeys.has(`${step.toX}:${step.toElevation}`)).toBe(true);
            hops += 1;
          }
          pos = { x: step.toX, elevation: step.toElevation };
        } else {
          expect(step.ms).toBeGreaterThan(0);
        }
      }
    }
    expect(hops).toBeGreaterThan(0);
  });

  it('respects a maximum perch height', () => {
    const rng = mulberry32(7);
    for (let i = 0; i < 100; i += 1) {
      for (const step of planWander({ x: 150, elevation: 0 }, layout, rng, { maxElevation: 10 })) {
        if (step.kind === 'hop') expect(step.toElevation).toBeLessThanOrEqual(10);
      }
    }
  });

  it('the hop arc starts and ends on the surfaces and rises above the higher one', () => {
    expect(hopHeight(0, 0, 20)).toBe(0);
    expect(hopHeight(1, 0, 20)).toBe(20);
    expect(hopHeight(0.5, 0, 20)).toBeGreaterThan(20);
    expect(hopHeight(0.5, 20, 0)).toBeGreaterThan(20);
  });
});
